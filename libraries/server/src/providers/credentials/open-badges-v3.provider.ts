import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { normalizeEmail } from "../../domains/auth/auth.crypto.js";
import type {
  CredentialSignRequest,
  CredentialStandardProvider,
  CredentialVerificationCheck,
  CredentialVerificationInput,
  CredentialVerificationOutput,
  NormalizedCredentialPayload,
  SignedCredentialEnvelope,
} from "./credential-standard-provider.interface.js";
import {
  extractIssuerDid,
  signDocumentEddsaRdfc2022,
  verifyDocumentDataIntegrityEddsa,
} from "./data-integrity-eddsa.util.js";
import {
  OBV3_ACHIEVEMENT_SCHEMA_URL,
  validateAchievementForVerifier,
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

function isObv3Object(payload: Record<string, unknown>): boolean {
  const types = Array.isArray(payload.type)
    ? payload.type.map((t) => String(t))
    : typeof payload.type === "string"
      ? [payload.type]
      : [];
  const contexts = Array.isArray(payload["@context"])
    ? payload["@context"].map((c) => String(c))
    : typeof payload["@context"] === "string"
      ? [payload["@context"]]
      : [];

  return (
    types.includes("OpenBadgeCredential") ||
    types.includes("AchievementCredential") ||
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

@Injectable()
export class OpenBadgesV3Provider implements CredentialStandardProvider {
  readonly id = "OBV3" as const;
  readonly displayName = "1EdTech Open Badges 3.0";

  supportsPayload(payload: Record<string, unknown> | string): boolean {
    if (typeof payload === "string") {
      if (!isCompactJws(payload)) {
        return false;
      }
      const candidate = decodeUnverifiedJwsCredentialCandidate(payload);
      return candidate !== null && isObv3Object(candidate);
    }
    return isObv3Object(payload);
  }

  normalizePayload(payload: Record<string, unknown> | string): NormalizedCredentialPayload {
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

    // 1. Offline 1EdTechJsonSchemaValidator2019 conformance (OB-30 §9.1 Step 1)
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

    if (validator2019Entries.length > 0) {
      for (const entry of validator2019Entries) {
        const schemaUri = String(entry.id).trim();
        const res = validateAchievementForVerifier(payload, schemaUri);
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
            detail: `Unbundled custom schema URI "${schemaUri}" was not fetched remotely; passed offline AnyAchievementCredential schema validation.`,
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
      const res = validateAchievementForVerifier(payload);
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
          detail: "Passed offline OB 3.0 AnyAchievementCredential schema conformance.",
        });
      }
    }

    // 2. Mandatory credentialSubject.id or credentialSubject.identifier presence (OB-30 §9.1 Step 1)
    const subject = asRecord(payload.credentialSubject);
    const hasSubjectId =
      subject !== null && typeof subject.id === "string" && subject.id.trim().length > 0;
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

    const achievement: Record<string, unknown> = {
      id: `urn:uuid:${randomUUID()}`,
      type: ["Achievement"],
      name: request.subject.achievementName,
      description: request.subject.achievementDescription,
      criteria: {
        narrative:
          request.subject.achievementCriteriaNarrative?.trim() ||
          request.subject.achievementDescription,
      },
    };
    if (request.subject.achievementImageUrl) {
      achievement.image = {
        id: request.subject.achievementImageUrl,
        type: "Image",
      };
    }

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
    if (request.subject.id) {
      credentialSubject.id = request.subject.id;
    }

    const awardedAtIso = (request.subject.awardedAt ?? request.subject.issuedAt).toISOString();
    const validFromIso = request.subject.issuedAt.toISOString();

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

    if (request.subject.statusListEntry) {
      document.credentialStatus = {
        id: request.subject.statusListEntry.id,
        type: "BitstringStatusListEntry",
        statusPurpose: request.subject.statusListEntry.statusPurpose,
        statusListIndex: request.subject.statusListEntry.statusListIndex,
        statusListCredential: request.subject.statusListEntry.statusListCredential,
      };
    }

    if (request.subject.evidence && request.subject.evidence.length > 0) {
      document.evidence = request.subject.evidence.map((item) => ({
        type: ["Evidence"],
        ...(item.id ? { id: item.id } : {}),
        ...(item.name ? { name: item.name } : {}),
        ...(item.narrative ? { narrative: item.narrative } : {}),
      }));
    }

    const { signedDocument, proof } = await signDocumentEddsaRdfc2022({
      document,
      verificationMethodId: request.signingKey.verificationMethodId,
      privateKeyPkcs8Pem: request.signingKey.privateKeyPkcs8Pem,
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
      identitySalt,
      recipientIdentityHash,
    };
  }

  async verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput> {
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

    const flags = evaluateValidityFlags(payloadObj);

    return {
      standardType: this.id,
      signatureValid: result.signatureValid,
      untrustedIssuer,
      cryptosuite: result.cryptosuite,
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
