import { createHash, randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  computeEffectiveCredentialStatus,
  generatePrefixedId,
  generatePublicCode,
  trimTrailingSlashes,
  type AchievementMetadataDto,
  type AchievementSubjectMetadataDto,
  type AttachedEndorsementRecord,
  type CredentialCryptosuiteKey,
  type CredentialEvidenceItem,
  type CredentialProofFormat,
  type CredentialStandardKey,
  type CredentialStatusKey,
  type CredentialStatusMode,
  type CredentialVisibility,
  type CursorPaginatedResponseDto,
  type EmailDeliveryKindKey,
  type EmailDeliveryStatusKey,
  type EmailDeliverySummaryDto,
  type IssuedCredentialDto,
  type PaginatedCredentialsDto,
  type PublicCredentialResponseDto,
  type ReRenderCredentialResponseDto,
  type ReRenderDesignSource,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import { Prisma, type CredentialStandard } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../../database/repositories/design-template.repository.js";
import { EmailDeliveryRepository } from "../../database/repositories/email-delivery.repository.js";
import {
  IssuedCredentialArtifactRepository,
  toIssuedCredentialArtifactDto,
  type IssuedCredentialArtifactRecord,
} from "../../database/repositories/issued-credential-artifact.repository.js";
import {
  IssuedCredentialRepository,
  type IssuedCredentialIssuerRecord,
  type IssuedCredentialPublicRecord,
} from "../../database/repositories/issued-credential.repository.js";
import { LearnerVisibilityRepository } from "../../database/repositories/learner-visibility.repository.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { CredentialStandardManager } from "../../providers/credentials/credential-standard.manager.js";
import type { CredentialStatusEntryInput } from "../../providers/credentials/credential-standard-provider.interface.js";
import {
  SelectiveDisclosurePointerError,
  validateJsonPointerSyntax,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import type { V1ListCredentialsQueryDto } from "../../dtos/b2b/v1-cursor-query.dtos.js";
import type { CreateCredentialDto } from "../../dtos/credentials/create-credential.dto.js";
import type { ListCredentialsQueryDto } from "../../dtos/credentials/list-credentials-query.dto.js";
import { validateObv3RichInputs } from "../../dtos/credentials/obv3-rich.dto.js";
import type { PatchCredentialDto } from "../../dtos/credentials/patch-credential.dto.js";
import type { ReRenderCredentialDto } from "../../dtos/credentials/re-render-credential.dto.js";
import {
  parseCredentialDesignSnapshot,
  toDesignRenderSnapshot,
  type CredentialDesignSnapshotJson,
} from "../../rendering/design-snapshot.util.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import { BillingService } from "../billing/billing.service.js";
import {
  filterAttachedEndorsementsForTarget,
  parseAttachedEndorsementsJson,
} from "../endorsements/endorsements.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";
import { SigningKeyService } from "../keys/signing-key.service.js";
import { resolveEffectiveBranding } from "../portal/effective-branding.util.js";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../portal/portal-url.service.js";
import {
  CREDENTIAL_ASSET_LIFECYCLE_PORT,
  type CredentialAssetLifecyclePort,
} from "./credential-asset-lifecycle.port.js";
import {
  redactPublicCredentialFields,
  resolvePublicSignedPayloadOrThrow,
} from "./public-credential-redaction.util.js";
import { computeNextMonotonicValidFrom, extractStoredValidFrom } from "./valid-from.util.js";
import { StatusListService } from "./status-list.service.js";

export { computeEffectiveCredentialStatus } from "@credify/helpers";

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function isPublicCodeUniqueViolation(err: unknown): boolean {
  if (typeof err !== "object" || err === null || !("code" in err)) {
    return false;
  }
  if ((err as { code?: unknown }).code !== "P2002") {
    return false;
  }
  const serialized = JSON.stringify((err as { meta?: unknown }).meta ?? "").toLowerCase();
  const message = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    serialized.includes("public_code") ||
    serialized.includes("publiccode") ||
    message.includes("public_code") ||
    message.includes("publiccode")
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function mergeMetadataObject<T extends object>(
  base: T | null | undefined,
  override: T | null | undefined,
): T | null {
  if (override === null) {
    return null;
  }
  const merged: Record<string, unknown> = {
    ...(base ? (base as Record<string, unknown>) : {}),
  };
  if (override) {
    for (const [k, v] of Object.entries(override as Record<string, unknown>)) {
      if (v === null) {
        delete merged[k];
      } else if (v !== undefined) {
        merged[k] = v;
      }
    }
  }
  return Object.keys(merged).length > 0 ? (merged as T) : null;
}

function extractStoredAchievementId(signedPayloadJson: unknown): string | null {
  const doc = asRecord(signedPayloadJson);
  const subject = asRecord(doc?.credentialSubject);
  const achievement = asRecord(subject?.achievement);
  return typeof achievement?.id === "string" && achievement.id.trim().length > 0
    ? achievement.id.trim()
    : null;
}

@Injectable()
export class CredentialsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly statusListService: StatusListService,
    private readonly signingKeyService: SigningKeyService,
    private readonly didService: DidService,
    private readonly credentialStandardManager: CredentialStandardManager,
    private readonly billingService: BillingService,
    @Optional()
    @Inject(CREDENTIAL_ASSET_LIFECYCLE_PORT)
    private readonly credentialAssetLifecycle?: CredentialAssetLifecyclePort,
    @Optional()
    private readonly portalUrlService?: PortalUrlService,
    @Optional()
    private readonly learnerVisibilityRepository?: LearnerVisibilityRepository,
    @Optional()
    private readonly metricsService?: MetricsService,
    @Optional()
    private readonly auditLogService?: AuditLogService,
    @Optional()
    private readonly achievementRepository?: AchievementRepository,
    @Optional()
    private readonly designRepository?: DesignTemplateRepository,
    @Optional()
    private readonly workspaceRepository?: WorkspaceRepository,
    @Optional()
    private readonly issuedCredentialArtifactRepository?: IssuedCredentialArtifactRepository,
    @Optional()
    private readonly emailDeliveryRepository?: EmailDeliveryRepository,
  ) {}

  buildPublicCredentialUrl(credentialId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/credentials/${encodeURIComponent(credentialId)}`;
  }

  resolveCanonicalAchievementId(input: {
    credentialId: string;
    achievementId?: string | null;
    achievementMetadata?: AchievementMetadataDto | null;
  }): string {
    const externalId = input.achievementMetadata?.externalAchievementId?.trim();
    if (externalId) {
      return externalId;
    }
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    if (input.achievementId) {
      return `${baseOrigin}/api/public/achievements/${encodeURIComponent(input.achievementId)}`;
    }
    return `${baseOrigin}/api/public/credentials/${encodeURIComponent(input.credentialId)}/achievement`;
  }

  private getFallbackPortalOrigin(): string {
    const raw =
      process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000";
    return trimTrailingSlashes(raw);
  }

  private async resolvePortalOrigin(
    organizationId: string,
    workspaceId?: string | null,
  ): Promise<string> {
    if (this.portalUrlService) {
      return this.portalUrlService.resolvePortalOrigin(organizationId, null, workspaceId);
    }
    return this.getFallbackPortalOrigin();
  }

  private formatPortalUrl(credentialId: string, portalOrigin?: string): string {
    const origin = trimTrailingSlashes(portalOrigin ?? this.getFallbackPortalOrigin());
    if (this.portalUrlService) {
      return this.portalUrlService.formatCredentialPortalUrl(origin, credentialId);
    }
    return `${origin}/c/${encodeURIComponent(credentialId)}`;
  }

  toIssuerDto(
    row: IssuedCredentialIssuerRecord,
    portalOrigin?: string,
    artifacts?: IssuedCredentialArtifactRecord[],
  ): IssuedCredentialDto {
    const status = row.status as CredentialStatusKey;
    const statusMode = (row.statusMode ?? "REVOCATION_ONLY") as CredentialStatusMode;
    const validFrom = row.validFrom ?? row.issuedAt;
    const effectiveStatus = computeEffectiveCredentialStatus({
      status,
      validFrom,
      expiresAt: row.expiresAt,
    });
    const cryptosuite: CredentialCryptosuiteKey =
      row.cryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : row.cryptosuite || "eddsa-rdfc-2022";
    return {
      id: row.id,
      publicCode: row.publicCode,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      issuerDid: row.issuerDid,
      standardType: row.standardType as CredentialStandardKey,
      proofFormat: (row.proofFormat ?? "DATA_INTEGRITY") as CredentialProofFormat,
      cryptosuite,
      mandatoryPointers: Array.isArray(row.mandatoryPointersJson)
        ? row.mandatoryPointersJson.filter((p): p is string => typeof p === "string")
        : null,
      statusMode,
      status,
      effectiveStatus,
      visibility: (row.visibility ?? "PUBLIC") as CredentialVisibility,
      revision: row.revision,
      recipientName: row.recipientName,
      recipientEmail: row.recipientEmail,
      achievementName: row.achievementName,
      achievementDescription: row.achievementDescription,
      achievementCriteriaNarrative: row.achievementCriteriaNarrative,
      achievementImageUrl: row.achievementImageUrl,
      achievementType: row.achievementType ?? null,
      achievementMetadata: (row.achievementMetadataJson as AchievementMetadataDto | null) ?? null,
      subjectMetadata: (row.subjectMetadataJson as AchievementSubjectMetadataDto | null) ?? null,
      evidence: (row.evidenceJson as CredentialEvidenceItem[] | null) ?? null,
      customFields:
        (row.customFieldsJson as Record<string, string | number | boolean> | null) ?? null,
      signedPayloadJson: (row.signedPayloadJson as Record<string, unknown> | null) ?? null,
      signedPayloadCompact: row.signedPayloadCompact ?? null,
      proofSummaryJson: row.proofSummaryJson as Record<string, unknown>,
      publicCredentialUrl: this.buildPublicCredentialUrl(row.id),
      portalUrl: this.formatPortalUrl(row.publicCode, portalOrigin),
      issuedAt: row.issuedAt.toISOString(),
      validFrom: validFrom.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      revocationReason: row.revocationReason,
      suspendedAt: row.suspendedAt ? row.suspendedAt.toISOString() : null,
      suspensionReason: row.suspensionReason ?? null,
      certificatePdfKey: row.certificatePdfKey,
      certificatePngKey: row.certificatePngKey,
      certificateSvgKey: row.certificateSvgKey,
      badgePngKey: row.badgePngKey,
      badgeSvgKey: row.badgeSvgKey,
      ogImageKey: row.ogImageKey,
      artifacts: artifacts ? artifacts.map(toIssuedCredentialArtifactDto) : [],
      achievementId: row.achievementId,
      certificateDesignId: row.certificateDesignId,
      badgeDesignId: row.badgeDesignId,
      batchId: row.batchId,
      externalId: row.externalId,
      isTest: row.isTest,
      sendRecipientEmail: row.sendRecipientEmail,
      temporalWorkflowId: row.temporalWorkflowId,
      firstViewedAt: row.firstViewedAt ? row.firstViewedAt.toISOString() : null,
      claimedAt: row.claimedAt ? row.claimedAt.toISOString() : null,
      erasedAt: row.erasedAt ? row.erasedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toPublicDto(
    row: IssuedCredentialPublicRecord,
    portalOrigin?: string,
    artifacts?: IssuedCredentialArtifactRecord[],
  ): PublicCredentialResponseDto {
    const status = row.status as CredentialStatusKey;
    const statusMode = (row.statusMode ?? "REVOCATION_ONLY") as CredentialStatusMode;
    const validFrom = row.validFrom ?? row.issuedAt;
    const effectiveStatus = computeEffectiveCredentialStatus({
      status,
      validFrom,
      expiresAt: row.expiresAt,
    });
    const isContained =
      effectiveStatus === "REVOKED" ||
      effectiveStatus === "SUSPENDED" ||
      effectiveStatus === "NOT_YET_VALID";
    const cryptosuite: CredentialCryptosuiteKey =
      row.cryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : row.cryptosuite || "eddsa-rdfc-2022";
    // F028 §4.2 & F039 §4.4: Fail-closed public payload resolution (never fall back to ecdsa-sd-2023 base proof)
    const publicPayload = resolvePublicSignedPayloadOrThrow(row);
    const redacted = redactPublicCredentialFields(row);
    return {
      id: row.id,
      publicCode: row.publicCode,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      issuerDid: row.issuerDid,
      standardType: row.standardType as CredentialStandardKey,
      proofFormat: (row.proofFormat ?? "DATA_INTEGRITY") as CredentialProofFormat,
      cryptosuite,
      statusMode,
      status,
      effectiveStatus,
      visibility: (row.visibility ?? "PUBLIC") as CredentialVisibility,
      revision: row.revision,
      recipientName: redacted.recipientName,
      achievementName: row.achievementName,
      achievementDescription: redacted.achievementDescription,
      achievementCriteriaNarrative: redacted.achievementCriteriaNarrative,
      achievementImageUrl: row.achievementImageUrl,
      achievementType: row.achievementType ?? null,
      achievementMetadata: redacted.achievementMetadata,
      subjectMetadata: redacted.subjectMetadata,
      evidence: redacted.evidence,
      signedPayloadJson: publicPayload,
      signedPayloadCompact: row.signedPayloadCompact ?? null,
      proofSummaryJson: row.proofSummaryJson as Record<string, unknown>,
      publicCredentialUrl: this.buildPublicCredentialUrl(row.id),
      portalUrl: this.formatPortalUrl(row.publicCode, portalOrigin),
      issuedAt: row.issuedAt.toISOString(),
      validFrom: validFrom.toISOString(),
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      revocationReason: row.revocationReason,
      suspendedAt: row.suspendedAt ? row.suspendedAt.toISOString() : null,
      suspensionReason: row.suspensionReason ?? null,
      // F039 §4.4: Null all 6 artifact keys once REVOKED, SUSPENDED, or NOT_YET_VALID
      certificatePdfKey: isContained ? null : row.certificatePdfKey,
      certificatePngKey: isContained ? null : row.certificatePngKey,
      certificateSvgKey: isContained ? null : row.certificateSvgKey,
      badgePngKey: isContained ? null : row.badgePngKey,
      badgeSvgKey: isContained ? null : row.badgeSvgKey,
      ogImageKey: isContained ? null : row.ogImageKey,
      artifacts: isContained ? [] : artifacts ? artifacts.map(toIssuedCredentialArtifactDto) : [],
      achievementId: row.achievementId,
      certificateDesignId: row.certificateDesignId,
      badgeDesignId: row.badgeDesignId,
      isTest: row.isTest,
      erasedAt: row.erasedAt ? row.erasedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  parseHistoricalImportFields(input: {
    externalId?: string;
    issuedAt?: string;
    validFrom?: string;
    expiresAt?: string | null;
    revokedAt?: string;
    revocationReason?: string;
    now?: Date;
  }): {
    externalId: string | null;
    issuedAt: Date;
    validFrom: Date;
    expiresAt: Date | null;
    revokedAt: Date | null;
    revocationReason: string | null;
  } {
    const now = input.now ?? new Date();
    const maxFutureMs = now.getTime() + 5 * 60 * 1000;

    let externalId: string | null = null;
    if (input.externalId !== undefined) {
      const trimmed = input.externalId.trim();
      if (trimmed.length === 0 || trimmed.length > 255) {
        throw new BadRequestException("externalId must be between 1 and 255 non-whitespace chars.");
      }
      externalId = trimmed;
    }

    let issuedAt = now;
    if (input.issuedAt !== undefined) {
      const parsed = new Date(input.issuedAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException("issuedAt must be a valid ISO-8601 date-time.");
      }
      if (parsed.getTime() > maxFutureMs) {
        throw new BadRequestException("issuedAt cannot be more than 5 minutes in the future.");
      }
      issuedAt = parsed;
    }

    let validFrom = issuedAt;
    if (input.validFrom !== undefined) {
      const parsed = new Date(input.validFrom);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "validFrom must be a valid ISO-8601 date-time.",
        });
      }
      validFrom = parsed;
    }

    let expiresAt: Date | null = null;
    if (input.expiresAt !== undefined && input.expiresAt !== null) {
      const parsed = new Date(input.expiresAt);
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException("expiresAt must be a valid ISO-8601 date.");
      }
      if (validFrom.getTime() >= parsed.getTime()) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message:
            input.validFrom !== undefined
              ? "validFrom must be strictly before expiresAt."
              : "expiresAt must be strictly after validFrom.",
        });
      }
      expiresAt = parsed;
    }

    const hasRevokedAt = input.revokedAt !== undefined;
    const hasRevocationReason = input.revocationReason !== undefined;
    if (hasRevokedAt !== hasRevocationReason) {
      throw new BadRequestException(
        "revokedAt and revocationReason must both be provided together for pre-revoked imports.",
      );
    }

    let revokedAt: Date | null = null;
    let revocationReason: string | null = null;
    if (hasRevokedAt && hasRevocationReason) {
      const parsedRevoked = new Date(input.revokedAt!);
      if (Number.isNaN(parsedRevoked.getTime())) {
        throw new BadRequestException("revokedAt must be a valid ISO-8601 date-time.");
      }
      if (parsedRevoked.getTime() < issuedAt.getTime()) {
        throw new BadRequestException("revokedAt cannot precede issuedAt.");
      }
      if (parsedRevoked.getTime() > maxFutureMs) {
        throw new BadRequestException("revokedAt cannot be more than 5 minutes in the future.");
      }
      const trimmedReason = input.revocationReason!.trim();
      if (trimmedReason.length === 0 || trimmedReason.length > 500) {
        throw new BadRequestException(
          "revocationReason must be between 1 and 500 non-whitespace characters.",
        );
      }
      revokedAt = parsedRevoked;
      revocationReason = trimmedReason;
    }

    return { externalId, issuedAt, validFrom, expiresAt, revokedAt, revocationReason };
  }

  async issueDirectCredential(
    organizationId: string,
    workspaceId: string,
    dto: CreateCredentialDto,
    options?: {
      achievementId?: string | null;
      certificateDesignId?: string | null;
      badgeDesignId?: string | null;
      batchId?: string | null;
      externalId?: string;
      issuedAt?: string;
      validFrom?: string;
      statusMode?: CredentialStatusMode;
      revokedAt?: string;
      revocationReason?: string;
      isTest?: boolean;
      sendRecipientEmail?: boolean;
      skipQuotaReservation?: boolean;
    },
  ): Promise<IssuedCredentialDto> {
    const result = await this.issueDirectCredentialWithMeta(
      organizationId,
      workspaceId,
      dto,
      options,
    );
    return result.credential;
  }

  async issueDirectCredentialWithMeta(
    organizationId: string,
    workspaceId: string,
    dto: CreateCredentialDto,
    options?: {
      achievementId?: string | null;
      certificateDesignId?: string | null;
      badgeDesignId?: string | null;
      batchId?: string | null;
      externalId?: string;
      issuedAt?: string;
      validFrom?: string;
      statusMode?: CredentialStatusMode;
      revokedAt?: string;
      revocationReason?: string;
      isTest?: boolean;
      sendRecipientEmail?: boolean;
      skipQuotaReservation?: boolean;
    },
  ): Promise<{ credential: IssuedCredentialDto; deduplicated: boolean }> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
      subjectMetadata: dto.subjectMetadata as AchievementSubjectMetadataDto | undefined,
    });

    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const isTest = options?.isTest === true;
    const historical = this.parseHistoricalImportFields({
      externalId: options?.externalId ?? dto.externalId,
      issuedAt: options?.issuedAt,
      validFrom: options?.validFrom ?? dto.validFrom,
      expiresAt: dto.expiresAt,
      revokedAt: options?.revokedAt,
      revocationReason: options?.revocationReason,
    });
    const isPreRevoked = historical.revokedAt !== null && historical.revocationReason !== null;
    const sendRecipientEmail = isPreRevoked
      ? false
      : (options?.sendRecipientEmail ?? dto.sendRecipientEmail ?? !isTest);

    if (options?.batchId) {
      RequestContextStore.patch({ batchId: options.batchId });
    }

    if (historical.externalId) {
      const existing = await this.issuedCredentialRepository.findActiveByExternalIdInWorkspace(
        organizationId,
        workspaceId,
        historical.externalId,
      );
      if (existing) {
        if (existing.isTest !== isTest) {
          throw new ConflictException(
            `externalId "${historical.externalId}" already exists in this workspace with a different mode (isTest=${String(existing.isTest)}).`,
          );
        }
        RequestContextStore.patch({ credentialId: existing.id });
        const portalOrigin = await this.resolvePortalOrigin(organizationId, workspaceId);
        return { credential: this.toIssuerDto(existing, portalOrigin), deduplicated: true };
      }
    }

    const requestedAchievementId =
      options?.achievementId !== undefined ? options.achievementId : (dto.achievementId ?? null);
    const requestedCertDesignId =
      options?.certificateDesignId !== undefined
        ? options.certificateDesignId
        : (dto.certificateDesignId ?? null);
    const requestedBadgeDesignId =
      options?.badgeDesignId !== undefined ? options.badgeDesignId : (dto.badgeDesignId ?? null);

    // Load org endorsements, optional Workspace, optional Achievement, and optional ad-hoc designs outside prisma.$transaction
    const [
      orgEndorsementsRow,
      workspaceRow,
      achievementRow,
      explicitCertDesign,
      explicitBadgeDesign,
    ] = await Promise.all([
      typeof this.organizationRepository.findAttachedEndorsementsById === "function"
        ? this.organizationRepository.findAttachedEndorsementsById(organizationId)
        : Promise.resolve(null),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(organizationId, workspaceId)
        : Promise.resolve(null),
      requestedAchievementId && this.achievementRepository
        ? this.achievementRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            requestedAchievementId,
          )
        : Promise.resolve(null),
      requestedCertDesignId && this.designRepository
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            requestedCertDesignId,
          )
        : Promise.resolve(null),
      requestedBadgeDesignId && this.designRepository
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            requestedBadgeDesignId,
          )
        : Promise.resolve(null),
    ]);

    if (requestedAchievementId && this.achievementRepository && !achievementRow) {
      throw new NotFoundException(
        `Achievement "${requestedAchievementId}" not found in workspace.`,
      );
    }

    const normalizedEmail = normalizeEmail(dto.recipientEmail);
    const recipientEmailHash = sha256Hex(normalizedEmail);
    const preventDuplicateRecipientEmail =
      achievementRow?.preventDuplicateRecipientEmail === true && !isTest;
    if (
      preventDuplicateRecipientEmail &&
      achievementRow &&
      typeof this.issuedCredentialRepository.existsActiveLiveForRecipient === "function"
    ) {
      const duplicateExists = await this.issuedCredentialRepository.existsActiveLiveForRecipient(
        organizationId,
        workspaceId,
        achievementRow.id,
        recipientEmailHash,
      );
      if (duplicateExists) {
        throw new ConflictException({
          code: "DUPLICATE_RECIPIENT_CREDENTIAL",
          message:
            "An active credential for this achievement has already been issued to this recipient email in this workspace.",
        });
      }
    }

    if (requestedCertDesignId && this.designRepository) {
      if (!explicitCertDesign) {
        throw new NotFoundException(
          `Certificate design "${requestedCertDesignId}" not found in workspace.`,
        );
      }
      if (explicitCertDesign.kind !== "CERTIFICATE") {
        throw new BadRequestException(
          `Design "${explicitCertDesign.name}" has kind "${explicitCertDesign.kind}" but "CERTIFICATE" is required.`,
        );
      }
    }
    if (requestedBadgeDesignId && this.designRepository) {
      if (!explicitBadgeDesign) {
        throw new NotFoundException(
          `Badge design "${requestedBadgeDesignId}" not found in workspace.`,
        );
      }
      if (explicitBadgeDesign.kind !== "BADGE") {
        throw new BadRequestException(
          `Design "${explicitBadgeDesign.name}" has kind "${explicitBadgeDesign.kind}" but "BADGE" is required.`,
        );
      }
    }

    const resolvedStatusMode: CredentialStatusMode =
      options?.statusMode ??
      dto.statusMode ??
      (achievementRow?.defaultStatusMode as CredentialStatusMode | undefined) ??
      "REVOCATION_ONLY";
    const resolvedVisibility: CredentialVisibility =
      dto.visibility ??
      (achievementRow?.defaultVisibility as CredentialVisibility | undefined) ??
      "PUBLIC";
    const standardType: CredentialStandardKey = dto.standardType ?? "OBV3";
    if (standardType === "OBV3" && resolvedStatusMode === "NONE") {
      throw new BadRequestException({
        code: "INVALID_STATUS_MODE",
        message: 'statusMode "NONE" is not supported for Open Badges 3.0 credentials.',
      });
    }
    if (
      isPreRevoked &&
      (resolvedStatusMode === "SUSPENSION_ONLY" || resolvedStatusMode === "NONE")
    ) {
      throw new BadRequestException({
        code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
        message: "Pre-revoked credentials cannot be issued in SUSPENSION_ONLY or NONE status mode.",
      });
    }

    const resolvedAchievementName = dto.achievementName?.trim() || achievementRow?.name;
    const resolvedAchievementDescription =
      dto.achievementDescription?.trim() || achievementRow?.description;
    if (!resolvedAchievementName || !resolvedAchievementDescription) {
      throw new BadRequestException(
        "achievementName and achievementDescription are required when achievementId is not provided.",
      );
    }

    const resolvedCriteriaNarrative =
      dto.achievementCriteriaNarrative?.trim() || achievementRow?.criteriaNarrative || null;

    const resolvedCertDesignId =
      requestedCertDesignId ??
      (achievementRow?.certificateDesign && achievementRow.certificateDesign.deletedAt === null
        ? achievementRow.certificateDesignId
        : null);
    const resolvedBadgeDesignId =
      requestedBadgeDesignId ??
      (achievementRow?.badgeDesign && achievementRow.badgeDesign.deletedAt === null
        ? achievementRow.badgeDesignId
        : null);

    // Uniform defaultExpiresInDays rule (F030 §4.2.4, F032 §4.2):
    // - undefined + defaultExpiresInDays !== null => auto-compute relative to effectiveValidFrom
    // - explicit null => honor non-expiring
    // - explicit ISO string => use parsed historical.expiresAt (validated > validFrom)
    const effectiveValidFrom = historical.validFrom;
    let effectiveExpiresAt = historical.expiresAt;
    if (
      dto.expiresAt === undefined &&
      achievementRow?.defaultExpiresInDays !== null &&
      achievementRow?.defaultExpiresInDays !== undefined
    ) {
      effectiveExpiresAt = new Date(
        effectiveValidFrom.getTime() + achievementRow.defaultExpiresInDays * 86_400_000,
      );
    }

    const achievementRecordMeta =
      (achievementRow?.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const resolvedAchievementType =
      dto.achievementType?.trim() || achievementRow?.achievementType || null;
    const resolvedAchievementMeta = mergeMetadataObject<AchievementMetadataDto>(
      achievementRecordMeta,
      dto.achievementMetadata as AchievementMetadataDto | undefined,
    );
    const resolvedSubjectMeta =
      (dto.subjectMetadata as AchievementSubjectMetadataDto | undefined) ?? null;

    const achievementDefaultCryptosuite: CredentialCryptosuiteKey =
      achievementRow?.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022";
    const resolvedCryptosuite: CredentialCryptosuiteKey =
      dto.cryptosuite ?? achievementDefaultCryptosuite;
    const explicitPointersProvided = dto.mandatoryPointers !== undefined;
    const achievementDefaultPointers = Array.isArray(achievementRow?.defaultMandatoryPointersJson)
      ? achievementRow.defaultMandatoryPointersJson.filter(
          (p): p is string => typeof p === "string",
        )
      : undefined;
    const resolvedMandatoryPointers = explicitPointersProvided
      ? dto.mandatoryPointers
      : achievementDefaultPointers;
    const requiredAlgorithm = resolvedCryptosuite === "ecdsa-sd-2023" ? "P-256" : "Ed25519";

    const rawOrgEndorsements = parseAttachedEndorsementsJson(
      orgEndorsementsRow?.attachedEndorsementsJson,
    );
    const rawAchievementEndorsements = parseAttachedEndorsementsJson(
      achievementRow?.attachedEndorsementsJson,
    );

    // Resolve full DesignTemplate records for immutable dual-artifact snapshot (F031 §3.2)
    let snapshotCertDesign: DesignTemplateRecord | null = explicitCertDesign ?? null;
    if (!snapshotCertDesign && resolvedCertDesignId && this.designRepository) {
      snapshotCertDesign = await this.designRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        resolvedCertDesignId,
      );
    }
    let snapshotBadgeDesign: DesignTemplateRecord | null = explicitBadgeDesign ?? null;
    if (!snapshotBadgeDesign && resolvedBadgeDesignId && this.designRepository) {
      snapshotBadgeDesign = await this.designRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        resolvedBadgeDesignId,
      );
    }
    const designSnapshot: CredentialDesignSnapshotJson | null =
      snapshotCertDesign || snapshotBadgeDesign
        ? {
            certificate: snapshotCertDesign ? toDesignRenderSnapshot(snapshotCertDesign) : null,
            badge: snapshotBadgeDesign ? toDesignRenderSnapshot(snapshotBadgeDesign) : null,
            capturedAt: new Date().toISOString(),
          }
        : null;

    const provider = this.credentialStandardManager.getProvider(standardType);
    const credentialId = generatePrefixedId("crd");
    RequestContextStore.patch({
      credentialId,
      ...(options?.batchId ? { batchId: options.batchId } : {}),
    });
    const credentialUri = this.buildPublicCredentialUrl(credentialId);
    const resolvedCanonicalAchievementId = this.resolveCanonicalAchievementId({
      credentialId,
      achievementId: achievementRow?.id ?? requestedAchievementId ?? null,
      achievementMetadata: resolvedAchievementMeta,
    });
    const identitySalt = randomBytes(16).toString("hex");
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const effectiveBranding = resolveEffectiveBranding(org, workspaceRow);
    const issuerProfileUrl = this.portalUrlService
      ? await this.portalUrlService.resolveIssuerProfileUrl(
          organizationId,
          effectiveBranding.issuerWebsiteUrl,
          workspaceId,
        )
      : (sanitizeIssuerProfileUrl(effectiveBranding.issuerWebsiteUrl) ??
        sanitizeIssuerProfileUrl(this.getFallbackPortalOrigin()));
    const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(effectiveBranding.logoUrl, baseOrigin);

    // Auto OB 3.0 achievement.image URL persistence (F030 §4.2.4)
    let rawEffectiveAchievementImageUrl: string | null = dto.achievementImageUrl ?? null;
    if (!rawEffectiveAchievementImageUrl) {
      if (
        achievementRow &&
        resolvedBadgeDesignId &&
        achievementRow.badgeDesignId === resolvedBadgeDesignId
      ) {
        rawEffectiveAchievementImageUrl = `${baseOrigin}/api/public/achievements/${encodeURIComponent(achievementRow.id)}/image`;
      } else if (resolvedBadgeDesignId) {
        rawEffectiveAchievementImageUrl = `${baseOrigin}/api/public/designs/${encodeURIComponent(resolvedBadgeDesignId)}/emblem.png`;
      }
    }
    const achievementImageUrl = resolveAbsoluteCredentialAssetUrl(
      rawEffectiveAchievementImageUrl,
      baseOrigin,
    );

    const matchedAchievementEndorsements = filterAttachedEndorsementsForTarget(
      rawAchievementEndorsements,
      resolvedCanonicalAchievementId,
    );

    const INTERACTIVE_TX_OPTIONS = { maxWait: 10_000, timeout: 15_000 } as const;

    // Validate selective-disclosure JSON Pointer syntax and run lock-free quota pre-flight BEFORE
    // Cloud KMS RPC & status list slot allocation so deterministic rejections (400/402/429) never
    // burn KMS calls, CPU, or bitstring slots.
    if (resolvedMandatoryPointers) {
      try {
        for (const pointer of resolvedMandatoryPointers) {
          validateJsonPointerSyntax(pointer);
        }
      } catch (err) {
        if (err instanceof SelectiveDisclosurePointerError) {
          throw new BadRequestException(err.message);
        }
        throw err;
      }
    }
    if (!options?.skipQuotaReservation) {
      await this.billingService.preflightCredentialsQuota?.(organizationId, 1, isTest);
    }

    // Resolve and decrypt active signing key material OUTSIDE any database transaction so
    // Cloud KMS / HSM network RPCs never hold PostgreSQL row locks or pool connections.
    const signingKey = await this.signingKeyService.getActiveSigningMaterial(
      organizationId,
      undefined,
      requiredAlgorithm,
      workspaceId,
    );
    // F039 §4.3: Platform-hosted StatusLists are ALWAYS signed with the immutable platform DID.
    const needsStatusList = resolvedStatusMode !== "NONE";
    const platformDid = needsStatusList
      ? await this.didService.resolvePlatformIssuerDid(organizationId)
      : null;
    const statusListSigningKey = !needsStatusList
      ? undefined
      : signingKey.algorithm === "Ed25519" && signingKey.issuerDid === platformDid
        ? signingKey
        : await this.signingKeyService.getPlatformSigningMaterial(
            organizationId,
            undefined,
            "Ed25519",
          );

    const matchedOrgEndorsements = filterAttachedEndorsementsForTarget(
      rawOrgEndorsements,
      signingKey.issuerDid,
    );

    // Step 1: Allocate bitstring status list slot(s) via lock-free-on-org fast path
    // (single auto-committed conditional status_lists UPDATE; slow-path org lock only on rollover).
    const revocationSlot =
      resolvedStatusMode === "REVOCATION_ONLY" || resolvedStatusMode === "REVOCATION_AND_SUSPENSION"
        ? await this.statusListService.allocateSlot(
            organizationId,
            "REVOCATION",
            undefined,
            statusListSigningKey,
          )
        : null;
    const suspensionSlot =
      resolvedStatusMode === "SUSPENSION_ONLY" || resolvedStatusMode === "REVOCATION_AND_SUSPENSION"
        ? await this.statusListService.allocateSlot(
            organizationId,
            "SUSPENSION",
            undefined,
            statusListSigningKey,
          )
        : null;

    const statusEntries: CredentialStatusEntryInput[] = [];
    if (revocationSlot) {
      statusEntries.push({
        id: `${revocationSlot.statusListUrl}#${revocationSlot.statusListIndex}`,
        statusListCredential: revocationSlot.statusListUrl,
        statusListIndex: String(revocationSlot.statusListIndex),
        statusPurpose: "revocation",
      });
    }
    if (suspensionSlot) {
      statusEntries.push({
        id: `${suspensionSlot.statusListUrl}#${suspensionSlot.statusListIndex}`,
        statusListCredential: suspensionSlot.statusListUrl,
        statusListIndex: String(suspensionSlot.statusListIndex),
        statusPurpose: "suspension",
      });
    }

    // Step 2: Execute CPU-intensive JSON-LD RDFC-1.0 canonicalization and cryptographic signing
    // completely OUTSIDE any database transaction so concurrent batch items run in parallel.
    let envelope!: Awaited<ReturnType<typeof provider.sign>>;
    try {
      envelope = await provider.sign({
        credentialId,
        credentialUri,
        refreshServiceUrl: credentialUri,
        cryptosuite: resolvedCryptosuite,
        ...(resolvedMandatoryPointers
          ? {
              mandatoryPointers: resolvedMandatoryPointers,
              ignoreMissingMandatoryPointers: !explicitPointersProvided,
            }
          : {}),
        issuer: {
          did: signingKey.issuerDid,
          name: effectiveBranding.displayName,
          ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
          ...(issuerImageUrl ? { imageUrl: issuerImageUrl } : {}),
          ...(matchedOrgEndorsements.length > 0 ? { endorsements: matchedOrgEndorsements } : {}),
        },
        subject: {
          recipientName: dto.recipientName.trim(),
          recipientEmail: normalizedEmail,
          identitySalt,
          achievementId: resolvedCanonicalAchievementId,
          achievementName: resolvedAchievementName,
          achievementDescription: resolvedAchievementDescription,
          ...(resolvedCriteriaNarrative
            ? { achievementCriteriaNarrative: resolvedCriteriaNarrative }
            : {}),
          ...(achievementImageUrl ? { achievementImageUrl } : {}),
          ...(resolvedAchievementType ? { achievementType: resolvedAchievementType } : {}),
          ...(resolvedAchievementMeta ? { achievementMetadata: resolvedAchievementMeta } : {}),
          ...(resolvedSubjectMeta ? { subjectMetadata: resolvedSubjectMeta } : {}),
          ...(matchedAchievementEndorsements.length > 0
            ? { achievementEndorsements: matchedAchievementEndorsements }
            : {}),
          awardedAt: historical.issuedAt,
          issuedAt: historical.issuedAt,
          validFrom: effectiveValidFrom,
          ...(effectiveExpiresAt ? { expiresAt: effectiveExpiresAt } : {}),
          statusEntries,
          ...(dto.customFields ? { customFields: dto.customFields } : {}),
          ...(dto.evidence ? { evidence: dto.evidence } : {}),
        },
        signingKey,
      });
    } catch (err) {
      if (err instanceof SelectiveDisclosurePointerError) {
        throw new BadRequestException(err.message);
      }
      throw err;
    }

    // Step 3: Persist credential (+ atomic quota reservation & optional pre-revocation bit flip)
    // in a minimal write-only transaction. Public-code collisions retry only this insert step.
    let created!: IssuedCredentialIssuerRecord;
    let reservation: Awaited<ReturnType<BillingService["reserveCredentialsQuota"]>> | null = null;
    const MAX_PUBLIC_CODE_ATTEMPTS = 4; // Initial attempt + up to 3 collision retries (F031 §3.2)

    for (let attempt = 0; attempt < MAX_PUBLIC_CODE_ATTEMPTS; attempt += 1) {
      const publicCode = generatePublicCode(12);
      reservation = null;
      try {
        created = await this.prisma.$transaction(async (tx) => {
          // Re-verify preventDuplicateRecipientEmail inside tx (row-locking Achievement to
          // eliminate intra-chunk batch races without raw SQL, F043 §4.10).
          if (
            preventDuplicateRecipientEmail &&
            achievementRow &&
            typeof this.issuedCredentialRepository.existsActiveLiveForRecipient === "function"
          ) {
            if (tx.achievement && typeof tx.achievement.update === "function") {
              await tx.achievement.update({
                where: { id: achievementRow.id },
                data: { preventDuplicateRecipientEmail: true },
                select: { id: true },
              });
            }
            const duplicateExists =
              await this.issuedCredentialRepository.existsActiveLiveForRecipient(
                organizationId,
                workspaceId,
                achievementRow.id,
                recipientEmailHash,
                tx,
              );
            if (duplicateExists) {
              throw new ConflictException({
                code: "DUPLICATE_RECIPIENT_CREDENTIAL",
                message:
                  "An active credential for this achievement has already been issued to this recipient email in this workspace.",
              });
            }
          }

          if (!options?.skipQuotaReservation) {
            if (isTest) {
              if (typeof this.billingService.reserveTestCredentialsQuota === "function") {
                await this.billingService.reserveTestCredentialsQuota(tx, organizationId, 1);
              }
            } else {
              reservation = await this.billingService.reserveCredentialsQuota(
                tx,
                organizationId,
                1,
                `issue:${credentialId}`,
              );
            }
          }

          if (isPreRevoked && revocationSlot) {
            await this.statusListService.setBit(
              tx,
              revocationSlot.statusListId,
              revocationSlot.statusListIndex,
              true,
              organizationId,
              statusListSigningKey,
            );
          }

          return this.issuedCredentialRepository.create(
            {
              id: credentialId,
              publicCode,
              organizationId,
              workspaceId,
              signingKeyId: signingKey.keyId,
              issuerDid: signingKey.issuerDid,
              standardType: standardType as CredentialStandard,
              proofFormat: envelope.proofFormat ?? "DATA_INTEGRITY",
              cryptosuite: envelope.cryptosuite ?? resolvedCryptosuite,
              mandatoryPointersJson:
                envelope.mandatoryPointers && envelope.mandatoryPointers.length > 0
                  ? (envelope.mandatoryPointers as unknown as Prisma.InputJsonValue)
                  : Prisma.JsonNull,
              statusMode: resolvedStatusMode,
              status: isPreRevoked ? "REVOKED" : "ACTIVE",
              visibility: resolvedVisibility,
              revision: 1,
              recipientName: dto.recipientName.trim(),
              recipientEmail: normalizedEmail,
              recipientEmailHash,
              identitySalt: envelope.identitySalt,
              achievementName: resolvedAchievementName,
              achievementDescription: resolvedAchievementDescription,
              achievementCriteriaNarrative: resolvedCriteriaNarrative,
              achievementImageUrl: achievementImageUrl ?? null,
              achievementType: resolvedAchievementType,
              achievementMetadataJson: resolvedAchievementMeta
                ? (resolvedAchievementMeta as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              subjectMetadataJson: resolvedSubjectMeta
                ? (resolvedSubjectMeta as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              evidenceJson: dto.evidence
                ? (dto.evidence as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              customFieldsJson: dto.customFields
                ? (dto.customFields as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              signedPayloadJson: envelope.signedPayloadJson
                ? (envelope.signedPayloadJson as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              signedPayloadCompact: envelope.signedPayloadCompact ?? null,
              publicSignedPayloadJson: envelope.publicSignedPayloadJson
                ? (envelope.publicSignedPayloadJson as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              proofSummaryJson: envelope.proofSummaryJson as Prisma.InputJsonValue,
              designSnapshotJson: designSnapshot
                ? (designSnapshot as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
              statusListId: revocationSlot?.statusListId ?? null,
              statusListIndex: revocationSlot?.statusListIndex ?? null,
              suspensionStatusListId: suspensionSlot?.statusListId ?? null,
              suspensionStatusListIndex: suspensionSlot?.statusListIndex ?? null,
              issuedAt: historical.issuedAt,
              validFrom: effectiveValidFrom,
              expiresAt: effectiveExpiresAt,
              revokedAt: historical.revokedAt,
              revocationReason: historical.revocationReason,
              achievementId: achievementRow?.id ?? requestedAchievementId ?? null,
              certificateDesignId: resolvedCertDesignId,
              badgeDesignId: resolvedBadgeDesignId,
              batchId: options?.batchId ?? null,
              externalId: historical.externalId,
              isTest,
              sendRecipientEmail,
            },
            tx,
          );
        }, INTERACTIVE_TX_OPTIONS);
        break;
      } catch (err) {
        if (isPublicCodeUniqueViolation(err) && attempt < MAX_PUBLIC_CODE_ATTEMPTS - 1) {
          continue;
        }
        // Concurrent P2002 unique violation on issued_credentials_active_workspace_external_id_uidx
        if (
          historical.externalId &&
          typeof err === "object" &&
          err !== null &&
          "code" in err &&
          (err as { code?: string }).code === "P2002"
        ) {
          const winning = await this.issuedCredentialRepository.findActiveByExternalIdInWorkspace(
            organizationId,
            workspaceId,
            historical.externalId,
          );
          if (winning) {
            if (winning.isTest !== isTest) {
              throw new ConflictException(
                `externalId "${historical.externalId}" already exists in this workspace with a different mode (isTest=${String(winning.isTest)}).`,
              );
            }
            const portalOrigin = await this.resolvePortalOrigin(organizationId, workspaceId);
            return { credential: this.toIssuerDto(winning, portalOrigin), deduplicated: true };
          }
        }
        throw err;
      }
    }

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

    this.metricsService?.recordCredentialIssued(created.standardType, isTest);

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.CREDENTIAL_ISSUED,
      resourceType: "credential",
      resourceId: created.id,
      metadata: {
        standardType: created.standardType,
        isTest,
        batchId: created.batchId,
        achievementId: created.achievementId,
        certificateDesignId: created.certificateDesignId,
        badgeDesignId: created.badgeDesignId,
      },
    });

    const portalOrigin = await this.resolvePortalOrigin(organizationId, workspaceId);
    return { credential: this.toIssuerDto(created, portalOrigin), deduplicated: false };
  }

  async listCredentials(
    organizationId: string,
    workspaceId: string,
    query: ListCredentialsQueryDto,
    isTestFilter?: boolean,
  ): Promise<PaginatedCredentialsDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const hasExternalId =
      query.hasExternalId === "true" ? true : query.hasExternalId === "false" ? false : undefined;
    const resolvedIsTest =
      isTestFilter !== undefined
        ? isTestFilter
        : query.isTest === "true"
          ? true
          : query.isTest === "false"
            ? false
            : undefined;

    const [{ items, total }, portalOrigin] = await Promise.all([
      this.issuedCredentialRepository.listInWorkspace({
        organizationId,
        workspaceId,
        page,
        limit,
        status: query.status,
        q: query.q,
        isTest: resolvedIsTest,
        achievementId: query.achievementId,
        batchId: query.batchId,
        externalId: query.externalId,
        hasExternalId,
      }),
      this.resolvePortalOrigin(organizationId, workspaceId),
    ]);

    const artifactsByCredentialId =
      this.issuedCredentialArtifactRepository && items.length > 0
        ? await this.issuedCredentialArtifactRepository.listByCredentialIds(
            organizationId,
            items.map((r) => r.id),
            { workspaceId },
          )
        : new Map<string, IssuedCredentialArtifactRecord[]>();

    return {
      items: items.map((row) =>
        this.toIssuerDto(row, portalOrigin, artifactsByCredentialId.get(row.id)),
      ),
      total,
      page,
      limit,
    };
  }

  async listCredentialsCursor(
    organizationId: string,
    workspaceId: string,
    query: V1ListCredentialsQueryDto,
    isTestFilter?: boolean,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<IssuedCredentialDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "crd");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const hasExternalId =
      query.hasExternalId === "true" ? true : query.hasExternalId === "false" ? false : undefined;
    const resolvedIsTest =
      isTestFilter !== undefined
        ? isTestFilter
        : query.isTest === "true"
          ? true
          : query.isTest === "false"
            ? false
            : undefined;

    const [rows, portalOrigin] = await Promise.all([
      this.issuedCredentialRepository.listInWorkspaceCursor({
        organizationId,
        workspaceId,
        limit,
        cursor,
        status: query.status,
        q: query.q,
        isTest: resolvedIsTest,
        achievementId: query.achievementId,
        batchId: query.batchId,
        externalId: query.externalId,
        hasExternalId,
      }),
      this.resolvePortalOrigin(organizationId, workspaceId),
    ]);

    const pageRows = rows.slice(0, limit);
    const artifactsByCredentialId =
      this.issuedCredentialArtifactRepository && pageRows.length > 0
        ? await this.issuedCredentialArtifactRepository.listByCredentialIds(
            organizationId,
            pageRows.map((r) => r.id),
            { workspaceId },
          )
        : new Map<string, IssuedCredentialArtifactRecord[]>();

    return finalizeKeysetPage(rows, limit, (row) =>
      this.toIssuerDto(row, portalOrigin, artifactsByCredentialId.get(row.id)),
    );
  }

  async getCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialDto> {
    const [row, portalOrigin] = await Promise.all([
      this.issuedCredentialRepository.findIssuerByIdInWorkspace(
        organizationId,
        workspaceId,
        credentialId,
        this.prisma,
        isTestFilter,
      ),
      this.resolvePortalOrigin(organizationId, workspaceId),
    ]);
    if (!row) {
      throw new NotFoundException("Credential not found.");
    }
    const artifacts = this.issuedCredentialArtifactRepository
      ? await this.issuedCredentialArtifactRepository.listByCredentialId(organizationId, row.id, {
          workspaceId,
        })
      : undefined;
    return this.toIssuerDto(row, portalOrigin, artifacts);
  }

  async listCredentialEmailDeliveries(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
  ): Promise<{ items: EmailDeliverySummaryDto[] }> {
    const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      organizationId,
      workspaceId,
      credentialId,
    );
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }
    if (!this.emailDeliveryRepository) {
      return { items: [] };
    }
    const rows = await this.emailDeliveryRepository.listSummaryByCredentialId(
      organizationId,
      credential.id,
      100,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        kind: row.kind as EmailDeliveryKindKey,
        provider: row.provider,
        status: row.status as EmailDeliveryStatusKey,
        bounceType: row.bounceType,
        bounceReason: row.bounceReason,
        errorSummary: row.errorSummary,
        sentAt: row.sentAt ? row.sentAt.toISOString() : null,
        deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
        openedAt: row.openedAt ? row.openedAt.toISOString() : null,
        clickedAt: row.clickedAt ? row.clickedAt.toISOString() : null,
        bouncedAt: row.bouncedAt ? row.bouncedAt.toISOString() : null,
        complainedAt: row.complainedAt ? row.complainedAt.toISOString() : null,
        createdAt: row.createdAt.toISOString(),
      })),
    };
  }

  async getPublicCredential(
    credentialIdOrCode: string,
    verifiedCustomHost?: string | null,
    verifiedCustomOrgId?: string | null,
    verifiedCustomWorkspaceId?: string | null,
  ): Promise<PublicCredentialResponseDto> {
    const row = await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!row) {
      throw new NotFoundException("Credential not found.");
    }
    if (verifiedCustomOrgId && row.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Credential not found.");
    }
    if (verifiedCustomWorkspaceId && row.workspaceId !== verifiedCustomWorkspaceId) {
      throw new NotFoundException("Credential not found.");
    }
    const visibility = (row.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }
    const [portalOrigin, artifacts] = await Promise.all([
      this.portalUrlService
        ? this.portalUrlService.resolvePortalOrigin(
            row.organizationId,
            verifiedCustomHost,
            row.workspaceId,
          )
        : Promise.resolve(this.getFallbackPortalOrigin()),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(row.organizationId, row.id, {
            workspaceId: row.workspaceId,
            excludeOwnerOnly: true,
          })
        : Promise.resolve(undefined),
    ]);
    return this.toPublicDto(row, portalOrigin, artifacts);
  }

  async getPublicCredentialAchievementWithPolicy(
    credentialIdOrCode: string,
    verifiedCustomOrgId?: string | null,
    verifiedCustomWorkspaceId?: string | null,
  ): Promise<{
    achievement: Record<string, unknown>;
    visibility: CredentialVisibility;
    organizationId: string;
    workspaceId: string;
    achievementId: string | null;
  }> {
    const row = await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!row) {
      throw new NotFoundException("Credential achievement not found.");
    }
    if (verifiedCustomOrgId && row.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Credential achievement not found.");
    }
    if (verifiedCustomWorkspaceId && row.workspaceId !== verifiedCustomWorkspaceId) {
      throw new NotFoundException("Credential achievement not found.");
    }
    const visibility = (row.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }
    // F039 §4.4: Always read from fail-closed public payload (never base proof signedPayloadJson)
    const payload = resolvePublicSignedPayloadOrThrow(row);
    const subject = asRecord(payload?.credentialSubject);
    const achievement = asRecord(subject?.achievement);
    if (!achievement) {
      throw new NotFoundException("Credential achievement not found.");
    }
    return {
      achievement: {
        "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
        ...structuredClone(achievement),
      },
      visibility,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      achievementId: row.achievementId,
    };
  }

  async getPublicCredentialAchievement(
    credentialIdOrCode: string,
    verifiedCustomOrgId?: string | null,
    verifiedCustomWorkspaceId?: string | null,
  ): Promise<Record<string, unknown>> {
    const { achievement } = await this.getPublicCredentialAchievementWithPolicy(
      credentialIdOrCode,
      verifiedCustomOrgId,
      verifiedCustomWorkspaceId,
    );
    return achievement;
  }

  async patchCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    dto: PatchCredentialDto,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialDto> {
    RequestContextStore.patch({ credentialId });
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | null | undefined,
      subjectMetadata: dto.subjectMetadata as AchievementSubjectMetadataDto | null | undefined,
    });

    const [org, workspaceRow, orgEndorsementsRow, existing] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(organizationId, workspaceId)
        : Promise.resolve(null),
      typeof this.organizationRepository.findAttachedEndorsementsById === "function"
        ? this.organizationRepository.findAttachedEndorsementsById(organizationId)
        : Promise.resolve(null),
      this.issuedCredentialRepository.findInternalForPatch(
        organizationId,
        workspaceId,
        credentialId,
        this.prisma,
        isTestFilter,
      ),
    ]);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }
    if (!existing) {
      throw new NotFoundException("Credential not found.");
    }

    if (existing.erasedAt) {
      throw new ConflictException({
        code: "CREDENTIAL_ERASED",
        message: "Cannot update an erased credential.",
      });
    }

    if (existing.status === "REVOKED") {
      throw new ConflictException("Cannot update a revoked credential.");
    }

    if (existing.status === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Cannot update a suspended credential. Reinstate the credential first.",
      });
    }

    if (existing.status !== "ACTIVE") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_PATCHABLE",
        message: `Cannot update a credential in "${existing.status}" status.`,
      });
    }

    const hasDesignSnapshot = Boolean(parseCredentialDesignSnapshot(existing.designSnapshotJson));
    if (dto.reRenderDesignSource === "snapshot" && !hasDesignSnapshot) {
      throw new BadRequestException({
        code: "DESIGN_SNAPSHOT_UNAVAILABLE",
        message: "No design snapshot is stored on this credential.",
      });
    }

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const nextRecipientName =
      dto.recipientName !== undefined ? dto.recipientName.trim() : existing.recipientName;
    const nextRecipientEmail =
      dto.recipientEmail !== undefined
        ? normalizeEmail(dto.recipientEmail)
        : existing.recipientEmail;
    const nextIdentitySalt =
      dto.recipientEmail !== undefined && nextRecipientEmail !== existing.recipientEmail
        ? randomBytes(16).toString("hex")
        : existing.identitySalt;
    const nextAchievementName =
      dto.achievementName !== undefined ? dto.achievementName.trim() : existing.achievementName;
    const nextAchievementDescription =
      dto.achievementDescription !== undefined
        ? dto.achievementDescription.trim()
        : existing.achievementDescription;
    const nextCriteriaNarrative =
      dto.achievementCriteriaNarrative !== undefined
        ? dto.achievementCriteriaNarrative === null
          ? null
          : dto.achievementCriteriaNarrative.trim()
        : existing.achievementCriteriaNarrative;
    const nextImageUrl =
      dto.achievementImageUrl !== undefined
        ? dto.achievementImageUrl
        : existing.achievementImageUrl;
    const nextAchievementImageUrl = resolveAbsoluteCredentialAssetUrl(nextImageUrl, baseOrigin);
    const nextAchievementType =
      dto.achievementType !== undefined
        ? dto.achievementType === null
          ? null
          : dto.achievementType.trim()
        : existing.achievementType;

    const existingAchievementMeta =
      (existing.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const nextAchievementMeta =
      dto.achievementMetadata !== undefined
        ? mergeMetadataObject<AchievementMetadataDto>(
            existingAchievementMeta,
            dto.achievementMetadata as AchievementMetadataDto | null,
          )
        : existingAchievementMeta;

    const existingSubjectMeta =
      (existing.subjectMetadataJson as AchievementSubjectMetadataDto | null) ?? null;
    const nextSubjectMeta =
      dto.subjectMetadata !== undefined
        ? mergeMetadataObject<AchievementSubjectMetadataDto>(
            existingSubjectMeta,
            dto.subjectMetadata as AchievementSubjectMetadataDto | null,
          )
        : existingSubjectMeta;

    const callerTouchedExternalAchievementId =
      dto.achievementMetadata === null ||
      (dto.achievementMetadata !== undefined &&
        Object.prototype.hasOwnProperty.call(dto.achievementMetadata, "externalAchievementId"));
    const existingAchievementId = extractStoredAchievementId(existing.signedPayloadJson);
    const resolvedAchievementId = callerTouchedExternalAchievementId
      ? this.resolveCanonicalAchievementId({
          credentialId: existing.id,
          achievementId: existing.achievementId,
          achievementMetadata: nextAchievementMeta,
        })
      : (existingAchievementId ??
        this.resolveCanonicalAchievementId({
          credentialId: existing.id,
          achievementId: existing.achievementId,
          achievementMetadata: nextAchievementMeta,
        }));

    const nextExpiresAt =
      dto.expiresAt !== undefined
        ? dto.expiresAt === null
          ? null
          : new Date(dto.expiresAt)
        : existing.expiresAt;
    if (nextExpiresAt !== null && Number.isNaN(nextExpiresAt.getTime())) {
      throw new BadRequestException({
        code: "INVALID_VALIDITY_WINDOW",
        message: "expiresAt must be a valid ISO-8601 date-time.",
      });
    }

    const nowMs = Date.now();
    const prevValidFrom = extractStoredValidFrom(
      existing.signedPayloadJson,
      existing.validFrom ?? existing.issuedAt,
    );
    const isFutureScheduled = prevValidFrom.getTime() > nowMs;

    let nextValidFrom: Date;
    if (dto.validFrom !== undefined) {
      const parsedValidFrom = new Date(dto.validFrom);
      if (Number.isNaN(parsedValidFrom.getTime())) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "validFrom must be a valid ISO-8601 date-time.",
        });
      }
      if (isFutureScheduled) {
        // F039 §4.5: While NOT_YET_VALID, allow fixing a mistyped future validFrom to any timestamp
        // >= issuedAt and strictly < nextExpiresAt before the credential activates.
        if (parsedValidFrom.getTime() < existing.issuedAt.getTime()) {
          throw new BadRequestException({
            code: "INVALID_VALIDITY_WINDOW",
            message: "validFrom cannot precede credential issuedAt.",
          });
        }
      } else if (parsedValidFrom.getTime() <= prevValidFrom.getTime()) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "validFrom must be strictly greater than the previous validFrom.",
        });
      }
      if (nextExpiresAt !== null && parsedValidFrom.getTime() >= nextExpiresAt.getTime()) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "validFrom must be strictly before expiresAt.",
        });
      }
      nextValidFrom = parsedValidFrom;
    } else if (isFutureScheduled) {
      // F039 §4.5: Metadata-only patch on a future-dated credential advances revision without
      // pushing validFrom further forward.
      if (nextExpiresAt !== null && prevValidFrom.getTime() >= nextExpiresAt.getTime()) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "Expiration timestamp must be after credential validFrom.",
        });
      }
      nextValidFrom = prevValidFrom;
    } else {
      if (
        dto.expiresAt !== undefined &&
        dto.expiresAt !== null &&
        nextExpiresAt !== null &&
        nextExpiresAt.getTime() <= Math.max(nowMs, prevValidFrom.getTime() + 1)
      ) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "Expiration timestamp must be after credential validFrom.",
        });
      }
      nextValidFrom = await computeNextMonotonicValidFrom({
        previousValidFrom: prevValidFrom,
        expiresAt: nextExpiresAt,
      });
    }

    if (typeof this.billingService.consumeDailySafetyQuota === "function") {
      await this.billingService.consumeDailySafetyQuota(
        organizationId,
        "rerendersPerDay",
        1,
        "sync",
      );
    }

    const rawOrgEndorsements = parseAttachedEndorsementsJson(
      orgEndorsementsRow?.attachedEndorsementsJson,
    );
    let rawAchievementEndorsements: AttachedEndorsementRecord[] = [];
    if (existing.achievementId && this.achievementRepository) {
      const ach = await this.achievementRepository.findPublicById(existing.achievementId);
      rawAchievementEndorsements = parseAttachedEndorsementsJson(ach?.attachedEndorsementsJson);
    }

    const effectiveBranding = resolveEffectiveBranding(org, workspaceRow);
    const issuerProfileUrl = this.portalUrlService
      ? await this.portalUrlService.resolveIssuerProfileUrl(
          organizationId,
          effectiveBranding.issuerWebsiteUrl,
          workspaceId,
        )
      : (sanitizeIssuerProfileUrl(effectiveBranding.issuerWebsiteUrl) ??
        sanitizeIssuerProfileUrl(this.getFallbackPortalOrigin()));
    const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(effectiveBranding.logoUrl, baseOrigin);

    const nextEvidence =
      dto.evidence !== undefined
        ? dto.evidence
        : ((existing.evidenceJson as CredentialEvidenceItem[] | null) ?? null);
    const nextCustomFields =
      dto.customFields !== undefined
        ? dto.customFields
        : ((existing.customFieldsJson as Record<string, string | number | boolean> | null) ?? null);

    const existingCryptosuite: CredentialCryptosuiteKey =
      existing.cryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022";
    const existingMandatoryPointers = Array.isArray(existing.mandatoryPointersJson)
      ? existing.mandatoryPointersJson.filter((p): p is string => typeof p === "string")
      : undefined;
    const patchAlgorithm = existingCryptosuite === "ecdsa-sd-2023" ? "P-256" : "Ed25519";

    const provider = this.credentialStandardManager.getProvider(
      existing.standardType as CredentialStandardKey,
    );

    // F039 §4.3 & §4.5: Resolve signing material & execute KMS + RDFC-1.0 signing strictly OUTSIDE
    // any DB transaction, preserving original issuerDid for OB-30 §10 (id, issuer.id) continuity.
    const { material: signingKey, didFallbackUsed } =
      await this.signingKeyService.getSigningMaterialForDid(
        organizationId,
        existing.issuerDid,
        undefined,
        patchAlgorithm,
        workspaceId,
      );

    const statusEntries: CredentialStatusEntryInput[] = [];
    if (existing.statusListId !== null && existing.statusListIndex !== null) {
      const revocationListUrl = this.statusListService.buildStatusListUrl(
        org.id,
        existing.statusListId,
      );
      statusEntries.push({
        id: `${revocationListUrl}#${existing.statusListIndex}`,
        statusListCredential: revocationListUrl,
        statusListIndex: String(existing.statusListIndex),
        statusPurpose: "revocation",
      });
    }
    if (existing.suspensionStatusListId !== null && existing.suspensionStatusListIndex !== null) {
      const suspensionListUrl = this.statusListService.buildStatusListUrl(
        org.id,
        existing.suspensionStatusListId,
      );
      statusEntries.push({
        id: `${suspensionListUrl}#${existing.suspensionStatusListIndex}`,
        statusListCredential: suspensionListUrl,
        statusListIndex: String(existing.suspensionStatusListIndex),
        statusPurpose: "suspension",
      });
    }
    const credentialUri = this.buildPublicCredentialUrl(existing.id);

    const matchedOrgEndorsements = filterAttachedEndorsementsForTarget(
      rawOrgEndorsements,
      signingKey.issuerDid,
    );
    const matchedAchievementEndorsements = filterAttachedEndorsementsForTarget(
      rawAchievementEndorsements,
      resolvedAchievementId,
    );

    const envelope = await provider.sign({
      credentialId: existing.id,
      credentialUri,
      refreshServiceUrl: credentialUri,
      cryptosuite: existingCryptosuite,
      ...(existingMandatoryPointers
        ? {
            mandatoryPointers: existingMandatoryPointers,
            ignoreMissingMandatoryPointers: true,
          }
        : {}),
      issuer: {
        did: signingKey.issuerDid,
        name: effectiveBranding.displayName,
        ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
        ...(issuerImageUrl ? { imageUrl: issuerImageUrl } : {}),
        ...(matchedOrgEndorsements.length > 0 ? { endorsements: matchedOrgEndorsements } : {}),
      },
      subject: {
        recipientName: nextRecipientName,
        recipientEmail: nextRecipientEmail,
        identitySalt: nextIdentitySalt,
        achievementId: resolvedAchievementId,
        achievementName: nextAchievementName,
        achievementDescription: nextAchievementDescription,
        ...(nextCriteriaNarrative ? { achievementCriteriaNarrative: nextCriteriaNarrative } : {}),
        ...(nextAchievementImageUrl ? { achievementImageUrl: nextAchievementImageUrl } : {}),
        ...(nextAchievementType ? { achievementType: nextAchievementType } : {}),
        ...(nextAchievementMeta ? { achievementMetadata: nextAchievementMeta } : {}),
        ...(nextSubjectMeta ? { subjectMetadata: nextSubjectMeta } : {}),
        ...(matchedAchievementEndorsements.length > 0
          ? { achievementEndorsements: matchedAchievementEndorsements }
          : {}),
        awardedAt: existing.issuedAt,
        issuedAt: existing.issuedAt,
        validFrom: nextValidFrom,
        ...(nextExpiresAt ? { expiresAt: nextExpiresAt } : {}),
        statusEntries,
        ...(nextCustomFields ? { customFields: nextCustomFields } : {}),
        ...(nextEvidence ? { evidence: nextEvidence } : {}),
      },
      signingKey,
    });

    const emailChanged = nextRecipientEmail !== existing.recipientEmail;
    const resolvedDesignSource: ReRenderDesignSource =
      dto.reRenderDesignSource ?? (hasDesignSnapshot ? "snapshot" : "live");

    const updatedRow = await this.prisma.$transaction(
      async (tx) => {
        const row = await this.issuedCredentialRepository.updatePatchedCas(
          {
            id: existing.id,
            organizationId,
            workspaceId,
            expectedRevision: existing.revision,
          },
          {
            signingKeyId: signingKey.keyId,
            issuerDid: signingKey.issuerDid,
            proofFormat: envelope.proofFormat ?? existing.proofFormat ?? "DATA_INTEGRITY",
            revision: existing.revision + 1,
            ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
            recipientName: nextRecipientName,
            recipientEmail: nextRecipientEmail,
            recipientEmailHash: sha256Hex(nextRecipientEmail),
            identitySalt: envelope.identitySalt,
            achievementName: nextAchievementName,
            achievementDescription: nextAchievementDescription,
            achievementCriteriaNarrative: nextCriteriaNarrative,
            achievementImageUrl: nextImageUrl,
            achievementType: nextAchievementType,
            achievementMetadataJson: nextAchievementMeta
              ? (nextAchievementMeta as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            subjectMetadataJson: nextSubjectMeta
              ? (nextSubjectMeta as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            evidenceJson: nextEvidence
              ? (nextEvidence as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            customFieldsJson: nextCustomFields
              ? (nextCustomFields as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            mandatoryPointersJson:
              envelope.mandatoryPointers && envelope.mandatoryPointers.length > 0
                ? (envelope.mandatoryPointers as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
            signedPayloadJson: envelope.signedPayloadJson
              ? (envelope.signedPayloadJson as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            signedPayloadCompact: envelope.signedPayloadCompact ?? null,
            publicSignedPayloadJson: envelope.publicSignedPayloadJson
              ? (envelope.publicSignedPayloadJson as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            proofSummaryJson: envelope.proofSummaryJson as Prisma.InputJsonValue,
            validFrom: nextValidFrom,
            expiresAt: nextExpiresAt,
            ...(emailChanged ? { claimedAt: null } : {}),
          },
          tx,
        );

        if (!row) {
          throw new ConflictException({
            code: "CREDENTIAL_CONFLICT",
            message:
              "Credential was modified, revoked, suspended, or erased concurrently. Retry with latest revision.",
          });
        }

        if (emailChanged && this.learnerVisibilityRepository) {
          await this.learnerVisibilityRepository.deleteAllForCredential(existing.id, tx);
        }

        return row;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (this.credentialAssetLifecycle) {
      await this.credentialAssetLifecycle.onCredentialPatched({
        organizationId,
        workspaceId,
        credentialId: updatedRow.id,
        revision: updatedRow.revision,
        designSource: resolvedDesignSource,
      });
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.CREDENTIAL_PATCHED,
      resourceType: "credential",
      resourceId: updatedRow.id,
      metadata: {
        revision: updatedRow.revision,
        designSource: resolvedDesignSource,
        fieldsChanged: Object.keys(dto).filter(
          (k) => (dto as Record<string, unknown>)[k] !== undefined,
        ),
        ...(didFallbackUsed
          ? {
              issuerDidFallbackWarning: true,
              previousIssuerDid: existing.issuerDid,
              fallbackIssuerDid: signingKey.issuerDid,
            }
          : {}),
      },
    });

    const [portalOrigin, artifacts] = await Promise.all([
      this.resolvePortalOrigin(organizationId, workspaceId),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(
            organizationId,
            updatedRow.id,
            { workspaceId },
          )
        : Promise.resolve(undefined),
    ]);
    return this.toIssuerDto(updatedRow, portalOrigin, artifacts);
  }

  /**
   * Explicit dual-artifact re-render trigger (F031 §4.3).
   * Defaults to `"live"` (picks up latest DesignTemplate edits) or `"snapshot"` (replays
   * frozen issuance-time design configuration).
   */
  async reRenderCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    dto: ReRenderCredentialDto = {},
    options?: { isTestFilter?: boolean; actorUserId?: string | null },
  ): Promise<ReRenderCredentialResponseDto> {
    RequestContextStore.patch({ credentialId });
    const existing = await this.issuedCredentialRepository.findInternalForPatch(
      organizationId,
      workspaceId,
      credentialId,
      this.prisma,
      options?.isTestFilter,
    );
    if (!existing) {
      throw new NotFoundException("Credential not found.");
    }
    if (existing.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Cannot re-render a revoked credential.",
      });
    }
    if (existing.status === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Cannot re-render a suspended credential. Reinstate the credential first.",
      });
    }
    if (existing.erasedAt !== null) {
      throw new ConflictException({
        code: "CREDENTIAL_ERASED",
        message: "Cannot re-render a credential that has been erased under GDPR.",
      });
    }

    const designSource: ReRenderDesignSource = dto.designSource ?? "live";
    if (
      designSource === "snapshot" &&
      !parseCredentialDesignSnapshot(existing.designSnapshotJson)
    ) {
      throw new BadRequestException({
        code: "DESIGN_SNAPSHOT_UNAVAILABLE",
        message: "No design snapshot is stored on this credential.",
      });
    }

    if (typeof this.billingService.consumeDailySafetyQuota === "function") {
      await this.billingService.consumeDailySafetyQuota(
        organizationId,
        "rerendersPerDay",
        1,
        "sync",
      );
    }

    let jobId: string;
    let temporalWorkflowId: string;
    if (this.credentialAssetLifecycle?.requestManualReRender) {
      const dispatched = await this.credentialAssetLifecycle.requestManualReRender({
        organizationId,
        workspaceId,
        credentialId: existing.id,
        revision: existing.revision,
        isTest: existing.isTest,
        achievementName: existing.achievementName,
        designSource,
        actorUserId: options?.actorUserId ?? null,
      });
      jobId = dispatched.jobId;
      temporalWorkflowId = dispatched.temporalWorkflowId;
    } else {
      jobId = generatePrefixedId("job");
      temporalWorkflowId = `re-render-credential:${existing.id}:r${existing.revision}:${jobId}`;
    }

    return {
      credentialId: existing.id,
      jobId,
      temporalWorkflowId,
      designSource,
      status: "QUEUED",
    };
  }

  /**
   * Decoupled Revocation (CONSTITUTION.md Law #5):
   * Sets status = "REVOKED", revokedAt, revocationReason, flips Bitstring bit to 1,
   * and NEVER touches deletedAt.
   */
  async revokeCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    reason: string,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialDto> {
    RequestContextStore.patch({ credentialId });
    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      throw new BadRequestException("Revocation reason must not be empty.");
    }

    const existingPrecheck = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      organizationId,
      workspaceId,
      credentialId,
      undefined,
      isTestFilter,
    );
    if (!existingPrecheck) {
      throw new NotFoundException("Credential not found.");
    }
    if (
      existingPrecheck.statusMode === "SUSPENSION_ONLY" ||
      existingPrecheck.statusMode === "NONE" ||
      existingPrecheck.statusListId === null ||
      existingPrecheck.statusListIndex === null
    ) {
      throw new BadRequestException({
        code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
        message:
          "This credential was issued in a status mode that does not support permanent revocation.",
      });
    }
    if (existingPrecheck.status === "REVOKED") {
      throw new ConflictException("Credential is already revoked.");
    }

    const statusListSigningKey = await this.signingKeyService.getPlatformSigningMaterial(
      organizationId,
      undefined,
      "Ed25519",
    );

    const revoked = await this.prisma.$transaction(
      async (tx) => {
        const existing = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
          organizationId,
          workspaceId,
          credentialId,
          tx,
          isTestFilter,
        );
        if (!existing) {
          throw new NotFoundException("Credential not found.");
        }

        if (
          existing.statusMode === "SUSPENSION_ONLY" ||
          existing.statusMode === "NONE" ||
          existing.statusListId === null ||
          existing.statusListIndex === null
        ) {
          throw new BadRequestException({
            code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
            message:
              "This credential was issued in a status mode that does not support permanent revocation.",
          });
        }

        if (existing.status === "REVOKED") {
          throw new ConflictException("Credential is already revoked.");
        }

        const updated = await this.issuedCredentialRepository.markRevoked(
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

    if (this.credentialAssetLifecycle) {
      await this.credentialAssetLifecycle.onCredentialRevoked({
        organizationId,
        workspaceId,
        credentialId: revoked.id,
        reason: trimmedReason,
      });
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.CREDENTIAL_REVOKED,
      resourceType: "credential",
      resourceId: revoked.id,
      metadata: {
        reason: trimmedReason,
      },
    });

    const [portalOrigin, artifacts] = await Promise.all([
      this.resolvePortalOrigin(organizationId, workspaceId),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(organizationId, revoked.id, {
            workspaceId,
          })
        : Promise.resolve(undefined),
    ]);
    return this.toIssuerDto(revoked, portalOrigin, artifacts);
  }

  /**
   * Reversible Credential Suspension (F032 §4.2, CONSTITUTION.md Law #5):
   * Atomically sets status = "SUSPENDED", suspendedAt, suspensionReason, flips suspension
   * Bitstring bit 0 -> 1, triggers webhooks + audit log, and NEVER touches deletedAt.
   */
  async suspendCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    reason?: string,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialDto> {
    RequestContextStore.patch({ credentialId });
    const trimmedReason = reason?.trim() ? reason.trim() : null;

    const existingPrecheck = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      organizationId,
      workspaceId,
      credentialId,
      undefined,
      isTestFilter,
    );
    if (!existingPrecheck) {
      throw new NotFoundException("Credential not found.");
    }
    if (
      existingPrecheck.statusMode === "REVOCATION_ONLY" ||
      existingPrecheck.statusMode === "NONE" ||
      existingPrecheck.suspensionStatusListId === null ||
      existingPrecheck.suspensionStatusListIndex === null
    ) {
      throw new BadRequestException({
        code: "CREDENTIAL_SUSPENSION_UNSUPPORTED",
        message: "This credential was issued in a status mode that does not support suspension.",
      });
    }
    if (existingPrecheck.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_ALREADY_REVOKED",
        message: "Cannot suspend a credential that has already been permanently revoked.",
      });
    }
    if (existingPrecheck.status === "SUSPENDED") {
      const [portalOrigin, artifacts] = await Promise.all([
        this.resolvePortalOrigin(organizationId, workspaceId),
        this.issuedCredentialArtifactRepository
          ? this.issuedCredentialArtifactRepository.listByCredentialId(
              organizationId,
              existingPrecheck.id,
              { workspaceId },
            )
          : Promise.resolve(undefined),
      ]);
      return this.toIssuerDto(existingPrecheck, portalOrigin, artifacts);
    }

    const precheckNow = new Date();
    if (
      existingPrecheck.status === "PENDING" ||
      existingPrecheck.status === "PROCESSING" ||
      existingPrecheck.status === "FAILED" ||
      existingPrecheck.status === "EXPIRED" ||
      (existingPrecheck.expiresAt !== null &&
        existingPrecheck.expiresAt.getTime() <= precheckNow.getTime())
    ) {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_SUSPENDABLE",
        message: "Credential cannot be suspended in its current state.",
      });
    }

    const statusListSigningKey = await this.signingKeyService.getPlatformSigningMaterial(
      organizationId,
      undefined,
      "Ed25519",
    );

    const result = await this.prisma.$transaction(
      async (tx) => {
        const existing = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
          organizationId,
          workspaceId,
          credentialId,
          tx,
          isTestFilter,
        );
        if (!existing) {
          throw new NotFoundException("Credential not found.");
        }

        if (
          existing.statusMode === "REVOCATION_ONLY" ||
          existing.statusMode === "NONE" ||
          existing.suspensionStatusListId === null ||
          existing.suspensionStatusListIndex === null
        ) {
          throw new BadRequestException({
            code: "CREDENTIAL_SUSPENSION_UNSUPPORTED",
            message:
              "This credential was issued in a status mode that does not support suspension.",
          });
        }

        if (existing.status === "REVOKED") {
          throw new ConflictException({
            code: "CREDENTIAL_ALREADY_REVOKED",
            message: "Cannot suspend a credential that has already been permanently revoked.",
          });
        }

        if (existing.status === "SUSPENDED") {
          return { row: existing, alreadySuspended: true };
        }

        const now = new Date();
        if (
          existing.status === "PENDING" ||
          existing.status === "PROCESSING" ||
          existing.status === "FAILED" ||
          existing.status === "EXPIRED" ||
          (existing.expiresAt !== null && existing.expiresAt.getTime() <= now.getTime())
        ) {
          throw new ConflictException({
            code: "CREDENTIAL_NOT_SUSPENDABLE",
            message: "Credential cannot be suspended in its current state.",
          });
        }

        const updated = await this.issuedCredentialRepository.markSuspended(
          existing.id,
          now,
          trimmedReason,
          tx,
        );

        await this.statusListService.setBit(
          tx,
          existing.suspensionStatusListId,
          existing.suspensionStatusListIndex,
          true,
          organizationId,
          statusListSigningKey,
        );
        return { row: updated, alreadySuspended: false };
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    if (!result.alreadySuspended) {
      await this.credentialAssetLifecycle?.onCredentialSuspended?.({
        organizationId,
        workspaceId,
        credentialId: result.row.id,
        reason: trimmedReason,
      });

      await this.auditLogService?.recordBestEffort({
        organizationId,
        workspaceId,
        action: AUDIT_ACTIONS.CREDENTIAL_SUSPENDED,
        resourceType: "credential",
        resourceId: result.row.id,
        metadata: {
          reason: trimmedReason,
        },
      });
    }

    const [portalOrigin, artifacts] = await Promise.all([
      this.resolvePortalOrigin(organizationId, workspaceId),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(
            organizationId,
            result.row.id,
            { workspaceId },
          )
        : Promise.resolve(undefined),
    ]);
    return this.toIssuerDto(result.row, portalOrigin, artifacts);
  }

  /**
   * Reversible Credential Reinstatement (F032 §4.2, CONSTITUTION.md Law #5):
   * Atomically sets status = "ACTIVE", clears suspendedAt/suspensionReason, flips suspension
   * Bitstring bit 1 -> 0, triggers webhooks + audit log, and NEVER touches deletedAt.
   */
  async reinstateCredential(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    isTestFilter?: boolean,
  ): Promise<IssuedCredentialDto> {
    RequestContextStore.patch({ credentialId });

    const existingPrecheck = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      organizationId,
      workspaceId,
      credentialId,
      undefined,
      isTestFilter,
    );
    if (!existingPrecheck) {
      throw new NotFoundException("Credential not found.");
    }
    if (existingPrecheck.status === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_ALREADY_REVOKED",
        message: "Cannot reinstate a credential that has been permanently revoked.",
      });
    }
    if (existingPrecheck.status !== "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_SUSPENDED",
        message: "Credential is not currently suspended.",
      });
    }
    if (
      existingPrecheck.suspensionStatusListId === null ||
      existingPrecheck.suspensionStatusListIndex === null
    ) {
      throw new BadRequestException({
        code: "CREDENTIAL_SUSPENSION_UNSUPPORTED",
        message: "Credential does not have an associated suspension status list.",
      });
    }

    const statusListSigningKey = await this.signingKeyService.getPlatformSigningMaterial(
      organizationId,
      undefined,
      "Ed25519",
    );

    const reinstated = await this.prisma.$transaction(
      async (tx) => {
        const existing = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
          organizationId,
          workspaceId,
          credentialId,
          tx,
          isTestFilter,
        );
        if (!existing) {
          throw new NotFoundException("Credential not found.");
        }

        if (existing.status === "REVOKED") {
          throw new ConflictException({
            code: "CREDENTIAL_ALREADY_REVOKED",
            message: "Cannot reinstate a credential that has been permanently revoked.",
          });
        }

        if (existing.status !== "SUSPENDED") {
          throw new ConflictException({
            code: "CREDENTIAL_NOT_SUSPENDED",
            message: "Credential is not currently suspended.",
          });
        }

        if (
          existing.suspensionStatusListId === null ||
          existing.suspensionStatusListIndex === null
        ) {
          throw new BadRequestException({
            code: "CREDENTIAL_SUSPENSION_UNSUPPORTED",
            message: "Credential does not have an associated suspension status list.",
          });
        }

        const updated = await this.issuedCredentialRepository.markReinstated(
          existing.id,
          new Date(),
          tx,
        );

        await this.statusListService.setBit(
          tx,
          existing.suspensionStatusListId,
          existing.suspensionStatusListIndex,
          false,
          organizationId,
          statusListSigningKey,
        );
        return updated;
      },
      { maxWait: 10_000, timeout: 15_000 },
    );

    await this.credentialAssetLifecycle?.onCredentialReinstated?.({
      organizationId,
      workspaceId,
      credentialId: reinstated.id,
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.CREDENTIAL_REINSTATED,
      resourceType: "credential",
      resourceId: reinstated.id,
      metadata: {},
    });

    const [portalOrigin, artifacts] = await Promise.all([
      this.resolvePortalOrigin(organizationId, workspaceId),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(
            organizationId,
            reinstated.id,
            { workspaceId },
          )
        : Promise.resolve(undefined),
    ]);
    return this.toIssuerDto(reinstated, portalOrigin, artifacts);
  }
}
