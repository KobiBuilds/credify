import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  BCP47_LOCALE_REGEX,
  generatePrefixedId,
  type AchievementDto,
  type AchievementMetadataDto,
  type CredentialStatusMode,
  type CredentialVisibility,
  type CursorPaginatedResponseDto,
  type DesignKindValue,
  type DesignPresetValue,
  type DesignStarterKey,
  type DesignSummaryDto,
  type DesignTintModeValue,
  type Obv3AlignmentItem,
  type Obv3ResultDescriptionItem,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPageAsync,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import { Prisma } from "../../database/generated/prisma/client.js";
import {
  AchievementRepository,
  type AchievementRecord,
} from "../../database/repositories/achievement.repository.js";
import {
  DesignTemplateRepository,
  type DesignSummaryRecord,
} from "../../database/repositories/design-template.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import type { CloneAchievementDto } from "../../dtos/common/clone-resource.dto.js";
import type { CreateAchievementDto } from "../../dtos/achievements/create-achievement.dto.js";
import type { UpdateAchievementDto } from "../../dtos/achievements/update-achievement.dto.js";
import { validateObv3RichInputs } from "../../dtos/credentials/obv3-rich.dto.js";
import {
  SelectiveDisclosurePointerError,
  validateJsonPointerSyntax,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { toRenderDesignConfig } from "../../rendering/credential-artifact.service.js";
import { CredentialRenderService } from "../../rendering/credential-render.service.js";
import { BillingService } from "../billing/billing.service.js";
import { PortalQuarantinedException } from "../billing/suspension.exceptions.js";
import {
  filterAttachedEndorsementsForTarget,
  parseAttachedEndorsementsJson,
} from "../endorsements/endorsements.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";
import { resolveEffectiveBranding } from "../portal/effective-branding.util.js";

function sanitizeOptionalLocale(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.length > 35 || !BCP47_LOCALE_REGEX.test(cleaned)) {
    throw new BadRequestException(
      "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US, ka).",
    );
  }
  return cleaned;
}

function sanitizeOptionalEnrollUrl(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.length > 512) {
    throw new BadRequestException("enrollUrl must be at most 512 characters.");
  }
  try {
    const parsed = new URL(cleaned);
    if (parsed.protocol !== "https:") {
      throw new BadRequestException("enrollUrl must use the https:// scheme.");
    }
    if (parsed.username || parsed.password) {
      throw new BadRequestException("enrollUrl must not contain embedded credentials.");
    }
    return parsed.toString();
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException("enrollUrl must be a valid https:// URL.");
  }
}

function formatPublicAlignment(item: Obv3AlignmentItem): Record<string, unknown> {
  return {
    type: ["Alignment"],
    targetName: item.targetName,
    targetUrl: item.targetUrl,
    ...(item.targetCode ? { targetCode: item.targetCode } : {}),
    ...(item.targetDescription ? { targetDescription: item.targetDescription } : {}),
    ...(item.targetFramework ? { targetFramework: item.targetFramework } : {}),
    ...(item.targetType ? { targetType: item.targetType } : {}),
  };
}

function formatPublicResultDescription(item: Obv3ResultDescriptionItem): Record<string, unknown> {
  return {
    id: item.id && item.id.trim().length > 0 ? item.id.trim() : `urn:uuid:${randomUUID()}`,
    type: ["ResultDescription"],
    name: item.name,
    resultType: item.resultType,
    ...(item.valueMin !== undefined ? { valueMin: item.valueMin } : {}),
    ...(item.valueMax !== undefined ? { valueMax: item.valueMax } : {}),
    ...(item.requiredValue !== undefined ? { requiredValue: item.requiredValue } : {}),
    ...(item.requiredLevel !== undefined ? { requiredLevel: item.requiredLevel } : {}),
    ...(item.allowedValue && item.allowedValue.length > 0
      ? { allowedValue: item.allowedValue }
      : {}),
    ...(item.alignment && item.alignment.length > 0
      ? { alignment: item.alignment.map(formatPublicAlignment) }
      : {}),
  };
}

function sanitizeEmailSubjectTemplate(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const cleaned = raw
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 200);
  return cleaned.length > 0 ? cleaned : null;
}

function sanitizeEmailIntroText(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  const cleaned = raw.trim().slice(0, 1000);
  return cleaned.length > 0 ? cleaned : null;
}

@Injectable()
export class AchievementsService {
  constructor(
    private readonly achievementRepository: AchievementRepository,
    private readonly designRepository: DesignTemplateRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly storageService: StorageService,
    private readonly renderService: CredentialRenderService,
    private readonly didService: DidService,
    @Optional()
    private readonly issuedCredentialRepository?: IssuedCredentialRepository,
    @Optional()
    private readonly auditLogService?: AuditLogService,
    @Optional()
    private readonly billingService?: BillingService,
    @Optional()
    private readonly workspaceRepository?: WorkspaceRepository,
  ) {}

  buildPublicAchievementUrl(achievementId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/achievements/${encodeURIComponent(achievementId)}`;
  }

  buildPublicBadgeImageUrl(achievementId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/achievements/${encodeURIComponent(achievementId)}/image`;
  }

  private async toDesignSummaryDto(
    design: DesignSummaryRecord | null,
  ): Promise<DesignSummaryDto | null> {
    if (!design || design.deletedAt !== null) {
      return null;
    }
    let backgroundUrl: string | null = null;
    if (design.backgroundStorageKey) {
      try {
        backgroundUrl = await this.storageService.getUrl(design.backgroundStorageKey);
      } catch {
        backgroundUrl = null;
      }
    }
    return {
      id: design.id,
      name: design.name,
      kind: design.kind as DesignKindValue,
      preset: design.preset as DesignPresetValue,
      widthPx: design.widthPx,
      heightPx: design.heightPx,
      starterKey: (design.starterKey as DesignStarterKey | null) ?? null,
      tintMode: design.tintMode as DesignTintModeValue,
      accentColorHex: design.accentColorHex,
      backgroundUrl,
    };
  }

  async toDto(row: AchievementRecord, issuedCount?: number): Promise<AchievementDto> {
    const [certificateDesign, badgeDesign] = await Promise.all([
      this.toDesignSummaryDto(row.certificateDesign),
      this.toDesignSummaryDto(row.badgeDesign),
    ]);

    const achievementMetadata =
      (row.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const attachedEndorsements = parseAttachedEndorsementsJson(row.attachedEndorsementsJson);
    const publicAchievementUrl = this.buildPublicAchievementUrl(row.id);
    const canonicalAchievementId =
      achievementMetadata?.externalAchievementId?.trim() || publicAchievementUrl;
    const publicBadgeImageUrl = badgeDesign ? this.buildPublicBadgeImageUrl(row.id) : null;

    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      name: row.name,
      description: row.description,
      criteriaNarrative: row.criteriaNarrative,
      certificateDesignId: certificateDesign ? certificateDesign.id : null,
      badgeDesignId: badgeDesign ? badgeDesign.id : null,
      certificateDesign,
      badgeDesign,
      achievementType: row.achievementType ?? null,
      achievementMetadata,
      attachedEndorsements,
      defaultCryptosuite:
        row.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022",
      defaultMandatoryPointers: Array.isArray(row.defaultMandatoryPointersJson)
        ? row.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
        : null,
      defaultExpiresInDays: row.defaultExpiresInDays ?? null,
      defaultStatusMode: (row.defaultStatusMode ?? "REVOCATION_ONLY") as CredentialStatusMode,
      emailSubjectTemplate: row.emailSubjectTemplate ?? null,
      emailIntroText: row.emailIntroText ?? null,
      defaultLocale: row.defaultLocale ?? null,
      searchEngineIndexing: row.searchEngineIndexing ?? null,
      defaultVisibility: (row.defaultVisibility ?? "PUBLIC") as CredentialVisibility,
      preventDuplicateRecipientEmail: row.preventDuplicateRecipientEmail ?? false,
      isPublicCatalog: row.isPublicCatalog ?? false,
      enrollUrl: row.enrollUrl ?? null,
      publicAchievementUrl,
      canonicalAchievementId,
      publicBadgeImageUrl,
      ...(issuedCount !== undefined ? { issuedCount } : {}),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private validateMandatoryPointersInput(pointers?: string[] | null): void {
    if (!pointers) {
      return;
    }
    for (const ptr of pointers) {
      try {
        validateJsonPointerSyntax(ptr);
      } catch (err) {
        if (err instanceof SelectiveDisclosurePointerError) {
          throw new BadRequestException(err.message);
        }
        throw err;
      }
    }
  }

  private async assertValidDesignLink(
    organizationId: string,
    workspaceId: string,
    designId: string,
    expectedKind: DesignKindValue,
  ): Promise<void> {
    const design = await this.designRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      designId,
    );
    if (!design) {
      throw new NotFoundException(
        `${expectedKind === "CERTIFICATE" ? "Certificate" : "Badge"} design not found in this workspace.`,
      );
    }
    if (design.kind !== expectedKind) {
      throw new BadRequestException(
        `Design "${design.name}" has kind "${design.kind}" but "${expectedKind}" is required.`,
      );
    }
  }

  async listAchievements(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ items: AchievementDto[] }> {
    const rows = await this.achievementRepository.listInWorkspace(organizationId, workspaceId);
    const counts = this.issuedCredentialRepository
      ? await this.issuedCredentialRepository.countIssuedByAchievementIds(
          organizationId,
          workspaceId,
          rows.map((r) => r.id),
        )
      : new Map<string, number>();

    const items = await Promise.all(rows.map((row) => this.toDto(row, counts.get(row.id) ?? 0)));
    return { items };
  }

  async listAchievementsCursor(
    organizationId: string,
    workspaceId: string,
    query: { cursor?: string; limit?: number } = {},
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<AchievementDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "ach");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const rows = await this.achievementRepository.listInWorkspaceCursor({
      organizationId,
      workspaceId,
      limit,
      cursor,
    });

    return finalizeKeysetPageAsync(rows, limit, async (pageRows) => {
      const counts = this.issuedCredentialRepository
        ? await this.issuedCredentialRepository.countIssuedByAchievementIds(
            organizationId,
            workspaceId,
            pageRows.map((r) => r.id),
          )
        : new Map<string, number>();
      return Promise.all(pageRows.map((row) => this.toDto(row, counts.get(row.id) ?? 0)));
    });
  }

  async getAchievement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
  ): Promise<AchievementDto> {
    const row = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!row) {
      throw new NotFoundException("Achievement not found.");
    }
    const counts = this.issuedCredentialRepository
      ? await this.issuedCredentialRepository.countIssuedByAchievementIds(
          organizationId,
          workspaceId,
          [row.id],
        )
      : new Map<string, number>();
    return this.toDto(row, counts.get(row.id) ?? 0);
  }

  async createAchievement(
    organizationId: string,
    workspaceId: string,
    dto: CreateAchievementDto,
  ): Promise<AchievementDto> {
    validateObv3RichInputs({
      achievementType: dto.achievementType ?? undefined,
      achievementMetadata:
        (dto.achievementMetadata as AchievementMetadataDto | null | undefined) ?? undefined,
    });
    this.validateMandatoryPointersInput(dto.defaultMandatoryPointers);

    if (dto.certificateDesignId) {
      await this.assertValidDesignLink(
        organizationId,
        workspaceId,
        dto.certificateDesignId,
        "CERTIFICATE",
      );
    }
    if (dto.badgeDesignId) {
      await this.assertValidDesignLink(organizationId, workspaceId, dto.badgeDesignId, "BADGE");
    }

    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "achievements", 1);
    }

    const created = await this.achievementRepository.create({
      id: generatePrefixedId("ach"),
      organizationId,
      workspaceId,
      name: dto.name.trim(),
      description: dto.description.trim(),
      criteriaNarrative: dto.criteriaNarrative ? dto.criteriaNarrative.trim() : null,
      certificateDesignId: dto.certificateDesignId ?? null,
      badgeDesignId: dto.badgeDesignId ?? null,
      achievementType: dto.achievementType ? dto.achievementType.trim() : null,
      achievementMetadataJson: dto.achievementMetadata
        ? (dto.achievementMetadata as unknown as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      defaultCryptosuite: dto.defaultCryptosuite ?? "eddsa-rdfc-2022",
      defaultMandatoryPointersJson:
        dto.defaultMandatoryPointers && dto.defaultMandatoryPointers.length > 0
          ? (dto.defaultMandatoryPointers as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      defaultExpiresInDays: dto.defaultExpiresInDays ?? null,
      defaultStatusMode: dto.defaultStatusMode ?? "REVOCATION_ONLY",
      emailSubjectTemplate: sanitizeEmailSubjectTemplate(dto.emailSubjectTemplate) ?? null,
      emailIntroText: sanitizeEmailIntroText(dto.emailIntroText) ?? null,
      defaultLocale: sanitizeOptionalLocale(dto.defaultLocale) ?? null,
      searchEngineIndexing: dto.searchEngineIndexing ?? null,
      defaultVisibility: dto.defaultVisibility ?? "PUBLIC",
      preventDuplicateRecipientEmail: dto.preventDuplicateRecipientEmail ?? false,
      isPublicCatalog: dto.isPublicCatalog ?? false,
      enrollUrl: sanitizeOptionalEnrollUrl(dto.enrollUrl) ?? null,
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ACHIEVEMENT_CREATED,
      resourceType: "achievement",
      resourceId: created.id,
      metadata: {
        name: created.name,
        hasCertificateDesign: Boolean(created.certificateDesignId),
        hasBadgeDesign: Boolean(created.badgeDesignId),
      },
    });

    return this.toDto(created, 0);
  }

  async cloneAchievement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    dto?: CloneAchievementDto,
    actor?: { actorUserId?: string | null },
  ): Promise<AchievementDto> {
    const source = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!source) {
      throw new NotFoundException("Achievement not found.");
    }

    if (this.billingService) {
      await this.billingService.assertPlanLimit(organizationId, "achievements", 1);
    }

    const requestedName = dto?.name?.trim();
    const clonedName = requestedName
      ? requestedName.slice(0, 200)
      : `${source.name.slice(0, 193)} (Copy)`;

    const activeCertDesignId =
      source.certificateDesign && source.certificateDesign.deletedAt === null
        ? source.certificateDesignId
        : null;
    const activeBadgeDesignId =
      source.badgeDesign && source.badgeDesign.deletedAt === null ? source.badgeDesignId : null;

    const created = await this.achievementRepository.create({
      id: generatePrefixedId("ach"),
      organizationId,
      workspaceId,
      name: clonedName,
      description: source.description,
      criteriaNarrative: source.criteriaNarrative,
      certificateDesignId: activeCertDesignId,
      badgeDesignId: activeBadgeDesignId,
      achievementType: source.achievementType ?? null,
      achievementMetadataJson:
        source.achievementMetadataJson !== null && source.achievementMetadataJson !== undefined
          ? (source.achievementMetadataJson as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      // Third-party cryptographic endorsements bind the original achievement.id URI and must not be cloned.
      attachedEndorsementsJson: Prisma.JsonNull,
      defaultCryptosuite: source.defaultCryptosuite ?? "eddsa-rdfc-2022",
      defaultMandatoryPointersJson:
        source.defaultMandatoryPointersJson !== null &&
        source.defaultMandatoryPointersJson !== undefined
          ? (source.defaultMandatoryPointersJson as unknown as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      defaultExpiresInDays: source.defaultExpiresInDays ?? null,
      defaultStatusMode: source.defaultStatusMode ?? "REVOCATION_ONLY",
      emailSubjectTemplate: source.emailSubjectTemplate ?? null,
      emailIntroText: source.emailIntroText ?? null,
      defaultLocale: source.defaultLocale ?? null,
      searchEngineIndexing: source.searchEngineIndexing ?? null,
      defaultVisibility: source.defaultVisibility ?? "PUBLIC",
      preventDuplicateRecipientEmail: source.preventDuplicateRecipientEmail ?? false,
      isPublicCatalog: source.isPublicCatalog ?? false,
      enrollUrl: source.enrollUrl ?? null,
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      ...(actor?.actorUserId ? { actorType: "USER", actorId: actor.actorUserId } : {}),
      action: AUDIT_ACTIONS.ACHIEVEMENT_CREATED,
      resourceType: "achievement",
      resourceId: created.id,
      metadata: {
        name: created.name,
        hasCertificateDesign: Boolean(created.certificateDesignId),
        hasBadgeDesign: Boolean(created.badgeDesignId),
        clonedFromId: source.id,
      },
    });

    return this.toDto(created, 0);
  }

  async updateAchievement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
    dto: UpdateAchievementDto,
  ): Promise<AchievementDto> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | null | undefined,
    });
    this.validateMandatoryPointersInput(dto.defaultMandatoryPointers);

    const existing = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!existing) {
      throw new NotFoundException("Achievement not found.");
    }

    if (dto.certificateDesignId !== undefined && dto.certificateDesignId !== null) {
      await this.assertValidDesignLink(
        organizationId,
        workspaceId,
        dto.certificateDesignId,
        "CERTIFICATE",
      );
    }
    if (dto.badgeDesignId !== undefined && dto.badgeDesignId !== null) {
      await this.assertValidDesignLink(organizationId, workspaceId, dto.badgeDesignId, "BADGE");
    }

    const updated = await this.achievementRepository.update(existing.id, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined ? { description: dto.description.trim() } : {}),
      ...(dto.criteriaNarrative !== undefined
        ? {
            criteriaNarrative: dto.criteriaNarrative === null ? null : dto.criteriaNarrative.trim(),
          }
        : {}),
      ...(dto.certificateDesignId !== undefined
        ? { certificateDesignId: dto.certificateDesignId }
        : {}),
      ...(dto.badgeDesignId !== undefined ? { badgeDesignId: dto.badgeDesignId } : {}),
      ...(dto.achievementType !== undefined
        ? {
            achievementType: dto.achievementType === null ? null : dto.achievementType.trim(),
          }
        : {}),
      ...(dto.achievementMetadata !== undefined
        ? {
            achievementMetadataJson:
              dto.achievementMetadata === null
                ? Prisma.JsonNull
                : (dto.achievementMetadata as unknown as Prisma.InputJsonValue),
          }
        : {}),
      ...(dto.defaultCryptosuite !== undefined
        ? { defaultCryptosuite: dto.defaultCryptosuite }
        : {}),
      ...(dto.defaultMandatoryPointers !== undefined
        ? {
            defaultMandatoryPointersJson:
              dto.defaultMandatoryPointers === null || dto.defaultMandatoryPointers.length === 0
                ? Prisma.JsonNull
                : (dto.defaultMandatoryPointers as unknown as Prisma.InputJsonValue),
          }
        : {}),
      ...(dto.defaultExpiresInDays !== undefined
        ? { defaultExpiresInDays: dto.defaultExpiresInDays }
        : {}),
      ...(dto.defaultStatusMode !== undefined ? { defaultStatusMode: dto.defaultStatusMode } : {}),
      ...(dto.emailSubjectTemplate !== undefined
        ? { emailSubjectTemplate: sanitizeEmailSubjectTemplate(dto.emailSubjectTemplate) }
        : {}),
      ...(dto.emailIntroText !== undefined
        ? { emailIntroText: sanitizeEmailIntroText(dto.emailIntroText) }
        : {}),
      ...(dto.defaultLocale !== undefined
        ? { defaultLocale: sanitizeOptionalLocale(dto.defaultLocale) }
        : {}),
      ...(dto.searchEngineIndexing !== undefined
        ? { searchEngineIndexing: dto.searchEngineIndexing }
        : {}),
      ...(dto.defaultVisibility !== undefined ? { defaultVisibility: dto.defaultVisibility } : {}),
      ...(dto.preventDuplicateRecipientEmail !== undefined
        ? { preventDuplicateRecipientEmail: dto.preventDuplicateRecipientEmail }
        : {}),
      ...(dto.isPublicCatalog !== undefined ? { isPublicCatalog: dto.isPublicCatalog } : {}),
      ...(dto.enrollUrl !== undefined
        ? { enrollUrl: sanitizeOptionalEnrollUrl(dto.enrollUrl) }
        : {}),
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ACHIEVEMENT_UPDATED,
      resourceType: "achievement",
      resourceId: updated.id,
      metadata: {
        name: updated.name,
        hasCertificateDesign: Boolean(updated.certificateDesignId),
        hasBadgeDesign: Boolean(updated.badgeDesignId),
      },
    });

    const counts = this.issuedCredentialRepository
      ? await this.issuedCredentialRepository.countIssuedByAchievementIds(
          organizationId,
          workspaceId,
          [updated.id],
        )
      : new Map<string, number>();

    return this.toDto(updated, counts.get(updated.id) ?? 0);
  }

  async deleteAchievement(
    organizationId: string,
    workspaceId: string,
    achievementId: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!existing) {
      throw new NotFoundException("Achievement not found.");
    }

    const inUseByLms = await this.achievementRepository.hasActiveLmsRule(existing.id);
    if (inUseByLms) {
      throw new ConflictException({
        code: "ACHIEVEMENT_IN_USE_BY_LMS_RULE",
        message:
          "Cannot delete this Credential definition while it is referenced by an active LMS course rule. Update or remove the LMS rule first.",
      });
    }

    await this.achievementRepository.softDelete(existing.id, new Date());

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.ACHIEVEMENT_DELETED,
      resourceType: "achievement",
      resourceId: existing.id,
      metadata: {},
    });

    return { deleted: true };
  }

  async getPublicAchievementById(
    achievementId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<Record<string, unknown>> {
    const achievement = await this.achievementRepository.findPublicById(achievementId);
    if (!achievement) {
      throw new NotFoundException("Achievement not found.");
    }
    if (verifiedCustomOrgId && achievement.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Achievement not found.");
    }
    if (achievement.deletedAt !== null) {
      const hasIssued = this.issuedCredentialRepository
        ? await this.issuedCredentialRepository.hasAnyActiveForAchievement(achievement.id)
        : false;
      if (!hasIssued) {
        throw new NotFoundException("Achievement not found.");
      }
    }

    const meta = (achievement.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const publicAchievementUrl = this.buildPublicAchievementUrl(achievement.id);
    const canonicalAchievementId = meta?.externalAchievementId?.trim() || publicAchievementUrl;

    const criteria: Record<string, unknown> = {
      narrative: achievement.criteriaNarrative?.trim() || achievement.description,
    };
    if (meta?.criteriaUrl) {
      criteria.id = meta.criteriaUrl;
    }

    const achievementDoc: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: canonicalAchievementId,
      type: ["Achievement"],
      name: achievement.name,
      description: achievement.description,
      criteria,
    };

    if (achievement.badgeDesign && achievement.badgeDesign.kind === "BADGE") {
      achievementDoc.image = {
        id: this.buildPublicBadgeImageUrl(achievement.id),
        type: "Image",
      };
    }
    if (achievement.achievementType) {
      achievementDoc.achievementType = achievement.achievementType;
    }
    if (meta) {
      if (meta.creditsAvailable !== undefined) {
        achievementDoc.creditsAvailable = meta.creditsAvailable;
      }
      if (meta.humanCode) {
        achievementDoc.humanCode = meta.humanCode;
      }
      if (meta.fieldOfStudy) {
        achievementDoc.fieldOfStudy = meta.fieldOfStudy;
      }
      if (meta.specialization) {
        achievementDoc.specialization = meta.specialization;
      }
      if (meta.tag && meta.tag.length > 0) {
        achievementDoc.tag = meta.tag;
      }
      if (meta.version) {
        achievementDoc.version = meta.version;
      }
      if (meta.inLanguage) {
        achievementDoc.inLanguage = meta.inLanguage;
      }
      if (meta.alignment && meta.alignment.length > 0) {
        achievementDoc.alignment = meta.alignment.map(formatPublicAlignment);
      }
      if (meta.resultDescription && meta.resultDescription.length > 0) {
        achievementDoc.resultDescription = meta.resultDescription.map(
          formatPublicResultDescription,
        );
      }
    }

    const matchedEndorsements = filterAttachedEndorsementsForTarget(
      parseAttachedEndorsementsJson(achievement.attachedEndorsementsJson),
      canonicalAchievementId,
    );
    const jsonLdEndorsements = matchedEndorsements
      .filter((e) => e.format === "DATA_INTEGRITY" && typeof e.payload === "object")
      .map((e) => e.payload);
    const jwtEndorsements = matchedEndorsements
      .filter((e) => e.format === "VC_JWT" && typeof e.payload === "string")
      .map((e) => e.payload);
    if (jsonLdEndorsements.length > 0) {
      achievementDoc.endorsement = jsonLdEndorsements;
    }
    if (jwtEndorsements.length > 0) {
      achievementDoc.endorsementJwt = jwtEndorsements;
    }

    return achievementDoc;
  }

  /**
   * Public transparent PNG emblem endpoint for GET /api/public/achievements/:id/image (F030 §4.4).
   */
  async getPublicAchievementImagePng(
    achievementId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<{ body: Buffer; contentType: string }> {
    const achievement = await this.achievementRepository.findPublicById(achievementId);
    if (!achievement) {
      throw new NotFoundException("Achievement image not found.");
    }
    if (verifiedCustomOrgId && achievement.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Achievement image not found.");
    }
    if (achievement.deletedAt !== null) {
      const hasIssued = this.issuedCredentialRepository
        ? await this.issuedCredentialRepository.hasAnyActiveForAchievement(achievement.id)
        : false;
      if (!hasIssued) {
        throw new NotFoundException("Achievement image not found.");
      }
    }
    if (!achievement.badgeDesign || achievement.badgeDesign.kind !== "BADGE") {
      throw new NotFoundException("Achievement does not have a linked badge design.");
    }

    const [org, workspace] = await Promise.all([
      this.organizationRepository.findPortalProfileById(achievement.organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(
            achievement.organizationId,
            achievement.workspaceId,
          )
        : Promise.resolve(null),
    ]);
    if (!org) {
      throw new NotFoundException("Achievement image not found.");
    }
    if (org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    const effectiveBranding = resolveEffectiveBranding(org, workspace);
    const pngBuf = await this.renderService.renderStaticBadgeEmblemPng({
      organizationId: achievement.organizationId,
      design: toRenderDesignConfig(achievement.badgeDesign),
      orgBranding: {
        brandPrimaryColor: effectiveBranding.brandPrimaryColor,
        logoStorageKey: effectiveBranding.logoStorageKey,
        logoUrl: effectiveBranding.logoUrl,
      },
      achievementName: achievement.name,
      issuerName: effectiveBranding.displayName,
      targetWidthPx: 512,
    });

    return {
      body: pngBuf,
      contentType: "image/png",
    };
  }
}
