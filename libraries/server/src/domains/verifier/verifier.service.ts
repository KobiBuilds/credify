import { createHash, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BadRequestException, Inject, Injectable, Optional } from "@nestjs/common";
import type { VerificationResultDto, VerificationStatusKey } from "@credify/helpers";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import {
  BAKED_CREDENTIAL_EXTRACTOR_PORT,
  type BakedCredentialExtractorPort,
} from "../../providers/credentials/baked-credential-extractor.port.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type {
  CredentialVerificationCheck,
  ResolvedVerificationMethod,
  VerificationKeyReference,
} from "../../providers/credentials/credential-standard-provider.interface.js";
import {
  extractIssuerDid,
  verifyDocumentDataIntegrityEddsa,
} from "../../providers/credentials/data-integrity-eddsa.util.js";
import { isCompactJws, verifyVcJwt } from "../../providers/credentials/vc-jwt.util.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import {
  getBitstringStatusValue,
  VALID_BITSTRING_STATUS_SIZES,
} from "../credentials/bitstring.util.js";
import { StatusListService } from "../credentials/status-list.service.js";
import { DidService } from "../keys/did.service.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";
import { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";
import {
  didWebToDocumentUrl,
  VerificationKeyResolverService,
} from "./verification-key-resolver.service.js";

export { didWebToDocumentUrl };

export interface VerifyCredentialOptions {
  skipRefresh?: boolean;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
}

const VALID_STATUS_PURPOSES = new Set(["revocation", "suspension", "message"]);
const NON_NEGATIVE_INT_REGEX = /^\d+$/;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function normalizeObv3Uri(raw: string): string {
  const trimmed = raw.trim();
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

function constantTimeStringEqual(a: string, b: string): boolean {
  const digestA = createHash("sha256").update(a, "utf8").digest();
  const digestB = createHash("sha256").update(b, "utf8").digest();
  return timingSafeEqual(digestA, digestB);
}

function extractMetadata(payload: Record<string, unknown>): {
  subjectName: string | null;
  achievementName: string | null;
  issuedAt: string | null;
  awardedAt: string | null;
  expiresAt: string | null;
  issuerDid: string | null;
} {
  const subject = asRecord(payload.credentialSubject);
  const achievement = asRecord(subject?.achievement);
  return {
    subjectName: asString(subject?.name),
    achievementName: asString(achievement?.name) ?? asString(payload.name),
    issuedAt: asString(payload.validFrom) ?? asString(payload.issuanceDate),
    awardedAt: asString(payload.awardedDate),
    expiresAt: asString(payload.validUntil) ?? asString(payload.expirationDate),
    issuerDid: extractIssuerDid(payload),
  };
}

function hasTypeValue(rawType: unknown, expected: string): boolean {
  if (typeof rawType === "string") {
    return rawType === expected;
  }
  if (Array.isArray(rawType)) {
    return rawType.some((t) => String(t) === expected);
  }
  return false;
}

function findRefreshServiceUrl(payload: Record<string, unknown>): string | null {
  const raw = payload.refreshService;
  const entries = Array.isArray(raw) ? raw : raw ? [raw] : [];
  for (const item of entries) {
    const rec = asRecord(item);
    if (!rec) continue;
    const typeMatches = hasTypeValue(rec.type, "1EdTechCredentialRefresh");
    const id = asString(rec.id);
    if (typeMatches && id) {
      return id;
    }
  }
  return null;
}

function lookupBitstringStatusMessage(
  entry: Record<string, unknown>,
  statusValue: number,
): string | null {
  const rawMessages = entry.statusMessage;
  if (!Array.isArray(rawMessages)) {
    return null;
  }
  for (const item of rawMessages) {
    const rec = asRecord(item);
    if (!rec) continue;
    const rawHex = asString(rec.status);
    const message = asString(rec.message);
    if (!rawHex || !message) continue;
    if (/^0x[0-9a-f]+$/i.test(rawHex)) {
      const parsed = Number.parseInt(rawHex.slice(2), 16);
      if (parsed === statusValue) {
        return message;
      }
    }
  }
  return null;
}

function matchRecipientIdentifier(
  payload: Record<string, unknown>,
  rawCandidate: string,
  explicitType?: string,
): { matched: boolean; effectiveType: string } {
  const candidate = rawCandidate.trim();
  const effectiveType =
    explicitType?.trim() || (candidate.startsWith("did:") ? "id" : "emailAddress");
  const subject = asRecord(payload.credentialSubject);
  if (!subject) {
    return { matched: false, effectiveType };
  }

  if (effectiveType === "id") {
    const subjectId = asString(subject.id);
    return {
      matched: subjectId !== null && constantTimeStringEqual(candidate, subjectId),
      effectiveType,
    };
  }

  const rawIdentifiers = subject.identifier;
  const identifiers = Array.isArray(rawIdentifiers)
    ? rawIdentifiers
    : rawIdentifiers
      ? [rawIdentifiers]
      : [];

  for (const item of identifiers) {
    const rec = asRecord(item);
    if (!rec) continue;
    if (asString(rec.identityType) !== effectiveType) continue;
    const identityHash = asString(rec.identityHash);
    if (!identityHash) continue;

    const hashed = rec.hashed === true;
    if (hashed) {
      const dollarIdx = identityHash.indexOf("$");
      if (dollarIdx <= 0) continue;
      const alg = identityHash.slice(0, dollarIdx).toLowerCase();
      const expectedHex = identityHash.slice(dollarIdx + 1).toLowerCase();
      if (alg !== "sha256" || expectedHex.length === 0) continue;
      const salt = typeof rec.salt === "string" ? rec.salt : "";

      const candidatesToHash =
        effectiveType === "emailAddress"
          ? Array.from(new Set([candidate, normalizeEmail(candidate)]))
          : [candidate];

      for (const value of candidatesToHash) {
        const computedHex = createHash("sha256")
          .update(`${value}${salt}`, "utf8")
          .digest("hex")
          .toLowerCase();
        if (constantTimeStringEqual(computedHex, expectedHex)) {
          return { matched: true, effectiveType };
        }
      }
    } else {
      const lhs = effectiveType === "emailAddress" ? normalizeEmail(candidate) : candidate;
      const rhs = effectiveType === "emailAddress" ? normalizeEmail(identityHash) : identityHash;
      if (constantTimeStringEqual(lhs, rhs)) {
        return { matched: true, effectiveType };
      }
    }
  }

  return { matched: false, effectiveType };
}

@Injectable()
export class VerifierService {
  private fallbackKeyResolver?: VerificationKeyResolverService;

  constructor(
    private readonly credentialStandardManager: CredentialStandardManager,
    private readonly didService: DidService,
    private readonly statusListService: StatusListService,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly ssrfSafeHttpClient: SsrfSafeHttpClient,
    @Optional()
    @Inject(BAKED_CREDENTIAL_EXTRACTOR_PORT)
    private readonly bakedExtractor?: BakedCredentialExtractorPort,
    @Optional()
    private readonly metricsService?: MetricsService,
    @Optional()
    private readonly verificationKeyResolver?: VerificationKeyResolverService,
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
  ) {}

  private getKeyResolver(): VerificationKeyResolverService {
    if (this.verificationKeyResolver) {
      return this.verificationKeyResolver;
    }
    if (!this.fallbackKeyResolver) {
      this.fallbackKeyResolver = new VerificationKeyResolverService(
        this.didService,
        this.ssrfSafeHttpClient,
      );
    }
    return this.fallbackKeyResolver;
  }

  async verifyBakedFile(
    buffer: Buffer,
    contentType?: string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto> {
    if (!this.bakedExtractor) {
      throw new BadRequestException("Baked file verification is not enabled on this server.");
    }
    const extracted = await this.bakedExtractor.extractFromBuffer(buffer, contentType);
    const result = await this.verifyCredential(extracted.payload, options);
    return {
      ...result,
      checks: [
        {
          name: "baked_extraction",
          passed: true,
          detail: `Extracted Open Badges credential payload from ${extracted.format.toUpperCase()} artifact.`,
        },
        ...result.checks,
      ],
    };
  }

  async verifyCredential(
    credential: Record<string, unknown> | string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto> {
    const result = await this.runVerifyCredential(credential, options);
    this.metricsService?.recordCredentialVerification(result.status);
    return result;
  }

  async verifyJsonCredential(
    payload: Record<string, unknown> | string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto> {
    return this.verifyCredential(payload, options);
  }

  private async runVerifyCredential(
    credential: Record<string, unknown> | string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto> {
    const checks: CredentialVerificationCheck[] = [];
    const resolvePublicKey = (
      ref: VerificationKeyReference,
    ): Promise<ResolvedVerificationMethod | null> => this.getKeyResolver().resolvePublicKey(ref);

    // Step 1: Standard Detection, Normalization & Conformance (OB-30 §9.1 Step 1)
    const provider = this.credentialStandardManager.detectProvider(credential);
    if (!provider) {
      const fallbackMeta =
        typeof credential === "object" && credential !== null
          ? extractMetadata(credential)
          : {
              subjectName: null,
              achievementName: null,
              issuedAt: null,
              awardedAt: null,
              expiresAt: null,
              issuerDid: null,
            };
      checks.push({
        name: "standard_detection",
        passed: false,
        detail: "Payload does not match any supported credential standard.",
      });
      return {
        valid: false,
        status: "MALFORMED",
        standardType: null,
        issuerDid: fallbackMeta.issuerDid,
        subjectName: fallbackMeta.subjectName,
        achievementName: fallbackMeta.achievementName,
        issuedAt: fallbackMeta.issuedAt,
        awardedAt: fallbackMeta.awardedAt,
        expiresAt: fallbackMeta.expiresAt,
        revokedAt: null,
        revocationReason: null,
        statusMessage: null,
        refreshed: false,
        originalValidFrom: null,
        recipientVerified: null,
        proofFormat: typeof credential === "string" ? "VC_JWT" : "DATA_INTEGRITY",
        checks,
      };
    }

    checks.push({
      name: "standard_detection",
      passed: true,
      detail: `Detected ${provider.displayName} (${provider.id}).`,
    });

    const normalized = provider.normalizePayload
      ? provider.normalizePayload(credential)
      : {
          normalizedPayload: typeof credential === "string" ? {} : credential,
          proofFormat: (typeof credential === "string" ? "VC_JWT" : "DATA_INTEGRITY") as
            "DATA_INTEGRITY" | "VC_JWT",
          checks: [] as CredentialVerificationCheck[],
        };
    checks.push(...normalized.checks);

    if (normalized.malformedReason) {
      return {
        valid: false,
        status: "MALFORMED",
        standardType: provider.id,
        issuerDid: null,
        subjectName: null,
        achievementName: null,
        issuedAt: null,
        awardedAt: null,
        expiresAt: null,
        revokedAt: null,
        revocationReason: null,
        statusMessage: null,
        refreshed: false,
        originalValidFrom: null,
        recipientVerified: null,
        proofFormat: normalized.proofFormat,
        checks,
      };
    }

    let activePayload = normalized.normalizedPayload;
    let activeProofFormat: "DATA_INTEGRITY" | "VC_JWT" = normalized.proofFormat;
    let meta = extractMetadata(activePayload);

    if (provider.validateConformance) {
      const conformance = provider.validateConformance(activePayload);
      checks.push(...conformance.checks);
      if (!conformance.valid) {
        return {
          valid: false,
          status: "MALFORMED",
          standardType: provider.id,
          issuerDid: meta.issuerDid,
          subjectName: meta.subjectName,
          achievementName: meta.achievementName,
          issuedAt: meta.issuedAt,
          awardedAt: meta.awardedAt,
          expiresAt: meta.expiresAt,
          revokedAt: null,
          revocationReason: null,
          statusMessage: null,
          refreshed: false,
          originalValidFrom: null,
          recipientVerified: null,
          proofFormat: activeProofFormat,
          checks,
        };
      }
    }

    // Step 2: Cryptographic Proof Verification (OB-30 §9.1 Step 2)
    const resolveVmCompat = (verificationMethodId: string) =>
      resolvePublicKey({
        verificationMethodId,
        issuerId: meta.issuerDid,
      });

    const proofResult = await provider.verifyProof({
      payload: credential,
      resolveVerificationMethod: resolveVmCompat,
      resolvePublicKey,
    });
    // Avoid repeating leading jwt_structure already pushed by normalizePayload
    const proofChecks =
      activeProofFormat === "VC_JWT"
        ? proofResult.checks.filter((c, i) => !(i === 0 && c.name === "jwt_structure" && c.passed))
        : proofResult.checks;
    checks.push(...proofChecks);

    if (!proofResult.signatureValid) {
      const status: VerificationStatusKey = proofResult.untrustedIssuer
        ? "UNTRUSTED_ISSUER"
        : "INVALID_SIGNATURE";
      return {
        valid: false,
        status,
        standardType: provider.id,
        issuerDid: proofResult.issuerDid ?? meta.issuerDid,
        subjectName: meta.subjectName,
        achievementName: meta.achievementName,
        issuedAt: meta.issuedAt,
        awardedAt: meta.awardedAt,
        expiresAt: meta.expiresAt,
        revokedAt: null,
        revocationReason: null,
        statusMessage: null,
        refreshed: false,
        originalValidFrom: null,
        recipientVerified: null,
        proofFormat: proofResult.proofFormat ?? activeProofFormat,
        checks,
      };
    }

    let activeIssuerDid = proofResult.issuerDid ?? meta.issuerDid;

    // Step 3: Single Credential Refresh (1EdTechCredentialRefresh, OB-30 §9.1 Step 3 & §10)
    let refreshed = false;
    let originalValidFrom: string | null = null;
    const refreshUrl = options?.skipRefresh === true ? null : findRefreshServiceUrl(activePayload);

    if (refreshUrl) {
      const refreshOutcome = await this.attemptSingleRefresh({
        refreshUrl,
        originalRaw: credential,
        originalNormalized: activePayload,
        resolvePublicKey,
      });
      checks.push(refreshOutcome.check);
      if (refreshOutcome.refreshed && refreshOutcome.payload) {
        refreshed = true;
        originalValidFrom = meta.issuedAt;
        activePayload = refreshOutcome.payload;
        activeProofFormat = refreshOutcome.proofFormat ?? activeProofFormat;
        meta = extractMetadata(activePayload);
        activeIssuerDid = refreshOutcome.issuerDid ?? meta.issuerDid;
      }
    }

    // Step 4: W3C Bitstring Status List v1.0 Check (Revocation, Suspension & Message)
    let isRevoked = false;
    let isSuspended = false;
    let revokedAt: string | null = null;
    let revocationReason: string | null = null;
    let revocationMessage: string | null = null;
    let suspensionMessage: string | null = null;
    let infoStatusMessage: string | null = null;

    const rawStatus = activePayload.credentialStatus;
    const statusEntries = Array.isArray(rawStatus) ? rawStatus : rawStatus ? [rawStatus] : [];

    if (statusEntries.length === 0) {
      checks.push({
        name: "revocation_status",
        passed: true,
        detail: "No credentialStatus entry present.",
      });
    } else {
      for (const rawEntry of statusEntries) {
        const entry = asRecord(rawEntry);
        if (!entry) {
          checks.push({
            name: "revocation_status",
            passed: false,
            detail: "Malformed credentialStatus entry (expected object).",
          });
          return this.buildResult({
            valid: false,
            status: "MALFORMED",
            standardType: provider.id,
            issuerDid: activeIssuerDid,
            meta,
            refreshed,
            originalValidFrom,
            proofFormat: activeProofFormat,
            checks,
          });
        }

        if (!hasTypeValue(entry.type, "BitstringStatusListEntry")) {
          const unsupportedType = Array.isArray(entry.type)
            ? entry.type.map((t) => String(t)).join(", ")
            : String(entry.type ?? "(missing)");
          checks.push({
            name: "status_list_unsupported",
            passed: false,
            detail: `Unsupported credentialStatus type "${unsupportedType}"; failing closed.`,
          });
          return this.buildResult({
            valid: false,
            status: "UNTRUSTED_ISSUER",
            standardType: provider.id,
            issuerDid: activeIssuerDid,
            meta,
            refreshed,
            originalValidFrom,
            proofFormat: activeProofFormat,
            checks,
          });
        }

        const statusListUrl = asString(entry.statusListCredential);
        const rawIndex = asString(entry.statusListIndex);
        const statusPurpose = asString(entry.statusPurpose);
        const rawStatusSize = entry.statusSize;
        const statusSize = rawStatusSize === undefined ? 1 : Number(rawStatusSize);

        let parsedStatusUrl: URL | null = null;
        if (statusListUrl) {
          try {
            parsedStatusUrl = new URL(statusListUrl);
          } catch {
            parsedStatusUrl = null;
          }
        }

        const statusIndex =
          rawIndex !== null && NON_NEGATIVE_INT_REGEX.test(rawIndex)
            ? Number.parseInt(rawIndex, 10)
            : Number.NaN;

        if (
          !statusListUrl ||
          !parsedStatusUrl ||
          !Number.isSafeInteger(statusIndex) ||
          statusIndex < 0 ||
          !statusPurpose ||
          !VALID_STATUS_PURPOSES.has(statusPurpose) ||
          !Number.isInteger(statusSize) ||
          !VALID_BITSTRING_STATUS_SIZES.has(statusSize)
        ) {
          checks.push({
            name: "revocation_status",
            passed: false,
            detail: "Malformed BitstringStatusListEntry in credentialStatus.",
          });
          return this.buildResult({
            valid: false,
            status: "MALFORMED",
            standardType: provider.id,
            issuerDid: activeIssuerDid,
            meta,
            refreshed,
            originalValidFrom,
            proofFormat: activeProofFormat,
            checks,
          });
        }

        try {
          const resolvedList = await this.resolveAndVerifyStatusList({
            statusListUrl,
            expectedPurpose: statusPurpose,
            resolvePublicKey,
          });
          if (!resolvedList.ok) {
            checks.push({
              name: resolvedList.checkName,
              passed: false,
              detail: resolvedList.reason,
            });
            return this.buildResult({
              valid: false,
              status: "UNTRUSTED_ISSUER",
              standardType: provider.id,
              issuerDid: activeIssuerDid,
              meta,
              refreshed,
              originalValidFrom,
              proofFormat: activeProofFormat,
              checks,
            });
          }

          const bitVal = getBitstringStatusValue(resolvedList.encodedList, statusIndex, statusSize);
          const decodedMsg = statusSize > 1 ? lookupBitstringStatusMessage(entry, bitVal) : null;

          if (bitVal !== 0) {
            if (statusPurpose === "revocation") {
              isRevoked = true;
              revocationMessage = decodedMsg;
              if (resolvedList.localStatusListId) {
                const localCred = await this.issuedCredentialRepository.findPublicByStatusListEntry(
                  resolvedList.localStatusListId,
                  statusIndex,
                );
                if (localCred) {
                  revokedAt = localCred.revokedAt ? localCred.revokedAt.toISOString() : null;
                  revocationReason = localCred.revocationReason;
                }
              }
              checks.push({
                name: "revocation_status",
                passed: false,
                detail: revocationReason
                  ? `Credential is REVOKED at Bitstring index ${statusIndex}: ${revocationReason}`
                  : decodedMsg
                    ? `Credential is REVOKED at Bitstring index ${statusIndex}: ${decodedMsg}`
                    : `Credential is REVOKED at Bitstring index ${statusIndex}.`,
              });
            } else if (statusPurpose === "suspension") {
              isSuspended = true;
              suspensionMessage = decodedMsg;
              checks.push({
                name: "suspension_status",
                passed: false,
                detail: decodedMsg
                  ? `Credential is SUSPENDED at Bitstring index ${statusIndex}: ${decodedMsg}`
                  : `Credential is SUSPENDED at Bitstring index ${statusIndex}.`,
              });
            } else {
              const resolvedInfoMsg = decodedMsg ?? `0x${bitVal.toString(16)}`;
              infoStatusMessage = infoStatusMessage ?? resolvedInfoMsg;
              checks.push({
                name: "status_message",
                passed: true,
                detail: `Bitstring status message at index ${statusIndex}: ${resolvedInfoMsg}`,
              });
            }
          } else {
            const checkName =
              statusPurpose === "revocation"
                ? "revocation_status"
                : statusPurpose === "suspension"
                  ? "suspension_status"
                  : "status_message";
            checks.push({
              name: checkName,
              passed: true,
              detail: `Bitstring ${statusPurpose} index ${statusIndex} is inactive (value=0).`,
            });
          }
        } catch (err) {
          checks.push({
            name: "revocation_status",
            passed: false,
            detail:
              err instanceof Error
                ? err.message
                : "Unable to resolve or verify BitstringStatusListCredential.",
          });
          return this.buildResult({
            valid: false,
            status: "UNTRUSTED_ISSUER",
            standardType: provider.id,
            issuerDid: activeIssuerDid,
            meta,
            refreshed,
            originalValidFrom,
            proofFormat: activeProofFormat,
            checks,
          });
        }
      }
    }

    if (isRevoked) {
      return this.buildResult({
        valid: false,
        status: "REVOKED",
        standardType: provider.id,
        issuerDid: activeIssuerDid,
        meta,
        revokedAt,
        revocationReason,
        statusMessage: revocationMessage,
        refreshed,
        originalValidFrom,
        proofFormat: activeProofFormat,
        checks,
      });
    }

    if (isSuspended) {
      return this.buildResult({
        valid: false,
        status: "SUSPENDED",
        standardType: provider.id,
        issuerDid: activeIssuerDid,
        meta,
        statusMessage: suspensionMessage,
        refreshed,
        originalValidFrom,
        proofFormat: activeProofFormat,
        checks,
      });
    }

    // Step 5: Validity Window Check (NOT_YET_VALID & EXPIRED, VC 2.0 + VC 1.1)
    const nowMs = Date.now();
    const startMs = meta.issuedAt ? Date.parse(meta.issuedAt) : Number.NaN;
    if (Number.isFinite(startMs) && nowMs < startMs) {
      checks.push({
        name: "validity_window",
        passed: false,
        detail: `Credential is not yet valid until ${meta.issuedAt}.`,
      });
      return this.buildResult({
        valid: false,
        status: "NOT_YET_VALID",
        standardType: provider.id,
        issuerDid: activeIssuerDid,
        meta,
        statusMessage: infoStatusMessage,
        refreshed,
        originalValidFrom,
        proofFormat: activeProofFormat,
        checks,
      });
    }

    const endMs = meta.expiresAt ? Date.parse(meta.expiresAt) : Number.NaN;
    if (Number.isFinite(endMs) && nowMs >= endMs) {
      checks.push({
        name: "validity_window",
        passed: false,
        detail: `Credential expired at ${meta.expiresAt ?? "unknown time"}.`,
      });
      return this.buildResult({
        valid: false,
        status: "EXPIRED",
        standardType: provider.id,
        issuerDid: activeIssuerDid,
        meta,
        statusMessage: infoStatusMessage,
        refreshed,
        originalValidFrom,
        proofFormat: activeProofFormat,
        checks,
      });
    }

    checks.push({
      name: "validity_window",
      passed: true,
      detail: meta.expiresAt
        ? `Credential is valid until ${meta.expiresAt}.`
        : "Credential has no expiration.",
    });

    // Step 6: Optional Recipient Verification (OB-30 §9.3)
    let recipientVerified: boolean | null = null;
    if (options?.recipientIdentifier && options.recipientIdentifier.trim().length > 0) {
      const match = matchRecipientIdentifier(
        activePayload,
        options.recipientIdentifier,
        options.recipientIdentifierType,
      );
      if (!match.matched) {
        checks.push({
          name: "recipient_match",
          passed: false,
          detail: `Provided recipient identifier (${match.effectiveType}) does not match credential subject.`,
        });
        return this.buildResult({
          valid: false,
          status: "RECIPIENT_MISMATCH",
          standardType: provider.id,
          issuerDid: activeIssuerDid,
          meta,
          statusMessage: infoStatusMessage,
          refreshed,
          originalValidFrom,
          recipientVerified: false,
          proofFormat: activeProofFormat,
          checks,
        });
      }
      recipientVerified = true;
      checks.push({
        name: "recipient_match",
        passed: true,
        detail: `Provided recipient identifier (${match.effectiveType}) matched credential subject.`,
      });
    }

    return this.buildResult({
      valid: true,
      status: "VALID",
      standardType: provider.id,
      issuerDid: activeIssuerDid,
      meta,
      statusMessage: infoStatusMessage,
      refreshed,
      originalValidFrom,
      recipientVerified,
      proofFormat: activeProofFormat,
      checks,
    });
  }

  private buildResult(input: {
    valid: boolean;
    status: VerificationStatusKey;
    standardType: string | null;
    issuerDid: string | null;
    meta: ReturnType<typeof extractMetadata>;
    revokedAt?: string | null;
    revocationReason?: string | null;
    statusMessage?: string | null;
    refreshed: boolean;
    originalValidFrom: string | null;
    recipientVerified?: boolean | null;
    proofFormat: "DATA_INTEGRITY" | "VC_JWT" | null;
    checks: CredentialVerificationCheck[];
  }): VerificationResultDto {
    return {
      valid: input.valid,
      status: input.status,
      standardType: input.standardType,
      issuerDid: input.issuerDid,
      subjectName: input.meta.subjectName,
      achievementName: input.meta.achievementName,
      issuedAt: input.meta.issuedAt,
      awardedAt: input.meta.awardedAt,
      expiresAt: input.meta.expiresAt,
      revokedAt: input.revokedAt ?? null,
      revocationReason: input.revocationReason ?? null,
      statusMessage: input.statusMessage ?? null,
      refreshed: input.refreshed,
      originalValidFrom: input.originalValidFrom,
      recipientVerified: input.recipientVerified ?? null,
      proofFormat: input.proofFormat,
      checks: input.checks,
    };
  }

  private async attemptSingleRefresh(input: {
    refreshUrl: string;
    originalRaw: Record<string, unknown> | string;
    originalNormalized: Record<string, unknown>;
    resolvePublicKey: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>;
  }): Promise<{
    refreshed: boolean;
    payload?: Record<string, unknown>;
    proofFormat?: "DATA_INTEGRITY" | "VC_JWT";
    issuerDid?: string | null;
    check: CredentialVerificationCheck;
  }> {
    let parsedUrl: URL;
    try {
      parsedUrl = new URL(input.refreshUrl);
    } catch {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: "Refresh service URL is malformed; continuing with verified original credential.",
        },
      };
    }

    let candidateRaw: Record<string, unknown> | string | null = null;

    try {
      const localMatch = parsedUrl.pathname.match(/^\/api\/public\/credentials\/([^/]+)$/);
      const configuredOrigin = this.didService.getConfiguredBaseOrigin();
      let handledLocally = false;

      if (localMatch) {
        const credentialId = decodeURIComponent(localMatch[1]);
        const isExactPlatformOrigin =
          parsedUrl.origin.toLowerCase() === configuredOrigin.toLowerCase();
        let matchedCustomOrgId: string | null = null;

        if (!isExactPlatformOrigin && this.domainResolver && parsedUrl.protocol === "https:") {
          const customOrg = await this.domainResolver.resolveOrganizationByHost(parsedUrl.host);
          if (customOrg) {
            matchedCustomOrgId = customOrg.organizationId;
          }
        }

        if (isExactPlatformOrigin || matchedCustomOrgId !== null) {
          handledLocally = true;
          const row = await this.issuedCredentialRepository.findPublicById(credentialId);
          if (!row || (matchedCustomOrgId !== null && row.organizationId !== matchedCustomOrgId)) {
            return {
              refreshed: false,
              check: {
                name: "credential_refresh",
                passed: true,
                detail:
                  "Local credential refresh source unavailable; continuing with verified original credential.",
              },
            };
          }
          candidateRaw = row.signedPayloadJson as Record<string, unknown>;
        }
      }

      if (!handledLocally) {
        const res = await this.ssrfSafeHttpClient.requestText(input.refreshUrl, {
          allowHttp: false,
          allowPrivateIp: false,
          timeoutMs: 5_000,
          headers: {
            Accept: "application/json, application/vc+ld+json, application/ld+json, text/plain",
          },
        });
        if (res.status < 200 || res.status >= 300) {
          return {
            refreshed: false,
            check: {
              name: "credential_refresh",
              passed: true,
              detail: `Refresh service returned HTTP ${res.status}; continuing with verified original credential.`,
            },
          };
        }

        const trimmed = res.body.trim();
        if (isCompactJws(trimmed)) {
          candidateRaw = trimmed;
        } else {
          const parsedJson = asRecord(JSON.parse(trimmed));
          if (!parsedJson) {
            throw new Error("Refresh response JSON must be an object.");
          }
          candidateRaw = parsedJson;
        }
      }
    } catch (err) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: `Refresh service fetch failed (${err instanceof Error ? err.message : "error"}); continuing with verified original credential.`,
        },
      };
    }

    if (candidateRaw === null) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: "No refreshed payload returned; continuing with verified original credential.",
        },
      };
    }

    // Fast-path deep-equality short-circuit: skip redundant re-verification if unchanged
    if (isDeepStrictEqual(candidateRaw, input.originalRaw)) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: "Credential is already at the latest issuer revision.",
        },
      };
    }

    // Re-run Step 1 + Step 2 on refreshed candidate
    const refreshedProvider = this.credentialStandardManager.detectProvider(candidateRaw);
    if (!refreshedProvider) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail:
            "Refreshed payload did not match a supported standard; continuing with verified original credential.",
        },
      };
    }

    const refreshedNorm = refreshedProvider.normalizePayload
      ? refreshedProvider.normalizePayload(candidateRaw)
      : {
          normalizedPayload: typeof candidateRaw === "string" ? {} : candidateRaw,
          proofFormat: (typeof candidateRaw === "string" ? "VC_JWT" : "DATA_INTEGRITY") as
            "DATA_INTEGRITY" | "VC_JWT",
          checks: [] as CredentialVerificationCheck[],
        };

    if (refreshedNorm.malformedReason) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: "Refreshed payload was malformed; continuing with verified original credential.",
        },
      };
    }

    if (refreshedProvider.validateConformance) {
      const conf = refreshedProvider.validateConformance(refreshedNorm.normalizedPayload);
      if (!conf.valid) {
        return {
          refreshed: false,
          check: {
            name: "credential_refresh",
            passed: true,
            detail:
              "Refreshed payload failed OB 3.0 schema conformance; continuing with verified original credential.",
          },
        };
      }
    }

    // Assert OB-30 §10 (id, issuer.id) equality
    const origId = asString(input.originalNormalized.id);
    const nextId = asString(refreshedNorm.normalizedPayload.id);
    const origIssuer = extractIssuerDid(input.originalNormalized);
    const nextIssuer = extractIssuerDid(refreshedNorm.normalizedPayload);

    if (
      !origId ||
      !nextId ||
      normalizeObv3Uri(origId) !== normalizeObv3Uri(nextId) ||
      !origIssuer ||
      !nextIssuer ||
      normalizeObv3Uri(origIssuer) !== normalizeObv3Uri(nextIssuer)
    ) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail:
            "Refreshed credential (id, issuer.id) did not match original credential; ignored refresh and kept verified original.",
        },
      };
    }

    // Assert anti-downgrade on validFrom / issuanceDate
    const origStartRaw =
      asString(input.originalNormalized.validFrom) ??
      asString(input.originalNormalized.issuanceDate);
    const nextStartRaw =
      asString(refreshedNorm.normalizedPayload.validFrom) ??
      asString(refreshedNorm.normalizedPayload.issuanceDate);
    if (origStartRaw && nextStartRaw) {
      const origMs = Date.parse(origStartRaw);
      const nextMs = Date.parse(nextStartRaw);
      if (Number.isFinite(origMs) && Number.isFinite(nextMs) && nextMs < origMs) {
        return {
          refreshed: false,
          check: {
            name: "credential_refresh",
            passed: true,
            detail:
              "Refreshed credential had an older validFrom timestamp (downgrade rejected); kept verified original.",
          },
        };
      }
    }

    // Verify cryptographic proof of refreshed credential
    const refreshedProof = await refreshedProvider.verifyProof({
      payload: candidateRaw,
      resolveVerificationMethod: (vmId) =>
        input.resolvePublicKey({ verificationMethodId: vmId, issuerId: nextIssuer }),
      resolvePublicKey: input.resolvePublicKey,
    });

    if (!refreshedProof.signatureValid) {
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail:
            "Refreshed credential failed cryptographic proof verification; kept verified original.",
        },
      };
    }

    return {
      refreshed: true,
      payload: refreshedNorm.normalizedPayload,
      proofFormat: refreshedProof.proofFormat ?? refreshedNorm.proofFormat,
      issuerDid: refreshedProof.issuerDid ?? nextIssuer,
      check: {
        name: "credential_refresh",
        passed: true,
        detail: `Refreshed credential via 1EdTechCredentialRefresh (${nextStartRaw ?? "updated revision"}).`,
      },
    };
  }

  private async resolveAndVerifyStatusList(input: {
    statusListUrl: string;
    expectedPurpose: string;
    resolvePublicKey: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>;
  }): Promise<
    | { ok: true; encodedList: string; localStatusListId: string | null }
    | { ok: false; checkName: string; reason: string }
  > {
    const { rawList, localStatusListId } = await this.resolveStatusListDocument(
      input.statusListUrl,
    );

    let listDocument: Record<string, unknown>;
    if (typeof rawList === "string") {
      const jwtRes = await verifyVcJwt({
        compactJws: rawList,
        resolvePublicKey: input.resolvePublicKey,
      });
      if (!jwtRes.signatureValid || !jwtRes.normalizedPayload) {
        return {
          ok: false,
          checkName: "status_list_signature",
          reason:
            "BitstringStatusListCredential VC-JWT cryptographic signature failed verification.",
        };
      }
      listDocument = jwtRes.normalizedPayload;
    } else {
      const listIssuer = extractIssuerDid(rawList);
      const listProof = await verifyDocumentDataIntegrityEddsa({
        payload: rawList,
        resolveVerificationMethod: (vmId) =>
          input.resolvePublicKey({
            verificationMethodId: vmId,
            issuerId: listIssuer,
            expectedAlg: "EdDSA",
          }),
      });
      if (!listProof.signatureValid) {
        return {
          ok: false,
          checkName: "status_list_signature",
          reason: "BitstringStatusListCredential cryptographic signature failed verification.",
        };
      }
      listDocument = rawList;
    }

    // Check listDocument.id === entry.statusListCredential
    const listId = asString(listDocument.id);
    if (!listId || listId !== input.statusListUrl) {
      return {
        ok: false,
        checkName: "status_list_integrity",
        reason: `BitstringStatusListCredential id "${listId ?? "(missing)"}" does not match referenced statusListCredential "${input.statusListUrl}".`,
      };
    }

    // Check listDocument.type includes BitstringStatusListCredential
    if (!hasTypeValue(listDocument.type, "BitstringStatusListCredential")) {
      return {
        ok: false,
        checkName: "status_list_integrity",
        reason: 'Status list credential is missing required type "BitstringStatusListCredential".',
      };
    }

    // Check listDocument validity window
    const now = Date.now();
    const listStartRaw = asString(listDocument.validFrom) ?? asString(listDocument.issuanceDate);
    if (listStartRaw) {
      const startMs = Date.parse(listStartRaw);
      if (Number.isFinite(startMs) && now < startMs) {
        return {
          ok: false,
          checkName: "status_list_validity",
          reason: `BitstringStatusListCredential is not yet valid until ${listStartRaw}.`,
        };
      }
    }
    const listEndRaw = asString(listDocument.validUntil) ?? asString(listDocument.expirationDate);
    if (listEndRaw) {
      const endMs = Date.parse(listEndRaw);
      if (Number.isFinite(endMs) && now >= endMs) {
        return {
          ok: false,
          checkName: "status_list_validity",
          reason: `BitstringStatusListCredential expired at ${listEndRaw}.`,
        };
      }
    }

    const listSubject = asRecord(listDocument.credentialSubject);
    const listPurpose = asString(listSubject?.statusPurpose);
    if (!listPurpose || listPurpose !== input.expectedPurpose) {
      return {
        ok: false,
        checkName: "status_list_purpose",
        reason: `BitstringStatusListCredential statusPurpose "${listPurpose ?? "(missing)"}" does not match entry statusPurpose "${input.expectedPurpose}".`,
      };
    }

    const encodedList = asString(listSubject?.encodedList);
    if (!encodedList) {
      return {
        ok: false,
        checkName: "status_list_integrity",
        reason: "BitstringStatusListCredential is missing credentialSubject.encodedList.",
      };
    }

    return { ok: true, encodedList, localStatusListId };
  }

  private async resolveStatusListDocument(
    statusListUrl: string,
  ): Promise<{ rawList: Record<string, unknown> | string; localStatusListId: string | null }> {
    const parsed = new URL(statusListUrl);
    const configuredOrigin = this.didService.getConfiguredBaseOrigin();
    const match = parsed.pathname.match(/^\/orgs\/([^/]+)\/status-lists\/([^/]+)$/);

    if (match) {
      const slug = decodeURIComponent(match[1]);
      const listId = decodeURIComponent(match[2]);
      const isExactPlatformOrigin = parsed.origin.toLowerCase() === configuredOrigin.toLowerCase();

      let isVerifiedCustomDomainForSlug = false;
      if (!isExactPlatformOrigin && this.domainResolver && parsed.protocol === "https:") {
        const customOrg = await this.domainResolver.resolveOrganizationByHost(parsed.host);
        if (customOrg && customOrg.organizationSlug === slug) {
          isVerifiedCustomDomainForSlug = true;
        }
      }

      if (isExactPlatformOrigin || isVerifiedCustomDomainForSlug) {
        const localDoc = await this.statusListService.getSignedStatusListCredential(slug, listId);
        return { rawList: localDoc, localStatusListId: listId };
      }
    }

    const res = await this.ssrfSafeHttpClient.requestText(statusListUrl, {
      allowHttp: false,
      allowPrivateIp: false,
      timeoutMs: 5_000,
    });
    if (res.status < 200 || res.status >= 300) {
      throw new Error(`Status list upstream returned HTTP ${res.status}.`);
    }

    const trimmed = res.body.trim();
    if (isCompactJws(trimmed)) {
      return { rawList: trimmed, localStatusListId: null };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(trimmed);
    } catch {
      throw new Error("Status list response is neither valid JSON nor a Compact JWS.");
    }
    const obj = asRecord(parsedJson);
    if (!obj) {
      throw new Error("Status list JSON response must be an object.");
    }

    return { rawList: obj, localStatusListId: null };
  }
}
