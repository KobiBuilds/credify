import { createHash, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { BadRequestException, Inject, Injectable, Optional } from "@nestjs/common";
import type {
  CredentialProofFormat,
  EndorsementTargetType,
  EndorsementVerificationSummary,
  SelectiveDisclosureVerificationSummary,
  VerificationResultDto,
  VerificationStatusKey,
} from "@credify/helpers";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { IssuedEndorsementRepository } from "../../database/repositories/issued-endorsement.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import {
  BAKED_CREDENTIAL_EXTRACTOR_PORT,
  type BakedCredentialExtractorPort,
} from "../../providers/credentials/baked-credential-extractor.port.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type {
  CredentialStandardProvider,
  CredentialVerificationCheck,
  CredentialVerificationOutput,
  ResolvedVerificationMethod,
  VerificationKeyReference,
} from "../../providers/credentials/credential-standard-provider.interface.js";
import {
  extractIssuerDid,
  verifyDocumentDataIntegrityEddsa,
} from "../../providers/credentials/data-integrity-eddsa.util.js";
import {
  isEcdsaSd2023BaseProof,
  isEcdsaSd2023DerivedProof,
  verifyDocumentEcdsaRdfc2019,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import {
  isCompactJws,
  parseVcJwtUnverified,
  verifyVcJwt,
} from "../../providers/credentials/vc-jwt.util.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import {
  decodeBitstringToBuffer,
  getBitstringStatusValueFromBuffer,
  VALID_BITSTRING_STATUS_SIZES,
} from "../credentials/bitstring.util.js";
import { resolvePublicSignedPayloadOrThrow } from "../credentials/public-credential-redaction.util.js";
import { StatusListService } from "../credentials/status-list.service.js";
import { DidService } from "../keys/did.service.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";
import { SsrfSafeHttpClient } from "./ssrf-safe-http.client.js";
import {
  didWebToDocumentUrl,
  VerificationKeyResolverService,
} from "./verification-key-resolver.service.js";
import { canonicalizeForCacheKey, VerificationLruCache } from "./verification-lru-cache.util.js";

export { didWebToDocumentUrl };

export interface VerifyCredentialOptions {
  skipRefresh?: boolean;
  skipCache?: boolean;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
  includeEmbeddedEndorsements?: boolean;
  fetchTimeoutMs?: number;
}

export interface VerificationCacheStats {
  proofHits: number;
  proofMisses: number;
  statusListHits: number;
  statusListMisses: number;
  proofSize: number;
  statusListSize: number;
}

const VALID_STATUS_PURPOSES = new Set(["revocation", "suspension", "message"]);
const NON_NEGATIVE_INT_REGEX = /^\d+$/;
const MAX_EMBEDDED_ENDORSEMENTS = 10;
const EMBEDDED_ENDORSEMENT_CONCURRENCY = 4;
const EMBEDDED_ENDORSEMENT_FETCH_TIMEOUT_MS = 2_500;
const EMBEDDED_ENDORSEMENT_TOTAL_BUDGET_MS = 6_000;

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

function hasTypeValue(rawType: unknown, expected: string): boolean {
  if (typeof rawType === "string") {
    return rawType === expected;
  }
  if (Array.isArray(rawType)) {
    return rawType.some((t) => String(t) === expected);
  }
  return false;
}

function detectCredentialType(
  payload: Record<string, unknown>,
): "AchievementCredential" | "EndorsementCredential" | null {
  if (hasTypeValue(payload.type, "EndorsementCredential")) {
    return "EndorsementCredential";
  }
  if (
    hasTypeValue(payload.type, "OpenBadgeCredential") ||
    hasTypeValue(payload.type, "AchievementCredential")
  ) {
    return "AchievementCredential";
  }
  return null;
}

function extractIssuerName(payload: Record<string, unknown>): string | null {
  const issuer = asRecord(payload.issuer);
  return issuer ? asString(issuer.name) : null;
}

function extractMetadata(payload: Record<string, unknown>): {
  credentialType: "AchievementCredential" | "EndorsementCredential" | null;
  endorsedTargetId: string | null;
  endorsementComment: string | null;
  subjectName: string | null;
  achievementName: string | null;
  issuedAt: string | null;
  awardedAt: string | null;
  expiresAt: string | null;
  issuerDid: string | null;
} {
  const credentialType = detectCredentialType(payload);
  const subject = asRecord(payload.credentialSubject);

  if (credentialType === "EndorsementCredential") {
    const targetId = asString(subject?.id);
    return {
      credentialType,
      endorsedTargetId: targetId,
      endorsementComment: asString(subject?.endorsementComment),
      subjectName: targetId,
      achievementName: asString(payload.name),
      issuedAt: asString(payload.validFrom) ?? asString(payload.issuanceDate),
      awardedAt: asString(payload.awardedDate),
      expiresAt: asString(payload.validUntil) ?? asString(payload.expirationDate),
      issuerDid: extractIssuerDid(payload),
    };
  }

  const achievement = asRecord(subject?.achievement);
  return {
    credentialType,
    endorsedTargetId: null,
    endorsementComment: null,
    subjectName: asString(subject?.name),
    achievementName: asString(achievement?.name) ?? asString(payload.name),
    issuedAt: asString(payload.validFrom) ?? asString(payload.issuanceDate),
    awardedAt: asString(payload.awardedDate),
    expiresAt: asString(payload.validUntil) ?? asString(payload.expirationDate),
    issuerDid: extractIssuerDid(payload),
  };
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

interface CollectedEmbeddedEndorsement {
  targetType: EndorsementTargetType;
  targetId: string | null;
  rawPayload: unknown;
  expectedFormat: "DATA_INTEGRITY" | "VC_JWT";
}

function collectEmbeddedEndorsements(
  payload: Record<string, unknown>,
): CollectedEmbeddedEndorsement[] {
  const out: CollectedEmbeddedEndorsement[] = [];

  const pushFromEntity = (
    entity: Record<string, unknown> | null,
    targetType: EndorsementTargetType,
  ) => {
    if (!entity) return;
    const targetId = asString(entity.id);

    const rawJsonLd = entity.endorsement;
    if (rawJsonLd !== undefined && rawJsonLd !== null) {
      const list = Array.isArray(rawJsonLd) ? rawJsonLd : [rawJsonLd];
      for (const item of list) {
        out.push({ targetType, targetId, rawPayload: item, expectedFormat: "DATA_INTEGRITY" });
      }
    }

    const rawJwt = entity.endorsementJwt;
    if (rawJwt !== undefined && rawJwt !== null) {
      const list = Array.isArray(rawJwt) ? rawJwt : [rawJwt];
      for (const item of list) {
        out.push({ targetType, targetId, rawPayload: item, expectedFormat: "VC_JWT" });
      }
    }
  };

  const subject = asRecord(payload.credentialSubject);
  const achievement = asRecord(subject?.achievement);
  const issuer = asRecord(payload.issuer);
  const creator = asRecord(achievement?.creator);

  // Deterministic OB 3.0 slot order: credential -> achievement -> issuer -> creator
  pushFromEntity(payload, "credential");
  pushFromEntity(achievement, "achievement");
  pushFromEntity(issuer, "issuer");
  pushFromEntity(creator, "creator");

  return out;
}

function extractRawEndorsementPreview(rawPayload: unknown): {
  endorsementId: string | null;
  endorserDid: string | null;
  endorserName: string | null;
  endorsementComment: string | null;
  issuedAt: string | null;
  expiresAt: string | null;
} {
  let obj = asRecord(rawPayload);
  if (!obj && typeof rawPayload === "string") {
    const parsed = parseVcJwtUnverified(rawPayload);
    if (parsed.ok) {
      obj = parsed.parsed.normalizedPayload;
    }
  }
  if (!obj) {
    return {
      endorsementId: null,
      endorserDid: null,
      endorserName: null,
      endorsementComment: null,
      issuedAt: null,
      expiresAt: null,
    };
  }
  const subject = asRecord(obj.credentialSubject);
  return {
    endorsementId: asString(obj.id),
    endorserDid: extractIssuerDid(obj),
    endorserName: extractIssuerName(obj),
    endorsementComment: asString(subject?.endorsementComment),
    issuedAt: asString(obj.validFrom) ?? asString(obj.issuanceDate),
    expiresAt: asString(obj.validUntil) ?? asString(obj.expirationDate),
  };
}

async function raceWithDeadline<T>(
  promise: Promise<T>,
  remainingMs: number,
): Promise<{ timedOut: false; value: T } | { timedOut: true }> {
  if (remainingMs <= 0) {
    return { timedOut: true };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise.then((value) => ({ timedOut: false as const, value })),
      new Promise<{ timedOut: true }>((resolve) => {
        timer = setTimeout(() => resolve({ timedOut: true }), remainingMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

const DEFAULT_PROOF_CACHE_MAX = 512;
const DEFAULT_STATUS_LIST_CACHE_MAX = 256;
const DEFAULT_VERIFIER_CACHE_TTL_MS = 300_000;

function parseBoundedIntEnv(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  const trimmed = raw?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return fallback;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    return fallback;
  }
  return parsed;
}

interface RecordedKeyResolution {
  ref: VerificationKeyReference;
  vm: ResolvedVerificationMethod | null;
}

interface CachedProofVerification {
  standardType: CredentialStandardProvider["id"];
  issuerDid: string | null;
  cryptosuite: string | null;
  verificationMethodId: string | null;
  proofFormat: CredentialProofFormat;
  checks: CredentialVerificationCheck[];
  selectiveDisclosure: SelectiveDisclosureVerificationSummary | null;
  recordedKeyRefs: VerificationKeyReference[];
  keyMaterialFingerprint: string;
}

interface CachedVerifiedStatusList {
  decodedBitstring: Uint8Array;
  listStartMs: number | null;
  listEndMs: number | null;
  listStartRaw: string | null;
  listEndRaw: string | null;
  localStatusListId: string | null;
  recordedKeyRefs: VerificationKeyReference[];
  keyMaterialFingerprint: string;
}

function cloneKeyRefForCache(ref: VerificationKeyReference): VerificationKeyReference {
  return {
    issuerId: ref.issuerId ?? null,
    ...(ref.verificationMethodId !== undefined
      ? { verificationMethodId: ref.verificationMethodId }
      : {}),
    ...(ref.inlineJwk !== undefined ? { inlineJwk: structuredClone(ref.inlineJwk) } : {}),
    ...(ref.expectedAlg !== undefined ? { expectedAlg: ref.expectedAlg } : {}),
  };
}

function buildKeyRefLookupKey(ref: VerificationKeyReference): string {
  return canonicalizeForCacheKey({
    verificationMethodId: ref.verificationMethodId ?? null,
    issuerId: ref.issuerId ?? null,
    inlineJwk: ref.inlineJwk ?? null,
    expectedAlg: ref.expectedAlg ?? null,
  });
}

function computeKeyMaterialFingerprint(
  resolved: ReadonlyArray<{ vm: ResolvedVerificationMethod }>,
): string {
  const summary = resolved.map(({ vm }) => ({
    id: vm.id,
    controller: vm.controller,
    publicKeyMultibase: vm.publicKeyMultibase ?? null,
    publicKeyJwk: vm.publicKeyJwk ?? null,
    revoked: vm.revoked === true,
  }));
  return createHash("sha256").update(canonicalizeForCacheKey(summary), "utf8").digest("hex");
}

function cloneChecks(
  checks: ReadonlyArray<CredentialVerificationCheck>,
): CredentialVerificationCheck[] {
  return checks.map((check) => ({ ...check }));
}

function cloneSelectiveDisclosure(
  sd: SelectiveDisclosureVerificationSummary | null | undefined,
): SelectiveDisclosureVerificationSummary | null {
  return sd ? structuredClone(sd) : null;
}

function createMemoizedKeyResolver(
  baseResolve: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>,
): (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null> {
  const memo = new Map<string, ResolvedVerificationMethod | null>();
  return async (ref: VerificationKeyReference): Promise<ResolvedVerificationMethod | null> => {
    const key = buildKeyRefLookupKey(ref);
    if (memo.has(key)) {
      return memo.get(key) ?? null;
    }
    const resolved = await baseResolve(ref);
    memo.set(key, resolved);
    return resolved;
  };
}

async function revalidateRecordedKeys(
  recordedKeyRefs: ReadonlyArray<VerificationKeyReference>,
  expectedFingerprint: string,
  memoizedResolve: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>,
  fetchTimeoutMs: number,
): Promise<boolean> {
  if (recordedKeyRefs.length === 0) {
    return false;
  }
  const liveResolved: Array<{ vm: ResolvedVerificationMethod }> = [];
  for (const ref of recordedKeyRefs) {
    const vm = await memoizedResolve({
      ...ref,
      timeoutMs: fetchTimeoutMs,
    });
    if (!vm || vm.revoked === true) {
      return false;
    }
    liveResolved.push({ vm });
  }
  return computeKeyMaterialFingerprint(liveResolved) === expectedFingerprint;
}

@Injectable()
export class VerifierService {
  private fallbackKeyResolver?: VerificationKeyResolverService;
  private readonly proofCache: VerificationLruCache<CachedProofVerification>;
  private readonly statusListCache: VerificationLruCache<CachedVerifiedStatusList>;
  private proofCacheHits = 0;
  private proofCacheMisses = 0;
  private statusListCacheHits = 0;
  private statusListCacheMisses = 0;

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
    @Optional()
    private readonly issuedEndorsementRepository?: IssuedEndorsementRepository,
  ) {
    const proofMax = parseBoundedIntEnv(
      process.env.VERIFIER_PROOF_CACHE_MAX,
      DEFAULT_PROOF_CACHE_MAX,
      1,
      10_000,
    );
    const statusListMax = parseBoundedIntEnv(
      process.env.VERIFIER_STATUS_LIST_CACHE_MAX,
      DEFAULT_STATUS_LIST_CACHE_MAX,
      1,
      4_096,
    );
    const ttlMs = parseBoundedIntEnv(
      process.env.VERIFIER_CACHE_TTL_MS,
      DEFAULT_VERIFIER_CACHE_TTL_MS,
      1_000,
      3_600_000,
    );
    this.proofCache = new VerificationLruCache<CachedProofVerification>(proofMax, ttlMs);
    this.statusListCache = new VerificationLruCache<CachedVerifiedStatusList>(statusListMax, ttlMs);
  }

  getVerificationCacheStats(): VerificationCacheStats {
    return {
      proofHits: this.proofCacheHits,
      proofMisses: this.proofCacheMisses,
      statusListHits: this.statusListCacheHits,
      statusListMisses: this.statusListCacheMisses,
      proofSize: this.proofCache.size,
      statusListSize: this.statusListCache.size,
    };
  }

  clearVerificationCachesForTesting(overrides?: {
    proofMax?: number;
    statusListMax?: number;
    ttlMs?: number;
  }): void {
    const ttlMs = overrides?.ttlMs ?? DEFAULT_VERIFIER_CACHE_TTL_MS;
    if (overrides?.proofMax !== undefined || overrides?.ttlMs !== undefined) {
      this.proofCache.reconfigure(overrides.proofMax ?? DEFAULT_PROOF_CACHE_MAX, ttlMs);
    } else {
      this.proofCache.clear();
    }
    if (overrides?.statusListMax !== undefined || overrides?.ttlMs !== undefined) {
      this.statusListCache.reconfigure(
        overrides.statusListMax ?? DEFAULT_STATUS_LIST_CACHE_MAX,
        ttlMs,
      );
    } else {
      this.statusListCache.clear();
    }
    this.proofCacheHits = 0;
    this.proofCacheMisses = 0;
    this.statusListCacheHits = 0;
    this.statusListCacheMisses = 0;
  }

  private isCacheEnabled(skipCache?: boolean): boolean {
    if (skipCache === true) {
      return false;
    }
    return process.env.VERIFIER_CACHE_ENABLED?.trim() !== "false";
  }

  private async verifyProofWithCache(input: {
    provider: CredentialStandardProvider;
    payload: Record<string, unknown> | string;
    fallbackProofFormat: CredentialProofFormat;
    issuerDid: string | null;
    resolvePublicKey: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>;
    fetchTimeoutMs: number;
    skipCache?: boolean;
  }): Promise<CredentialVerificationOutput> {
    if (!this.isCacheEnabled(input.skipCache)) {
      return input.provider.verifyProof({
        payload: input.payload,
        resolveVerificationMethod: (verificationMethodId) =>
          input.resolvePublicKey({
            verificationMethodId,
            issuerId: input.issuerDid,
            timeoutMs: input.fetchTimeoutMs,
          }),
        resolvePublicKey: input.resolvePublicKey,
      });
    }

    const canonicalInput =
      typeof input.payload === "string"
        ? input.payload.trim()
        : canonicalizeForCacheKey(input.payload);
    const cacheKey = createHash("sha256")
      .update(`proof\0${input.provider.id}\0${canonicalInput}`, "utf8")
      .digest("hex");

    const memoizedResolve = createMemoizedKeyResolver(input.resolvePublicKey);
    const cached = this.proofCache.get(cacheKey);
    if (cached) {
      const stillValid = await revalidateRecordedKeys(
        cached.recordedKeyRefs,
        cached.keyMaterialFingerprint,
        memoizedResolve,
        input.fetchTimeoutMs,
      );
      if (stillValid) {
        this.proofCacheHits += 1;
        return {
          standardType: cached.standardType,
          signatureValid: true,
          cryptosuite: cached.cryptosuite,
          selectiveDisclosure: cloneSelectiveDisclosure(cached.selectiveDisclosure),
          issuerDid: cached.issuerDid,
          verificationMethodId: cached.verificationMethodId,
          expired: false,
          notYetValid: false,
          proofFormat: cached.proofFormat,
          checks: cloneChecks(cached.checks),
        };
      }
      this.proofCache.delete(cacheKey);
    }

    this.proofCacheMisses += 1;
    const recorded: RecordedKeyResolution[] = [];
    const recordingResolvePublicKey = async (
      ref: VerificationKeyReference,
    ): Promise<ResolvedVerificationMethod | null> => {
      const vm = await memoizedResolve(ref);
      recorded.push({ ref: cloneKeyRefForCache(ref), vm });
      return vm;
    };

    const proofResult = await input.provider.verifyProof({
      payload: input.payload,
      resolveVerificationMethod: (verificationMethodId) =>
        recordingResolvePublicKey({
          verificationMethodId,
          issuerId: input.issuerDid,
          timeoutMs: input.fetchTimeoutMs,
        }),
      resolvePublicKey: recordingResolvePublicKey,
    });

    if (
      proofResult.signatureValid &&
      recorded.length > 0 &&
      recorded.every(
        (entry): entry is { ref: VerificationKeyReference; vm: ResolvedVerificationMethod } =>
          entry.vm !== null && entry.vm.revoked !== true,
      )
    ) {
      const validRecorded = recorded as Array<{
        ref: VerificationKeyReference;
        vm: ResolvedVerificationMethod;
      }>;
      this.proofCache.set(cacheKey, {
        standardType: input.provider.id,
        issuerDid: proofResult.issuerDid ?? null,
        cryptosuite: proofResult.cryptosuite ?? null,
        verificationMethodId: proofResult.verificationMethodId ?? null,
        proofFormat: proofResult.proofFormat ?? input.fallbackProofFormat,
        checks: cloneChecks(proofResult.checks),
        selectiveDisclosure: cloneSelectiveDisclosure(proofResult.selectiveDisclosure),
        recordedKeyRefs: validRecorded.map((entry) => entry.ref),
        keyMaterialFingerprint: computeKeyMaterialFingerprint(validRecorded),
      });
    }

    return proofResult;
  }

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
    const fetchTimeoutMs = options?.fetchTimeoutMs ?? 5_000;
    const resolvePublicKey = (
      ref: VerificationKeyReference,
    ): Promise<ResolvedVerificationMethod | null> =>
      this.getKeyResolver().resolvePublicKey({
        ...ref,
        timeoutMs: ref.timeoutMs ?? fetchTimeoutMs,
      });

    // Step 1: Standard Detection, Normalization & Conformance (OB-30 §9.1 / §9.2 Step 1)
    const provider = this.credentialStandardManager.detectProvider(credential);
    if (!provider) {
      const fallbackMeta =
        typeof credential === "object" && credential !== null
          ? extractMetadata(credential)
          : {
              credentialType: null,
              endorsedTargetId: null,
              endorsementComment: null,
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
      return this.buildResult({
        valid: false,
        status: "MALFORMED",
        standardType: null,
        issuerDid: fallbackMeta.issuerDid,
        meta: fallbackMeta,
        refreshed: false,
        originalValidFrom: null,
        proofFormat: typeof credential === "string" ? "VC_JWT" : "DATA_INTEGRITY",
        checks,
      });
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
      return this.buildResult({
        valid: false,
        status: "MALFORMED",
        standardType: provider.id,
        issuerDid: null,
        meta: {
          credentialType: null,
          endorsedTargetId: null,
          endorsementComment: null,
          subjectName: null,
          achievementName: null,
          issuedAt: null,
          awardedAt: null,
          expiresAt: null,
          issuerDid: null,
        },
        refreshed: false,
        originalValidFrom: null,
        proofFormat: normalized.proofFormat,
        checks,
      });
    }

    let activePayload = normalized.normalizedPayload;
    let activeProofFormat: CredentialProofFormat = normalized.proofFormat;
    let meta = extractMetadata(activePayload);

    if (provider.validateConformance) {
      const conformance = provider.validateConformance(activePayload);
      checks.push(...conformance.checks);
      if (!conformance.valid) {
        return this.buildResult({
          valid: false,
          status: "MALFORMED",
          standardType: provider.id,
          issuerDid: meta.issuerDid,
          meta,
          refreshed: false,
          originalValidFrom: null,
          proofFormat: activeProofFormat,
          checks,
        });
      }
    }

    // Step 2: Cryptographic Proof Verification (OB-30 §9.1 / §9.2 Step 2)
    const proofResult = await this.verifyProofWithCache({
      provider,
      payload: credential,
      fallbackProofFormat: activeProofFormat,
      issuerDid: meta.issuerDid,
      resolvePublicKey,
      fetchTimeoutMs,
      skipCache: options?.skipCache,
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
      return this.buildResult({
        valid: false,
        status,
        standardType: provider.id,
        issuerDid: proofResult.issuerDid ?? meta.issuerDid,
        meta,
        refreshed: false,
        originalValidFrom: null,
        proofFormat: proofResult.proofFormat ?? activeProofFormat,
        cryptosuite: proofResult.cryptosuite,
        selectiveDisclosure: proofResult.selectiveDisclosure ?? null,
        checks,
      });
    }

    let activeIssuerDid = proofResult.issuerDid ?? meta.issuerDid;
    let activeCryptosuite = proofResult.cryptosuite;
    let activeSelectiveDisclosure: SelectiveDisclosureVerificationSummary | null =
      proofResult.selectiveDisclosure ?? null;

    // Step 3: Single Credential Refresh (1EdTechCredentialRefresh, OB-30 §9.1 Step 3 & §10)
    // F028 §4.2: Skip automatic refresh on ecdsa-sd-2023 derived proofs (0xd9 0x5d 0x01)
    // so refresh never strips holder-selected optional claims; still run Step 4 revocation check!
    let refreshed = false;
    let originalValidFrom: string | null = null;
    const isDerivedSelectiveDisclosure = isEcdsaSd2023DerivedProof(activePayload);
    const refreshUrl = options?.skipRefresh === true ? null : findRefreshServiceUrl(activePayload);

    if (refreshUrl && isDerivedSelectiveDisclosure) {
      checks.push({
        name: "credential_refresh",
        passed: true,
        detail:
          "Skipped automatic 1EdTechCredentialRefresh for ecdsa-sd-2023 derived proof to preserve holder selective disclosure.",
      });
    } else if (refreshUrl) {
      const refreshOutcome = await this.attemptSingleRefresh({
        refreshUrl,
        originalRaw: credential,
        originalNormalized: activePayload,
        resolvePublicKey,
        fetchTimeoutMs,
        skipCache: options?.skipCache,
      });
      checks.push(refreshOutcome.check);
      if (refreshOutcome.refreshed && refreshOutcome.payload) {
        refreshed = true;
        originalValidFrom = meta.issuedAt;
        activePayload = refreshOutcome.payload;
        activeProofFormat = refreshOutcome.proofFormat ?? activeProofFormat;
        activeCryptosuite = refreshOutcome.cryptosuite ?? activeCryptosuite;
        activeSelectiveDisclosure =
          refreshOutcome.selectiveDisclosure !== undefined
            ? refreshOutcome.selectiveDisclosure
            : activeSelectiveDisclosure;
        meta = extractMetadata(activePayload);
        activeIssuerDid = refreshOutcome.issuerDid ?? meta.issuerDid;
      }
    }

    // Step 4: W3C Bitstring Status List v1.0 Check (Revocation, Suspension & Message)
    let isRevoked = false;
    let isSuspended = false;
    let revokedAt: string | null = null;
    let revocationReason: string | null = null;
    let suspendedAt: string | null = null;
    let suspensionReason: string | null = null;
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
            cryptosuite: activeCryptosuite,
            selectiveDisclosure: activeSelectiveDisclosure,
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
            cryptosuite: activeCryptosuite,
            selectiveDisclosure: activeSelectiveDisclosure,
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
            cryptosuite: activeCryptosuite,
            selectiveDisclosure: activeSelectiveDisclosure,
            checks,
          });
        }

        try {
          const resolvedList = await this.resolveAndVerifyStatusList({
            statusListUrl,
            expectedPurpose: statusPurpose,
            resolvePublicKey,
            fetchTimeoutMs,
            skipCache: options?.skipCache,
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
              cryptosuite: activeCryptosuite,
              selectiveDisclosure: activeSelectiveDisclosure,
              checks,
            });
          }

          const bitVal = getBitstringStatusValueFromBuffer(
            resolvedList.decodedBitstring,
            statusIndex,
            statusSize,
          );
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
                } else if (this.issuedEndorsementRepository) {
                  const localEndorsement =
                    await this.issuedEndorsementRepository.findPublicByStatusListEntry(
                      resolvedList.localStatusListId,
                      statusIndex,
                    );
                  if (localEndorsement) {
                    revokedAt = localEndorsement.revokedAt
                      ? localEndorsement.revokedAt.toISOString()
                      : null;
                    revocationReason = localEndorsement.revocationReason;
                  }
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
              if (
                resolvedList.localStatusListId &&
                typeof this.issuedCredentialRepository.findPublicBySuspensionStatusListEntry ===
                  "function"
              ) {
                const localSuspended =
                  await this.issuedCredentialRepository.findPublicBySuspensionStatusListEntry(
                    resolvedList.localStatusListId,
                    statusIndex,
                  );
                if (localSuspended) {
                  suspendedAt = localSuspended.suspendedAt
                    ? localSuspended.suspendedAt.toISOString()
                    : null;
                  suspensionReason = localSuspended.suspensionReason ?? null;
                }
              }
              checks.push({
                name: "suspension_status",
                passed: false,
                detail: suspensionReason
                  ? `Credential is SUSPENDED at Bitstring index ${statusIndex}: ${suspensionReason}`
                  : decodedMsg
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
            cryptosuite: activeCryptosuite,
            selectiveDisclosure: activeSelectiveDisclosure,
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
        cryptosuite: activeCryptosuite,
        selectiveDisclosure: activeSelectiveDisclosure,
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
        suspendedAt,
        suspensionReason,
        statusMessage: suspensionMessage,
        refreshed,
        originalValidFrom,
        proofFormat: activeProofFormat,
        cryptosuite: activeCryptosuite,
        selectiveDisclosure: activeSelectiveDisclosure,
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
        cryptosuite: activeCryptosuite,
        selectiveDisclosure: activeSelectiveDisclosure,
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
        cryptosuite: activeCryptosuite,
        selectiveDisclosure: activeSelectiveDisclosure,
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
      const candidate = options.recipientIdentifier.trim();
      if (meta.credentialType === "EndorsementCredential") {
        // F027 §4.3: On standalone EndorsementCredential, skip §9.3 email hashing; compare against
        // credentialSubject.id strictly when type is "id", otherwise return recipientVerified: null.
        const explicitType = options.recipientIdentifierType?.trim();
        const isIdCheck =
          explicitType === "id" ||
          (!explicitType && (candidate.startsWith("did:") || candidate.startsWith("https://")));
        if (isIdCheck) {
          const subjectId = meta.endorsedTargetId;
          const matched =
            subjectId !== null &&
            constantTimeStringEqual(normalizeObv3Uri(candidate), normalizeObv3Uri(subjectId));
          if (!matched) {
            checks.push({
              name: "recipient_match",
              passed: false,
              detail: "Provided target identifier (id) does not match endorsement subject.",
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
              cryptosuite: activeCryptosuite,
              selectiveDisclosure: activeSelectiveDisclosure,
              checks,
            });
          }
          recipientVerified = true;
          checks.push({
            name: "recipient_match",
            passed: true,
            detail: "Provided target identifier (id) matched endorsement subject.",
          });
        }
      } else {
        const match = matchRecipientIdentifier(
          activePayload,
          candidate,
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
            cryptosuite: activeCryptosuite,
            selectiveDisclosure: activeSelectiveDisclosure,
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
    }

    // Step 7: Bounded Embedded Endorsement Verification (OB-30 §9.2, F027 §4.3)
    // Runs strictly after Steps 1–6 pass on an AchievementCredential, with recursion depth = 1.
    let endorsements: EndorsementVerificationSummary[] | undefined;
    if (
      meta.credentialType === "AchievementCredential" &&
      options?.includeEmbeddedEndorsements !== false
    ) {
      const collected = collectEmbeddedEndorsements(activePayload);
      if (collected.length > 0) {
        if (collected.length > MAX_EMBEDDED_ENDORSEMENTS) {
          checks.push({
            name: "embedded_endorsements_truncated",
            passed: true,
            detail: `Credential contained ${collected.length} embedded endorsements; verified the first ${MAX_EMBEDDED_ENDORSEMENTS} entries.`,
          });
        }
        const bounded = collected.slice(0, MAX_EMBEDDED_ENDORSEMENTS);
        endorsements = await this.verifyEmbeddedEndorsements(bounded, options?.skipCache);
        const validCount = endorsements.filter((e) => e.valid).length;
        checks.push({
          name: "embedded_endorsements",
          passed: true,
          detail: `Verified ${validCount} of ${endorsements.length} embedded endorsements.`,
        });
      } else {
        endorsements = [];
      }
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
      cryptosuite: activeCryptosuite,
      selectiveDisclosure: activeSelectiveDisclosure,
      endorsements,
      checks,
    });
  }

  private async verifyEmbeddedEndorsements(
    entries: CollectedEmbeddedEndorsement[],
    skipCache?: boolean,
  ): Promise<EndorsementVerificationSummary[]> {
    const deadlineMs = Date.now() + EMBEDDED_ENDORSEMENT_TOTAL_BUDGET_MS;
    const results = new Array<EndorsementVerificationSummary>(entries.length);
    let nextIndex = 0;

    const verifySingle = async (
      entry: CollectedEmbeddedEndorsement,
    ): Promise<EndorsementVerificationSummary> => {
      const preview = extractRawEndorsementPreview(entry.rawPayload);

      if (!entry.targetId) {
        return {
          targetType: entry.targetType,
          targetId: "",
          endorsementId: preview.endorsementId,
          endorserDid: preview.endorserDid,
          endorserName: preview.endorserName,
          endorsementComment: preview.endorsementComment,
          proofFormat: entry.expectedFormat,
          valid: false,
          status: "MALFORMED",
          issuedAt: preview.issuedAt,
          expiresAt: preview.expiresAt,
          checks: [
            {
              name: "endorsement_target_match",
              passed: false,
              detail: `Enclosing ${entry.targetType} entity is missing an id URI required for OB 3.0 §9.2 endorsement binding.`,
            },
          ],
        };
      }

      const payloadCandidate =
        entry.expectedFormat === "VC_JWT"
          ? typeof entry.rawPayload === "string"
            ? entry.rawPayload
            : null
          : asRecord(entry.rawPayload);

      if (!payloadCandidate) {
        return {
          targetType: entry.targetType,
          targetId: entry.targetId,
          endorsementId: preview.endorsementId,
          endorserDid: preview.endorserDid,
          endorserName: preview.endorserName,
          endorsementComment: preview.endorsementComment,
          proofFormat: entry.expectedFormat,
          valid: false,
          status: "MALFORMED",
          issuedAt: preview.issuedAt,
          expiresAt: preview.expiresAt,
          checks: [
            {
              name: "endorsement_format",
              passed: false,
              detail: `Embedded ${entry.expectedFormat} endorsement entry had an invalid payload type.`,
            },
          ],
        };
      }

      const remainingMs = deadlineMs - Date.now();
      if (remainingMs <= 0) {
        return {
          targetType: entry.targetType,
          targetId: entry.targetId,
          endorsementId: preview.endorsementId,
          endorserDid: preview.endorserDid,
          endorserName: preview.endorserName,
          endorsementComment: preview.endorsementComment,
          proofFormat: entry.expectedFormat,
          valid: false,
          status: "UNTRUSTED_ISSUER",
          issuedAt: preview.issuedAt,
          expiresAt: preview.expiresAt,
          checks: [
            {
              name: "endorsement_timeout",
              passed: false,
              detail: `Embedded endorsement verification exceeded the ${EMBEDDED_ENDORSEMENT_TOTAL_BUDGET_MS}ms total wall-clock budget.`,
            },
          ],
        };
      }

      const raced = await raceWithDeadline(
        this.runVerifyCredential(payloadCandidate, {
          skipRefresh: true,
          skipCache,
          includeEmbeddedEndorsements: false,
          fetchTimeoutMs: Math.min(EMBEDDED_ENDORSEMENT_FETCH_TIMEOUT_MS, remainingMs),
        }),
        remainingMs,
      );

      if (raced.timedOut) {
        return {
          targetType: entry.targetType,
          targetId: entry.targetId,
          endorsementId: preview.endorsementId,
          endorserDid: preview.endorserDid,
          endorserName: preview.endorserName,
          endorsementComment: preview.endorsementComment,
          proofFormat: entry.expectedFormat,
          valid: false,
          status: "UNTRUSTED_ISSUER",
          issuedAt: preview.issuedAt,
          expiresAt: preview.expiresAt,
          checks: [
            {
              name: "endorsement_timeout",
              passed: false,
              detail: `Embedded endorsement verification exceeded the ${EMBEDDED_ENDORSEMENT_TOTAL_BUDGET_MS}ms total wall-clock budget.`,
            },
          ],
        };
      }

      const sub = raced.value;
      const subChecks = [...sub.checks];
      let valid = sub.valid;
      let status: VerificationStatusKey = sub.status;

      if (sub.credentialType !== "EndorsementCredential") {
        valid = false;
        status = "MALFORMED";
        subChecks.push({
          name: "endorsement_type",
          passed: false,
          detail: "Embedded endorsement payload does not declare type EndorsementCredential.",
        });
      }

      const endorsedTargetId = sub.endorsedTargetId ?? null;
      const targetMatches =
        endorsedTargetId !== null &&
        normalizeObv3Uri(endorsedTargetId) === normalizeObv3Uri(entry.targetId);

      if (!targetMatches) {
        valid = false;
        status = "MALFORMED";
        subChecks.push({
          name: "endorsement_target_match",
          passed: false,
          detail: `Endorsement subject "${endorsedTargetId ?? "(missing)"}" does not match enclosing ${entry.targetType} id "${entry.targetId}".`,
        });
      } else {
        subChecks.push({
          name: "endorsement_target_match",
          passed: true,
          detail: `Endorsement subject matches enclosing ${entry.targetType} id.`,
        });
      }

      return {
        targetType: entry.targetType,
        targetId: entry.targetId,
        endorsementId: preview.endorsementId,
        endorserDid: sub.issuerDid ?? preview.endorserDid,
        endorserName: preview.endorserName,
        endorsementComment: sub.endorsementComment ?? preview.endorsementComment,
        proofFormat:
          sub.proofFormat === "VC_JWT"
            ? "VC_JWT"
            : sub.proofFormat === "DATA_INTEGRITY"
              ? "DATA_INTEGRITY"
              : entry.expectedFormat,
        valid,
        status,
        issuedAt: sub.issuedAt,
        expiresAt: sub.expiresAt,
        checks: subChecks,
      };
    };

    const workerCount = Math.min(EMBEDDED_ENDORSEMENT_CONCURRENCY, entries.length);
    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        const idx = nextIndex;
        nextIndex += 1;
        if (idx >= entries.length) {
          return;
        }
        results[idx] = await verifySingle(entries[idx]);
      }
    });

    await Promise.all(workers);
    return results;
  }

  private buildResult(input: {
    valid: boolean;
    status: VerificationStatusKey;
    standardType: string | null;
    issuerDid: string | null;
    meta: ReturnType<typeof extractMetadata>;
    revokedAt?: string | null;
    revocationReason?: string | null;
    suspendedAt?: string | null;
    suspensionReason?: string | null;
    statusMessage?: string | null;
    refreshed: boolean;
    originalValidFrom: string | null;
    recipientVerified?: boolean | null;
    proofFormat: CredentialProofFormat | null;
    cryptosuite?: string | null;
    selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
    endorsements?: EndorsementVerificationSummary[];
    checks: CredentialVerificationCheck[];
  }): VerificationResultDto {
    return {
      valid: input.valid,
      status: input.status,
      standardType: input.standardType,
      credentialType: input.meta.credentialType,
      endorsedTargetId: input.meta.endorsedTargetId,
      endorsementComment: input.meta.endorsementComment,
      issuerDid: input.issuerDid,
      subjectName: input.meta.subjectName,
      achievementName: input.meta.achievementName,
      issuedAt: input.meta.issuedAt,
      awardedAt: input.meta.awardedAt,
      expiresAt: input.meta.expiresAt,
      revokedAt: input.revokedAt ?? null,
      revocationReason: input.revocationReason ?? null,
      suspendedAt: input.suspendedAt ?? null,
      suspensionReason: input.suspensionReason ?? null,
      statusMessage: input.statusMessage ?? null,
      refreshed: input.refreshed,
      originalValidFrom: input.originalValidFrom,
      recipientVerified: input.recipientVerified ?? null,
      proofFormat: input.proofFormat,
      cryptosuite: input.cryptosuite ?? null,
      selectiveDisclosure: input.selectiveDisclosure ?? null,
      ...(input.endorsements !== undefined ? { endorsements: input.endorsements } : {}),
      checks: input.checks,
    };
  }

  private async attemptSingleRefresh(input: {
    refreshUrl: string;
    originalRaw: Record<string, unknown> | string;
    originalNormalized: Record<string, unknown>;
    resolvePublicKey: (ref: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>;
    fetchTimeoutMs: number;
    skipCache?: boolean;
  }): Promise<{
    refreshed: boolean;
    payload?: Record<string, unknown>;
    proofFormat?: CredentialProofFormat;
    cryptosuite?: string | null;
    selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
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
      const localCredMatch = parsedUrl.pathname.match(/^\/api\/public\/credentials\/([^/]+)$/);
      const localEndorsementMatch = parsedUrl.pathname.match(
        /^\/api\/public\/endorsements\/([^/]+)$/,
      );
      const configuredOrigin = this.didService.getConfiguredBaseOrigin();
      let handledLocally = false;

      if (localCredMatch || (localEndorsementMatch && this.issuedEndorsementRepository)) {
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
          if (localCredMatch) {
            const credentialId = decodeURIComponent(localCredMatch[1]);
            const row = await this.issuedCredentialRepository.findPublicById(credentialId);
            if (
              !row ||
              (matchedCustomOrgId !== null && row.organizationId !== matchedCustomOrgId)
            ) {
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
            candidateRaw =
              resolvePublicSignedPayloadOrThrow(row) ?? row.signedPayloadCompact ?? null;
          } else if (localEndorsementMatch && this.issuedEndorsementRepository) {
            const endorsementId = decodeURIComponent(localEndorsementMatch[1]);
            const row = await this.issuedEndorsementRepository.findPublicById(endorsementId);
            if (
              !row ||
              (matchedCustomOrgId !== null && row.organizationId !== matchedCustomOrgId)
            ) {
              return {
                refreshed: false,
                check: {
                  name: "credential_refresh",
                  passed: true,
                  detail:
                    "Local endorsement refresh source unavailable; continuing with verified original endorsement.",
                },
              };
            }
            candidateRaw = row.signedPayloadJson as Record<string, unknown>;
          }
        }
      }

      if (!handledLocally) {
        const res = await this.ssrfSafeHttpClient.requestText(input.refreshUrl, {
          allowHttp: false,
          allowPrivateIp: false,
          timeoutMs: input.fetchTimeoutMs,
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
    const origIsEcdsaSdBase = isEcdsaSd2023BaseProof(input.originalNormalized);
    const nextIsEcdsaSdDerived = isEcdsaSd2023DerivedProof(refreshedNorm.normalizedPayload);
    const origStartRaw =
      asString(input.originalNormalized.validFrom) ??
      asString(input.originalNormalized.issuanceDate);
    const nextStartRaw =
      asString(refreshedNorm.normalizedPayload.validFrom) ??
      asString(refreshedNorm.normalizedPayload.issuanceDate);
    let origMs = Number.NaN;
    let nextMs = Number.NaN;
    if (origStartRaw && nextStartRaw) {
      origMs = Date.parse(origStartRaw);
      nextMs = Date.parse(nextStartRaw);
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

    // F028 §4.2 & F039 §4.4: NEVER overwrite an ecdsa-sd-2023 base proof (0xd9 0x5d 0x00) with a
    // redacted public derived proof (0xd9 0x5d 0x01), even when a newer revision exists; otherwise
    // optional claims (such as credentialSubject.name / identifier) are stripped prior to OB-30 §9.3
    // recipient matching (preventing false RECIPIENT_MISMATCH).
    if (origIsEcdsaSdBase && nextIsEcdsaSdDerived) {
      const hasNewerRevision =
        Number.isFinite(origMs) && Number.isFinite(nextMs) && nextMs > origMs;
      return {
        refreshed: false,
        check: {
          name: "credential_refresh",
          passed: true,
          detail: hasNewerRevision
            ? `Newer issuer revision detected (${nextStartRaw ?? "updated"}), but preserved holder ecdsa-sd-2023 base proof claims instead of downgrading to a redacted derived proof.`
            : "Credential is already at the latest issuer revision (preserved ecdsa-sd-2023 base proof over same-revision derived proof).",
        },
      };
    }

    // Verify cryptographic proof of refreshed credential
    const refreshedProof = await this.verifyProofWithCache({
      provider: refreshedProvider,
      payload: candidateRaw,
      fallbackProofFormat: refreshedNorm.proofFormat,
      issuerDid: nextIssuer,
      resolvePublicKey: input.resolvePublicKey,
      fetchTimeoutMs: input.fetchTimeoutMs,
      skipCache: input.skipCache,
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
      cryptosuite: refreshedProof.cryptosuite,
      selectiveDisclosure: refreshedProof.selectiveDisclosure ?? null,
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
    fetchTimeoutMs: number;
    skipCache?: boolean;
  }): Promise<
    | { ok: true; decodedBitstring: Uint8Array; localStatusListId: string | null }
    | { ok: false; checkName: string; reason: string }
  > {
    const { rawList, localStatusListId } = await this.resolveStatusListDocument(
      input.statusListUrl,
      input.fetchTimeoutMs,
    );

    const cacheEnabled = this.isCacheEnabled(input.skipCache);
    const memoizedResolve = createMemoizedKeyResolver(input.resolvePublicKey);
    let statusListCacheKey: string | null = null;

    if (cacheEnabled) {
      const canonicalRawList =
        typeof rawList === "string" ? rawList.trim() : canonicalizeForCacheKey(rawList);
      statusListCacheKey = createHash("sha256")
        .update(
          `stl\0${input.statusListUrl}\0${input.expectedPurpose}\0${canonicalRawList}`,
          "utf8",
        )
        .digest("hex");

      const cached = this.statusListCache.get(statusListCacheKey);
      if (cached) {
        const stillValid = await revalidateRecordedKeys(
          cached.recordedKeyRefs,
          cached.keyMaterialFingerprint,
          memoizedResolve,
          input.fetchTimeoutMs,
        );
        if (stillValid) {
          this.statusListCacheHits += 1;
          const now = Date.now();
          if (cached.listStartMs !== null && now < cached.listStartMs) {
            return {
              ok: false,
              checkName: "status_list_validity",
              reason: `BitstringStatusListCredential is not yet valid until ${cached.listStartRaw ?? new Date(cached.listStartMs).toISOString()}.`,
            };
          }
          if (cached.listEndMs !== null && now >= cached.listEndMs) {
            return {
              ok: false,
              checkName: "status_list_validity",
              reason: `BitstringStatusListCredential expired at ${cached.listEndRaw ?? new Date(cached.listEndMs).toISOString()}.`,
            };
          }
          return {
            ok: true,
            decodedBitstring: cached.decodedBitstring,
            localStatusListId: localStatusListId ?? cached.localStatusListId,
          };
        }
        this.statusListCache.delete(statusListCacheKey);
      }

      this.statusListCacheMisses += 1;
    }

    const recorded: RecordedKeyResolution[] = [];
    const resolveForVerification = async (
      ref: VerificationKeyReference,
    ): Promise<ResolvedVerificationMethod | null> => {
      const vm = await memoizedResolve(ref);
      if (cacheEnabled) {
        recorded.push({ ref: cloneKeyRefForCache(ref), vm });
      }
      return vm;
    };

    let listDocument: Record<string, unknown>;
    if (typeof rawList === "string") {
      const jwtRes = await verifyVcJwt({
        compactJws: rawList,
        resolvePublicKey: resolveForVerification,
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
      const rawProof = rawList.proof;
      const proofList = (Array.isArray(rawProof) ? rawProof : rawProof ? [rawProof] : [])
        .map((p) => asRecord(p))
        .filter((p): p is Record<string, unknown> => p !== null && p.type === "DataIntegrityProof");
      const hasEcdsaRdfc2019 = proofList.some((p) => p.cryptosuite === "ecdsa-rdfc-2019");
      const hasEddsa = proofList.some(
        (p) => p.cryptosuite === "eddsa-rdfc-2022" || p.cryptosuite === "eddsa-jcs-2022",
      );

      let listProofValid: boolean;
      if (hasEcdsaRdfc2019 && !hasEddsa) {
        const ecdsaProof = await verifyDocumentEcdsaRdfc2019({
          payload: rawList,
          resolveVerificationMethod: (vmId) =>
            resolveForVerification({
              verificationMethodId: vmId,
              issuerId: listIssuer,
              expectedAlg: "ES256",
              timeoutMs: input.fetchTimeoutMs,
            }),
        });
        listProofValid = ecdsaProof.signatureValid;
      } else {
        const eddsaProof = await verifyDocumentDataIntegrityEddsa({
          payload: rawList,
          resolveVerificationMethod: (vmId) =>
            resolveForVerification({
              verificationMethodId: vmId,
              issuerId: listIssuer,
              expectedAlg: "EdDSA",
              timeoutMs: input.fetchTimeoutMs,
            }),
        });
        listProofValid = eddsaProof.signatureValid;
        if (!listProofValid && hasEcdsaRdfc2019) {
          // Reset recorded keys from the failed EdDSA attempt so only the winning suite's keys are cached
          recorded.length = 0;
          const ecdsaProof = await verifyDocumentEcdsaRdfc2019({
            payload: rawList,
            resolveVerificationMethod: (vmId) =>
              resolveForVerification({
                verificationMethodId: vmId,
                issuerId: listIssuer,
                expectedAlg: "ES256",
                timeoutMs: input.fetchTimeoutMs,
              }),
          });
          listProofValid = ecdsaProof.signatureValid;
        }
      }

      if (!listProofValid) {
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
    let listStartMs: number | null = null;
    if (listStartRaw) {
      const startMs = Date.parse(listStartRaw);
      if (Number.isFinite(startMs)) {
        listStartMs = startMs;
        if (now < startMs) {
          return {
            ok: false,
            checkName: "status_list_validity",
            reason: `BitstringStatusListCredential is not yet valid until ${listStartRaw}.`,
          };
        }
      }
    }
    const listEndRaw = asString(listDocument.validUntil) ?? asString(listDocument.expirationDate);
    let listEndMs: number | null = null;
    if (listEndRaw) {
      const endMs = Date.parse(listEndRaw);
      if (Number.isFinite(endMs)) {
        listEndMs = endMs;
        if (now >= endMs) {
          return {
            ok: false,
            checkName: "status_list_validity",
            reason: `BitstringStatusListCredential expired at ${listEndRaw}.`,
          };
        }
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

    // Eagerly decode & enforce 1 MB gzip-bomb cap BEFORE inserting into cache (fail-closed)
    const decodedBitstring = decodeBitstringToBuffer(encodedList);

    if (
      cacheEnabled &&
      statusListCacheKey &&
      recorded.length > 0 &&
      recorded.every(
        (entry): entry is { ref: VerificationKeyReference; vm: ResolvedVerificationMethod } =>
          entry.vm !== null && entry.vm.revoked !== true,
      )
    ) {
      const validRecorded = recorded as Array<{
        ref: VerificationKeyReference;
        vm: ResolvedVerificationMethod;
      }>;
      this.statusListCache.set(statusListCacheKey, {
        decodedBitstring,
        listStartMs,
        listEndMs,
        listStartRaw,
        listEndRaw,
        localStatusListId,
        recordedKeyRefs: validRecorded.map((entry) => entry.ref),
        keyMaterialFingerprint: computeKeyMaterialFingerprint(validRecorded),
      });
    }

    return { ok: true, decodedBitstring, localStatusListId };
  }

  private async resolveStatusListDocument(
    statusListUrl: string,
    fetchTimeoutMs = 5_000,
  ): Promise<{ rawList: Record<string, unknown> | string; localStatusListId: string | null }> {
    const parsed = new URL(statusListUrl);
    const configuredOrigin = this.didService.getConfiguredBaseOrigin();
    const match = parsed.pathname.match(/^\/orgs\/([^/]+)\/status-lists\/([^/]+)$/);

    if (match) {
      const orgId = decodeURIComponent(match[1]);
      const listId = decodeURIComponent(match[2]);
      const isExactPlatformOrigin = parsed.origin.toLowerCase() === configuredOrigin.toLowerCase();

      if (isExactPlatformOrigin) {
        const localDoc = await this.statusListService.getSignedStatusListCredential(orgId, listId);
        return { rawList: localDoc, localStatusListId: listId };
      }
    }

    const res = await this.ssrfSafeHttpClient.requestText(statusListUrl, {
      allowHttp: false,
      allowPrivateIp: false,
      timeoutMs: fetchTimeoutMs,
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
