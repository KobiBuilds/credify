import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validateSync } from "class-validator";
import jsonld from "jsonld";
import {
  AUDIT_ACTIONS,
  computeEffectiveCredentialStatus,
  generatePrefixedId,
  type AchievementMetadataDto,
  type ApiKeyModeValue,
  type AttachEndorsementResponseDto,
  type AttachedEndorsementRecord,
  type CredentialStatusKey,
  type CursorPaginatedResponseDto,
  type DetachEndorsementResponseDto,
  type IssuedEndorsementDto,
  type OrgEndorsementsListResponseDto,
  type PaginatedEndorsementsDto,
  type PublicEndorsementResponseDto,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import { Prisma, type EndorsedTargetType } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import {
  IssuedEndorsementRepository,
  type IssuedEndorsementRecord,
} from "../../database/repositories/issued-endorsement.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { V1ListEndorsementsQueryDto } from "../../dtos/b2b/v1-cursor-query.dtos.js";
import {
  CreateEndorsementDto,
  type ListEndorsementsQueryDto,
} from "../../dtos/endorsements/endorsement.dto.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import { validateStrictEndorsementSchema } from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  offlineDocumentLoader,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { parseVcJwtUnverified } from "../../providers/credentials/vc-jwt.util.js";
import { BillingService } from "../billing/billing.service.js";
import { StatusListService } from "../credentials/status-list.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../portal/portal-url.service.js";
import { VerifierService } from "../verifier/verifier.service.js";

const MAX_ATTACHMENT_BYTES = 32_768;
const MAX_ATTACHED_ENDORSEMENTS = 5;

interface JsonLdModuleShape {
  toRDF: (
    doc: Record<string, unknown>,
    options: {
      documentLoader: typeof offlineDocumentLoader;
      format?: string;
      safe?: boolean;
    },
  ) => Promise<unknown>;
}

const jsonldApi = jsonld as unknown as JsonLdModuleShape;

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export function normalizeEndorsementTargetUri(raw: string): string {
  const trimmed = raw.trim();
  try {
    return decodeURIComponent(trimmed).trim();
  } catch {
    return trimmed;
  }
}

export function parseAttachedEndorsementsJson(value: unknown): AttachedEndorsementRecord[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const out: AttachedEndorsementRecord[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec.id);
    const credentialId = asString(rec.credentialId);
    const format = rec.format === "VC_JWT" || rec.format === "DATA_INTEGRITY" ? rec.format : null;
    const endorserDid = asString(rec.endorserDid);
    const attachedAt = asString(rec.attachedAt);
    if (!id || !credentialId || !format || !endorserDid || !attachedAt) continue;
    if (format === "VC_JWT" && typeof rec.payload !== "string") continue;
    if (format === "DATA_INTEGRITY" && !asRecord(rec.payload)) continue;
    out.push({
      id,
      credentialId,
      format,
      endorserDid,
      endorserName: asString(rec.endorserName),
      endorsementComment: asString(rec.endorsementComment),
      payload: rec.payload as Record<string, unknown> | string,
      attachedAt,
    });
  }
  return out;
}

export function extractEndorsedTargetIdFromAttachment(
  record: AttachedEndorsementRecord,
): string | null {
  if (record.format === "DATA_INTEGRITY") {
    const obj = asRecord(record.payload);
    const subject = asRecord(obj?.credentialSubject);
    return asString(subject?.id);
  }
  if (typeof record.payload === "string") {
    const parsed = parseVcJwtUnverified(record.payload);
    if (!parsed.ok) {
      return null;
    }
    const subject = asRecord(parsed.parsed.normalizedPayload.credentialSubject);
    return asString(subject?.id);
  }
  return null;
}

/**
 * Filters attached endorsement records to those whose embedded `credentialSubject.id` strictly
 * matches `expectedTargetId` (`F027 §4.2` / `AC-5`), ensuring template externalAchievementId
 * changes or custom-domain did:web switches never embed target-mismatched endorsements.
 */
export function filterAttachedEndorsementsForTarget(
  records: AttachedEndorsementRecord[],
  expectedTargetId: string,
): AttachedEndorsementRecord[] {
  const normalizedExpected = normalizeEndorsementTargetUri(expectedTargetId);
  return records.filter((rec) => {
    const subjectId = extractEndorsedTargetIdFromAttachment(rec);
    return subjectId !== null && normalizeEndorsementTargetUri(subjectId) === normalizedExpected;
  });
}

@Injectable()
export class EndorsementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly achievementRepository: AchievementRepository,
    private readonly issuedEndorsementRepository: IssuedEndorsementRepository,
    private readonly statusListService: StatusListService,
    private readonly signingKeyService: SigningKeyService,
    private readonly didService: DidService,
    private readonly credentialStandardManager: CredentialStandardManager,
    private readonly billingService: BillingService,
    private readonly verifierService: VerifierService,
    @Optional()
    private readonly portalUrlService?: PortalUrlService,
    @Optional()
    private readonly auditLogService?: AuditLogService,
  ) {}

  buildPublicEndorsementUrl(endorsementId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/endorsements/${encodeURIComponent(endorsementId)}`;
  }

  buildPublicAchievementUrl(achievementId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/achievements/${encodeURIComponent(achievementId)}`;
  }

  private getFallbackPortalOrigin(): string {
    const raw =
      process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000";
    return raw.replace(/\/+$/, "");
  }

  resolveIsTestFlag(requestedIsTest: boolean | undefined, apiKeyMode?: ApiKeyModeValue): boolean {
    if (apiKeyMode === "TEST") {
      if (requestedIsTest === false) {
        throw new BadRequestException(
          "cred_test_* API keys cannot issue LIVE endorsements (isTest cannot be false).",
        );
      }
      return true;
    }
    if (apiKeyMode === "LIVE") {
      if (requestedIsTest === true) {
        throw new BadRequestException(
          "cred_live_* API keys cannot issue TEST sandbox endorsements (isTest cannot be true).",
        );
      }
      return false;
    }
    return requestedIsTest === true;
  }

  resolveReadIsTestFilter(
    queryIsTest: string | undefined,
    apiKeyMode?: ApiKeyModeValue,
  ): boolean | undefined {
    if (apiKeyMode === "TEST") return true;
    if (apiKeyMode === "LIVE") return false;
    if (queryIsTest === "true") return true;
    if (queryIsTest === "false") return false;
    return undefined;
  }

  toDto(row: IssuedEndorsementRecord): IssuedEndorsementDto {
    const effectiveStatus = computeEffectiveCredentialStatus({
      status: row.status as CredentialStatusKey,
      expiresAt: row.expiresAt,
    }) as CredentialStatusKey;
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      status: effectiveStatus,
      name: row.name,
      description: row.description,
      endorsedTargetId: row.endorsedTargetId,
      endorsedTargetType: row.endorsedTargetType as "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL",
      endorsementComment: row.endorsementComment,
      publicUrl: this.buildPublicEndorsementUrl(row.id),
      signedPayloadJson: row.signedPayloadJson as Record<string, unknown>,
      issuedAt: row.issuedAt.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      revocationReason: row.revocationReason,
      externalId: row.externalId,
      isTest: row.isTest,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toPublicDto(row: IssuedEndorsementRecord): PublicEndorsementResponseDto {
    const effectiveStatus = computeEffectiveCredentialStatus({
      status: row.status as CredentialStatusKey,
      expiresAt: row.expiresAt,
    }) as CredentialStatusKey;
    return {
      id: row.id,
      organizationId: row.organizationId,
      status: effectiveStatus,
      name: row.name,
      description: row.description,
      endorsedTargetId: row.endorsedTargetId,
      endorsedTargetType: row.endorsedTargetType as "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL",
      endorsementComment: row.endorsementComment,
      signedPayloadJson: row.signedPayloadJson as Record<string, unknown>,
      issuedAt: row.issuedAt.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      revocationReason: row.revocationReason,
    };
  }

  async issueEndorsement(
    organizationId: string,
    workspaceId: string,
    rawDto: CreateEndorsementDto,
    options?: { apiKeyMode?: ApiKeyModeValue },
  ): Promise<IssuedEndorsementDto> {
    // Service-layer DTO validation so MCP callers receive identical checks to HTTP ValidationPipe
    const dtoInstance = plainToInstance(CreateEndorsementDto, rawDto);
    const errors = validateSync(dtoInstance, { whitelist: true, forbidNonWhitelisted: true });
    if (errors.length > 0) {
      const messages = errors.flatMap((e) =>
        e.constraints ? Object.values(e.constraints) : [`Invalid field "${e.property}"`],
      );
      throw new BadRequestException(messages.join("; "));
    }

    const isTest = this.resolveIsTestFlag(rawDto.isTest, options?.apiKeyMode);
    const issuedAt = new Date();
    let expiresAt: Date | null = null;
    if (rawDto.expiresAt !== undefined) {
      const parsed = new Date(rawDto.expiresAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException("expiresAt must be a valid ISO-8601 date.");
      }
      if (parsed.getTime() <= issuedAt.getTime()) {
        throw new BadRequestException("expiresAt must be strictly after issuedAt.");
      }
      expiresAt = parsed;
    }

    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const provider = this.credentialStandardManager.getProvider("OBV3");
    if (typeof provider.signEndorsement !== "function") {
      throw new BadRequestException(
        "OBV3 provider does not support EndorsementCredential signing.",
      );
    }

    // Resolve issuer profile URL & absolute asset URL outside prisma.$transaction
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const issuerProfileUrl = this.portalUrlService
      ? await this.portalUrlService.resolveIssuerProfileUrl(organizationId, org.issuerWebsiteUrl)
      : (sanitizeIssuerProfileUrl(org.issuerWebsiteUrl) ??
        sanitizeIssuerProfileUrl(this.getFallbackPortalOrigin()));
    const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(org.logoUrl, baseOrigin);

    const endorsementId = generatePrefixedId("end");
    const endorsementUri = this.buildPublicEndorsementUrl(endorsementId);
    const trimmedName = rawDto.name.trim();
    const trimmedDescription = rawDto.description?.trim() || null;
    const trimmedTargetId = rawDto.endorsedTargetId.trim();
    const trimmedComment = rawDto.endorsementComment?.trim() || null;
    const trimmedExternalId = rawDto.externalId?.trim() || null;

    const INTERACTIVE_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

    // Pre-flight quota check before Cloud KMS RPC & status list slot allocation so over-quota
    // callers fail fast (402 / 429) without burning KMS calls or bitstring slots.
    await this.billingService.preflightCredentialsQuota?.(organizationId, 1, isTest);

    // Resolve signing key material and execute cryptographic signing outside DB transactions
    // so Cloud KMS RPCs and RDFC canonicalization never hold PostgreSQL locks or pool slots.
    const signingKey = await this.signingKeyService.getActiveSigningMaterial(organizationId);
    const platformDid = await this.didService.resolvePlatformIssuerDid(organizationId);
    const statusListSigningKey =
      signingKey.algorithm === "Ed25519" && signingKey.issuerDid === platformDid
        ? signingKey
        : await this.signingKeyService.getPlatformSigningMaterial(
            organizationId,
            undefined,
            "Ed25519",
          );

    const slot = await this.statusListService.allocateSlot(
      organizationId,
      "REVOCATION",
      undefined,
      statusListSigningKey,
    );

    const envelope = await provider.signEndorsement!({
      endorsementId,
      endorsementUri,
      refreshServiceUrl: endorsementUri,
      name: trimmedName,
      ...(trimmedDescription ? { description: trimmedDescription } : {}),
      endorsedTargetId: trimmedTargetId,
      ...(trimmedComment ? { endorsementComment: trimmedComment } : {}),
      awardedAt: issuedAt,
      issuedAt,
      ...(expiresAt ? { expiresAt } : {}),
      statusListEntry: {
        id: `${slot.statusListUrl}#${slot.statusListIndex}`,
        statusListCredential: slot.statusListUrl,
        statusListIndex: String(slot.statusListIndex),
        statusPurpose: "revocation",
      },
      issuer: {
        did: signingKey.issuerDid,
        name: org.name,
        ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
        ...(issuerImageUrl ? { imageUrl: issuerImageUrl } : {}),
      },
      signingKey,
    });

    let reservation: Awaited<ReturnType<BillingService["reserveCredentialsQuota"]>> | null = null;
    const created = await this.prisma.$transaction(async (tx) => {
      if (isTest) {
        if (typeof this.billingService.reserveTestCredentialsQuota === "function") {
          await this.billingService.reserveTestCredentialsQuota(tx, organizationId, 1);
        }
      } else {
        reservation = await this.billingService.reserveCredentialsQuota(
          tx,
          organizationId,
          1,
          `endorsement:${endorsementId}`,
        );
      }

      return this.issuedEndorsementRepository.create(
        {
          id: endorsementId,
          organizationId,
          workspaceId,
          signingKeyId: signingKey.keyId,
          issuerDid: signingKey.issuerDid,
          status: "ACTIVE",
          name: trimmedName,
          description: trimmedDescription,
          endorsedTargetId: trimmedTargetId,
          endorsedTargetType: rawDto.endorsedTargetType as EndorsedTargetType,
          endorsementComment: trimmedComment,
          signedPayloadJson: envelope.signedPayloadJson as Prisma.InputJsonValue,
          proofSummaryJson: envelope.proofSummaryJson as Prisma.InputJsonValue,
          statusListId: slot.statusListId,
          statusListIndex: slot.statusListIndex,
          issuedAt,
          expiresAt,
          externalId: trimmedExternalId,
          isTest,
        },
        tx,
      );
    }, INTERACTIVE_TX_OPTIONS);

    if (reservation) {
      if (typeof this.billingService.flushPostCommitReservationEffects === "function") {
        await this.billingService.flushPostCommitReservationEffects(reservation);
      } else if (
        (reservation as { meterQueued?: boolean }).meterQueued &&
        typeof this.billingService.triggerMeterFlushBestEffort === "function"
      ) {
        this.billingService.triggerMeterFlushBestEffort();
      }
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ENDORSEMENT_ISSUED,
      resourceType: "endorsement",
      resourceId: created.id,
      metadata: {
        endorsedTargetId: created.endorsedTargetId,
        endorsedTargetType: created.endorsedTargetType,
        isTest: created.isTest,
      },
    });

    return this.toDto(created);
  }

  async listEndorsements(
    organizationId: string,
    workspaceId: string,
    query: ListEndorsementsQueryDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<PaginatedEndorsementsDto> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const isTestFilter = this.resolveReadIsTestFilter(query.isTest, apiKeyMode);

    const { items, total } = await this.issuedEndorsementRepository.listInWorkspace({
      organizationId,
      workspaceId,
      page,
      limit,
      status: query.status,
      isTest: isTestFilter,
      q: query.q,
    });

    return {
      items: items.map((row) => this.toDto(row)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async listEndorsementsCursor(
    organizationId: string,
    workspaceId: string,
    query: V1ListEndorsementsQueryDto,
    apiKeyMode?: ApiKeyModeValue,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<IssuedEndorsementDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "end");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const isTestFilter = this.resolveReadIsTestFilter(query.isTest, apiKeyMode);

    const rows = await this.issuedEndorsementRepository.listInWorkspaceCursor({
      organizationId,
      workspaceId,
      limit,
      cursor,
      status: query.status,
      isTest: isTestFilter,
      q: query.q,
    });

    return finalizeKeysetPage(rows, limit, (row) => this.toDto(row));
  }

  async getEndorsement(
    organizationId: string,
    workspaceId: string,
    endorsementId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedEndorsementDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    const row = await this.issuedEndorsementRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      endorsementId,
      this.prisma,
      isTestFilter,
    );
    if (!row) {
      throw new NotFoundException("Endorsement not found.");
    }
    return this.toDto(row);
  }

  async getPublicEndorsement(
    endorsementId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<PublicEndorsementResponseDto> {
    const row = await this.issuedEndorsementRepository.findPublicById(endorsementId);
    if (!row) {
      throw new NotFoundException("Endorsement not found.");
    }
    if (verifiedCustomOrgId && row.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Endorsement not found.");
    }
    return this.toPublicDto(row);
  }

  async revokeEndorsement(
    organizationId: string,
    workspaceId: string,
    endorsementId: string,
    reason: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedEndorsementDto> {
    const trimmedReason = reason.trim();
    if (!trimmedReason || trimmedReason.length > 500) {
      throw new BadRequestException("Revocation reason must be 1–500 non-whitespace characters.");
    }

    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    const existingPrecheck = await this.issuedEndorsementRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      endorsementId,
      undefined,
      isTestFilter,
    );
    if (!existingPrecheck) {
      throw new NotFoundException("Endorsement not found.");
    }
    if (existingPrecheck.status === "REVOKED") {
      throw new ConflictException("Endorsement is already revoked.");
    }

    const statusListSigningKey = await this.signingKeyService.getPlatformSigningMaterial(
      organizationId,
      undefined,
      "Ed25519",
    );

    const revoked = await this.prisma.$transaction(
      async (tx) => {
        const existing = await this.issuedEndorsementRepository.findByIdInWorkspace(
          organizationId,
          workspaceId,
          endorsementId,
          tx,
          isTestFilter,
        );
        if (!existing) {
          throw new NotFoundException("Endorsement not found.");
        }
        if (existing.status === "REVOKED") {
          throw new ConflictException("Endorsement is already revoked.");
        }

        const updated = await this.issuedEndorsementRepository.markRevoked(
          existing.id,
          new Date(),
          trimmedReason,
          tx,
        );
        await this.statusListService.setBit(
          tx,
          existing.statusListId,
          existing.statusListIndex,
          true,
          organizationId,
          statusListSigningKey,
        );
        return updated;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ENDORSEMENT_REVOKED,
      resourceType: "endorsement",
      resourceId: revoked.id,
      metadata: {
        reason: trimmedReason,
      },
    });

    return this.toDto(revoked);
  }

  /**
   * Shared pre-flight verification & JSON-LD safety gate for template & org endorsement attachments
   * (`F027 §4.4.4`, `AC-5`).
   */
  private async verifyAndBuildAttachmentRecord(
    rawEndorsement: Record<string, unknown> | string,
    expectedTargetId: string,
  ): Promise<AttachedEndorsementRecord> {
    const isString = typeof rawEndorsement === "string";
    const payloadObj = isString ? null : asRecord(rawEndorsement);

    if (!isString && !payloadObj) {
      throw new BadRequestException(
        "endorsement must be a signed EndorsementCredential JSON-LD object or Compact JWS string.",
      );
    }

    const serializedBytes = isString
      ? Buffer.byteLength(rawEndorsement.trim(), "utf8")
      : Buffer.byteLength(JSON.stringify(payloadObj), "utf8");
    if (serializedBytes === 0 || serializedBytes > MAX_ATTACHMENT_BYTES) {
      throw new BadRequestException(
        `Endorsement payload must be non-empty and at most ${MAX_ATTACHMENT_BYTES} bytes.`,
      );
    }

    const inputToVerify = isString ? rawEndorsement.trim() : payloadObj!;
    const verification = await this.verifierService.verifyCredential(inputToVerify);

    if (!verification.valid) {
      const failedCheck = verification.checks.find((c) => !c.passed);
      throw new BadRequestException(
        `EndorsementCredential failed cryptographic verification (${verification.status})${failedCheck ? `: ${failedCheck.detail}` : "."}`,
      );
    }

    if (verification.credentialType !== "EndorsementCredential") {
      throw new BadRequestException(
        "Attached payload must be a valid OB 3.0 EndorsementCredential.",
      );
    }

    const actualTargetId = verification.endorsedTargetId;
    if (
      !actualTargetId ||
      normalizeEndorsementTargetUri(actualTargetId) !==
        normalizeEndorsementTargetUri(expectedTargetId)
    ) {
      throw new BadRequestException(
        `EndorsementCredential credentialSubject.id ("${actualTargetId ?? "(missing)"}") does not match expected target URI ("${expectedTargetId}").`,
      );
    }

    let format: "DATA_INTEGRITY" | "VC_JWT";
    let normalizedObj: Record<string, unknown>;

    if (isString) {
      format = "VC_JWT";
      const parsed = parseVcJwtUnverified(rawEndorsement.trim());
      if (!parsed.ok) {
        throw new BadRequestException(`Malformed VC-JWT endorsement: ${parsed.reason}`);
      }
      normalizedObj = parsed.parsed.normalizedPayload;
    } else {
      format = "DATA_INTEGRITY";
      normalizedObj = payloadObj!;

      // (a) Strict verbatim VC 2.0 EndorsementCredential schema validation
      const strictSchema = validateStrictEndorsementSchema(normalizedObj);
      if (!strictSchema.valid) {
        throw new BadRequestException(
          `JSON-LD EndorsementCredential failed strict OB 3.0 VC 2.0 schema validation (${strictSchema.errors.join("; ")}). Provide a strict VC 2.0 JSON-LD EndorsementCredential or VC-JWT.`,
        );
      }

      // (b) Nested JSON-LD safe: true pre-flight wrapped in Credify's exact outer parent @context
      const syntheticParentWrapper: Record<string, unknown> = {
        "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
        id: "https://example.invalid/preflight-parent",
        type: ["VerifiableCredential", "OpenBadgeCredential"],
        name: "Preflight Parent Credential",
        issuer: {
          id: "did:web:example.invalid",
          type: ["Profile"],
          name: "Preflight Issuer",
        },
        validFrom: new Date().toISOString(),
        credentialSubject: {
          id: "did:example:preflight-subject",
          type: ["AchievementSubject"],
          achievement: {
            id: "https://example.invalid/preflight-achievement",
            type: ["Achievement"],
            name: "Preflight Achievement",
            description: "Preflight Achievement",
            criteria: { narrative: "Preflight" },
          },
        },
        endorsement: [structuredClone(normalizedObj)],
      };

      try {
        await jsonldApi.toRDF(syntheticParentWrapper, {
          safe: true,
          documentLoader: offlineDocumentLoader,
        });
      } catch (err) {
        throw new BadRequestException(
          `JSON-LD EndorsementCredential is incompatible with strict nested JSON-LD (safe: true) expansion under Credify's VC 2.0 context (${err instanceof Error ? err.message : "expansion error"}). Provide a VC 2.0 JSON-LD EndorsementCredential with standard OB 3.0 contexts or use VC-JWT format.`,
        );
      }
    }

    const credentialId = asString(normalizedObj.id);
    if (!credentialId) {
      throw new BadRequestException("EndorsementCredential must include a non-empty id URI.");
    }

    const endorserDid = verification.issuerDid ?? asString(asRecord(normalizedObj.issuer)?.id);
    if (!endorserDid) {
      throw new BadRequestException("Unable to determine endorser issuer identifier.");
    }
    const endorserName = asString(asRecord(normalizedObj.issuer)?.name);

    return {
      id: randomUUID(),
      credentialId,
      format,
      endorserDid,
      endorserName,
      endorsementComment: verification.endorsementComment ?? null,
      payload:
        typeof rawEndorsement === "string" ? rawEndorsement.trim() : structuredClone(normalizedObj),
      attachedAt: new Date().toISOString(),
    };
  }

  private upsertAttachment(
    existing: AttachedEndorsementRecord[],
    incoming: AttachedEndorsementRecord,
    targetLabel: string,
  ): { attachment: AttachedEndorsementRecord; items: AttachedEndorsementRecord[] } {
    const normalizedIncomingId = normalizeEndorsementTargetUri(incoming.credentialId);
    const existingIdx = existing.findIndex(
      (item) => normalizeEndorsementTargetUri(item.credentialId) === normalizedIncomingId,
    );

    if (existingIdx >= 0) {
      const preserved = { ...incoming, id: existing[existingIdx].id };
      const items = [...existing];
      items[existingIdx] = preserved;
      return { attachment: preserved, items };
    }

    if (existing.length >= MAX_ATTACHED_ENDORSEMENTS) {
      throw new BadRequestException(
        `At most ${MAX_ATTACHED_ENDORSEMENTS} endorsements may be attached to a single ${targetLabel}.`,
      );
    }

    return {
      attachment: incoming,
      items: [...existing, incoming],
    };
  }

  async attachAchievementEndorsement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    rawEndorsement: Record<string, unknown> | string,
  ): Promise<AttachEndorsementResponseDto> {
    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!achievement) {
      throw new NotFoundException("Achievement not found.");
    }

    const meta = (achievement.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const expectedTargetId =
      meta?.externalAchievementId?.trim() || this.buildPublicAchievementUrl(achievement.id);

    const record = await this.verifyAndBuildAttachmentRecord(rawEndorsement, expectedTargetId);
    const current = parseAttachedEndorsementsJson(achievement.attachedEndorsementsJson);
    const { attachment, items } = this.upsertAttachment(current, record, "achievement");

    await this.achievementRepository.updateAttachedEndorsements(
      achievement.id,
      items as unknown as Prisma.InputJsonValue,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ENDORSEMENT_ATTACHED,
      resourceType: "achievement",
      resourceId: achievement.id,
      metadata: {
        attachmentId: attachment.id,
        endorsementCredentialId: attachment.credentialId,
        endorserDid: attachment.endorserDid,
        format: attachment.format,
      },
    });

    return { attachment, items };
  }

  async detachAchievementEndorsement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    attachmentId: string,
  ): Promise<DetachEndorsementResponseDto> {
    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!achievement) {
      throw new NotFoundException("Achievement not found.");
    }

    const current = parseAttachedEndorsementsJson(achievement.attachedEndorsementsJson);
    const next = current.filter((item) => item.id !== attachmentId);
    if (next.length === current.length) {
      throw new NotFoundException("Attached endorsement not found on achievement.");
    }

    await this.achievementRepository.updateAttachedEndorsements(
      achievement.id,
      next.length > 0 ? (next as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ENDORSEMENT_DETACHED,
      resourceType: "achievement",
      resourceId: achievement.id,
      metadata: {
        attachmentId,
      },
    });

    return { deleted: true, items: next };
  }

  async listOrgEndorsements(organizationId: string): Promise<OrgEndorsementsListResponseDto> {
    const [row, issuerDid] = await Promise.all([
      this.organizationRepository.findAttachedEndorsementsById(organizationId),
      this.didService.resolveActiveIssuerDid(organizationId),
    ]);
    if (!row) {
      throw new NotFoundException("Organization not found.");
    }
    return {
      issuerDid,
      items: parseAttachedEndorsementsJson(row.attachedEndorsementsJson),
    };
  }

  async attachOrgEndorsement(
    organizationId: string,
    rawEndorsement: Record<string, unknown> | string,
  ): Promise<AttachEndorsementResponseDto> {
    const [row, issuerDid] = await Promise.all([
      this.organizationRepository.findAttachedEndorsementsById(organizationId),
      this.didService.resolveActiveIssuerDid(organizationId),
    ]);
    if (!row) {
      throw new NotFoundException("Organization not found.");
    }

    const record = await this.verifyAndBuildAttachmentRecord(rawEndorsement, issuerDid);
    const current = parseAttachedEndorsementsJson(row.attachedEndorsementsJson);
    const { attachment, items } = this.upsertAttachment(current, record, "organization");

    await this.organizationRepository.updateAttachedEndorsements(
      organizationId,
      items as unknown as Prisma.InputJsonValue,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ENDORSEMENT_ATTACHED,
      resourceType: "organization",
      resourceId: organizationId,
      metadata: {
        attachmentId: attachment.id,
        endorsementCredentialId: attachment.credentialId,
        endorserDid: attachment.endorserDid,
        format: attachment.format,
      },
    });

    return { attachment, items };
  }

  async detachOrgEndorsement(
    organizationId: string,
    attachmentId: string,
  ): Promise<DetachEndorsementResponseDto> {
    const row = await this.organizationRepository.findAttachedEndorsementsById(organizationId);
    if (!row) {
      throw new NotFoundException("Organization not found.");
    }

    const current = parseAttachedEndorsementsJson(row.attachedEndorsementsJson);
    const next = current.filter((item) => item.id !== attachmentId);
    if (next.length === current.length) {
      throw new NotFoundException("Attached endorsement not found on organization.");
    }

    await this.organizationRepository.updateAttachedEndorsements(
      organizationId,
      next.length > 0 ? (next as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ENDORSEMENT_DETACHED,
      resourceType: "organization",
      resourceId: organizationId,
      metadata: {
        attachmentId,
      },
    });

    return { deleted: true, items: next };
  }
}
