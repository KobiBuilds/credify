import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  BRAND_HEX_COLOR_REGEX,
  generatePrefixedId,
  getContrastingTextColor,
  type AchievementMetadataDto,
  type AchievementSubjectMetadataDto,
  type ApiKeyModeValue,
  type BatchStatusValue,
  type CredentialCryptosuiteKey,
  type CredentialStatusMode,
  type CredentialVisibility,
  type CursorPaginatedResponseDto,
  type DryRunCredentialResponseDto,
  type EmailSuppressionReasonValue,
  type EnqueueBatchResponseDto,
  type IssuanceBatchDto,
  type IssuanceBatchErrorItem,
  type IssuedCredentialDto,
  type ReRenderCredentialResponseDto,
  type RenderWarningDto,
  type ResendCredentialEmailResponseDto,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import { Prisma, type IssuanceBatch } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  AchievementRepository,
  type AchievementRecord,
} from "../../database/repositories/achievement.repository.js";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../../database/repositories/design-template.repository.js";
import { EmailSuppressionRepository } from "../../database/repositories/email-suppression.repository.js";
import { IssuanceBatchRepository } from "../../database/repositories/issuance-batch.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrgMemberRepository } from "../../database/repositories/org-member.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import type {
  BatchCredentialItemDto,
  BatchIssueCredentialsDto,
} from "../../dtos/b2b/batch-issue-credentials.dto.js";
import type { IssueV1CredentialDto } from "../../dtos/b2b/issue-v1-credential.dto.js";
import type {
  V1ListBatchesQueryDto,
  V1ListCredentialsQueryDto,
} from "../../dtos/b2b/v1-cursor-query.dtos.js";
import { validateObv3RichInputs } from "../../dtos/credentials/obv3-rich.dto.js";
import type { PatchCredentialDto } from "../../dtos/credentials/patch-credential.dto.js";
import type { ReRenderCredentialDto } from "../../dtos/credentials/re-render-credential.dto.js";
import { OBV3_ACHIEVEMENT_SCHEMA_URL } from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { toRenderDesignConfig } from "../../rendering/credential-artifact.service.js";
import {
  CredentialRenderService,
  buildDefaultDesignConfig,
  type RenderDesignConfig,
} from "../../rendering/credential-render.service.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import { buildIssueBatchWorkflowId } from "../../temporal/temporal.contracts.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import {
  EmailVerificationGateService,
  type EmailVerificationActorUser,
} from "../auth/email-verification-gate.service.js";
import { BillingService } from "../billing/billing.service.js";
import { OrganizationSuspendedError } from "../billing/suspension.exceptions.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { EmailVelocityRampService } from "../mail/email-velocity-ramp.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";
import { resolveEffectiveBranding } from "../portal/effective-branding.util.js";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../portal/portal-url.service.js";
import { generateCredentialClaimToken } from "../analytics/claim-token.util.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";

function mergeAchievementAndOverrideMeta(
  base: AchievementMetadataDto | null | undefined,
  override: AchievementMetadataDto | null | undefined,
): AchievementMetadataDto | undefined {
  const merged: Record<string, unknown> = {
    ...(base ? (base as Record<string, unknown>) : {}),
    ...(override ? (override as Record<string, unknown>) : {}),
  };
  return Object.keys(merged).length > 0 ? (merged as AchievementMetadataDto) : undefined;
}

function interpolateEmailSubject(
  template: string | null | undefined,
  vars: { achievementName: string; issuerName: string; recipientName: string },
): string {
  const fallback = `You earned "${vars.achievementName}" from ${vars.issuerName}`;
  if (!template || !template.trim()) {
    return fallback.replace(/[\r\n]+/g, " ");
  }
  const rendered = template
    .replace(/\{\{\s*achievement_name\s*\}\}/g, vars.achievementName)
    .replace(/\{\{\s*issuer_name\s*\}\}/g, vars.issuerName)
    .replace(/\{\{\s*recipient_name\s*\}\}/g, vars.recipientName)
    .replace(/[\r\n]+/g, " ")
    .trim();
  return rendered.length > 0 ? rendered.slice(0, 240) : fallback.replace(/[\r\n]+/g, " ");
}

function interpolateEmailIntroText(
  template: string | null | undefined,
  vars: {
    achievementName: string;
    issuerName: string;
    recipientName: string;
    publicCode: string;
  },
): string | null {
  if (!template || !template.trim()) {
    return null;
  }
  const rendered = template
    .trim()
    .replace(/\{\{\s*recipient_name\s*\}\}/g, vars.recipientName)
    .replace(/\{\{\s*achievement_name\s*\}\}/g, vars.achievementName)
    .replace(/\{\{\s*issuer_name\s*\}\}/g, vars.issuerName)
    .replace(/\{\{\s*public_code\s*\}\}/g, vars.publicCode)
    .trim();
  return rendered.length > 0 ? rendered : null;
}

export interface StoredBatchItem {
  index: number;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  achievementType?: string;
  achievementMetadata?: AchievementMetadataDto;
  subjectMetadata?: AchievementSubjectMetadataDto;
  validFrom?: string;
  statusMode?: CredentialStatusMode;
  visibility?: CredentialVisibility;
  expiresAt?: string | null;
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
  sendRecipientEmail: boolean;
  externalId?: string;
  issuedAt?: string;
  revokedAt?: string;
  revocationReason?: string;
  cryptosuite?: CredentialCryptosuiteKey;
  mandatoryPointers?: string[];
}

@Injectable()
export class B2bCredentialsService {
  private readonly logger = new Logger(B2bCredentialsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly achievementRepository: AchievementRepository,
    private readonly designRepository: DesignTemplateRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly batchRepository: IssuanceBatchRepository,
    private readonly credentialsService: CredentialsService,
    private readonly billingService: BillingService,
    private readonly didService: DidService,
    private readonly renderService: CredentialRenderService,
    private readonly storageService: StorageService,
    private readonly emailService: EmailService,
    private readonly temporalClient: TemporalClientService,
    @Optional()
    private readonly portalUrlService?: PortalUrlService,
    @Optional()
    private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional()
    private readonly asyncJobsService?: AsyncJobsService,
    @Optional()
    private readonly auditLogService?: AuditLogService,
    @Optional()
    private readonly orgStorageAccounting?: OrgStorageAccountingService,
    @Optional()
    private readonly emailVerificationGate?: EmailVerificationGateService,
    @Optional()
    private readonly emailVelocityRampService?: EmailVelocityRampService,
    @Optional()
    private readonly orgMemberRepository?: OrgMemberRepository,
    @Optional()
    private readonly emailSuppressionRepository?: EmailSuppressionRepository,
    @Optional()
    private readonly workspaceRepository?: WorkspaceRepository,
  ) {}

  private async uploadBatchObject(input: {
    organizationId: string;
    key: string;
    body: Buffer;
    enforceQuota?: boolean;
  }): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId: input.organizationId,
        category: "batch",
        enforceQuota: input.enforceQuota,
        key: input.key,
        body: input.body,
        contentType: "application/json",
      });
    } else {
      await this.storageService.upload({
        key: input.key,
        body: input.body,
        contentType: "application/json",
      });
    }
  }

  private async deleteBatchObject(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key).catch(() => undefined);
    } else {
      await this.storageService.delete(key).catch(() => undefined);
    }
  }

  resolveIsTestFlag(requestedIsTest: boolean | undefined, apiKeyMode?: ApiKeyModeValue): boolean {
    if (apiKeyMode === "TEST") {
      if (requestedIsTest === false) {
        throw new BadRequestException(
          "cred_test_* API keys cannot issue LIVE credentials (isTest cannot be false).",
        );
      }
      return true;
    }

    if (apiKeyMode === "LIVE") {
      if (requestedIsTest === true) {
        throw new BadRequestException(
          "cred_live_* API keys cannot issue TEST sandbox credentials (isTest cannot be true).",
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
    if (apiKeyMode === "TEST") {
      return true;
    }
    if (apiKeyMode === "LIVE") {
      return false;
    }
    if (queryIsTest === "true") {
      return true;
    }
    if (queryIsTest === "false") {
      return false;
    }
    return undefined;
  }

  toBatchDto(row: IssuanceBatch): IssuanceBatchDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      achievementId: row.achievementId,
      certificateDesignId: row.certificateDesignId,
      badgeDesignId: row.badgeDesignId,
      status: row.status as BatchStatusValue,
      isTest: row.isTest,
      sourceFileName: row.sourceFileName ?? null,
      totalCount: row.totalCount,
      processedCount: row.processedCount,
      failedCount: row.failedCount,
      temporalWorkflowId: row.temporalWorkflowId,
      errors: Array.isArray(row.errorsJson)
        ? (row.errorsJson as unknown as IssuanceBatchErrorItem[])
        : [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async validateOptionalAdHocDesigns(
    organizationId: string,
    workspaceId: string,
    certificateDesignId?: string | null,
    badgeDesignId?: string | null,
  ): Promise<{
    certificateDesign: DesignTemplateRecord | null;
    badgeDesign: DesignTemplateRecord | null;
  }> {
    const [certDesign, badgeDesign] = await Promise.all([
      certificateDesignId
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            certificateDesignId,
          )
        : Promise.resolve(null),
      badgeDesignId
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            badgeDesignId,
          )
        : Promise.resolve(null),
    ]);

    if (certificateDesignId) {
      if (!certDesign) {
        throw new NotFoundException(
          `Certificate design "${certificateDesignId}" not found in workspace.`,
        );
      }
      if (certDesign.kind !== "CERTIFICATE") {
        throw new BadRequestException(
          `Design "${certDesign.name}" has kind "${certDesign.kind}" but "CERTIFICATE" is required.`,
        );
      }
    }
    if (badgeDesignId) {
      if (!badgeDesign) {
        throw new NotFoundException(`Badge design "${badgeDesignId}" not found in workspace.`);
      }
      if (badgeDesign.kind !== "BADGE") {
        throw new BadRequestException(
          `Design "${badgeDesign.name}" has kind "${badgeDesign.kind}" but "BADGE" is required.`,
        );
      }
    }

    return { certificateDesign: certDesign, badgeDesign };
  }

  private async resolveAchievementAndDesigns(
    organizationId: string,
    workspaceId: string,
    input: {
      achievementId?: string;
      certificateDesignId?: string;
      badgeDesignId?: string;
      achievementName?: string;
      achievementDescription?: string;
      achievementCriteriaNarrative?: string;
      achievementType?: string;
      achievementMetadata?: AchievementMetadataDto;
      cryptosuite?: CredentialCryptosuiteKey;
      mandatoryPointers?: string[];
      statusMode?: CredentialStatusMode;
    },
  ): Promise<{
    achievement: AchievementRecord | null;
    achievementId: string | null;
    certificateDesignId: string | null;
    badgeDesignId: string | null;
    certificateDesignConfig: RenderDesignConfig | null;
    badgeDesignConfig: RenderDesignConfig | null;
    achievementName: string;
    achievementDescription: string;
    achievementCriteriaNarrative?: string;
    achievementType?: string;
    achievementMetadata?: AchievementMetadataDto;
    cryptosuite: CredentialCryptosuiteKey;
    mandatoryPointers?: string[];
    statusMode: CredentialStatusMode;
  }> {
    const [achievement, adHocDesigns] = await Promise.all([
      input.achievementId
        ? this.achievementRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            input.achievementId,
          )
        : Promise.resolve(null),
      this.validateOptionalAdHocDesigns(
        organizationId,
        workspaceId,
        input.certificateDesignId,
        input.badgeDesignId,
      ),
    ]);

    if (input.achievementId && !achievement) {
      throw new NotFoundException(`Achievement "${input.achievementId}" not found in workspace.`);
    }

    const achievementName = input.achievementName?.trim() || achievement?.name;
    const achievementDescription = input.achievementDescription?.trim() || achievement?.description;
    if (!achievementName || !achievementDescription) {
      throw new BadRequestException(
        "achievementName and achievementDescription are required when achievementId is not provided.",
      );
    }

    const resolvedCertDesignId =
      adHocDesigns.certificateDesign?.id ??
      (achievement?.certificateDesign && achievement.certificateDesign.deletedAt === null
        ? achievement.certificateDesignId
        : null);
    const resolvedBadgeDesignId =
      adHocDesigns.badgeDesign?.id ??
      (achievement?.badgeDesign && achievement.badgeDesign.deletedAt === null
        ? achievement.badgeDesignId
        : null);

    const [fullCertDesign, fullBadgeDesign] = await Promise.all([
      adHocDesigns.certificateDesign
        ? Promise.resolve(adHocDesigns.certificateDesign)
        : resolvedCertDesignId
          ? this.designRepository.findActiveByIdInWorkspace(
              organizationId,
              workspaceId,
              resolvedCertDesignId,
            )
          : Promise.resolve(null),
      adHocDesigns.badgeDesign
        ? Promise.resolve(adHocDesigns.badgeDesign)
        : resolvedBadgeDesignId
          ? this.designRepository.findActiveByIdInWorkspace(
              organizationId,
              workspaceId,
              resolvedBadgeDesignId,
            )
          : Promise.resolve(null),
    ]);

    const achievementCriteriaNarrative =
      input.achievementCriteriaNarrative?.trim() || achievement?.criteriaNarrative || undefined;
    const achievementType =
      input.achievementType?.trim() || achievement?.achievementType || undefined;
    const achievementMetadata = mergeAchievementAndOverrideMeta(
      (achievement?.achievementMetadataJson as AchievementMetadataDto | null) ?? null,
      input.achievementMetadata,
    );
    const cryptosuite: CredentialCryptosuiteKey =
      input.cryptosuite ??
      (achievement?.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022");
    const achievementPointers = Array.isArray(achievement?.defaultMandatoryPointersJson)
      ? achievement.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
      : undefined;
    const mandatoryPointers =
      input.mandatoryPointers !== undefined ? input.mandatoryPointers : achievementPointers;
    const statusMode: CredentialStatusMode =
      input.statusMode ??
      (achievement?.defaultStatusMode as CredentialStatusMode | undefined) ??
      "REVOCATION_ONLY";

    return {
      achievement,
      achievementId: achievement?.id ?? null,
      certificateDesignId: resolvedCertDesignId,
      badgeDesignId: resolvedBadgeDesignId,
      certificateDesignConfig: fullCertDesign ? toRenderDesignConfig(fullCertDesign) : null,
      badgeDesignConfig: fullBadgeDesign ? toRenderDesignConfig(fullBadgeDesign) : null,
      achievementName,
      achievementDescription,
      achievementCriteriaNarrative,
      achievementType,
      achievementMetadata,
      cryptosuite,
      mandatoryPointers,
      statusMode,
    };
  }

  /**
   * Stateless ?dry_run=true preflight (F008 §4.5 / F030 §4.2 / F032 §4.2):
   * Zero DB writes, zero StatusList allocation, zero Temporal workflows, zero Cloud quota consumed.
   */
  async dryRunCredential(
    organizationId: string,
    workspaceId: string,
    dto: IssueV1CredentialDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<DryRunCredentialResponseDto> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
      subjectMetadata: dto.subjectMetadata as AchievementSubjectMetadataDto | undefined,
    });

    const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode);
    const [org, workspace] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(organizationId, workspaceId)
        : Promise.resolve(null),
    ]);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const historical = this.credentialsService.parseHistoricalImportFields({
      externalId: dto.externalId,
      issuedAt: dto.issuedAt,
      validFrom: dto.validFrom,
      expiresAt: dto.expiresAt,
      revokedAt: dto.revokedAt,
      revocationReason: dto.revocationReason,
    });

    const resolved = await this.resolveAchievementAndDesigns(organizationId, workspaceId, {
      ...dto,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
    });
    const isPreRevoked = historical.revokedAt !== null && historical.revocationReason !== null;
    if (isPreRevoked && resolved.statusMode === "SUSPENSION_ONLY") {
      throw new BadRequestException({
        code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
        message: "Pre-revoked credentials cannot be issued in SUSPENSION_ONLY status mode.",
      });
    }
    const previewId = `dry-run-${randomUUID()}`;
    const issuedAt = historical.issuedAt;
    const effectiveValidFrom = historical.validFrom;
    let effectiveExpiresAt = historical.expiresAt;
    if (
      dto.expiresAt === undefined &&
      resolved.achievement?.defaultExpiresInDays !== null &&
      resolved.achievement?.defaultExpiresInDays !== undefined
    ) {
      effectiveExpiresAt = new Date(
        effectiveValidFrom.getTime() + resolved.achievement.defaultExpiresInDays * 86_400_000,
      );
    }

    const effectiveBranding = resolveEffectiveBranding(org, workspace);
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const issuerDid = await this.didService.resolveActiveIssuerDid(
      organizationId,
      undefined,
      undefined,
      workspaceId,
    );
    const issuerProfileUrl = this.portalUrlService
      ? await this.portalUrlService.resolveIssuerProfileUrl(
          organizationId,
          effectiveBranding.issuerWebsiteUrl,
          workspaceId,
        )
      : (sanitizeIssuerProfileUrl(effectiveBranding.issuerWebsiteUrl) ??
        sanitizeIssuerProfileUrl(process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim()));
    const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(effectiveBranding.logoUrl, baseOrigin);

    let rawEffectiveAchievementImageUrl: string | null = dto.achievementImageUrl ?? null;
    if (!rawEffectiveAchievementImageUrl) {
      if (
        resolved.achievement &&
        resolved.badgeDesignId &&
        resolved.achievement.badgeDesignId === resolved.badgeDesignId
      ) {
        rawEffectiveAchievementImageUrl = `${baseOrigin}/api/public/achievements/${encodeURIComponent(resolved.achievement.id)}/image`;
      } else if (resolved.badgeDesignId) {
        rawEffectiveAchievementImageUrl = `${baseOrigin}/api/public/designs/${encodeURIComponent(resolved.badgeDesignId)}/emblem.png`;
      }
    }
    const achievementImageUrl = resolveAbsoluteCredentialAssetUrl(
      rawEffectiveAchievementImageUrl,
      baseOrigin,
    );

    const dryRunPortalUrl = this.portalUrlService
      ? await this.portalUrlService.buildCredentialPortalUrl(
          organizationId,
          previewId,
          null,
          workspaceId,
        )
      : `${baseOrigin}/c/${encodeURIComponent(previewId)}`;

    const renderData = {
      credentialId: previewId,
      publicCode: previewId,
      recipientName: dto.recipientName.trim(),
      achievementName: resolved.achievementName,
      achievementDescription: resolved.achievementDescription,
      issuerName: effectiveBranding.displayName,
      issuedAt,
      validFrom: effectiveValidFrom,
      expiresAt: effectiveExpiresAt,
      verificationUrl: dryRunPortalUrl,
      customFields: dto.customFields ?? null,
    };

    const warnings: RenderWarningDto[] = [];
    if (resolved.certificateDesignConfig) {
      warnings.push(
        ...this.renderService.evaluateLayoutWarnings(resolved.certificateDesignConfig, renderData),
      );
    }
    if (resolved.badgeDesignConfig) {
      warnings.push(
        ...this.renderService.evaluateLayoutWarnings(resolved.badgeDesignConfig, renderData),
      );
    }
    if (!resolved.certificateDesignConfig && !resolved.badgeDesignConfig) {
      warnings.push(
        ...this.renderService.evaluateLayoutWarnings(
          buildDefaultDesignConfig("CERTIFICATE", "A4_LANDSCAPE"),
          renderData,
        ),
      );
    }

    const previewCredentialUri = `${baseOrigin}/api/public/credentials/${previewId}`;
    const previewAchievementId =
      resolved.achievementMetadata?.externalAchievementId?.trim() ||
      (resolved.achievementId
        ? `${baseOrigin}/api/public/achievements/${encodeURIComponent(resolved.achievementId)}`
        : `${baseOrigin}/api/public/credentials/${encodeURIComponent(previewId)}/achievement`);
    const previewSalt = "dry-run-preview";
    const previewIdentityHash = `sha256$${createHash("sha256")
      .update(`${normalizeEmail(dto.recipientEmail)}${previewSalt}`)
      .digest("hex")}`;

    const achMeta = resolved.achievementMetadata;
    const previewAchievement: Record<string, unknown> = {
      id: previewAchievementId,
      type: ["Achievement"],
      name: resolved.achievementName,
      description: resolved.achievementDescription,
      ...(achievementImageUrl ? { image: { id: achievementImageUrl, type: "Image" } } : {}),
      ...(resolved.achievementType ? { achievementType: resolved.achievementType } : {}),
      criteria: {
        ...(achMeta?.criteriaUrl ? { id: achMeta.criteriaUrl } : {}),
        narrative: resolved.achievementCriteriaNarrative?.trim() || resolved.achievementDescription,
      },
      ...(achMeta?.creditsAvailable !== undefined
        ? { creditsAvailable: achMeta.creditsAvailable }
        : {}),
      ...(achMeta?.humanCode ? { humanCode: achMeta.humanCode } : {}),
      ...(achMeta?.fieldOfStudy ? { fieldOfStudy: achMeta.fieldOfStudy } : {}),
      ...(achMeta?.specialization ? { specialization: achMeta.specialization } : {}),
      ...(achMeta?.tag && achMeta.tag.length > 0 ? { tag: achMeta.tag } : {}),
      ...(achMeta?.version ? { version: achMeta.version } : {}),
      ...(achMeta?.inLanguage ? { inLanguage: achMeta.inLanguage } : {}),
      ...(achMeta?.alignment && achMeta.alignment.length > 0
        ? {
            alignment: achMeta.alignment.map((a) => ({
              type: ["Alignment"],
              ...a,
            })),
          }
        : {}),
      ...(achMeta?.resultDescription && achMeta.resultDescription.length > 0
        ? {
            resultDescription: achMeta.resultDescription.map((r) => ({
              id: r.id?.trim() || `urn:uuid:${randomUUID()}`,
              type: ["ResultDescription"],
              ...r,
            })),
          }
        : {}),
    };

    const subMeta = dto.subjectMetadata as AchievementSubjectMetadataDto | undefined;
    const previewSubject: Record<string, unknown> = {
      ...(subMeta?.recipientDid ? { id: subMeta.recipientDid } : {}),
      type: ["AchievementSubject"],
      name: dto.recipientName.trim(),
      identifier: [
        {
          type: "IdentityObject",
          identityHash: previewIdentityHash,
          identityType: "emailAddress",
          hashed: true,
          salt: previewSalt,
        },
      ],
      ...(subMeta?.creditsEarned !== undefined ? { creditsEarned: subMeta.creditsEarned } : {}),
      ...(subMeta?.activityStartDate ? { activityStartDate: subMeta.activityStartDate } : {}),
      ...(subMeta?.activityEndDate ? { activityEndDate: subMeta.activityEndDate } : {}),
      ...(subMeta?.licenseNumber ? { licenseNumber: subMeta.licenseNumber } : {}),
      ...(subMeta?.role ? { role: subMeta.role } : {}),
      ...(subMeta?.term ? { term: subMeta.term } : {}),
      ...(subMeta?.narrative ? { narrative: subMeta.narrative } : {}),
      ...(subMeta?.result && subMeta.result.length > 0
        ? {
            result: subMeta.result.map((r) => ({
              type: ["Result"],
              ...r,
            })),
          }
        : {}),
      achievement: previewAchievement,
    };

    const previewPayloadJson: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: previewCredentialUri,
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: resolved.achievementName,
      issuer: {
        id: issuerDid,
        type: ["Profile"],
        name: effectiveBranding.displayName,
        ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
        ...(issuerImageUrl ? { image: { id: issuerImageUrl, type: "Image" } } : {}),
      },
      awardedDate: issuedAt.toISOString(),
      validFrom: effectiveValidFrom.toISOString(),
      ...(effectiveExpiresAt ? { validUntil: effectiveExpiresAt.toISOString() } : {}),
      credentialSchema: [
        {
          id: OBV3_ACHIEVEMENT_SCHEMA_URL,
          type: "1EdTechJsonSchemaValidator2019",
        },
      ],
      refreshService: {
        id: previewCredentialUri,
        type: "1EdTechCredentialRefresh",
      },
      credentialSubject: previewSubject,
    };

    return {
      dryRun: true,
      valid: true,
      isTest,
      standardType: "OBV3",
      cryptosuite: resolved.cryptosuite,
      statusMode: resolved.statusMode,
      issuerDid,
      achievementId: resolved.achievementId,
      certificateDesignId: resolved.certificateDesignId,
      badgeDesignId: resolved.badgeDesignId,
      warnings,
      previewPayloadJson,
    };
  }

  /**
   * Synchronous OBv3 issuance + async Temporal pipeline dispatch (`issueCredentialWorkflowV2`).
   */
  async issueCredentialV1(
    organizationId: string,
    workspaceId: string,
    dto: IssueV1CredentialDto,
    apiKeyMode?: ApiKeyModeValue,
    actorOptions?: {
      actorUser?: EmailVerificationActorUser | null;
      authKind?: "jwt" | "api_key" | "mcp_oauth";
    },
  ): Promise<IssuedCredentialDto> {
    const result = await this.issueCredentialV1WithMeta(
      organizationId,
      workspaceId,
      dto,
      apiKeyMode,
      actorOptions,
    );
    return result.credential;
  }

  async issueCredentialV1WithMeta(
    organizationId: string,
    workspaceId: string,
    dto: IssueV1CredentialDto,
    apiKeyMode?: ApiKeyModeValue,
    actorOptions?: {
      actorUser?: EmailVerificationActorUser | null;
      authKind?: "jwt" | "api_key" | "mcp_oauth";
    },
  ): Promise<{ credential: IssuedCredentialDto; deduplicated: boolean }> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
      subjectMetadata: dto.subjectMetadata as AchievementSubjectMetadataDto | undefined,
    });

    const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode);
    const resolved = await this.resolveAchievementAndDesigns(organizationId, workspaceId, {
      ...dto,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
    });
    const isPreRevoked = dto.revokedAt !== undefined || dto.revocationReason !== undefined;
    const sendRecipientEmail = isTest || isPreRevoked ? false : (dto.sendRecipientEmail ?? true);

    let isExistingDedup = false;
    const trimmedExternalId = dto.externalId?.trim();
    if (trimmedExternalId) {
      const matches = await this.issuedCredentialRepository.findExistingExternalIdsInWorkspace(
        organizationId,
        workspaceId,
        [trimmedExternalId],
      );
      isExistingDedup = matches.length > 0;
    }

    // F043 §4.10: Duplicate-recipient guard runs AFTER externalId dedup and BEFORE billing quota & email velocity ramp
    if (
      !isTest &&
      !isExistingDedup &&
      resolved.achievement?.preventDuplicateRecipientEmail &&
      typeof this.issuedCredentialRepository.existsActiveLiveForRecipient === "function"
    ) {
      const recipientEmailHash = createHash("sha256")
        .update(normalizeEmail(dto.recipientEmail), "utf8")
        .digest("hex");
      const duplicateExists = await this.issuedCredentialRepository.existsActiveLiveForRecipient(
        organizationId,
        workspaceId,
        resolved.achievement.id,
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

    if (sendRecipientEmail) {
      await this.emailVerificationGate?.assertCanSendLiveSingleCredentialEmail(
        actorOptions?.actorUser,
        dto.recipientEmail,
      );

      if (!isExistingDedup) {
        if (typeof this.billingService.assertPlanLimit === "function") {
          await this.billingService.assertPlanLimit(organizationId, "credentials", 1);
        }
        await this.emailVelocityRampService?.assertWithinVelocityRamp(
          organizationId,
          [dto.recipientEmail],
          {
            mode: "sync",
            excludeEmail: actorOptions?.actorUser?.email ?? null,
          },
        );
      }
    }

    const { credential: issued, deduplicated } =
      await this.credentialsService.issueDirectCredentialWithMeta(
        organizationId,
        workspaceId,
        {
          standardType: dto.standardType ?? "OBV3",
          cryptosuite: resolved.cryptosuite,
          mandatoryPointers: resolved.mandatoryPointers,
          statusMode: resolved.statusMode,
          ...(dto.visibility !== undefined ? { visibility: dto.visibility } : {}),
          recipientName: dto.recipientName,
          recipientEmail: dto.recipientEmail,
          achievementName: resolved.achievementName,
          achievementDescription: resolved.achievementDescription,
          achievementCriteriaNarrative: resolved.achievementCriteriaNarrative,
          achievementImageUrl: dto.achievementImageUrl,
          achievementType: resolved.achievementType,
          achievementMetadata:
            resolved.achievementMetadata as IssueV1CredentialDto["achievementMetadata"],
          subjectMetadata: dto.subjectMetadata,
          validFrom: dto.validFrom,
          expiresAt: dto.expiresAt,
          customFields: dto.customFields,
          evidence: dto.evidence,
        },
        {
          achievementId: resolved.achievementId,
          certificateDesignId: resolved.certificateDesignId,
          badgeDesignId: resolved.badgeDesignId,
          externalId: dto.externalId,
          issuedAt: dto.issuedAt,
          validFrom: dto.validFrom,
          statusMode: resolved.statusMode,
          revokedAt: dto.revokedAt,
          revocationReason: dto.revocationReason,
          isTest,
          sendRecipientEmail,
        },
      );

    RequestContextStore.patch({ credentialId: issued.id });

    // Deduplicated re-imports and historically pre-revoked imports skip issueCredentialWorkflowV2
    // completely so zero duplicate emails or false credential.issued webhooks fire (F015 §4.1).
    if (deduplicated || issued.status === "REVOKED") {
      return { credential: issued, deduplicated };
    }

    let renderJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const algLabel =
          issued.cryptosuite === "ecdsa-sd-2023"
            ? "P-256 (ecdsa-sd-2023)"
            : "Ed25519 (eddsa-rdfc-2022)";
        const job = await this.asyncJobsService.createJob({
          organizationId,
          workspaceId,
          type: "CREDENTIAL_RENDER",
          status: "QUEUED",
          isTest,
          resourceType: "credential",
          resourceId: issued.id,
          title: `Render & deliver — ${issued.achievementName}`,
          progressCurrent: 0,
          progressTotal: 1,
          metadataJson: { revision: issued.revision, sendRecipientEmail },
          initialStep: {
            step: "signed",
            status: "ok",
            message: `Credential signed with ${algLabel}; queued for rendering and delivery.`,
          },
        });
        renderJobId = job.id;
        RequestContextStore.patch({ asyncJobId: renderJobId });
      } catch {
        renderJobId = null;
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startIssueCredentialWorkflow({
        organizationId,
        workspaceId,
        credentialId: issued.id,
        revision: issued.revision,
        certificateDesignId: issued.certificateDesignId,
        badgeDesignId: issued.badgeDesignId,
        isTest,
        sendRecipientEmail,
        validFromIso: issued.validFrom,
      });
      RequestContextStore.patch({ workflowId });
      await this.issuedCredentialRepository.updateTemporalWorkflowId(issued.id, workflowId);
      if (renderJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(renderJobId, workflowId).catch(() => undefined);
      }
      return { credential: { ...issued, temporalWorkflowId: workflowId }, deduplicated: false };
    } catch (err) {
      this.logger.warn(
        `Credential ${issued.id} issued synchronously, but Temporal workflow dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { credential: issued, deduplicated: false };
    }
  }

  /**
   * Atomic upfront batch quota reservation (net-new externalId-aware) + StorageService items upload
   * (<64KB Temporal rule) + 202 dispatch via immutable issueBatchWorkflowV5 (F030 §4.3).
   */
  async issueBatchV1(
    organizationId: string,
    workspaceId: string,
    createdByUserId: string | null,
    dto: BatchIssueCredentialsDto,
    apiKeyMode?: ApiKeyModeValue,
    surfaceCap = 500,
    actorOptions?: {
      actorUser?: EmailVerificationActorUser | null;
      authKind?: "jwt" | "api_key" | "mcp_oauth";
    },
  ): Promise<EnqueueBatchResponseDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("batch_ingestion_enabled");
    const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode);
    if (!Array.isArray(dto.items)) {
      throw new BadRequestException(
        `Batch items must contain between 1 and ${surfaceCap} entries.`,
      );
    }
    const batchSizeCheck =
      typeof this.billingService.assertBatchSizeLimit === "function"
        ? this.billingService.assertBatchSizeLimit(organizationId, dto.items.length, surfaceCap)
        : dto.items.length < 1 || dto.items.length > surfaceCap
          ? Promise.reject(
              new BadRequestException(
                `Batch items must contain between 1 and ${surfaceCap} entries.`,
              ),
            )
          : Promise.resolve();
    const concurrentBatchesCheck =
      typeof this.billingService.assertConcurrentBatchesLimit === "function"
        ? this.billingService.assertConcurrentBatchesLimit(organizationId)
        : Promise.resolve();
    const [batchSizeOutcome, concurrentBatchesOutcome] = await Promise.allSettled([
      batchSizeCheck,
      concurrentBatchesCheck,
    ]);
    if (batchSizeOutcome.status === "rejected") {
      throw batchSizeOutcome.reason;
    }
    if (concurrentBatchesOutcome.status === "rejected") {
      throw concurrentBatchesOutcome.reason;
    }

    const [achievement, adHocDesigns] = await Promise.all([
      dto.achievementId
        ? this.achievementRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            dto.achievementId,
          )
        : Promise.resolve(null),
      this.validateOptionalAdHocDesigns(
        organizationId,
        workspaceId,
        dto.certificateDesignId,
        dto.badgeDesignId,
      ),
    ]);

    if (dto.achievementId && !achievement) {
      throw new NotFoundException(`Achievement "${dto.achievementId}" not found in workspace.`);
    }

    const resolvedCertDesignId =
      adHocDesigns.certificateDesign?.id ??
      (achievement?.certificateDesign && achievement.certificateDesign.deletedAt === null
        ? achievement.certificateDesignId
        : null);
    const resolvedBadgeDesignId =
      adHocDesigns.badgeDesign?.id ??
      (achievement?.badgeDesign && achievement.badgeDesign.deletedAt === null
        ? achievement.badgeDesignId
        : null);

    const defaultSendEmail = isTest ? false : (dto.sendRecipientEmail ?? true);
    const seenExternalIds = new Set<string>();
    const normalizedItems: StoredBatchItem[] = dto.items.map(
      (item: BatchCredentialItemDto, index: number) => {
        validateObv3RichInputs({
          achievementType: item.achievementType,
          achievementMetadata: item.achievementMetadata as AchievementMetadataDto | undefined,
          subjectMetadata: item.subjectMetadata as AchievementSubjectMetadataDto | undefined,
        });

        const achievementName = item.achievementName?.trim() || achievement?.name;
        const achievementDescription =
          item.achievementDescription?.trim() || achievement?.description;
        if (!achievementName || !achievementDescription) {
          throw new BadRequestException(
            `Batch item at index ${index} requires achievementName and achievementDescription when no achievement defaults are provided.`,
          );
        }

        const historical = this.credentialsService.parseHistoricalImportFields({
          externalId: item.externalId,
          issuedAt: item.issuedAt,
          validFrom: item.validFrom,
          expiresAt: item.expiresAt,
          revokedAt: item.revokedAt,
          revocationReason: item.revocationReason,
        });

        if (historical.externalId) {
          if (seenExternalIds.has(historical.externalId)) {
            throw new BadRequestException(
              `Duplicate externalId "${historical.externalId}" found within batch items.`,
            );
          }
          seenExternalIds.add(historical.externalId);
        }

        const isPreRevoked = historical.revokedAt !== null;
        const itemStatusMode: CredentialStatusMode =
          item.statusMode ??
          (achievement?.defaultStatusMode as CredentialStatusMode | undefined) ??
          "REVOCATION_ONLY";
        if (isPreRevoked && itemStatusMode === "SUSPENSION_ONLY") {
          throw new BadRequestException({
            code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
            message: `Batch item at index ${index} cannot be pre-revoked in SUSPENSION_ONLY status mode.`,
          });
        }
        const mergedAchievementMeta = mergeAchievementAndOverrideMeta(
          (achievement?.achievementMetadataJson as AchievementMetadataDto | null) ?? null,
          item.achievementMetadata as AchievementMetadataDto | undefined,
        );
        const itemCryptosuite: CredentialCryptosuiteKey | undefined =
          item.cryptosuite ??
          (achievement?.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : undefined);
        const itemMandatoryPointers =
          item.mandatoryPointers ??
          (Array.isArray(achievement?.defaultMandatoryPointersJson)
            ? achievement.defaultMandatoryPointersJson.filter(
                (p): p is string => typeof p === "string",
              )
            : undefined);

        // Preserve explicit `expiresAt: null` so item-level override beats Achievement.defaultExpiresInDays
        const itemExpiresAt: string | null | undefined =
          item.expiresAt === null
            ? null
            : historical.expiresAt
              ? historical.expiresAt.toISOString()
              : undefined;

        return {
          index,
          recipientName: item.recipientName.trim(),
          recipientEmail: item.recipientEmail.trim(),
          achievementName,
          achievementDescription,
          achievementCriteriaNarrative:
            item.achievementCriteriaNarrative?.trim() ||
            achievement?.criteriaNarrative ||
            undefined,
          achievementImageUrl: item.achievementImageUrl,
          achievementType:
            item.achievementType?.trim() || achievement?.achievementType || undefined,
          achievementMetadata: mergedAchievementMeta,
          subjectMetadata: item.subjectMetadata as AchievementSubjectMetadataDto | undefined,
          ...(itemCryptosuite ? { cryptosuite: itemCryptosuite } : {}),
          statusMode: itemStatusMode,
          ...(item.visibility !== undefined ? { visibility: item.visibility } : {}),
          ...(itemMandatoryPointers ? { mandatoryPointers: itemMandatoryPointers } : {}),
          issuedAt: item.issuedAt ? historical.issuedAt.toISOString() : undefined,
          ...(item.validFrom ? { validFrom: historical.validFrom.toISOString() } : {}),
          ...(itemExpiresAt !== undefined ? { expiresAt: itemExpiresAt } : {}),
          externalId: historical.externalId ?? undefined,
          revokedAt: historical.revokedAt ? historical.revokedAt.toISOString() : undefined,
          revocationReason: historical.revocationReason ?? undefined,
          customFields: item.customFields,
          evidence: item.evidence,
          sendRecipientEmail:
            isTest || isPreRevoked ? false : (item.sendRecipientEmail ?? defaultSendEmail),
        };
      },
    );

    // F036 §4.3 Vector #2: block ALL live batch rows with sendRecipientEmail !== false for unverified users
    this.emailVerificationGate?.assertCanDispatchLiveBatchEmails(
      actorOptions?.actorUser,
      isTest,
      normalizedItems,
    );

    const existingMatches =
      await this.issuedCredentialRepository.findExistingExternalIdsInWorkspace(
        organizationId,
        workspaceId,
        Array.from(seenExternalIds),
      );
    for (const existing of existingMatches) {
      if (existing.isTest !== isTest) {
        throw new ConflictException(
          `externalId "${existing.externalId}" already exists in this workspace with a different mode (isTest=${String(existing.isTest)}).`,
        );
      }
    }
    const existingExternalIdSet = new Set(existingMatches.map((m) => m.externalId));
    const netNewCount = Math.max(0, normalizedItems.length - existingMatches.length);

    if (!isTest && netNewCount > 0) {
      await this.billingService.assertPlanLimit(organizationId, "credentials", netNewCount);
    }

    if (!isTest) {
      const emailRecipients = normalizedItems
        .filter(
          (item) =>
            item.sendRecipientEmail &&
            !(item.externalId && existingExternalIdSet.has(item.externalId)),
        )
        .map((item) => item.recipientEmail);
      if (emailRecipients.length > 0) {
        await this.emailVelocityRampService?.assertWithinVelocityRamp(
          organizationId,
          emailRecipients,
          { mode: "sync" },
        );
      }
    }

    const batchId = generatePrefixedId("bat");
    const expectedWorkflowId = buildIssueBatchWorkflowId(batchId);
    RequestContextStore.patch({ batchId, workflowId: expectedWorkflowId });
    const itemsStorageKey = `batches/${organizationId}/${batchId}/items.json`;
    const itemsBody = Buffer.from(JSON.stringify(normalizedItems), "utf8");
    if (typeof this.billingService.assertStorageQuota === "function") {
      await this.billingService.assertStorageQuota(organizationId, itemsBody.byteLength);
    }

    await this.uploadBatchObject({
      organizationId,
      key: itemsStorageKey,
      body: itemsBody,
      enforceQuota: false,
    });

    let v1Reservation: Awaited<ReturnType<BillingService["reserveCredentialsQuota"]>> | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        if (netNewCount > 0) {
          if (isTest) {
            if (typeof this.billingService.reserveTestCredentialsQuota === "function") {
              await this.billingService.reserveTestCredentialsQuota(
                tx,
                organizationId,
                netNewCount,
              );
            }
          } else {
            v1Reservation = await this.billingService.reserveCredentialsQuota(
              tx,
              organizationId,
              netNewCount,
              `batch:${batchId}`,
            );
          }
        }

        await this.batchRepository.create(
          {
            id: batchId,
            organizationId,
            workspaceId,
            achievementId: achievement?.id ?? null,
            certificateDesignId: resolvedCertDesignId,
            badgeDesignId: resolvedBadgeDesignId,
            isTest,
            totalCount: normalizedItems.length,
            itemsStorageKey,
            temporalWorkflowId: expectedWorkflowId,
            createdByUserId,
          },
          tx,
        );
      });
    } catch (err) {
      await this.deleteBatchObject(organizationId, itemsStorageKey);
      throw err;
    }

    let batchJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const job = await this.asyncJobsService.createJob({
          organizationId,
          workspaceId,
          type: "BATCH_ISSUANCE",
          status: "QUEUED",
          isTest,
          resourceType: "batch",
          resourceId: batchId,
          title: `Batch Issuance (${normalizedItems.length} credentials)`,
          progressCurrent: 0,
          progressTotal: normalizedItems.length,
          temporalWorkflowId: expectedWorkflowId,
          createdByUserId,
          metadataJson: {
            achievementId: achievement?.id ?? null,
            certificateDesignId: resolvedCertDesignId,
            badgeDesignId: resolvedBadgeDesignId,
          },
        });
        batchJobId = job.id;
        RequestContextStore.patch({ asyncJobId: batchJobId });
      } catch {
        batchJobId = null;
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startIssueBatchWorkflow({
        organizationId,
        workspaceId,
        batchId,
        achievementId: achievement?.id ?? null,
        certificateDesignId: resolvedCertDesignId,
        badgeDesignId: resolvedBadgeDesignId,
        isTest,
        itemsStorageKey,
      });
      RequestContextStore.patch({ workflowId });
    } catch (err) {
      const dispatchMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Batch ${batchId} Temporal dispatch failed; marking FAILED, cleaning staged items, and refunding quota: ${dispatchMessage}`,
      );
      await this.batchRepository
        .updateProgress(batchId, {
          status: "FAILED",
          processedCount: 0,
          failedCount: normalizedItems.length,
          errorsJson: [
            {
              index: 0,
              reason: `Batch workflow dispatch failed: ${dispatchMessage}`,
            },
          ] as unknown as Prisma.InputJsonValue,
        })
        .catch(() => undefined);
      if (batchJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .markFailed(batchJobId, `Batch workflow dispatch failed: ${dispatchMessage}`, {
            progressCurrent: 0,
            failedCount: normalizedItems.length,
          })
          .catch(() => undefined);
      }
      await this.deleteBatchObject(organizationId, itemsStorageKey);
      if (netNewCount > 0) {
        if (isTest) {
          if (typeof this.billingService.refundTestCredentialsQuota === "function") {
            await this.billingService
              .refundTestCredentialsQuota(organizationId, netNewCount)
              .catch(() => undefined);
          }
        } else if (typeof this.billingService.refundCredentialsQuota === "function") {
          await this.billingService
            .refundCredentialsQuota(organizationId, batchId, netNewCount)
            .catch(() => undefined);
        }
      }
      throw new ServiceUnavailableException({
        code: "TEMPORAL_DISPATCH_UNAVAILABLE",
        message: "Batch workflow dispatch is temporarily unavailable. Please retry shortly.",
      });
    }

    if (v1Reservation) {
      if (typeof this.billingService.flushPostCommitReservationEffects === "function") {
        await this.billingService.flushPostCommitReservationEffects(v1Reservation);
      } else if (
        (v1Reservation as { meterQueued?: boolean }).meterQueued &&
        typeof this.billingService.triggerMeterFlushBestEffort === "function"
      ) {
        this.billingService.triggerMeterFlushBestEffort();
      }
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.BATCH_DISPATCHED,
      resourceType: "issuance_batch",
      resourceId: batchId,
      metadata: {
        totalCount: normalizedItems.length,
        isTest,
        achievementId: achievement?.id ?? null,
        certificateDesignId: resolvedCertDesignId,
        badgeDesignId: resolvedBadgeDesignId,
      },
    });

    return {
      batchId,
      status: "QUEUED",
      totalCount: normalizedItems.length,
      isTest,
    };
  }

  /**
   * High-scale V2 batch enqueue used by F010 RosterPreflightService (up to 5,000 items).
   */
  async enqueuePreparedBatchV2(input: {
    organizationId: string;
    workspaceId: string;
    createdByUserId: string | null;
    achievementId: string | null;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest: boolean;
    sourceFileName: string | null;
    items: StoredBatchItem[];
    beforeCommitTx?: (tx: Prisma.TransactionClient, batchId: string) => Promise<void>;
    afterBatchCreateTx?: (tx: Prisma.TransactionClient, batchId: string) => Promise<void>;
  }): Promise<{ batchId: string; status: "QUEUED"; totalCount: number; isTest: boolean }> {
    const batchSizeCheck =
      typeof this.billingService.assertBatchSizeLimit === "function"
        ? this.billingService.assertBatchSizeLimit(input.organizationId, input.items.length, 5000)
        : input.items.length < 1 || input.items.length > 5000
          ? Promise.reject(
              new BadRequestException(
                "Prepared batch items must contain between 1 and 5000 entries.",
              ),
            )
          : Promise.resolve();
    const concurrentBatchesCheck =
      typeof this.billingService.assertConcurrentBatchesLimit === "function"
        ? this.billingService.assertConcurrentBatchesLimit(input.organizationId)
        : Promise.resolve();
    const [batchSizeOutcome, concurrentBatchesOutcome] = await Promise.allSettled([
      batchSizeCheck,
      concurrentBatchesCheck,
    ]);
    if (batchSizeOutcome.status === "rejected") {
      throw batchSizeOutcome.reason;
    }
    if (concurrentBatchesOutcome.status === "rejected") {
      throw concurrentBatchesOutcome.reason;
    }

    if (input.isTest) {
      await this.billingService.assertPlanLimit(
        input.organizationId,
        "testCredentialsMonthly",
        input.items.length,
      );
    } else {
      await this.billingService.assertPlanLimit(
        input.organizationId,
        "credentials",
        input.items.length,
      );
      const emailRecipients = input.items
        .filter((item) => item.sendRecipientEmail)
        .map((item) => item.recipientEmail);
      if (emailRecipients.length > 0) {
        await this.emailVelocityRampService?.assertWithinVelocityRamp(
          input.organizationId,
          emailRecipients,
          { mode: "sync" },
        );
      }
    }

    const batchId = generatePrefixedId("bat");
    const expectedWorkflowId = buildIssueBatchWorkflowId(batchId);
    RequestContextStore.patch({ batchId, workflowId: expectedWorkflowId });
    const itemsStorageKey = `batches/${input.organizationId}/${batchId}/items.json`;

    await this.uploadBatchObject({
      organizationId: input.organizationId,
      key: itemsStorageKey,
      body: Buffer.from(JSON.stringify(input.items), "utf8"),
    });

    let v2Reservation: Awaited<ReturnType<BillingService["reserveCredentialsQuota"]>> | null = null;
    try {
      await this.prisma.$transaction(async (tx) => {
        if (input.beforeCommitTx) {
          await input.beforeCommitTx(tx, batchId);
        }

        if (input.isTest) {
          if (typeof this.billingService.reserveTestCredentialsQuota === "function") {
            await this.billingService.reserveTestCredentialsQuota(
              tx,
              input.organizationId,
              input.items.length,
            );
          }
        } else {
          v2Reservation = await this.billingService.reserveCredentialsQuota(
            tx,
            input.organizationId,
            input.items.length,
            `batch:${batchId}`,
          );
        }

        await this.batchRepository.create(
          {
            id: batchId,
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            achievementId: input.achievementId,
            certificateDesignId: input.certificateDesignId ?? null,
            badgeDesignId: input.badgeDesignId ?? null,
            isTest: input.isTest,
            sourceFileName: input.sourceFileName,
            totalCount: input.items.length,
            itemsStorageKey,
            temporalWorkflowId: expectedWorkflowId,
            createdByUserId: input.createdByUserId,
          },
          tx,
        );

        if (input.afterBatchCreateTx) {
          await input.afterBatchCreateTx(tx, batchId);
        }
      });
    } catch (err) {
      await this.deleteBatchObject(input.organizationId, itemsStorageKey);
      throw err;
    }

    let preparedJobId: string | null = null;
    if (this.asyncJobsService) {
      try {
        const job = await this.asyncJobsService.createJob({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          type: "BATCH_ISSUANCE",
          status: "QUEUED",
          isTest: input.isTest,
          resourceType: "batch",
          resourceId: batchId,
          title: input.sourceFileName
            ? `Roster Batch (${input.items.length}) — ${input.sourceFileName}`
            : `Roster Batch (${input.items.length} credentials)`,
          progressCurrent: 0,
          progressTotal: input.items.length,
          temporalWorkflowId: expectedWorkflowId,
          createdByUserId: input.createdByUserId,
          metadataJson: {
            achievementId: input.achievementId,
            certificateDesignId: input.certificateDesignId ?? null,
            badgeDesignId: input.badgeDesignId ?? null,
            sourceFileName: input.sourceFileName,
          },
        });
        preparedJobId = job.id;
        RequestContextStore.patch({ asyncJobId: preparedJobId });
      } catch {
        preparedJobId = null;
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startIssueBatchWorkflow({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        batchId,
        achievementId: input.achievementId,
        certificateDesignId: input.certificateDesignId ?? null,
        badgeDesignId: input.badgeDesignId ?? null,
        isTest: input.isTest,
        itemsStorageKey,
      });
      RequestContextStore.patch({ workflowId });
    } catch (err) {
      const dispatchMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Prepared batch ${batchId} Temporal dispatch failed; marking FAILED, cleaning staged items, and refunding quota: ${dispatchMessage}`,
      );
      await this.batchRepository
        .updateProgress(batchId, {
          status: "FAILED",
          processedCount: 0,
          failedCount: input.items.length,
          errorsJson: [
            {
              index: 0,
              reason: `Batch workflow dispatch failed: ${dispatchMessage}`,
            },
          ] as unknown as Prisma.InputJsonValue,
        })
        .catch(() => undefined);
      if (preparedJobId && this.asyncJobsService) {
        await this.asyncJobsService
          .markFailed(preparedJobId, `Batch workflow dispatch failed: ${dispatchMessage}`, {
            progressCurrent: 0,
            failedCount: input.items.length,
          })
          .catch(() => undefined);
      }
      await this.deleteBatchObject(input.organizationId, itemsStorageKey);
      if (input.isTest) {
        if (typeof this.billingService.refundTestCredentialsQuota === "function") {
          await this.billingService
            .refundTestCredentialsQuota(input.organizationId, input.items.length)
            .catch(() => undefined);
        }
      } else if (typeof this.billingService.refundCredentialsQuota === "function") {
        await this.billingService
          .refundCredentialsQuota(input.organizationId, batchId, input.items.length)
          .catch(() => undefined);
      }
      throw new ServiceUnavailableException({
        code: "TEMPORAL_DISPATCH_UNAVAILABLE",
        message: "Batch workflow dispatch is temporarily unavailable. Please retry shortly.",
      });
    }

    if (v2Reservation) {
      if (typeof this.billingService.flushPostCommitReservationEffects === "function") {
        await this.billingService.flushPostCommitReservationEffects(v2Reservation);
      } else if (
        (v2Reservation as { meterQueued?: boolean }).meterQueued &&
        typeof this.billingService.triggerMeterFlushBestEffort === "function"
      ) {
        this.billingService.triggerMeterFlushBestEffort();
      }
    }

    await this.auditLogService?.recordBestEffort({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      action: AUDIT_ACTIONS.BATCH_DISPATCHED,
      resourceType: "issuance_batch",
      resourceId: batchId,
      metadata: {
        totalCount: input.items.length,
        isTest: input.isTest,
        achievementId: input.achievementId,
        sourceFileName: input.sourceFileName,
      },
    });

    return {
      batchId,
      status: "QUEUED",
      totalCount: input.items.length,
      isTest: input.isTest,
    };
  }

  async listBatches(
    organizationId: string,
    workspaceId: string,
    query: { page?: number; limit?: number; isTest?: boolean },
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<{ items: IssuanceBatchDto[]; total: number; page: number; limit: number }> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const isTestFilter =
      apiKeyMode === "TEST" ? true : apiKeyMode === "LIVE" ? false : query.isTest;

    const { items, total } = await this.batchRepository.listInWorkspace({
      organizationId,
      workspaceId,
      isTest: isTestFilter,
      page,
      limit,
    });

    return {
      items: items.map((row) => this.toBatchDto(row)),
      total,
      page,
      limit,
    };
  }

  async listBatchesCursor(
    organizationId: string,
    workspaceId: string,
    query: V1ListBatchesQueryDto,
    apiKeyMode?: ApiKeyModeValue,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<IssuanceBatchDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "bat");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const isTestFilter =
      apiKeyMode === "TEST" ? true : apiKeyMode === "LIVE" ? false : query.isTest;

    const rows = await this.batchRepository.listInWorkspaceCursor({
      organizationId,
      workspaceId,
      isTest: isTestFilter,
      limit,
      cursor,
    });

    return finalizeKeysetPage(rows, limit, (row) => this.toBatchDto(row));
  }

  async recordBatchProgress(
    batchId: string,
    processedCount: number,
    failedCount: number,
  ): Promise<void> {
    const batch = await this.batchRepository.updateProgress(batchId, {
      status: "PROCESSING",
      processedCount,
      failedCount,
    });
    if (this.asyncJobsService && batch?.organizationId) {
      const job = await this.asyncJobsService
        .findLatestByResource({
          organizationId: batch.organizationId,
          workspaceId: batch.workspaceId,
          type: "BATCH_ISSUANCE",
          resourceType: "batch",
          resourceId: batchId,
        })
        .catch(() => null);
      if (job) {
        await this.asyncJobsService
          .updateProgress(job.id, {
            progressCurrent: processedCount,
            progressTotal: batch.totalCount,
            failedCount,
            status: "RUNNING",
          })
          .catch(() => undefined);
      }
    }
  }

  async getBatch(
    organizationId: string,
    workspaceId: string,
    batchId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuanceBatchDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    const batch = await this.batchRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      batchId,
      this.prisma,
      isTestFilter,
    );
    if (!batch) {
      throw new NotFoundException("Issuance batch not found.");
    }
    return this.toBatchDto(batch);
  }

  async listCredentialsV1(
    organizationId: string,
    workspaceId: string,
    query: V1ListCredentialsQueryDto,
    queryIsTest: string | undefined,
    apiKeyMode?: ApiKeyModeValue,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<IssuedCredentialDto>> {
    const isTestFilter = this.resolveReadIsTestFilter(queryIsTest ?? query.isTest, apiKeyMode);
    return this.credentialsService.listCredentialsCursor(
      organizationId,
      workspaceId,
      query,
      isTestFilter,
      defaultLimit,
    );
  }

  async getCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.getCredential(
      organizationId,
      workspaceId,
      credentialId,
      isTestFilter,
    );
  }

  async patchCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    dto: PatchCredentialDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.patchCredential(
      organizationId,
      workspaceId,
      credentialId,
      dto,
      isTestFilter,
    );
  }

  async reRenderCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    dto: ReRenderCredentialDto = {},
    apiKeyMode?: ApiKeyModeValue,
    actorUserId?: string | null,
  ): Promise<ReRenderCredentialResponseDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.reRenderCredential(
      organizationId,
      workspaceId,
      credentialId,
      dto,
      { isTestFilter, actorUserId: actorUserId ?? null },
    );
  }

  async revokeCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    reason: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.revokeCredential(
      organizationId,
      workspaceId,
      credentialId,
      reason,
      isTestFilter,
    );
  }

  async suspendCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    reason?: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.suspendCredential(
      organizationId,
      workspaceId,
      credentialId,
      reason,
      isTestFilter,
    );
  }

  async reinstateCredentialV1(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const isTestFilter = this.resolveReadIsTestFilter(undefined, apiKeyMode);
    return this.credentialsService.reinstateCredential(
      organizationId,
      workspaceId,
      credentialId,
      isTestFilter,
    );
  }

  // --- Orchestrator DI Activity Methods ---

  async markBatchProcessing(batchId: string): Promise<{ totalCount: number }> {
    const batch = await this.batchRepository.updateProgress(batchId, { status: "PROCESSING" });
    if (this.asyncJobsService && batch?.organizationId) {
      const job = await this.asyncJobsService
        .findLatestByResource({
          organizationId: batch.organizationId,
          workspaceId: batch.workspaceId,
          type: "BATCH_ISSUANCE",
          resourceType: "batch",
          resourceId: batchId,
        })
        .catch(() => null);
      if (job) {
        await this.asyncJobsService
          .markRunning(job.id, `Processing ${batch.totalCount} batch items.`)
          .catch(() => undefined);
      }
    }
    return { totalCount: batch.totalCount };
  }

  async loadBatchSlice(
    itemsStorageKey: string,
    offset: number,
    limit: number,
  ): Promise<StoredBatchItem[]> {
    const obj = await this.storageService.get(itemsStorageKey);
    const items = JSON.parse(obj.body.toString("utf8")) as StoredBatchItem[];
    return items.slice(offset, offset + limit);
  }

  async signSingleBatchItem(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    achievementId?: string | null;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    isTest: boolean;
    item: StoredBatchItem;
  }): Promise<{
    credentialId: string;
    revision: number;
    certificateDesignId: string | null;
    badgeDesignId: string | null;
    sendRecipientEmail: boolean;
    validFromIso: string | null;
    skipChildWorkflow: boolean;
    deduplicated: boolean;
  }> {
    if (typeof this.organizationRepository.findSuspensionStateById === "function") {
      const susp = await this.organizationRepository.findSuspensionStateById(input.organizationId);
      if (susp?.suspendedAt) {
        throw new OrganizationSuspendedError(input.organizationId);
      }
    }

    const { credential, deduplicated } =
      await this.credentialsService.issueDirectCredentialWithMeta(
        input.organizationId,
        input.workspaceId,
        {
          standardType: "OBV3",
          ...(input.item.cryptosuite ? { cryptosuite: input.item.cryptosuite } : {}),
          ...(input.item.statusMode ? { statusMode: input.item.statusMode } : {}),
          ...(input.item.visibility !== undefined ? { visibility: input.item.visibility } : {}),
          ...(input.item.mandatoryPointers
            ? { mandatoryPointers: input.item.mandatoryPointers }
            : {}),
          recipientName: input.item.recipientName,
          recipientEmail: input.item.recipientEmail,
          achievementName: input.item.achievementName,
          achievementDescription: input.item.achievementDescription,
          achievementCriteriaNarrative: input.item.achievementCriteriaNarrative,
          achievementImageUrl: input.item.achievementImageUrl,
          achievementType: input.item.achievementType,
          achievementMetadata: input.item
            .achievementMetadata as IssueV1CredentialDto["achievementMetadata"],
          subjectMetadata: input.item.subjectMetadata as IssueV1CredentialDto["subjectMetadata"],
          ...(input.item.validFrom ? { validFrom: input.item.validFrom } : {}),
          expiresAt: input.item.expiresAt,
          customFields: input.item.customFields,
          evidence: input.item.evidence,
        },
        {
          achievementId: input.achievementId ?? null,
          certificateDesignId: input.certificateDesignId ?? null,
          badgeDesignId: input.badgeDesignId ?? null,
          batchId: input.batchId,
          externalId: input.item.externalId,
          issuedAt: input.item.issuedAt,
          validFrom: input.item.validFrom,
          statusMode: input.item.statusMode,
          revokedAt: input.item.revokedAt,
          revocationReason: input.item.revocationReason,
          isTest: input.isTest,
          sendRecipientEmail: input.isTest ? false : input.item.sendRecipientEmail,
          skipQuotaReservation: true,
        },
      );

    const skipChildWorkflow = deduplicated || credential.status === "REVOKED";
    return {
      credentialId: credential.id,
      revision: credential.revision,
      certificateDesignId: credential.certificateDesignId ?? null,
      badgeDesignId: credential.badgeDesignId ?? null,
      sendRecipientEmail: skipChildWorkflow ? false : (credential.sendRecipientEmail ?? false),
      validFromIso: credential.validFrom ?? null,
      skipChildWorkflow,
      deduplicated,
    };
  }

  private async mergeAndPersistBatchErrors(
    organizationId: string,
    batchId: string,
    incomingErrors: IssuanceBatchErrorItem[],
  ): Promise<{ key: string | null; mergedErrors: IssuanceBatchErrorItem[] }> {
    const key = `private/batches/${organizationId}/${batchId}/errors.json`;
    let existingErrors: IssuanceBatchErrorItem[] = [];

    if (typeof this.storageService?.get === "function") {
      try {
        const prevObj = await this.storageService.get(key);
        const parsed: unknown = JSON.parse(prevObj.body.toString("utf8"));
        if (Array.isArray(parsed)) {
          existingErrors = parsed as IssuanceBatchErrorItem[];
        }
      } catch {
        existingErrors = [];
      }
    }

    const byIndex = new Map<number, IssuanceBatchErrorItem>();
    for (const item of existingErrors) {
      byIndex.set(item.index, item);
    }
    for (const item of incomingErrors) {
      byIndex.set(item.index, item);
    }
    const mergedErrors = [...byIndex.values()].sort((a, b) => a.index - b.index);
    if (mergedErrors.length === 0) {
      return { key: null, mergedErrors };
    }

    try {
      await this.uploadBatchObject({
        organizationId,
        key,
        body: Buffer.from(JSON.stringify(mergedErrors), "utf8"),
        enforceQuota: false,
      });
      return { key, mergedErrors };
    } catch (err) {
      this.logger.warn(
        `Failed to persist full errors.json for batch ${batchId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { key: null, mergedErrors };
    }
  }

  async appendBatchErrors(input: {
    organizationId: string;
    batchId: string;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ errorsStorageKey: string | null; totalErrors: number }> {
    if (input.errors.length === 0) {
      return { errorsStorageKey: null, totalErrors: 0 };
    }
    const { key, mergedErrors } = await this.mergeAndPersistBatchErrors(
      input.organizationId,
      input.batchId,
      input.errors,
    );
    if (key) {
      await this.batchRepository
        .updateProgress(input.batchId, {
          errorsStorageKey: key,
          errorsJson: mergedErrors.slice(0, 100) as unknown as Prisma.InputJsonValue,
        })
        .catch(() => undefined);
    }
    return { errorsStorageKey: key, totalErrors: mergedErrors.length };
  }

  async finalizeBatch(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ status: BatchStatusValue }> {
    const status: BatchStatusValue =
      input.failedCount === 0
        ? "COMPLETED"
        : input.processedCount === 0
          ? "FAILED"
          : "PARTIAL_FAILURE";

    const existing =
      typeof this.batchRepository.findById === "function"
        ? await this.batchRepository.findById(input.batchId).catch(() => null)
        : null;
    const shouldMergeErrors =
      existing !== null && (input.errors.length > 0 || Boolean(existing.errorsStorageKey));
    const merged = shouldMergeErrors
      ? await this.mergeAndPersistBatchErrors(existing.organizationId, input.batchId, input.errors)
      : { key: null, mergedErrors: input.errors };
    const errorsStorageKey = merged.key ?? existing?.errorsStorageKey ?? null;
    const finalErrors = merged.mergedErrors;

    const batch = await this.batchRepository.updateProgress(input.batchId, {
      status,
      processedCount: input.processedCount,
      failedCount: input.failedCount,
      ...(errorsStorageKey ? { errorsStorageKey } : {}),
      errorsJson:
        finalErrors.length > 0
          ? (finalErrors.slice(0, 100) as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
    });

    if (this.asyncJobsService && batch?.organizationId) {
      const job = await this.asyncJobsService
        .findLatestByResource({
          organizationId: batch.organizationId,
          workspaceId: batch.workspaceId,
          type: "BATCH_ISSUANCE",
          resourceType: "batch",
          resourceId: input.batchId,
        })
        .catch(() => null);
      if (job) {
        if (status === "COMPLETED") {
          await this.asyncJobsService
            .markSucceeded(job.id, {
              progressCurrent: input.processedCount,
              progressTotal: batch.totalCount,
              message: `Issued ${input.processedCount} of ${batch.totalCount} credentials.`,
            })
            .catch(() => undefined);
        } else if (status === "PARTIAL_FAILURE") {
          await this.asyncJobsService
            .markPartialFailure(job.id, {
              progressCurrent: input.processedCount,
              progressTotal: batch.totalCount,
              failedCount: input.failedCount,
              summary: `Issued ${input.processedCount} credentials; ${input.failedCount} row(s) failed.`,
            })
            .catch(() => undefined);
        } else {
          await this.asyncJobsService
            .markFailed(
              job.id,
              finalErrors[0]?.reason ?? `Batch failed (${input.failedCount} failed rows).`,
              {
                progressCurrent: input.processedCount,
                failedCount: input.failedCount,
              },
            )
            .catch(() => undefined);
        }
      }
    }

    return { status };
  }

  async markBatchCancelled(input: {
    batchId: string;
    processedCount: number;
    failedCount: number;
    errors: IssuanceBatchErrorItem[];
  }): Promise<{ status: BatchStatusValue }> {
    const existing =
      typeof this.batchRepository.findById === "function"
        ? await this.batchRepository.findById(input.batchId).catch(() => null)
        : null;
    const shouldMergeErrors =
      existing !== null && (input.errors.length > 0 || Boolean(existing.errorsStorageKey));
    const merged = shouldMergeErrors
      ? await this.mergeAndPersistBatchErrors(existing.organizationId, input.batchId, input.errors)
      : { key: null, mergedErrors: input.errors };
    const errorsStorageKey = merged.key ?? existing?.errorsStorageKey ?? null;
    const finalErrors = merged.mergedErrors;

    const batch = await this.batchRepository.updateProgress(input.batchId, {
      status: "CANCELLED",
      processedCount: input.processedCount,
      failedCount: input.failedCount,
      ...(errorsStorageKey ? { errorsStorageKey } : {}),
      errorsJson:
        finalErrors.length > 0
          ? (finalErrors.slice(0, 100) as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
    });

    if (this.asyncJobsService && batch?.organizationId) {
      const job = await this.asyncJobsService
        .findLatestByResource({
          organizationId: batch.organizationId,
          workspaceId: batch.workspaceId,
          type: "BATCH_ISSUANCE",
          resourceType: "batch",
          resourceId: input.batchId,
        })
        .catch(() => null);
      if (job) {
        await this.asyncJobsService
          .markCancelled(job.id, {
            progressCurrent: input.processedCount,
            failedCount: input.failedCount,
            reason: `Batch cancelled cleanly after processing ${input.processedCount} row(s).`,
          })
          .catch(() => undefined);
      }
    }

    return { status: "CANCELLED" };
  }

  async resendCredentialEmail(
    organizationId: string,
    workspaceId: string,
    credentialId: string,
    apiKeyMode?: ApiKeyModeValue,
    actorOptions?: {
      actorUser?: EmailVerificationActorUser | null;
      authKind?: "jwt" | "api_key";
    },
  ): Promise<ResendCredentialEmailResponseDto> {
    if (typeof this.organizationRepository.findSuspensionStateById === "function") {
      const susp = await this.organizationRepository.findSuspensionStateById(organizationId);
      if (susp?.suspendedAt) {
        throw new OrganizationSuspendedError(organizationId);
      }
    }

    const credential = await this.issuedCredentialRepository.findInternalForClaimEmail(
      organizationId,
      workspaceId,
      credentialId,
    );
    if (!credential) {
      throw new NotFoundException("Credential not found.");
    }
    if (apiKeyMode === "TEST" && !credential.isTest) {
      throw new NotFoundException("Credential not found.");
    }
    if (apiKeyMode === "LIVE" && credential.isTest) {
      throw new NotFoundException("Credential not found.");
    }

    const nowMs = Date.now();
    if (
      credential.isTest ||
      credential.erasedAt !== null ||
      credential.status !== "ACTIVE" ||
      credential.validFrom.getTime() > nowMs ||
      (credential.expiresAt !== null && credential.expiresAt.getTime() <= nowMs)
    ) {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
        message:
          "Only active, non-expired, non-erased live credentials that are currently valid can resend claim emails.",
      });
    }

    if (actorOptions?.authKind !== "api_key") {
      await this.emailVerificationGate?.assertCanSendLiveSingleCredentialEmail(
        actorOptions?.actorUser,
        credential.recipientEmail,
      );
    }

    const activeSuppression = this.emailSuppressionRepository
      ? await this.emailSuppressionRepository.isSuppressed(credential.recipientEmail)
      : null;
    if (activeSuppression) {
      throw new ConflictException({
        code: "EMAIL_SUPPRESSED",
        message: `Recipient email is suppressed (${activeSuppression.reason}) and cannot receive claim emails.`,
      });
    }

    await this.emailVelocityRampService?.assertWithinVelocityRamp(
      organizationId,
      [credential.recipientEmail],
      {
        mode: "sync",
        excludeEmail: actorOptions?.actorUser?.email ?? null,
      },
    );

    const jobId = generatePrefixedId("job");
    if (this.asyncJobsService) {
      await this.asyncJobsService.createJob({
        id: jobId,
        organizationId,
        workspaceId,
        type: "RECIPIENT_EMAIL",
        status: "QUEUED",
        isTest: false,
        resourceType: "credential",
        resourceId: credential.id,
        title: `Resend Recipient Email — ${credential.achievementName}`,
        progressCurrent: 0,
        progressTotal: 1,
        createdByUserId: actorOptions?.actorUser?.id ?? null,
        metadataJson: {
          resend: true,
        },
        initialStep: {
          step: "queued",
          status: "info",
          message: "Queued recipient claim email resend.",
        },
      });
    }

    try {
      const { workflowId } = await this.temporalClient.startSendCredentialEmailWorkflow(
        {
          organizationId,
          workspaceId,
          credentialId: credential.id,
          forceResend: true,
          existingJobId: this.asyncJobsService ? jobId : null,
        },
        { workflowIdSuffix: `resend-${jobId}` },
      );
      if (this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(jobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      const dispatchMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Credential ${credential.id} email resend job ${jobId} Temporal dispatch failed; marking FAILED: ${dispatchMessage}`,
      );
      if (this.asyncJobsService) {
        await this.asyncJobsService
          .markFailed(jobId, `Recipient email workflow dispatch failed: ${dispatchMessage}`, {
            progressCurrent: 0,
            failedCount: 1,
          })
          .catch(() => undefined);
      }
      throw new ServiceUnavailableException({
        code: "TEMPORAL_DISPATCH_UNAVAILABLE",
        message: "Recipient email dispatch is temporarily unavailable. Please retry shortly.",
      });
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.CREDENTIAL_EMAIL_RESENT,
      resourceType: "credential",
      resourceId: credential.id,
      metadata: {
        jobId,
        publicCode: credential.publicCode,
      },
    });

    return {
      credentialId: credential.id,
      jobId,
      status: "QUEUED",
    };
  }

  async sendCredentialEmail(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
    forceResend?: boolean;
    existingJobId?: string | null;
  }): Promise<{
    sent: boolean;
    suppressed?: boolean;
    suppressionReason?: EmailSuppressionReasonValue;
    skipped?: boolean;
    skipReason?: string;
    messageId?: string | null;
  }> {
    if (typeof this.organizationRepository.findSuspensionStateById === "function") {
      const susp = await this.organizationRepository.findSuspensionStateById(input.organizationId);
      if (susp?.suspendedAt) {
        throw new OrganizationSuspendedError(input.organizationId);
      }
    }

    const [org, workspace, credential] = await Promise.all([
      this.organizationRepository.findPortalProfileById(input.organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(input.organizationId, input.workspaceId)
        : Promise.resolve(null),
      this.issuedCredentialRepository.findInternalForClaimEmail(
        input.organizationId,
        input.workspaceId,
        input.credentialId,
      ),
    ]);

    const finalizeSkipped = async (
      skipReason: string,
      detail: string,
    ): Promise<{ sent: false; skipped: true; skipReason: string }> => {
      if (this.asyncJobsService && input.existingJobId) {
        await this.asyncJobsService
          .recordStep(input.existingJobId, "email_skipped", "warning", detail)
          .catch(() => undefined);
        await this.asyncJobsService
          .markFailed(input.existingJobId, detail, {
            progressCurrent: 0,
            failedCount: 1,
          })
          .catch(() => undefined);
      }
      return { sent: false, skipped: true, skipReason };
    };

    if (!org || !credential) {
      return finalizeSkipped(
        "NOT_FOUND",
        "Skipped recipient email: credential or organization not found.",
      );
    }

    if (credential.isTest) {
      return finalizeSkipped(
        "TEST_CREDENTIAL",
        "Skipped recipient email: test credentials do not send recipient emails.",
      );
    }

    if (!credential.sendRecipientEmail && !input.forceResend) {
      return finalizeSkipped(
        "EMAIL_DISABLED",
        "Skipped recipient email: recipient email delivery is disabled for this credential.",
      );
    }

    if (credential.erasedAt !== null && credential.erasedAt !== undefined) {
      return finalizeSkipped("ERASED", "Skipped recipient email: recipient PII has been erased.");
    }

    if (credential.status && credential.status !== "ACTIVE") {
      return finalizeSkipped(
        `STATUS_${credential.status}`,
        `Skipped recipient email: credential status is ${credential.status}.`,
      );
    }

    const nowMs = Date.now();
    if (credential.validFrom && credential.validFrom.getTime() > nowMs) {
      return finalizeSkipped(
        "NOT_YET_VALID",
        "Skipped recipient email: credential is not yet valid.",
      );
    }

    if (credential.expiresAt && credential.expiresAt.getTime() <= nowMs) {
      return finalizeSkipped("EXPIRED", "Skipped recipient email: credential has expired.");
    }

    let emailJobId: string | null = input.existingJobId ?? null;
    if (emailJobId && this.asyncJobsService) {
      await this.asyncJobsService
        .markRunning(emailJobId, "Preparing recipient claim email notification.")
        .catch(() => undefined);
    } else if (!emailJobId && this.asyncJobsService) {
      const createdJob = await this.asyncJobsService
        .createJob({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          type: "RECIPIENT_EMAIL",
          status: "RUNNING",
          isTest: credential.isTest,
          resourceType: "credential",
          resourceId: credential.id,
          title: `Recipient Email — ${credential.achievementName}`,
          progressCurrent: 0,
          progressTotal: 1,
          initialStep: {
            step: "queued",
            status: "info",
            message: "Preparing recipient claim email notification.",
          },
        })
        .catch(() => null);
      emailJobId = createdJob?.id ?? null;
    }

    try {
      const isSelfMemberEmail =
        this.orgMemberRepository &&
        typeof this.orgMemberRepository.hasActiveMemberEmail === "function"
          ? await this.orgMemberRepository.hasActiveMemberEmail(
              input.organizationId,
              credential.recipientEmail,
            )
          : false;
      try {
        await this.emailVelocityRampService?.assertWithinVelocityRamp(
          input.organizationId,
          [credential.recipientEmail],
          {
            mode: "async",
            excludeEmail: isSelfMemberEmail ? credential.recipientEmail : null,
          },
        );
      } catch (rampErr) {
        if (typeof this.emailService.recordRateLimitedSkipBestEffort === "function") {
          await this.emailService.recordRateLimitedSkipBestEffort(
            input.organizationId,
            [credential.recipientEmail],
            {
              workspaceId: input.workspaceId,
              credentialId: credential.id,
              kind: input.forceResend ? "RESEND" : "INITIAL_CLAIM",
            },
          );
        }
        throw rampErr;
      }

      const achievement =
        credential.achievementId && this.achievementRepository
          ? await this.achievementRepository
              .findByIdInWorkspaceIncludingDeleted(
                input.organizationId,
                input.workspaceId,
                credential.achievementId,
              )
              .catch(() => null)
          : null;

      const effectiveBranding = resolveEffectiveBranding(org, workspace);
      const baseOrigin = this.didService.getConfiguredBaseOrigin();
      const basePortalUrl = this.portalUrlService
        ? await this.portalUrlService.buildCredentialPortalUrl(
            input.organizationId,
            credential.publicCode,
            null,
            input.workspaceId,
          )
        : `${baseOrigin}/c/${encodeURIComponent(credential.publicCode)}`;
      const claimToken = generateCredentialClaimToken(credential.id, credential.identitySalt);
      const portalUrl = `${basePortalUrl}?claim=${encodeURIComponent(claimToken)}`;

      const escapeHtml = (value: string): string =>
        value
          .replace(/&/g, "&amp;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;")
          .replace(/"/g, "&quot;")
          .replace(/'/g, "&#39;");

      const ctaColor =
        effectiveBranding.brandPrimaryColor &&
        BRAND_HEX_COLOR_REGEX.test(effectiveBranding.brandPrimaryColor.trim())
          ? effectiveBranding.brandPrimaryColor.trim()
          : "#4f46e5";
      const ctaTextColor = getContrastingTextColor(ctaColor);

      const safeLogoUrl =
        resolveAbsoluteCredentialAssetUrl(effectiveBranding.logoUrl, baseOrigin) ?? null;

      const logoBlock = safeLogoUrl
        ? `<div style="margin-bottom:16px;"><img src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(effectiveBranding.displayName)}" style="max-height:48px;max-width:200px;object-fit:contain;" /></div>`
        : "";

      const apiBase = (process.env.API_BASE_URL?.trim() || `${baseOrigin}/api`).replace(/\/+$/, "");
      // F043 §4.5: Never embed unauthenticated /preview images in claim emails for OWNER_OTP_ONLY credentials
      const isOwnerOnly = credential.visibility === "OWNER_OTP_ONLY";
      const previewArtifact = isOwnerOnly
        ? null
        : credential.badgePngKey
          ? "badge"
          : credential.certificatePngKey
            ? "certificate"
            : null;
      const previewImgBlock = previewArtifact
        ? `<div style="margin:20px 0;text-align:center;"><a href="${escapeHtml(portalUrl)}" style="text-decoration:none;"><img src="${escapeHtml(`${apiBase}/public/credentials/${encodeURIComponent(credential.id)}/preview?artifact=${previewArtifact}`)}" alt="${escapeHtml(credential.achievementName)}" style="max-width:${previewArtifact === "badge" ? "180px" : "480px"};height:auto;border-radius:8px;border:0;" /></a></div>`
        : "";

      const interpolatedIntroText = interpolateEmailIntroText(achievement?.emailIntroText, {
        recipientName: credential.recipientName,
        achievementName: credential.achievementName,
        issuerName: effectiveBranding.displayName,
        publicCode: credential.publicCode,
      });

      const customIntroBlock = interpolatedIntroText
        ? `<p style="margin:12px 0;color:#334155;">${escapeHtml(interpolatedIntroText)}</p>`
        : "";

      const entitlements =
        typeof this.billingService.getEffectiveEntitlements === "function"
          ? await this.billingService.getEffectiveEntitlements(input.organizationId)
          : { hideCredifyBranding: true };
      const effectiveHideCredifyBranding =
        effectiveBranding.hideCredifyBranding && entitlements.hideCredifyBranding;

      const footerParts: string[] = [];
      if (effectiveBranding.portalFooterText) {
        footerParts.push(escapeHtml(effectiveBranding.portalFooterText));
      }
      if (effectiveBranding.portalSupportEmail) {
        footerParts.push(`Support: ${escapeHtml(effectiveBranding.portalSupportEmail)}`);
      }
      if (!effectiveHideCredifyBranding) {
        footerParts.push("Powered by Credify");
      }
      const footerHtml =
        footerParts.length > 0
          ? `<p style="margin-top:24px;font-size:12px;color:#64748b;">${footerParts.join(" · ")}</p>`
          : "";

      const subject = interpolateEmailSubject(achievement?.emailSubjectTemplate, {
        achievementName: credential.achievementName,
        issuerName: effectiveBranding.displayName,
        recipientName: credential.recipientName,
      });

      const html = [
        `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;">`,
        logoBlock,
        `<p>Hello ${escapeHtml(credential.recipientName)},</p>`,
        `<p><strong>${escapeHtml(effectiveBranding.displayName)}</strong> has issued you the digital credential <strong>${escapeHtml(credential.achievementName)}</strong>.</p>`,
        customIntroBlock,
        previewImgBlock,
        `<p style="margin:24px 0;"><a href="${escapeHtml(portalUrl)}" style="display:inline-block;background:${ctaColor};color:${ctaTextColor};padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;">View &amp; Share Your Credential</a></p>`,
        `<p style="font-size:13px;color:#475569;">Direct link: <a href="${escapeHtml(portalUrl)}">${escapeHtml(portalUrl)}</a></p>`,
        footerHtml,
        `</div>`,
      ].join("");

      const introTextLine = interpolatedIntroText ? `\n\n${interpolatedIntroText}` : "";

      const emailPayload = {
        to: credential.recipientEmail,
        subject,
        text: `Hello ${credential.recipientName},\n\n${effectiveBranding.displayName} has issued you the digital credential "${credential.achievementName}".${introTextLine}\n\nView, verify, and share your credential: ${portalUrl}`,
        html,
      };
      const sendOptions = {
        quotaMode: "async" as const,
        velocityRampExcludeEmail: isSelfMemberEmail ? credential.recipientEmail : null,
        deliveryContext: {
          workspaceId: input.workspaceId,
          credentialId: credential.id,
          kind: (input.forceResend ? "RESEND" : "INITIAL_CLAIM") as "INITIAL_CLAIM" | "RESEND",
        },
      };
      const result =
        typeof this.emailService.sendForWorkspace === "function"
          ? await this.emailService.sendForWorkspace(
              input.organizationId,
              input.workspaceId,
              emailPayload,
              sendOptions,
            )
          : await this.emailService.sendForOrganization(
              input.organizationId,
              emailPayload,
              sendOptions,
            );

      if (result.provider === "rate_limited_skip") {
        if (this.asyncJobsService) {
          if (emailJobId) {
            await this.asyncJobsService
              .recordStep(
                emailJobId,
                "email_skipped",
                "warning",
                "Skipped recipient email: daily emailsPerDay safety ceiling reached.",
              )
              .catch(() => undefined);
            await this.asyncJobsService
              .markFailed(emailJobId, "Daily emailsPerDay safety ceiling reached.", {
                progressCurrent: 0,
                failedCount: 1,
              })
              .catch(() => undefined);
          }
          const renderJob = await this.asyncJobsService
            .findLatestByResource({
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              type: "CREDENTIAL_RENDER",
              resourceType: "credential",
              resourceId: credential.id,
            })
            .catch(() => null);
          if (renderJob) {
            await this.asyncJobsService
              .recordStep(
                renderJob.id,
                "email_skipped",
                "warning",
                "Skipped recipient email: daily emailsPerDay safety ceiling reached.",
              )
              .catch(() => undefined);
          }
        }
        return { sent: false };
      }

      if ("suppressed" in result && result.suppressed === true) {
        const suppressionDetail = result.suppressionReason
          ? `Recipient email suppressed (${result.suppressionReason}).`
          : "Recipient email suppressed.";
        if (this.asyncJobsService) {
          if (emailJobId) {
            await this.asyncJobsService
              .recordStep(emailJobId, "email_suppressed", "warning", suppressionDetail)
              .catch(() => undefined);
            await this.asyncJobsService
              .markSucceeded(emailJobId, {
                progressCurrent: 1,
                progressTotal: 1,
                message: suppressionDetail,
              })
              .catch(() => undefined);
          }
          const renderJob = await this.asyncJobsService
            .findLatestByResource({
              organizationId: input.organizationId,
              workspaceId: input.workspaceId,
              type: "CREDENTIAL_RENDER",
              resourceType: "credential",
              resourceId: credential.id,
            })
            .catch(() => null);
          if (renderJob) {
            await this.asyncJobsService
              .recordStep(renderJob.id, "email_suppressed", "warning", suppressionDetail)
              .catch(() => undefined);
          }
        }
        return {
          sent: false,
          suppressed: true,
          ...(result.suppressionReason ? { suppressionReason: result.suppressionReason } : {}),
          messageId: null,
        };
      }

      if (this.asyncJobsService) {
        if (emailJobId) {
          await this.asyncJobsService
            .recordStep(emailJobId, "email_sent", "ok", "Recipient notification email delivered.")
            .catch(() => undefined);
          await this.asyncJobsService
            .markSucceeded(emailJobId, {
              progressCurrent: 1,
              progressTotal: 1,
              message: "Recipient email sent.",
            })
            .catch(() => undefined);
        }
        const renderJob = await this.asyncJobsService
          .findLatestByResource({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            type: "CREDENTIAL_RENDER",
            resourceType: "credential",
            resourceId: credential.id,
          })
          .catch(() => null);
        if (renderJob) {
          await this.asyncJobsService
            .recordStep(
              renderJob.id,
              "email_sent",
              "ok",
              "Recipient claim email sent via workspace email provider.",
            )
            .catch(() => undefined);
        }
      }

      return { sent: true, messageId: result.messageId };
    } catch (err) {
      if (this.asyncJobsService && emailJobId) {
        await this.asyncJobsService
          .markFailed(emailJobId, err instanceof Error ? err.message : String(err), {
            progressCurrent: 0,
            failedCount: 1,
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }
}
