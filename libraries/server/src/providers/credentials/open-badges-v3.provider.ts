import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import type {
  AttachedEndorsementRecord,
  CredentialCryptosuiteKey,
  Obv3AlignmentItem,
  Obv3ResultDescriptionItem,
  Obv3ResultItem,
} from "@credify/helpers";
import { normalizeEmail } from "../../domains/auth/auth.crypto.js";
import type {
  CredentialSignRequest,
  CredentialStandardProvider,
  CredentialVerificationCheck,
  CredentialVerificationInput,
  CredentialVerificationOutput,
  DerivedSelectiveDisclosureResult,
  EndorsementSignRequest,
  NormalizedCredentialPayload,
  SignedCredentialEnvelope,
  SignedEndorsementEnvelope,
} from "./credential-standard-provider.interface.js";
import {
  extractIssuerDid,
  signDocumentEddsaRdfc2022,
  verifyDocumentDataIntegrityEddsa,
} from "./data-integrity-eddsa.util.js";
import {
  deriveDocumentEcdsaSd2023,
  isEcdsaSd2023DerivedProof,
  resolveEffectiveMandatoryPointers,
  signDocumentEcdsaSd2023Base,
  verifyDocumentEcdsaRdfc2019,
  verifyDocumentEcdsaSd2023,
} from "./data-integrity-ecdsa-sd.util.js";
import {
  OBV3_ACHIEVEMENT_SCHEMA_URL,
  OBV3_ENDORSEMENT_SCHEMA_URL,
  validateAchievementForVerifier,
  validateEcdsaSdDerivedConformance,
  validateEndorsementForVerifier,
} from "./obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "./offline-context-loader.js";
import { isCompactJws, parseVcJwtUnverified, verifyVcJwt } from "./vc-jwt.util.js";

function computeSaltedEmailHash(email: string, salt: string): string {
  const normalized = normalizeEmail(email);
  const digest = createHash("sha256").update(`${normalized}${salt}`).digest("hex");
  return `sha256$${digest}`;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function extractTypes(payload: Record<string, unknown>): string[] {
  if (Array.isArray(payload.type)) {
    return payload.type.map((t) => String(t));
  }
  return typeof payload.type === "string" ? [payload.type] : [];
}

function isEndorsementPayload(payload: Record<string, unknown>): boolean {
  return extractTypes(payload).includes("EndorsementCredential");
}

function isObv3Object(payload: Record<string, unknown>): boolean {
  const types = extractTypes(payload);
  const contexts = Array.isArray(payload["@context"])
    ? payload["@context"].map((c) => String(c))
    : typeof payload["@context"] === "string"
      ? [payload["@context"]]
      : [];

  return (
    types.includes("OpenBadgeCredential") ||
    types.includes("AchievementCredential") ||
    types.includes("EndorsementCredential") ||
    (types.includes("VerifiableCredential") &&
      contexts.some((ctx) => ctx.includes("purl.imsglobal.org/spec/ob/v3p0")))
  );
}

function decodeUnverifiedJwsCredentialCandidate(
  compactJws: string,
): Record<string, unknown> | null {
  const parts = compactJws.trim().split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const claims = asRecord(JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")));
    if (!claims) {
      return null;
    }
    if ("vc" in claims && claims.vc !== undefined) {
      return asRecord(claims.vc);
    }
    return claims;
  } catch {
    return null;
  }
}

function evaluateValidityFlags(payload: Record<string, unknown>): {
  expired: boolean;
  notYetValid: boolean;
} {
  const now = Date.now();
  let expired = false;
  let notYetValid = false;

  const rawStart =
    typeof payload.validFrom === "string"
      ? payload.validFrom
      : typeof payload.issuanceDate === "string"
        ? payload.issuanceDate
        : null;
  if (rawStart) {
    const parsedStart = Date.parse(rawStart);
    if (Number.isFinite(parsedStart) && now < parsedStart) {
      notYetValid = true;
    }
  }

  const rawEnd =
    typeof payload.validUntil === "string"
      ? payload.validUntil
      : typeof payload.expirationDate === "string"
        ? payload.expirationDate
        : null;
  if (rawEnd) {
    const parsedEnd = Date.parse(rawEnd);
    if (Number.isFinite(parsedEnd) && now >= parsedEnd) {
      expired = true;
    }
  }

  return { expired, notYetValid };
}

function formatAlignmentItem(item: Obv3AlignmentItem): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: ["Alignment"],
    targetName: item.targetName,
    targetUrl: item.targetUrl,
  };
  if (item.targetCode) {
    out.targetCode = item.targetCode;
  }
  if (item.targetDescription) {
    out.targetDescription = item.targetDescription;
  }
  if (item.targetFramework) {
    out.targetFramework = item.targetFramework;
  }
  if (item.targetType) {
    out.targetType = item.targetType;
  }
  return out;
}

function formatResultDescriptionItem(item: Obv3ResultDescriptionItem): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: item.id && item.id.trim().length > 0 ? item.id.trim() : `urn:uuid:${randomUUID()}`,
    type: ["ResultDescription"],
    name: item.name,
    resultType: item.resultType,
  };
  if (item.valueMin !== undefined) {
    out.valueMin = item.valueMin;
  }
  if (item.valueMax !== undefined) {
    out.valueMax = item.valueMax;
  }
  if (item.requiredValue !== undefined) {
    out.requiredValue = item.requiredValue;
  }
  if (item.requiredLevel !== undefined) {
    out.requiredLevel = item.requiredLevel;
  }
  if (item.allowedValue && item.allowedValue.length > 0) {
    out.allowedValue = item.allowedValue;
  }
  if (item.alignment && item.alignment.length > 0) {
    out.alignment = item.alignment.map(formatAlignmentItem);
  }
  return out;
}

function formatResultItem(item: Obv3ResultItem): Record<string, unknown> {
  const out: Record<string, unknown> = {
    type: ["Result"],
  };
  if (item.value !== undefined) {
    out.value = item.value;
  }
  if (item.achievedLevel !== undefined) {
    out.achievedLevel = item.achievedLevel;
  }
  if (item.status !== undefined) {
    out.status = item.status;
  }
  if (item.resultDescription !== undefined) {
    out.resultDescription = item.resultDescription;
  }
  if (item.alignment && item.alignment.length > 0) {
    out.alignment = item.alignment.map(formatAlignmentItem);
  }
  return out;
}

function attachEndorsementsToEntity(
  entity: Record<string, unknown>,
  records?: AttachedEndorsementRecord[],
): void {
  if (!records || records.length === 0) {
    return;
  }
  const jsonLdItems: Record<string, unknown>[] = [];
  const jwtItems: string[] = [];

  for (const record of records) {
    if (record.format === "VC_JWT" && typeof record.payload === "string") {
      jwtItems.push(record.payload);
    } else if (record.format === "DATA_INTEGRITY") {
      const obj = asRecord(record.payload);
      if (obj) {
        jsonLdItems.push(structuredClone(obj));
      }
    }
  }

  if (jsonLdItems.length > 0) {
    entity.endorsement = jsonLdItems;
  }
  if (jwtItems.length > 0) {
    entity.endorsementJwt = jwtItems;
  }
}

function normalizeIsoTimestamp(value: string): string {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
}

@Injectable()
export class OpenBadgesV3Provider implements CredentialStandardProvider {
  readonly id = "OBV3" as const;
  readonly displayName = "1EdTech Open Badges 3.0";

  supportsPayload(payload: Record<string, unknown> | string | Uint8Array): boolean {
    if (payload instanceof Uint8Array) {
      return false;
    }
    if (typeof payload === "string") {
      if (!isCompactJws(payload)) {
        return false;
      }
      const candidate = decodeUnverifiedJwsCredentialCandidate(payload);
      return candidate !== null && isObv3Object(candidate);
    }
    return isObv3Object(payload);
  }

  normalizePayload(
    payload: Record<string, unknown> | string | Uint8Array,
  ): NormalizedCredentialPayload {
    if (payload instanceof Uint8Array) {
      return {
        normalizedPayload: {},
        proofFormat: "MDOC_CBOR",
        checks: [
          {
            name: "payload_format",
            passed: false,
            detail: "Open Badges 3.0 does not support binary CBOR/mDoc payloads.",
          },
        ],
        malformedReason: "Open Badges 3.0 does not support binary CBOR/mDoc payloads.",
      };
    }
    if (typeof payload === "string") {
      const parsed = parseVcJwtUnverified(payload);
      if (!parsed.ok) {
        return {
          normalizedPayload: {},
          proofFormat: "VC_JWT",
          checks: parsed.checks,
          malformedReason: parsed.reason,
        };
      }
      return {
        normalizedPayload: parsed.parsed.normalizedPayload,
        proofFormat: "VC_JWT",
        checks: parsed.checks,
      };
    }

    return {
      normalizedPayload: payload,
      proofFormat: "DATA_INTEGRITY",
      checks: [],
    };
  }

  validateConformance(payload: Record<string, unknown>): {
    valid: boolean;
    checks: CredentialVerificationCheck[];
  } {
    const checks: CredentialVerificationCheck[] = [];
    let valid = true;
    const isEndorsement = isEndorsementPayload(payload);

    // F028 §4.2: Derived ecdsa-sd-2023 proofs intentionally redact optional & subject-identifier fields.
    if (!isEndorsement && isEcdsaSd2023DerivedProof(payload)) {
      const derivedCheck = validateEcdsaSdDerivedConformance(payload);
      checks.push({
        name: "selective_disclosure_conformance",
        passed: derivedCheck.valid,
        detail: derivedCheck.valid
          ? "Passed OB 3.0 structural conformance for ecdsa-sd-2023 derived proof."
          : `OB 3.0 derived-proof conformance failed: ${derivedCheck.errors.join("; ")}`,
      });
      return { valid: derivedCheck.valid, checks };
    }

    // 1. Offline 1EdTechJsonSchemaValidator2019 conformance (OB-30 §9.1 / §9.2 Step 1)
    const rawSchemas = payload.credentialSchema;
    const schemaEntries = (Array.isArray(rawSchemas) ? rawSchemas : rawSchemas ? [rawSchemas] : [])
      .map((entry) => asRecord(entry))
      .filter((entry): entry is Record<string, unknown> => entry !== null);

    const validator2019Entries = schemaEntries.filter(
      (entry) =>
        entry.type === "1EdTechJsonSchemaValidator2019" &&
        typeof entry.id === "string" &&
        entry.id.trim().length > 0,
    );

    const validatorFn = isEndorsement
      ? validateEndorsementForVerifier
      : validateAchievementForVerifier;
    const fallbackLabel = isEndorsement ? "AnyEndorsementCredential" : "AnyAchievementCredential";

    if (validator2019Entries.length > 0) {
      for (const entry of validator2019Entries) {
        const schemaUri = String(entry.id).trim();
        const res = validatorFn(payload, schemaUri);
        if (!res.valid) {
          valid = false;
          checks.push({
            name: "schema_validation",
            passed: false,
            detail: `OB 3.0 schema validation failed for "${schemaUri}": ${res.errors.join("; ")}`,
          });
        } else if (res.matchedBundledSchema === null) {
          checks.push({
            name: "schema_validation",
            passed: true,
            detail: `Unbundled custom schema URI "${schemaUri}" was not fetched remotely; passed offline ${fallbackLabel} schema validation.`,
          });
        } else {
          checks.push({
            name: "schema_validation",
            passed: true,
            detail: `Passed offline 1EdTechJsonSchemaValidator2019 conformance (${res.matchedBundledSchema}).`,
          });
        }
      }
    } else {
      const res = validatorFn(payload);
      if (!res.valid) {
        valid = false;
        checks.push({
          name: "schema_validation",
          passed: false,
          detail: `OB 3.0 offline schema validation failed: ${res.errors.join("; ")}`,
        });
      } else {
        checks.push({
          name: "schema_validation",
          passed: true,
          detail: `Passed offline OB 3.0 ${fallbackLabel} schema conformance.`,
        });
      }
    }

    // 2. Mandatory subject identification (OB-30 §9.1 / §9.2)
    const subject = asRecord(payload.credentialSubject);
    const hasSubjectId =
      subject !== null && typeof subject.id === "string" && subject.id.trim().length > 0;

    if (isEndorsement) {
      if (!hasSubjectId) {
        valid = false;
        checks.push({
          name: "subject_identification",
          passed: false,
          detail:
            "EndorsementCredential credentialSubject.id must be a non-empty URI identifying the endorsed entity (OB-30 §9.2).",
        });
      } else {
        checks.push({
          name: "subject_identification",
          passed: true,
          detail: "EndorsementCredential credentialSubject.id contains a valid target URI.",
        });
      }
    } else {
      const hasSubjectIdentifier =
        subject !== null && Array.isArray(subject.identifier) && subject.identifier.length > 0;

      if (!hasSubjectId && !hasSubjectIdentifier) {
        valid = false;
        checks.push({
          name: "subject_identification",
          passed: false,
          detail:
            "credentialSubject must provide a non-empty id and/or at least one identifier entry (OB-30 §9.1).",
        });
      } else {
        checks.push({
          name: "subject_identification",
          passed: true,
          detail: "credentialSubject contains valid subject identification (id and/or identifier).",
        });
      }
    }

    return { valid, checks };
  }

  async sign(request: CredentialSignRequest): Promise<SignedCredentialEnvelope> {
    const identitySalt =
      request.subject.identitySalt && request.subject.identitySalt.trim().length > 0
        ? request.subject.identitySalt.trim()
        : randomBytes(16).toString("hex");
    const recipientIdentityHash = computeSaltedEmailHash(
      request.subject.recipientEmail,
      identitySalt,
    );

    const issuerProfile: Record<string, unknown> = {
      id: request.issuer.did,
      type: ["Profile"],
      name: request.issuer.name,
    };
    if (request.issuer.url) {
      issuerProfile.url = request.issuer.url;
    }
    if (request.issuer.imageUrl) {
      issuerProfile.image = {
        id: request.issuer.imageUrl,
        type: "Image",
      };
    }
    if (request.issuer.email) {
      issuerProfile.email = request.issuer.email;
    }
    attachEndorsementsToEntity(issuerProfile, request.issuer.endorsements);

    const achMeta = request.subject.achievementMetadata;
    const criteria: Record<string, unknown> = {
      narrative:
        request.subject.achievementCriteriaNarrative?.trim() ||
        request.subject.achievementDescription,
    };
    if (achMeta?.criteriaUrl) {
      criteria.id = achMeta.criteriaUrl;
    }

    const achievement: Record<string, unknown> = {
      id: request.subject.achievementId?.trim() || `urn:uuid:${randomUUID()}`,
      type: ["Achievement"],
      name: request.subject.achievementName,
      description: request.subject.achievementDescription,
      criteria,
    };
    if (request.subject.achievementImageUrl) {
      achievement.image = {
        id: request.subject.achievementImageUrl,
        type: "Image",
      };
    }
    if (request.subject.achievementType) {
      achievement.achievementType = request.subject.achievementType;
    }
    if (achMeta) {
      if (achMeta.creditsAvailable !== undefined) {
        achievement.creditsAvailable = achMeta.creditsAvailable;
      }
      if (achMeta.humanCode) {
        achievement.humanCode = achMeta.humanCode;
      }
      if (achMeta.fieldOfStudy) {
        achievement.fieldOfStudy = achMeta.fieldOfStudy;
      }
      if (achMeta.specialization) {
        achievement.specialization = achMeta.specialization;
      }
      if (achMeta.tag && achMeta.tag.length > 0) {
        achievement.tag = achMeta.tag;
      }
      if (achMeta.version) {
        achievement.version = achMeta.version;
      }
      if (achMeta.inLanguage) {
        achievement.inLanguage = achMeta.inLanguage;
      }
      if (achMeta.alignment && achMeta.alignment.length > 0) {
        achievement.alignment = achMeta.alignment.map(formatAlignmentItem);
      }
      if (achMeta.resultDescription && achMeta.resultDescription.length > 0) {
        achievement.resultDescription = achMeta.resultDescription.map(formatResultDescriptionItem);
      }
    }
    attachEndorsementsToEntity(achievement, request.subject.achievementEndorsements);

    const subMeta = request.subject.subjectMetadata;
    const credentialSubject: Record<string, unknown> = {
      type: ["AchievementSubject"],
      name: request.subject.recipientName,
      identifier: [
        {
          type: "IdentityObject",
          identityHash: recipientIdentityHash,
          identityType: "emailAddress",
          hashed: true,
          salt: identitySalt,
        },
      ],
      achievement,
    };
    const resolvedSubjectId = subMeta?.recipientDid?.trim() || request.subject.id?.trim();
    if (resolvedSubjectId) {
      credentialSubject.id = resolvedSubjectId;
    }
    if (subMeta) {
      if (subMeta.creditsEarned !== undefined) {
        credentialSubject.creditsEarned = subMeta.creditsEarned;
      }
      if (subMeta.activityStartDate) {
        credentialSubject.activityStartDate = normalizeIsoTimestamp(subMeta.activityStartDate);
      }
      if (subMeta.activityEndDate) {
        credentialSubject.activityEndDate = normalizeIsoTimestamp(subMeta.activityEndDate);
      }
      if (subMeta.licenseNumber) {
        credentialSubject.licenseNumber = subMeta.licenseNumber;
      }
      if (subMeta.role) {
        credentialSubject.role = subMeta.role;
      }
      if (subMeta.term) {
        credentialSubject.term = subMeta.term;
      }
      if (subMeta.narrative) {
        credentialSubject.narrative = subMeta.narrative;
      }
      if (subMeta.result && subMeta.result.length > 0) {
        credentialSubject.result = subMeta.result.map(formatResultItem);
      }
    }

    const awardedAtIso = (request.subject.awardedAt ?? request.subject.issuedAt).toISOString();
    const effectiveValidFrom = request.subject.validFrom ?? request.subject.issuedAt;
    if (
      request.subject.expiresAt &&
      effectiveValidFrom.getTime() >= request.subject.expiresAt.getTime()
    ) {
      throw new Error("Credential validFrom must be strictly earlier than expiresAt.");
    }
    const validFromIso = effectiveValidFrom.toISOString();

    const document: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: request.credentialUri,
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: request.subject.achievementName,
      issuer: issuerProfile,
      awardedDate: awardedAtIso,
      validFrom: validFromIso,
      credentialSubject,
      credentialSchema: [
        {
          id: OBV3_ACHIEVEMENT_SCHEMA_URL,
          type: "1EdTechJsonSchemaValidator2019",
        },
      ],
    };

    if (request.subject.expiresAt) {
      document.validUntil = request.subject.expiresAt.toISOString();
    }

    if (request.refreshServiceUrl) {
      document.refreshService = {
        id: request.refreshServiceUrl,
        type: "1EdTechCredentialRefresh",
      };
    }

    const statusEntries =
      request.subject.statusEntries && request.subject.statusEntries.length > 0
        ? request.subject.statusEntries
        : request.subject.statusListEntry
          ? [request.subject.statusListEntry]
          : [];

    if (statusEntries.length === 1) {
      const entry = statusEntries[0]!;
      document.credentialStatus = {
        id: entry.id,
        type: "BitstringStatusListEntry",
        statusPurpose: entry.statusPurpose,
        statusListIndex: entry.statusListIndex,
        statusListCredential: entry.statusListCredential,
      };
    } else if (statusEntries.length > 1) {
      document.credentialStatus = statusEntries.map((entry) => ({
        id: entry.id,
        type: "BitstringStatusListEntry",
        statusPurpose: entry.statusPurpose,
        statusListIndex: entry.statusListIndex,
        statusListCredential: entry.statusListCredential,
      }));
    }

    if (request.subject.evidence && request.subject.evidence.length > 0) {
      document.evidence = request.subject.evidence.map((item) => ({
        type: ["Evidence"],
        ...(item.id ? { id: item.id } : {}),
        ...(item.name ? { name: item.name } : {}),
        ...(item.narrative ? { narrative: item.narrative } : {}),
      }));
    }

    attachEndorsementsToEntity(document, request.subject.credentialEndorsements);

    const requestedCryptosuite: CredentialCryptosuiteKey = request.cryptosuite ?? "eddsa-rdfc-2022";

    if (requestedCryptosuite === "ecdsa-sd-2023") {
      if (request.signingKey.algorithm && request.signingKey.algorithm !== "P-256") {
        throw new Error(
          `Cryptosuite "ecdsa-sd-2023" requires a "P-256" signing key, received "${request.signingKey.algorithm}".`,
        );
      }

      const mandatoryPointers = resolveEffectiveMandatoryPointers({
        document,
        extraMandatoryPointers: request.mandatoryPointers,
        ignoreMissingExtras: request.ignoreMissingMandatoryPointers,
      });

      const { signedDocument, proof } = await signDocumentEcdsaSd2023Base({
        document,
        verificationMethodId: request.signingKey.verificationMethodId,
        signer: request.signingKey.signer,
        mandatoryPointers,
      });

      // F028 §4.2: Pre-derive mandatory-only public artifact (0xd9 0x5d 0x01, zero hmacKey)
      const publicDerived = await deriveDocumentEcdsaSd2023({
        baseDocument: signedDocument,
        selectivePointers: [],
      });

      return {
        standardType: this.id,
        proofFormat: "DATA_INTEGRITY",
        cryptosuite: "ecdsa-sd-2023",
        mandatoryPointers,
        signedPayloadJson: signedDocument,
        signedPayloadCompact: null,
        publicSignedPayloadJson: publicDerived.derivedDocument,
        proofSummaryJson: {
          type: proof.type,
          cryptosuite: proof.cryptosuite,
          verificationMethod: proof.verificationMethod,
          created: proof.created ?? new Date().toISOString(),
          proofPurpose: proof.proofPurpose,
          issuerDid: request.issuer.did,
        },
        identitySalt,
        recipientIdentityHash,
      };
    }

    if (request.signingKey.algorithm && request.signingKey.algorithm !== "Ed25519") {
      throw new Error(
        `Cryptosuite "eddsa-rdfc-2022" requires an "Ed25519" signing key, received "${request.signingKey.algorithm}".`,
      );
    }

    const { signedDocument, proof } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId: request.signingKey.verificationMethodId,
      signer: request.signingKey.signer,
    });

    return {
      standardType: this.id,
      proofFormat: "DATA_INTEGRITY",
      cryptosuite: "eddsa-rdfc-2022",
      mandatoryPointers: null,
      signedPayloadJson: signedDocument,
      signedPayloadCompact: null,
      publicSignedPayloadJson: null,
      proofSummaryJson: {
        type: proof.type,
        cryptosuite: proof.cryptosuite,
        verificationMethod: proof.verificationMethod,
        created: proof.created,
        proofPurpose: proof.proofPurpose,
        issuerDid: request.issuer.did,
      },
      identitySalt,
      recipientIdentityHash,
    };
  }

  async deriveSelectiveDisclosure(
    baseDocument: Record<string, unknown>,
    selectivePointers: string[],
  ): Promise<DerivedSelectiveDisclosureResult> {
    const derived = await deriveDocumentEcdsaSd2023({
      baseDocument,
      selectivePointers,
    });
    return {
      derivedDocument: derived.derivedDocument,
      cryptosuite: "ecdsa-sd-2023",
      revealedPointers: derived.revealedPointers,
      mandatoryPointers: derived.mandatoryPointers,
    };
  }

  async signEndorsement(request: EndorsementSignRequest): Promise<SignedEndorsementEnvelope> {
    const issuerProfile: Record<string, unknown> = {
      id: request.issuer.did,
      type: ["Profile"],
      name: request.issuer.name,
    };
    if (request.issuer.url) {
      issuerProfile.url = request.issuer.url;
    }
    if (request.issuer.imageUrl) {
      issuerProfile.image = {
        id: request.issuer.imageUrl,
        type: "Image",
      };
    }
    if (request.issuer.email) {
      issuerProfile.email = request.issuer.email;
    }

    const credentialSubject: Record<string, unknown> = {
      id: request.endorsedTargetId,
      type: ["EndorsementSubject"],
    };
    if (request.endorsementComment && request.endorsementComment.trim().length > 0) {
      credentialSubject.endorsementComment = request.endorsementComment.trim();
    }

    const awardedAtIso = (request.awardedAt ?? request.issuedAt).toISOString();
    const validFromIso = request.issuedAt.toISOString();

    const document: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: request.endorsementUri,
      type: ["VerifiableCredential", "EndorsementCredential"],
      name: request.name,
      issuer: issuerProfile,
      awardedDate: awardedAtIso,
      validFrom: validFromIso,
      credentialSubject,
      credentialSchema: [
        {
          id: OBV3_ENDORSEMENT_SCHEMA_URL,
          type: "1EdTechJsonSchemaValidator2019",
        },
      ],
    };

    if (request.description && request.description.trim().length > 0) {
      document.description = request.description.trim();
    }

    if (request.expiresAt) {
      document.validUntil = request.expiresAt.toISOString();
    }

    if (request.refreshServiceUrl) {
      document.refreshService = {
        id: request.refreshServiceUrl,
        type: "1EdTechCredentialRefresh",
      };
    }

    if (request.statusListEntry) {
      document.credentialStatus = {
        id: request.statusListEntry.id,
        type: "BitstringStatusListEntry",
        statusPurpose: request.statusListEntry.statusPurpose,
        statusListIndex: request.statusListEntry.statusListIndex,
        statusListCredential: request.statusListEntry.statusListCredential,
      };
    }

    const { signedDocument, proof } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId: request.signingKey.verificationMethodId,
      signer: request.signingKey.signer,
    });

    return {
      standardType: this.id,
      signedPayloadJson: signedDocument,
      proofSummaryJson: {
        type: proof.type,
        cryptosuite: proof.cryptosuite,
        verificationMethod: proof.verificationMethod,
        created: proof.created,
        proofPurpose: proof.proofPurpose,
        issuerDid: request.issuer.did,
      },
    };
  }

  async verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput> {
    if (input.payload instanceof Uint8Array) {
      return {
        standardType: this.id,
        signatureValid: false,
        cryptosuite: null,
        selectiveDisclosure: null,
        issuerDid: null,
        verificationMethodId: null,
        expired: false,
        notYetValid: false,
        proofFormat: "MDOC_CBOR",
        checks: [
          {
            name: "payload_format",
            passed: false,
            detail: "Open Badges 3.0 does not support binary CBOR/mDoc payloads.",
          },
        ],
      };
    }

    if (typeof input.payload === "string") {
      const resolvePublicKey =
        input.resolvePublicKey ??
        (async (ref) =>
          ref.verificationMethodId
            ? input.resolveVerificationMethod(ref.verificationMethodId)
            : null);

      const jwtResult = await verifyVcJwt({
        compactJws: input.payload,
        resolvePublicKey,
      });

      const flags = jwtResult.normalizedPayload
        ? evaluateValidityFlags(jwtResult.normalizedPayload)
        : { expired: false, notYetValid: false };

      return {
        standardType: this.id,
        signatureValid: jwtResult.signatureValid,
        untrustedIssuer: jwtResult.keyResolutionFailed,
        cryptosuite: jwtResult.cryptosuite,
        selectiveDisclosure: null,
        issuerDid: jwtResult.issuerDid,
        verificationMethodId: jwtResult.verificationMethodId,
        expired: flags.expired,
        notYetValid: flags.notYetValid,
        proofFormat: "VC_JWT",
        ...(jwtResult.normalizedPayload ? { normalizedPayload: jwtResult.normalizedPayload } : {}),
        checks: jwtResult.checks,
      };
    }

    const payloadObj = input.payload;
    const issuerId = extractIssuerDid(payloadObj);
    const flags = evaluateValidityFlags(payloadObj);

    const rawProof = payloadObj.proof;
    const proofList = Array.isArray(rawProof) ? rawProof : rawProof ? [rawProof] : [];
    const dataIntegrityProofs = proofList
      .map((item) => asRecord(item))
      .filter(
        (item): item is Record<string, unknown> =>
          item !== null && item.type === "DataIntegrityProof",
      );

    const supportedOrder = [
      "ecdsa-sd-2023",
      "eddsa-rdfc-2022",
      "eddsa-jcs-2022",
      "ecdsa-rdfc-2019",
    ];
    const matchedProof = dataIntegrityProofs.find(
      (p) => typeof p.cryptosuite === "string" && supportedOrder.includes(p.cryptosuite),
    );
    const matchedSuite =
      matchedProof && typeof matchedProof.cryptosuite === "string"
        ? matchedProof.cryptosuite
        : null;

    if (matchedSuite === "ecdsa-sd-2023") {
      const resolveVmP256 = (verificationMethodId: string) =>
        input.resolvePublicKey
          ? input.resolvePublicKey({
              verificationMethodId,
              issuerId,
              expectedAlg: "ES256",
            })
          : input.resolveVerificationMethod(verificationMethodId);

      const result = await verifyDocumentEcdsaSd2023({
        payload: payloadObj,
        resolveVerificationMethod: resolveVmP256,
      });

      const untrustedIssuer =
        !result.signatureValid &&
        result.checks.some(
          (c) =>
            !c.passed &&
            (c.name === "verification_method" ||
              c.name === "verification_method_controller" ||
              c.name === "verification_method_status"),
        );

      return {
        standardType: this.id,
        signatureValid: result.signatureValid,
        untrustedIssuer,
        cryptosuite: result.cryptosuite,
        selectiveDisclosure: result.selectiveDisclosure,
        issuerDid: result.issuerDid,
        verificationMethodId: result.verificationMethodId,
        expired: flags.expired,
        notYetValid: flags.notYetValid,
        proofFormat: "DATA_INTEGRITY",
        normalizedPayload: payloadObj,
        checks: result.checks,
      };
    }

    if (matchedSuite === "ecdsa-rdfc-2019") {
      const resolveVmP256 = (verificationMethodId: string) =>
        input.resolvePublicKey
          ? input.resolvePublicKey({
              verificationMethodId,
              issuerId,
              expectedAlg: "ES256",
            })
          : input.resolveVerificationMethod(verificationMethodId);

      const result = await verifyDocumentEcdsaRdfc2019({
        payload: payloadObj,
        resolveVerificationMethod: resolveVmP256,
      });

      const untrustedIssuer =
        !result.signatureValid &&
        result.checks.some(
          (c) =>
            !c.passed &&
            (c.name === "verification_method" ||
              c.name === "verification_method_controller" ||
              c.name === "verification_method_status"),
        );

      return {
        standardType: this.id,
        signatureValid: result.signatureValid,
        untrustedIssuer,
        cryptosuite: result.cryptosuite,
        selectiveDisclosure: null,
        issuerDid: result.issuerDid,
        verificationMethodId: result.verificationMethodId,
        expired: flags.expired,
        notYetValid: flags.notYetValid,
        proofFormat: "DATA_INTEGRITY",
        normalizedPayload: payloadObj,
        checks: result.checks,
      };
    }

    if (!matchedSuite && dataIntegrityProofs.length > 0) {
      const foundSuite =
        typeof dataIntegrityProofs[0].cryptosuite === "string"
          ? dataIntegrityProofs[0].cryptosuite
          : "(missing)";
      return {
        standardType: this.id,
        signatureValid: false,
        untrustedIssuer: false,
        cryptosuite: foundSuite,
        selectiveDisclosure: null,
        issuerDid: issuerId,
        verificationMethodId:
          typeof dataIntegrityProofs[0].verificationMethod === "string"
            ? dataIntegrityProofs[0].verificationMethod
            : null,
        expired: flags.expired,
        notYetValid: flags.notYetValid,
        proofFormat: "DATA_INTEGRITY",
        normalizedPayload: payloadObj,
        checks: [
          {
            name: "proof_presence",
            passed: false,
            detail: `Unsupported DataIntegrityProof cryptosuite "${foundSuite}". Supported cryptosuites: eddsa-rdfc-2022, eddsa-jcs-2022, ecdsa-sd-2023, ecdsa-rdfc-2019 (P-256).`,
          },
        ],
      };
    }

    const resolveVm = (verificationMethodId: string) =>
      input.resolvePublicKey
        ? input.resolvePublicKey({
            verificationMethodId,
            issuerId,
            expectedAlg: "EdDSA",
          })
        : input.resolveVerificationMethod(verificationMethodId);

    const result = await verifyDocumentDataIntegrityEddsa({
      payload: payloadObj,
      resolveVerificationMethod: resolveVm,
    });

    const untrustedIssuer =
      !result.signatureValid &&
      result.checks.some(
        (c) =>
          !c.passed &&
          (c.name === "verification_method" ||
            c.name === "verification_method_controller" ||
            c.name === "verification_method_status"),
      );

    return {
      standardType: this.id,
      signatureValid: result.signatureValid,
      untrustedIssuer,
      cryptosuite: result.cryptosuite,
      selectiveDisclosure: null,
      issuerDid: result.issuerDid,
      verificationMethodId: result.verificationMethodId,
      expired: flags.expired,
      notYetValid: flags.notYetValid,
      proofFormat: "DATA_INTEGRITY",
      normalizedPayload: payloadObj,
      checks: result.checks,
    };
  }
}
