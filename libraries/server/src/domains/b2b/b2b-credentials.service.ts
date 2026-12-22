import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  BRAND_HEX_COLOR_REGEX,
  type AchievementMetadataDto,
  type AchievementSubjectMetadataDto,
  type ApiKeyModeValue,
  type BatchStatusValue,
  type CredentialCryptosuiteKey,
  type DryRunCredentialResponseDto,
  type EnqueueBatchResponseDto,
  type IssuanceBatchDto,
  type IssuanceBatchErrorItem,
  type IssuedCredentialDto,
  type PaginatedCredentialsDto,
  type TemplateFormatValue,
  type TemplateOverlayElement,
} from "@credify/helpers";
import { Prisma, type IssuanceBatch } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { CredentialTemplateRepository } from "../../database/repositories/credential-template.repository.js";
import { IssuanceBatchRepository } from "../../database/repositories/issuance-batch.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type {
  BatchCredentialItemDto,
  BatchIssueCredentialsDto,
} from "../../dtos/b2b/batch-issue-credentials.dto.js";
import type { IssueV1CredentialDto } from "../../dtos/b2b/issue-v1-credential.dto.js";
import type { ListCredentialsQueryDto } from "../../dtos/credentials/list-credentials-query.dto.js";
import { validateObv3RichInputs } from "../../dtos/credentials/obv3-rich.dto.js";
import type { PatchCredentialDto } from "../../dtos/credentials/patch-credential.dto.js";
import { OBV3_ACHIEVEMENT_SCHEMA_URL } from "../../providers/credentials/obv3-schema-validator.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { EmailService } from "../../providers/mail/email.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import {
  CredentialRenderService,
  buildDefaultTemplateConfig,
  type RenderTemplateConfig,
} from "../../rendering/credential-render.service.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import { normalizeEmail } from "../auth/auth.crypto.js";
import { BillingService } from "../billing/billing.service.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";
import {
  PortalUrlService,
  resolveAbsoluteCredentialAssetUrl,
  sanitizeIssuerProfileUrl,
} from "../portal/portal-url.service.js";
import { generateCredentialClaimToken } from "../analytics/claim-token.util.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";

function mergeTemplateAndOverrideMeta(
  base: AchievementMetadataDto | null | undefined,
  override: AchievementMetadataDto | null | undefined,
): AchievementMetadataDto | undefined {
  const merged: Record<string, unknown> = {
    ...(base ? (base as Record<string, unknown>) : {}),
    ...(override ? (override as Record<string, unknown>) : {}),
  };
  return Object.keys(merged).length > 0 ? (merged as AchievementMetadataDto) : undefined;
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
  expiresAt?: string;
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
  sendRecipientEmail: boolean;
}

export interface StoredBatchItemV2 extends StoredBatchItem {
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
    private readonly templateRepository: CredentialTemplateRepository,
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
  ) {}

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
      templateId: row.templateId,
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

  private async resolveTemplateAndAchievement(
    organizationId: string,
    workspaceId: string,
    input: {
      templateId?: string;
      achievementName?: string;
      achievementDescription?: string;
      achievementCriteriaNarrative?: string;
      achievementType?: string;
      achievementMetadata?: AchievementMetadataDto;
      cryptosuite?: CredentialCryptosuiteKey;
      mandatoryPointers?: string[];
    },
  ): Promise<{
    templateConfig: RenderTemplateConfig;
    templateId: string | null;
    achievementName: string;
    achievementDescription: string;
    achievementCriteriaNarrative?: string;
    achievementType?: string;
    achievementMetadata?: AchievementMetadataDto;
    cryptosuite: CredentialCryptosuiteKey;
    mandatoryPointers?: string[];
  }> {
    if (input.templateId) {
      const tpl = await this.templateRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        input.templateId,
      );
      if (!tpl) {
        throw new NotFoundException(`Template "${input.templateId}" not found in workspace.`);
      }

      const achievementName = input.achievementName?.trim() || tpl.defaultAchievementName;
      const achievementDescription =
        input.achievementDescription?.trim() || tpl.defaultAchievementDescription;
      const achievementCriteriaNarrative =
        input.achievementCriteriaNarrative?.trim() || tpl.defaultCriteriaNarrative || undefined;
      const achievementType = input.achievementType?.trim() || tpl.achievementType || undefined;
      const achievementMetadata = mergeTemplateAndOverrideMeta(
        (tpl.achievementMetadataJson as AchievementMetadataDto | null) ?? null,
        input.achievementMetadata,
      );
      const cryptosuite: CredentialCryptosuiteKey =
        input.cryptosuite ??
        (tpl.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022");
      const templatePointers = Array.isArray(tpl.defaultMandatoryPointersJson)
        ? tpl.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
        : undefined;
      const mandatoryPointers =
        input.mandatoryPointers !== undefined ? input.mandatoryPointers : templatePointers;

      return {
        templateId: tpl.id,
        templateConfig: {
          widthPx: tpl.widthPx,
          heightPx: tpl.heightPx,
          format: tpl.format as TemplateFormatValue,
          backgroundStorageKey: tpl.backgroundStorageKey,
          backgroundContentType: tpl.backgroundContentType,
          elements: (tpl.elementsJson as unknown as TemplateOverlayElement[]) ?? [],
        },
        achievementName,
        achievementDescription,
        achievementCriteriaNarrative,
        achievementType,
        achievementMetadata,
        cryptosuite,
        mandatoryPointers,
      };
    }

    const achievementName = input.achievementName?.trim();
    const achievementDescription = input.achievementDescription?.trim();
    if (!achievementName || !achievementDescription) {
      throw new BadRequestException(
        "achievementName and achievementDescription are required when templateId is not provided.",
      );
    }

    return {
      templateId: null,
      templateConfig: buildDefaultTemplateConfig("CERTIFICATE_A4_LANDSCAPE"),
      achievementName,
      achievementDescription,
      achievementCriteriaNarrative: input.achievementCriteriaNarrative?.trim() || undefined,
      achievementType: input.achievementType?.trim() || undefined,
      achievementMetadata: input.achievementMetadata,
      cryptosuite: input.cryptosuite ?? "eddsa-rdfc-2022",
      mandatoryPointers: input.mandatoryPointers,
    };
  }

  /**
   * Stateless ?dry_run=true preflight (F008 §4.5 / AC-3):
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
    const org = await this.organizationRepository.findActiveById(organizationId);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const historical = this.credentialsService.parseHistoricalImportFields({
      externalId: dto.externalId,
      issuedAt: dto.issuedAt,
      expiresAt: dto.expiresAt,
      revokedAt: dto.revokedAt,
      revocationReason: dto.revocationReason,
    });

    const resolved = await this.resolveTemplateAndAchievement(organizationId, workspaceId, {
      ...dto,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
    });
    const previewId = `dry-run-${randomUUID()}`;
    const issuedAt = historical.issuedAt;
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const issuerDid = await this.didService.resolveActiveIssuerDid(organizationId);
    const issuerProfileUrl = this.portalUrlService
      ? await this.portalUrlService.resolveIssuerProfileUrl(organizationId, org.issuerWebsiteUrl)
      : (sanitizeIssuerProfileUrl(org.issuerWebsiteUrl) ??
        sanitizeIssuerProfileUrl(process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim()));
    const issuerImageUrl = resolveAbsoluteCredentialAssetUrl(org.logoUrl, baseOrigin);
    const achievementImageUrl = resolveAbsoluteCredentialAssetUrl(
      dto.achievementImageUrl,
      baseOrigin,
    );
    const dryRunPortalUrl = this.portalUrlService
      ? await this.portalUrlService.buildCredentialPortalUrl(organizationId, previewId)
      : `${baseOrigin}/c/${encodeURIComponent(previewId)}`;

    const warnings = this.renderService.evaluateLayoutWarnings(resolved.templateConfig, {
      credentialId: previewId,
      recipientName: dto.recipientName.trim(),
      achievementName: resolved.achievementName,
      achievementDescription: resolved.achievementDescription,
      issuerName: org.name,
      issuedAt,
      verificationUrl: dryRunPortalUrl,
      customFields: dto.customFields ?? null,
    });

    const previewCredentialUri = `${baseOrigin}/api/public/credentials/${previewId}`;
    const previewAchievementId =
      resolved.achievementMetadata?.externalAchievementId?.trim() ||
      (resolved.templateId
        ? `${baseOrigin}/api/public/achievements/${encodeURIComponent(resolved.templateId)}`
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
        name: org.name,
        ...(issuerProfileUrl ? { url: issuerProfileUrl } : {}),
        ...(issuerImageUrl ? { image: { id: issuerImageUrl, type: "Image" } } : {}),
      },
      awardedDate: issuedAt.toISOString(),
      validFrom: issuedAt.toISOString(),
      ...(historical.expiresAt ? { validUntil: historical.expiresAt.toISOString() } : {}),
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
      issuerDid,
      templateId: resolved.templateId,
      warnings,
      previewPayloadJson,
    };
  }

  /**
   * Synchronous OBv3 issuance + async Temporal pipeline dispatch (`issueCredentialWorkflowV1`).
   */
  async issueCredentialV1(
    organizationId: string,
    workspaceId: string,
    dto: IssueV1CredentialDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<IssuedCredentialDto> {
    const result = await this.issueCredentialV1WithMeta(
      organizationId,
      workspaceId,
      dto,
      apiKeyMode,
    );
    return result.credential;
  }

  async issueCredentialV1WithMeta(
    organizationId: string,
    workspaceId: string,
    dto: IssueV1CredentialDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<{ credential: IssuedCredentialDto; deduplicated: boolean }> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
      subjectMetadata: dto.subjectMetadata as AchievementSubjectMetadataDto | undefined,
    });

    const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode);
    const resolved = await this.resolveTemplateAndAchievement(organizationId, workspaceId, {
      ...dto,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
    });
    const isPreRevoked = dto.revokedAt !== undefined || dto.revocationReason !== undefined;
    const sendRecipientEmail = isTest || isPreRevoked ? false : (dto.sendRecipientEmail ?? true);

    const { credential: issued, deduplicated } =
      await this.credentialsService.issueDirectCredentialWithMeta(
        organizationId,
        workspaceId,
        {
          standardType: dto.standardType ?? "OBV3",
          cryptosuite: resolved.cryptosuite,
          mandatoryPointers: resolved.mandatoryPointers,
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
          expiresAt: dto.expiresAt,
          customFields: dto.customFields,
          evidence: dto.evidence,
        },
        {
          templateId: resolved.templateId,
          externalId: dto.externalId,
          issuedAt: dto.issuedAt,
          revokedAt: dto.revokedAt,
          revocationReason: dto.revocationReason,
          isTest,
          sendRecipientEmail,
        },
      );

    RequestContextStore.patch({ credentialId: issued.id });

    // Deduplicated re-imports and historically pre-revoked imports skip issueCredentialWorkflowV1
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
        templateId: resolved.templateId,
        isTest,
        sendRecipientEmail,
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
   * (<64KB Temporal rule) + 202 dispatch via immutable issueBatchWorkflowV3 (F015 §4.1).
   */
  async issueBatchV1(
    organizationId: string,
    workspaceId: string,
    createdByUserId: string | null,
    dto: BatchIssueCredentialsDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<EnqueueBatchResponseDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("batch_ingestion_enabled");
    const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode);
    if (!Array.isArray(dto.items) || dto.items.length < 1 || dto.items.length > 500) {
      throw new BadRequestException("Batch items must contain between 1 and 500 entries.");
    }

    let tpl: Awaited<ReturnType<CredentialTemplateRepository["findActiveByIdInWorkspace"]>> = null;
    if (dto.templateId) {
      tpl = await this.templateRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        dto.templateId,
      );
      if (!tpl) {
        throw new NotFoundException(`Template "${dto.templateId}" not found in workspace.`);
      }
    }

    const defaultSendEmail = isTest ? false : (dto.sendRecipientEmail ?? true);
    const seenExternalIds = new Set<string>();
    const normalizedItems: StoredBatchItemV2[] = dto.items.map(
      (item: BatchCredentialItemDto, index: number) => {
        validateObv3RichInputs({
          achievementType: item.achievementType,
          achievementMetadata: item.achievementMetadata as AchievementMetadataDto | undefined,
          subjectMetadata: item.subjectMetadata as AchievementSubjectMetadataDto | undefined,
        });

        const achievementName = item.achievementName?.trim() || tpl?.defaultAchievementName;
        const achievementDescription =
          item.achievementDescription?.trim() || tpl?.defaultAchievementDescription;
        if (!achievementName || !achievementDescription) {
          throw new BadRequestException(
            `Batch item at index ${index} requires achievementName and achievementDescription when no template defaults are provided.`,
          );
        }

        const historical = this.credentialsService.parseHistoricalImportFields({
          externalId: item.externalId,
          issuedAt: item.issuedAt,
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
        const mergedAchievementMeta = mergeTemplateAndOverrideMeta(
          (tpl?.achievementMetadataJson as AchievementMetadataDto | null) ?? null,
          item.achievementMetadata as AchievementMetadataDto | undefined,
        );
        const itemCryptosuite: CredentialCryptosuiteKey | undefined =
          item.cryptosuite ??
          (tpl?.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : undefined);
        const itemMandatoryPointers =
          item.mandatoryPointers ??
          (Array.isArray(tpl?.defaultMandatoryPointersJson)
            ? tpl.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
            : undefined);
        return {
          index,
          recipientName: item.recipientName.trim(),
          recipientEmail: item.recipientEmail.trim(),
          achievementName,
          achievementDescription,
          achievementCriteriaNarrative:
            item.achievementCriteriaNarrative?.trim() || tpl?.defaultCriteriaNarrative || undefined,
          achievementImageUrl: item.achievementImageUrl,
          achievementType: item.achievementType?.trim() || tpl?.achievementType || undefined,
          achievementMetadata: mergedAchievementMeta,
          subjectMetadata: item.subjectMetadata as AchievementSubjectMetadataDto | undefined,
          ...(itemCryptosuite ? { cryptosuite: itemCryptosuite } : {}),
          ...(itemMandatoryPointers ? { mandatoryPointers: itemMandatoryPointers } : {}),
          issuedAt: item.issuedAt ? historical.issuedAt.toISOString() : undefined,
          expiresAt: historical.expiresAt ? historical.expiresAt.toISOString() : undefined,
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
    const netNewCount = Math.max(0, normalizedItems.length - existingMatches.length);

    const batchId = randomUUID();
    RequestContextStore.patch({ batchId });
    const itemsStorageKey = `batches/${organizationId}/${batchId}/items.json`;

    // 1. Atomically reserve net-new batch quota upfront ONLY when !isTest && netNewCount > 0 (F015 §4.1, F018 §4.1)
    let v1MeterQueued = false;
    await this.prisma.$transaction(async (tx) => {
      if (!isTest && netNewCount > 0) {
        v1MeterQueued = Boolean(
          await this.billingService.reserveCredentialsQuota(
            tx,
            organizationId,
            netNewCount,
            `batch:${batchId}`,
          ),
        );
      }

      await this.batchRepository.create(
        {
          id: batchId,
          organizationId,
          workspaceId,
          templateId: tpl?.id ?? null,
          isTest,
          totalCount: normalizedItems.length,
          itemsStorageKey,
          createdByUserId,
        },
        tx,
      );
    });

    if (v1MeterQueued && typeof this.billingService.triggerMeterFlushBestEffort === "function") {
      this.billingService.triggerMeterFlushBestEffort();
    }

    // 2. Persist normalized batch payload to StorageService so Temporal payload stays < 1 KB
    await this.storageService.upload({
      key: itemsStorageKey,
      body: Buffer.from(JSON.stringify(normalizedItems), "utf8"),
      contentType: "application/json",
    });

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
          createdByUserId,
          metadataJson: { templateId: tpl?.id ?? null },
        });
        batchJobId = job.id;
        RequestContextStore.patch({ asyncJobId: batchJobId });
      } catch {
        batchJobId = null;
      }
    }

    // 3. Dispatch immutable versioned Temporal issueBatchWorkflowV4 (F022 Law #7)
    try {
      const { workflowId } = await this.temporalClient.startIssueBatchWorkflowV4({
        organizationId,
        workspaceId,
        batchId,
        templateId: tpl?.id ?? null,
        isTest,
        itemsStorageKey,
      });
      RequestContextStore.patch({ workflowId });
      await this.batchRepository.setWorkflowId(batchId, workflowId);
      if (batchJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(batchJobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Batch ${batchId} persisted, but Temporal V4 dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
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
        templateId: tpl?.id ?? null,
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
   * Fast-fail quota pre-check -> Storage upload -> atomic tx (preflight claim + quota reservation + batch create)
   * with best-effort storage cleanup on rollback -> Temporal issueBatchWorkflowV4 dispatch.
   */
  async enqueuePreparedBatchV2(input: {
    organizationId: string;
    workspaceId: string;
    createdByUserId: string | null;
    templateId: string | null;
    isTest: boolean;
    sourceFileName: string | null;
    items: StoredBatchItem[];
    beforeCommitTx?: (tx: Prisma.TransactionClient, batchId: string) => Promise<void>;
    afterBatchCreateTx?: (tx: Prisma.TransactionClient, batchId: string) => Promise<void>;
  }): Promise<{ batchId: string; status: "QUEUED"; totalCount: number; isTest: boolean }> {
    if (input.items.length < 1 || input.items.length > 5000) {
      throw new BadRequestException(
        "Prepared batch items must contain between 1 and 5000 entries.",
      );
    }

    // 1. Fast-fail quota check before writing to StorageService (zero orphan objects on 402)
    if (!input.isTest) {
      await this.billingService.assertPlanLimit(
        input.organizationId,
        "credentials",
        input.items.length,
      );
    }

    const batchId = randomUUID();
    RequestContextStore.patch({ batchId });
    const itemsStorageKey = `batches/${input.organizationId}/${batchId}/items.json`;

    // 2. Upload items.json to StorageService before DB tx
    await this.storageService.upload({
      key: itemsStorageKey,
      body: Buffer.from(JSON.stringify(input.items), "utf8"),
      contentType: "application/json",
    });

    // 3. Atomic Prisma transaction with best-effort storage cleanup on rollback
    let v2MeterQueued = false;
    try {
      await this.prisma.$transaction(async (tx) => {
        if (input.beforeCommitTx) {
          await input.beforeCommitTx(tx, batchId);
        }

        if (!input.isTest) {
          v2MeterQueued = Boolean(
            await this.billingService.reserveCredentialsQuota(
              tx,
              input.organizationId,
              input.items.length,
              `batch:${batchId}`,
            ),
          );
        }

        await this.batchRepository.create(
          {
            id: batchId,
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            templateId: input.templateId,
            isTest: input.isTest,
            sourceFileName: input.sourceFileName,
            totalCount: input.items.length,
            itemsStorageKey,
            createdByUserId: input.createdByUserId,
          },
          tx,
        );

        if (input.afterBatchCreateTx) {
          await input.afterBatchCreateTx(tx, batchId);
        }
      });
    } catch (err) {
      await this.storageService.delete(itemsStorageKey).catch(() => undefined);
      throw err;
    }

    if (v2MeterQueued && typeof this.billingService.triggerMeterFlushBestEffort === "function") {
      this.billingService.triggerMeterFlushBestEffort();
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
          createdByUserId: input.createdByUserId,
          metadataJson: {
            templateId: input.templateId,
            sourceFileName: input.sourceFileName,
          },
        });
        preparedJobId = job.id;
        RequestContextStore.patch({ asyncJobId: preparedJobId });
      } catch {
        preparedJobId = null;
      }
    }

    // 4. Dispatch durable Temporal issueBatchWorkflowV4 (cooperative cancellation + AsyncJob sync)
    try {
      const { workflowId } = await this.temporalClient.startIssueBatchWorkflowV4({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        batchId,
        templateId: input.templateId,
        isTest: input.isTest,
        itemsStorageKey,
      });
      RequestContextStore.patch({ workflowId });
      await this.batchRepository.setWorkflowId(batchId, workflowId);
      if (preparedJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(preparedJobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Batch V4 ${batchId} persisted, but Temporal dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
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
        templateId: input.templateId,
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
    query: ListCredentialsQueryDto,
    queryIsTest: string | undefined,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<PaginatedCredentialsDto> {
    const isTestFilter = this.resolveReadIsTestFilter(queryIsTest, apiKeyMode);
    return this.credentialsService.listCredentials(
      organizationId,
      workspaceId,
      query,
      isTestFilter,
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
    templateId?: string | null;
    isTest: boolean;
    item: StoredBatchItem;
  }): Promise<{ credentialId: string; revision: number; sendRecipientEmail: boolean }> {
    const issued = await this.credentialsService.issueDirectCredential(
      input.organizationId,
      input.workspaceId,
      {
        standardType: "OBV3",
        recipientName: input.item.recipientName,
        recipientEmail: input.item.recipientEmail,
        achievementName: input.item.achievementName,
        achievementDescription: input.item.achievementDescription,
        achievementCriteriaNarrative: input.item.achievementCriteriaNarrative,
        achievementImageUrl: input.item.achievementImageUrl,
        expiresAt: input.item.expiresAt,
        customFields: input.item.customFields,
        evidence: input.item.evidence,
      },
      {
        templateId: input.templateId ?? null,
        batchId: input.batchId,
        isTest: input.isTest,
        sendRecipientEmail: input.isTest ? false : input.item.sendRecipientEmail,
        // Quota was already reserved atomically upfront for the full batch!
        skipQuotaReservation: true,
      },
    );

    return {
      credentialId: issued.id,
      revision: issued.revision,
      sendRecipientEmail: issued.sendRecipientEmail ?? false,
    };
  }

  async loadBatchSliceV2(
    itemsStorageKey: string,
    offset: number,
    limit: number,
  ): Promise<StoredBatchItemV2[]> {
    const obj = await this.storageService.get(itemsStorageKey);
    const items = JSON.parse(obj.body.toString("utf8")) as StoredBatchItemV2[];
    return items.slice(offset, offset + limit);
  }

  async signSingleBatchItemV2(input: {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    templateId?: string | null;
    isTest: boolean;
    item: StoredBatchItemV2;
  }): Promise<{
    credentialId: string;
    revision: number;
    sendRecipientEmail: boolean;
    skipChildWorkflow: boolean;
  }> {
    const { credential, deduplicated } =
      await this.credentialsService.issueDirectCredentialWithMeta(
        input.organizationId,
        input.workspaceId,
        {
          standardType: "OBV3",
          ...(input.item.cryptosuite ? { cryptosuite: input.item.cryptosuite } : {}),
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
          expiresAt: input.item.expiresAt,
          customFields: input.item.customFields,
          evidence: input.item.evidence,
        },
        {
          templateId: input.templateId ?? null,
          batchId: input.batchId,
          externalId: input.item.externalId,
          issuedAt: input.item.issuedAt,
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
      sendRecipientEmail: skipChildWorkflow ? false : (credential.sendRecipientEmail ?? false),
      skipChildWorkflow,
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
      await this.storageService.upload({
        key,
        body: Buffer.from(JSON.stringify(mergedErrors), "utf8"),
        contentType: "application/json",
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

  async sendCredentialEmail(input: {
    organizationId: string;
    workspaceId: string;
    credentialId: string;
  }): Promise<{ sent: boolean; messageId?: string }> {
    const [org, credential] = await Promise.all([
      this.organizationRepository.findPortalProfileById(input.organizationId),
      this.issuedCredentialRepository.findInternalForClaimEmail(
        input.organizationId,
        input.workspaceId,
        input.credentialId,
      ),
    ]);

    if (!org || !credential) {
      return { sent: false };
    }

    if (credential.isTest || !credential.sendRecipientEmail) {
      return { sent: false };
    }

    let emailJobId: string | null = null;
    if (this.asyncJobsService) {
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

    const basePortalUrl = this.portalUrlService
      ? await this.portalUrlService.buildCredentialPortalUrl(input.organizationId, credential.id)
      : `${this.didService.getConfiguredBaseOrigin()}/c/${encodeURIComponent(credential.id)}`;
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
      org.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(org.brandPrimaryColor.trim())
        ? org.brandPrimaryColor.trim()
        : "#4f46e5";

    const safeLogoUrl =
      org.logoUrl && /^https?:\/\//i.test(org.logoUrl.trim()) ? org.logoUrl.trim() : null;

    const logoBlock = safeLogoUrl
      ? `<div style="margin-bottom:16px;"><img src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(org.name)}" style="max-height:48px;max-width:200px;object-fit:contain;" /></div>`
      : "";

    const footerParts: string[] = [];
    if (org.portalFooterText) {
      footerParts.push(escapeHtml(org.portalFooterText));
    }
    if (org.portalSupportEmail) {
      footerParts.push(`Support: ${escapeHtml(org.portalSupportEmail)}`);
    }
    if (!org.hideCredifyBranding) {
      footerParts.push("Powered by Credify");
    }
    const footerHtml =
      footerParts.length > 0
        ? `<p style="margin-top:24px;font-size:12px;color:#64748b;">${footerParts.join(" · ")}</p>`
        : "";

    const html = [
      `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;">`,
      logoBlock,
      `<p>Hello ${escapeHtml(credential.recipientName)},</p>`,
      `<p><strong>${escapeHtml(org.name)}</strong> has issued you the digital credential <strong>${escapeHtml(credential.achievementName)}</strong>.</p>`,
      `<p style="margin:24px 0;"><a href="${escapeHtml(portalUrl)}" style="display:inline-block;background:${ctaColor};color:#ffffff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;">View &amp; Share Your Credential</a></p>`,
      `<p style="font-size:13px;color:#475569;">Direct link: <a href="${escapeHtml(portalUrl)}">${escapeHtml(portalUrl)}</a></p>`,
      footerHtml,
      `</div>`,
    ].join("");

    try {
      const result = await this.emailService.sendForOrganization(input.organizationId, {
        to: credential.recipientEmail,
        subject: `You earned "${credential.achievementName}" from ${org.name}`,
        text: `Hello ${credential.recipientName},\n\n${org.name} has issued you the digital credential "${credential.achievementName}".\n\nView, verify, and share your credential: ${portalUrl}`,
        html,
      });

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
