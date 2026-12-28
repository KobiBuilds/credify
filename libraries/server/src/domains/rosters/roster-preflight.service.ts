import {
  BadRequestException,
  ConflictException,
  GoneException,
  Injectable,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  encodeRowIndexCursor,
  generatePrefixedId,
  type AchievementMetadataDto,
  type ApiKeyModeValue,
  type CredentialCryptosuiteKey,
  type DesignOverlayElement,
  type DesignPreviewResponseDto,
  type DispatchRosterResponseDto,
  type PaginatedRosterRowsDto,
  type RenderWarningDto,
  type RosterColumnMappingDto,
  type RosterFileFormatValue,
  type RosterNormalizedRowDto,
  type RosterOverflowPreviewDto,
  type RosterPreflightDto,
  type RosterPreflightStatusValue,
  type RosterPreflightSummaryDto,
  type RosterRowIssueDto,
  type RosterRowOverrideInput,
  type RosterRowsCursorPaginatedResponseDto,
  type RosterTargetField,
} from "@credify/helpers";
import {
  DEFAULT_V1_ROSTER_ROWS_CURSOR_LIMIT,
  normalizeCursorLimit,
  parseRowIndexCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import type { Prisma, RosterPreflight } from "../../database/generated/prisma/client.js";
import {
  AchievementRepository,
  type AchievementRecord,
} from "../../database/repositories/achievement.repository.js";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../../database/repositories/design-template.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { RosterPreflightRepository } from "../../database/repositories/roster-preflight.repository.js";
import type { V1ListRosterRowsQueryDto } from "../../dtos/b2b/v1-cursor-query.dtos.js";
import type {
  CreateRosterPreflightDto,
  DispatchRosterDto,
  ListRosterRowsQueryDto,
  PatchRosterRowDto,
  RosterMappingEntryDto,
  UpdateRosterMappingDto,
} from "../../dtos/rosters/roster-preflight.dto.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import {
  EmailVerificationGateService,
  type EmailVerificationActorUser,
} from "../auth/email-verification-gate.service.js";
import { toRenderDesignConfig } from "../../rendering/credential-artifact.service.js";
import {
  CredentialRenderService,
  buildDefaultDesignConfig,
  type RenderDesignConfig,
  type RenderOrgBranding,
} from "../../rendering/credential-render.service.js";
import { B2bCredentialsService, type StoredBatchItem } from "../b2b/b2b-credentials.service.js";
import { BillingService } from "../billing/billing.service.js";
import { DidService } from "../keys/did.service.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";
import { serializeCsvRows } from "./csv-escape.util.js";
import { RosterDateNormalizer } from "./roster-date.normalizer.js";
import { RosterFileParser } from "./roster-file.parser.js";
import { RosterHeaderMapper } from "./roster-header.mapper.js";

const PREFLIGHT_TTL_MS = 24 * 60 * 60 * 1000;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VALID_STATIC_TARGETS = new Set<string>([
  "recipientName",
  "recipientEmail",
  "achievementName",
  "achievementDescription",
  "achievementCriteriaNarrative",
  "achievementImageUrl",
  "expiresAt",
  "sendRecipientEmail",
]);
const CUSTOM_FIELD_TARGET_REGEX = /^customFields\.[a-zA-Z0-9_-]{1,64}$/;

interface StoredRawRosterPayload {
  headers: string[];
  rows: string[][];
}

interface ResolvedAchievementContext {
  achievement: AchievementRecord | null;
  certificateDesign: DesignTemplateRecord | null;
  badgeDesign: DesignTemplateRecord | null;
  primaryDesign: DesignTemplateRecord | null;
}

function isValidTargetField(field: string | null | undefined): field is RosterTargetField {
  if (field === null || field === undefined) return true;
  return VALID_STATIC_TARGETS.has(field) || CUSTOM_FIELD_TARGET_REGEX.test(field);
}

function parseBooleanCell(raw: string): { value?: boolean; error?: string } {
  const lower = raw.trim().toLowerCase();
  if (!lower) return {};
  if (lower === "true" || lower === "yes" || lower === "1") return { value: true };
  if (lower === "false" || lower === "no" || lower === "0") return { value: false };
  return { error: `Invalid boolean value "${raw}". Expected true/false, yes/no, or 1/0.` };
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

@Injectable()
export class RosterPreflightService {
  private readonly fileParser = new RosterFileParser();
  private readonly headerMapper = new RosterHeaderMapper();
  private readonly dateNormalizer = new RosterDateNormalizer();

  constructor(
    private readonly rosterPreflightRepository: RosterPreflightRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly achievementRepository: AchievementRepository,
    private readonly designRepository: DesignTemplateRepository,
    private readonly storageService: StorageService,
    private readonly renderService: CredentialRenderService,
    private readonly didService: DidService,
    private readonly b2bCredentialsService: B2bCredentialsService,
    @Optional()
    private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional()
    private readonly billingService?: BillingService,
    @Optional()
    private readonly orgStorageAccounting?: OrgStorageAccountingService,
    @Optional()
    private readonly emailVerificationGate?: EmailVerificationGateService,
  ) {}

  private async uploadRosterObject(input: {
    organizationId: string;
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId: input.organizationId,
        category: "roster",
        key: input.key,
        body: input.body,
        contentType: input.contentType,
      });
    } else {
      await this.storageService.upload({
        key: input.key,
        body: input.body,
        contentType: input.contentType,
      });
    }
  }

  private async deleteRosterObject(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key).catch(() => undefined);
    } else {
      await this.storageService.delete(key).catch(() => undefined);
    }
  }

  private resolveIsTestLockFilter(apiKeyMode?: ApiKeyModeValue): boolean | undefined {
    if (apiKeyMode === "TEST") return true;
    if (apiKeyMode === "LIVE") return false;
    return undefined;
  }

  private async resolveAchievementContext(
    organizationId: string,
    workspaceId: string,
    achievementId: string | null | undefined,
    options: { allowMissing?: boolean } = {},
  ): Promise<ResolvedAchievementContext> {
    if (!achievementId) {
      return {
        achievement: null,
        certificateDesign: null,
        badgeDesign: null,
        primaryDesign: null,
      };
    }

    const achievement = await this.achievementRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      achievementId,
    );
    if (!achievement) {
      if (options.allowMissing) {
        return {
          achievement: null,
          certificateDesign: null,
          badgeDesign: null,
          primaryDesign: null,
        };
      }
      throw new NotFoundException({
        code: "ACHIEVEMENT_NOT_FOUND",
        message: "Credential achievement definition not found in this workspace.",
      });
    }

    const [certificateDesign, badgeDesign] = await Promise.all([
      achievement.certificateDesignId && achievement.certificateDesign?.deletedAt === null
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            achievement.certificateDesignId,
          )
        : Promise.resolve(null),
      achievement.badgeDesignId && achievement.badgeDesign?.deletedAt === null
        ? this.designRepository.findActiveByIdInWorkspace(
            organizationId,
            workspaceId,
            achievement.badgeDesignId,
          )
        : Promise.resolve(null),
    ]);

    return {
      achievement,
      certificateDesign,
      badgeDesign,
      primaryDesign: certificateDesign ?? badgeDesign ?? null,
    };
  }

  private async loadOrgBranding(organizationId: string): Promise<RenderOrgBranding | null> {
    if (typeof this.organizationRepository.findBrandingInternalById !== "function") {
      return null;
    }
    const branding = await this.organizationRepository.findBrandingInternalById(organizationId);
    if (!branding) return null;
    return {
      brandPrimaryColor: branding.brandPrimaryColor,
      logoStorageKey: branding.logoStorageKey,
      logoUrl: branding.logoUrl,
    };
  }

  private mergeManualMappings(
    baseMappings: RosterColumnMappingDto[],
    overrides: RosterMappingEntryDto[],
  ): RosterColumnMappingDto[] {
    const next = baseMappings.map((m) => ({ ...m }));
    const seenTargets = new Set<string>();

    // Apply overrides by columnIndex or sourceHeader
    for (const ov of overrides) {
      const target = ov.targetField ?? null;
      if (!isValidTargetField(target)) {
        throw new BadRequestException(`Unsupported mapping targetField "${String(target)}".`);
      }

      const idx =
        ov.columnIndex !== undefined
          ? next.findIndex((m) => m.columnIndex === ov.columnIndex)
          : next.findIndex((m) => m.sourceHeader === ov.sourceHeader);
      if (idx === -1) {
        throw new BadRequestException(
          `Column "${ov.sourceHeader}" (index ${String(ov.columnIndex ?? "?")}) does not exist in this roster.`,
        );
      }

      next[idx] = {
        ...next[idx],
        targetField: target,
        matchSource: target === null ? "unmapped" : "manual",
        confidence: target === null ? 0 : 1,
      };
    }

    for (const m of next) {
      if (m.targetField !== null) {
        if (seenTargets.has(m.targetField)) {
          throw new BadRequestException(
            `Duplicate column mapping targetField "${m.targetField}". Each target field can only be mapped once.`,
          );
        }
        seenTargets.add(m.targetField);
      }
    }

    return next;
  }

  private evaluateRows(input: {
    rawRows: string[][];
    mappings: RosterColumnMappingDto[];
    overrides: Record<string, RosterRowOverrideInput>;
    achievementCtx: ResolvedAchievementContext;
    issuerName: string;
    baseOrigin: string;
  }): {
    normalizedRows: RosterNormalizedRowDto[];
    summary: RosterPreflightSummaryDto;
    designConfig: RenderDesignConfig;
  } {
    const designConfig = input.achievementCtx.primaryDesign
      ? toRenderDesignConfig(input.achievementCtx.primaryDesign)
      : buildDefaultDesignConfig("CERTIFICATE", "A4_LANDSCAPE");

    const defaultAchievementName = input.achievementCtx.achievement?.name ?? "";
    const defaultAchievementDescription = input.achievementCtx.achievement?.description ?? "";
    const defaultCriteriaNarrative =
      input.achievementCtx.achievement?.criteriaNarrative ?? undefined;
    const issuedAtNow = new Date();

    const firstEmailRowIndex = new Map<string, number>();
    const normalizedRows: RosterNormalizedRowDto[] = [];

    for (let rowIndex = 0; rowIndex < input.rawRows.length; rowIndex += 1) {
      const rawCells = input.rawRows[rowIndex];
      const override = input.overrides[String(rowIndex)];
      const hasInlineOverride = Boolean(override && Object.keys(override).length > 0);
      const issues: RosterRowIssueDto[] = [];

      let recipientName = "";
      let recipientEmail = "";
      let achievementName = "";
      let achievementDescription = "";
      let achievementCriteriaNarrative: string | undefined = undefined;
      let achievementImageUrl: string | undefined = undefined;
      let rawExpiresAt: string | undefined = undefined;
      let rawSendEmail: string | undefined = undefined;
      const customFields: Record<string, string | number | boolean> = {};

      for (const mapping of input.mappings) {
        if (!mapping.targetField) continue;
        const val = (rawCells[mapping.columnIndex] ?? "").trim();
        if (mapping.targetField === "recipientName") recipientName = val;
        else if (mapping.targetField === "recipientEmail") recipientEmail = val;
        else if (mapping.targetField === "achievementName") achievementName = val;
        else if (mapping.targetField === "achievementDescription") achievementDescription = val;
        else if (mapping.targetField === "achievementCriteriaNarrative" && val) {
          achievementCriteriaNarrative = val;
        } else if (mapping.targetField === "achievementImageUrl" && val) {
          achievementImageUrl = val;
        } else if (mapping.targetField === "expiresAt" && val) {
          rawExpiresAt = val;
        } else if (mapping.targetField === "sendRecipientEmail" && val) {
          rawSendEmail = val;
        } else if (mapping.targetField.startsWith("customFields.") && val) {
          const customKey = mapping.targetField.slice("customFields.".length);
          customFields[customKey] = val;
        }
      }

      // Apply template fallbacks before overrides
      if (!achievementName && defaultAchievementName) {
        achievementName = defaultAchievementName;
      }
      if (!achievementDescription && defaultAchievementDescription) {
        achievementDescription = defaultAchievementDescription;
      }
      if (!achievementCriteriaNarrative && defaultCriteriaNarrative) {
        achievementCriteriaNarrative = defaultCriteriaNarrative;
      }

      // Apply inline overrides (supporting explicit null to clear optional fields)
      let overrideSendEmail: boolean | undefined = undefined;
      if (override) {
        if (typeof override.recipientName === "string") {
          recipientName = override.recipientName.trim();
        }
        if (typeof override.recipientEmail === "string") {
          recipientEmail = override.recipientEmail.trim();
        }
        if (typeof override.achievementName === "string") {
          achievementName = override.achievementName.trim();
        }
        if (typeof override.achievementDescription === "string") {
          achievementDescription = override.achievementDescription.trim();
        }
        if (override.achievementCriteriaNarrative !== undefined) {
          achievementCriteriaNarrative =
            override.achievementCriteriaNarrative === null
              ? undefined
              : override.achievementCriteriaNarrative.trim() || undefined;
        }
        if (override.achievementImageUrl !== undefined) {
          achievementImageUrl =
            override.achievementImageUrl === null
              ? undefined
              : override.achievementImageUrl.trim() || undefined;
        }
        if (override.expiresAt !== undefined) {
          rawExpiresAt =
            override.expiresAt === null ? undefined : override.expiresAt.trim() || undefined;
        }
        if (override.sendRecipientEmail !== undefined) {
          rawSendEmail = undefined;
          overrideSendEmail =
            override.sendRecipientEmail === null ? undefined : override.sendRecipientEmail;
        }
        if (override.customFields !== undefined) {
          for (const k of Object.keys(customFields)) {
            delete customFields[k];
          }
          if (override.customFields !== null) {
            Object.assign(customFields, override.customFields);
          }
        }
      }

      // Validate required fields & lengths aligned with BatchCredentialItemDto
      if (!recipientName) {
        issues.push({
          code: "MISSING_RECIPIENT_NAME",
          severity: "error",
          field: "recipientName",
          message: "Recipient name is required.",
        });
      } else if (recipientName.length > 200) {
        issues.push({
          code: "VALUE_TOO_LONG",
          severity: "error",
          field: "recipientName",
          message: "Recipient name exceeds 200 characters.",
          rawValue: recipientName.slice(0, 60),
        });
      }

      const normalizedEmail = recipientEmail.toLowerCase();
      if (!normalizedEmail || !SIMPLE_EMAIL_REGEX.test(normalizedEmail)) {
        issues.push({
          code: "INVALID_EMAIL",
          severity: "error",
          field: "recipientEmail",
          message: "Recipient email must be a valid email address.",
          ...(recipientEmail ? { rawValue: recipientEmail } : {}),
        });
      } else if (normalizedEmail.length > 320) {
        issues.push({
          code: "VALUE_TOO_LONG",
          severity: "error",
          field: "recipientEmail",
          message: "Recipient email exceeds 320 characters.",
          rawValue: normalizedEmail.slice(0, 60),
        });
      } else {
        const firstIdx = firstEmailRowIndex.get(normalizedEmail);
        if (firstIdx !== undefined) {
          issues.push({
            code: "DUPLICATE_EMAIL",
            severity: "warning",
            field: "recipientEmail",
            message: `Duplicate email address (first seen at row ${firstIdx}).`,
            rawValue: normalizedEmail,
          });
        } else {
          firstEmailRowIndex.set(normalizedEmail, rowIndex);
        }
      }

      if (!achievementName) {
        issues.push({
          code: "MISSING_ACHIEVEMENT_NAME",
          severity: "error",
          field: "achievementName",
          message: "Achievement name is required (map a column or select a template).",
        });
      } else if (achievementName.length > 200) {
        issues.push({
          code: "VALUE_TOO_LONG",
          severity: "error",
          field: "achievementName",
          message: "Achievement name exceeds 200 characters.",
        });
      }

      if (!achievementDescription) {
        issues.push({
          code: "MISSING_ACHIEVEMENT_DESCRIPTION",
          severity: "error",
          field: "achievementDescription",
          message: "Achievement description is required (map a column or select a template).",
        });
      } else if (achievementDescription.length > 4000) {
        issues.push({
          code: "VALUE_TOO_LONG",
          severity: "error",
          field: "achievementDescription",
          message: "Achievement description exceeds 4000 characters.",
        });
      }

      if (achievementCriteriaNarrative && achievementCriteriaNarrative.length > 4000) {
        issues.push({
          code: "VALUE_TOO_LONG",
          severity: "error",
          field: "achievementCriteriaNarrative",
          message: "Criteria narrative exceeds 4000 characters.",
        });
      }

      if (achievementImageUrl) {
        if (achievementImageUrl.length > 2048) {
          issues.push({
            code: "VALUE_TOO_LONG",
            severity: "error",
            field: "achievementImageUrl",
            message: "Achievement image URL exceeds 2048 characters.",
          });
        } else if (!isValidHttpUrl(achievementImageUrl)) {
          issues.push({
            code: "INVALID_URL",
            severity: "error",
            field: "achievementImageUrl",
            message: "Achievement image URL must be a valid https:// or http:// URL.",
            rawValue: achievementImageUrl,
          });
        }
      }

      let expiresAtIso: string | undefined = undefined;
      if (rawExpiresAt) {
        const normalizedDate = this.dateNormalizer.normalize(rawExpiresAt);
        if (normalizedDate.error || !normalizedDate.iso) {
          issues.push({
            code: "INVALID_DATE",
            severity: "error",
            field: "expiresAt",
            message: normalizedDate.error ?? `Invalid expiration date "${rawExpiresAt}".`,
            rawValue: rawExpiresAt,
          });
        } else {
          expiresAtIso = normalizedDate.iso;
          if (normalizedDate.ambiguous) {
            issues.push({
              code: "AMBIGUOUS_DATE",
              severity: "warning",
              field: "expiresAt",
              message: `Ambiguous date "${rawExpiresAt}" interpreted as ${expiresAtIso.slice(0, 10)} (MM/DD/YYYY).`,
              rawValue: rawExpiresAt,
            });
          }
        }
      }

      let sendRecipientEmail: boolean | undefined = overrideSendEmail;
      if (rawSendEmail !== undefined) {
        const parsedBool = parseBooleanCell(rawSendEmail);
        if (parsedBool.error) {
          issues.push({
            code: "INVALID_BOOLEAN",
            severity: "error",
            field: "sendRecipientEmail",
            message: parsedBool.error,
            rawValue: rawSendEmail,
          });
        } else {
          sendRecipientEmail = parsedBool.value;
        }
      }

      // Evaluate <AutoShrinkText> layout warnings against the primary design
      const renderWarnings: RenderWarningDto[] = this.renderService.evaluateLayoutWarnings(
        designConfig,
        {
          credentialId: `preview-row-${rowIndex}`,
          recipientName: recipientName || "Recipient Name",
          achievementName: achievementName || "Achievement",
          achievementDescription: achievementDescription || "Description",
          issuerName: input.issuerName,
          issuedAt: issuedAtNow,
          verificationUrl: `${input.baseOrigin}/verify?id=preview-${rowIndex}`,
          customFields: Object.keys(customFields).length > 0 ? customFields : null,
        },
      );

      for (const w of renderWarnings) {
        issues.push({
          code: w.reason === "TEXT_OVERFLOW" ? "TEXT_OVERFLOW" : "MIN_FONT_REACHED",
          severity: "warning",
          field: w.binding,
          message:
            w.reason === "TEXT_OVERFLOW"
              ? `Text overflows bounding box for ${w.binding} even at minimum font size (${w.fittedFontSize}px).`
              : `Text reached minimum font size (${w.fittedFontSize}px) for ${w.binding}.`,
        });
      }

      const hasError = issues.some((i) => i.severity === "error");
      const hasWarning = issues.some((i) => i.severity === "warning");

      normalizedRows.push({
        rowIndex,
        severity: hasError ? "error" : hasWarning ? "warning" : "valid",
        recipientName,
        recipientEmail: normalizedEmail,
        achievementName,
        achievementDescription,
        ...(achievementCriteriaNarrative ? { achievementCriteriaNarrative } : {}),
        ...(achievementImageUrl ? { achievementImageUrl } : {}),
        ...(expiresAtIso ? { expiresAt: expiresAtIso } : {}),
        ...(rawExpiresAt ? { rawExpiresAt } : {}),
        ...(sendRecipientEmail !== undefined ? { sendRecipientEmail } : {}),
        ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
        issues,
        renderWarnings,
        hasInlineOverride,
      });
    }

    let validCount = 0;
    let warningCount = 0;
    let errorCount = 0;
    let duplicateEmailCount = 0;
    let overflowRowCount = 0;

    for (const row of normalizedRows) {
      if (row.severity === "valid") validCount += 1;
      else if (row.severity === "warning") warningCount += 1;
      else errorCount += 1;

      if (row.issues.some((i) => i.code === "DUPLICATE_EMAIL")) {
        duplicateEmailCount += 1;
      }
      if (row.renderWarnings.length > 0) {
        overflowRowCount += 1;
      }
    }

    return {
      normalizedRows,
      summary: {
        totalRows: normalizedRows.length,
        validCount,
        warningCount,
        errorCount,
        duplicateEmailCount,
        overflowRowCount,
      },
      designConfig,
    };
  }

  private selectOverflowCandidates(rows: RosterNormalizedRowDto[]): RosterNormalizedRowDto[] {
    const scored = rows.map((row) => {
      const hasOverflow = row.renderWarnings.some((w) => w.reason === "TEXT_OVERFLOW");
      const hasMinFont = row.renderWarnings.some((w) => w.reason === "MIN_FONT_REACHED");
      const tier = hasOverflow ? 3 : hasMinFont ? 2 : 1;
      return {
        row,
        tier,
        nameLen: row.recipientName.length + row.achievementName.length,
      };
    });

    scored.sort((a, b) => {
      if (b.tier !== a.tier) return b.tier - a.tier;
      if (b.nameLen !== a.nameLen) return b.nameLen - a.nameLen;
      return a.row.rowIndex - b.row.rowIndex;
    });

    return scored.slice(0, 3).map((s) => s.row);
  }

  private async generateAndStoreOverflowPreviews(input: {
    organizationId: string;
    preflightId: string;
    designConfig: RenderDesignConfig;
    orgBranding: RenderOrgBranding | null;
    candidates: RosterNormalizedRowDto[];
    issuerName: string;
    baseOrigin: string;
    isTest: boolean;
  }): Promise<{ storageKey: string; previews: RosterOverflowPreviewDto[] }> {
    const previews: RosterOverflowPreviewDto[] = [];
    const now = new Date();

    for (const row of input.candidates) {
      const rendered = await this.renderService.renderPreview({
        organizationId: input.organizationId,
        design: input.designConfig,
        orgBranding: input.orgBranding,
        data: {
          credentialId: `preview-row-${row.rowIndex}`,
          publicCode: `ROW${row.rowIndex + 1}`,
          recipientName: row.recipientName || "Recipient Name",
          achievementName: row.achievementName || "Achievement",
          achievementDescription: row.achievementDescription || "Description",
          issuerName: input.issuerName,
          issuedAt: now,
          validFrom: now,
          expiresAt: row.expiresAt ?? null,
          verificationUrl: `${input.baseOrigin}/verify?id=preview-${row.rowIndex}`,
          customFields: row.customFields ?? null,
        },
        format: "svg",
        isTest: input.isTest,
      });

      previews.push({
        rowIndex: row.rowIndex,
        recipientName: row.recipientName,
        achievementName: row.achievementName,
        warnings: rendered.warnings,
        contentType: rendered.contentType,
        previewDataUrl: rendered.dataUrl,
      });
    }

    const storageKey = `rosters/${input.organizationId}/${input.preflightId}/overflow-previews.json`;
    await this.uploadRosterObject({
      organizationId: input.organizationId,
      key: storageKey,
      body: Buffer.from(JSON.stringify(previews), "utf8"),
      contentType: "application/json",
    });

    return { storageKey, previews };
  }

  private async loadRawPayload(storageKey: string): Promise<StoredRawRosterPayload> {
    const obj = await this.storageService.get(storageKey);
    return JSON.parse(obj.body.toString("utf8")) as StoredRawRosterPayload;
  }

  private async loadCachedOverflowPreviews(
    storageKey: string | null,
  ): Promise<RosterOverflowPreviewDto[]> {
    if (!storageKey) return [];
    try {
      const obj = await this.storageService.get(storageKey);
      return JSON.parse(obj.body.toString("utf8")) as RosterOverflowPreviewDto[];
    } catch {
      return [];
    }
  }

  private async loadPreflightOrThrow(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    apiKeyMode?: ApiKeyModeValue,
    options: { requireStaged?: boolean } = {},
  ): Promise<RosterPreflight> {
    const isTestLock = this.resolveIsTestLockFilter(apiKeyMode);
    const preflight = await this.rosterPreflightRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      preflightId,
      isTestLock,
    );
    if (!preflight) {
      throw new NotFoundException("Roster preflight not found.");
    }

    if (preflight.status === "EXPIRED") {
      throw new GoneException({
        code: "PREFLIGHT_EXPIRED",
        message: "This roster preflight has expired. Please upload the roster file again.",
      });
    }

    if (preflight.status === "STAGED" && preflight.expiresAt.getTime() <= Date.now()) {
      await this.rosterPreflightRepository.markExpiredIfStaged(
        preflight.id,
        organizationId,
        workspaceId,
      );
      await Promise.all([
        this.deleteRosterObject(organizationId, preflight.rawStorageKey),
        preflight.overflowPreviewsStorageKey
          ? this.deleteRosterObject(organizationId, preflight.overflowPreviewsStorageKey)
          : Promise.resolve(),
      ]);
      throw new GoneException({
        code: "PREFLIGHT_EXPIRED",
        message: "This roster preflight has expired. Please upload the roster file again.",
      });
    }

    if (options.requireStaged && preflight.status !== "STAGED") {
      throw new ConflictException({
        code: "PREFLIGHT_ALREADY_DISPATCHED",
        message: "This roster preflight has already been dispatched and can no longer be modified.",
      });
    }

    return preflight;
  }

  private toDto(
    row: RosterPreflight,
    overflowPreviews: RosterOverflowPreviewDto[],
  ): RosterPreflightDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      achievementId: row.achievementId,
      status: row.status as RosterPreflightStatusValue,
      isTest: row.isTest,
      fileName: row.fileName,
      fileFormat: row.fileFormat as RosterFileFormatValue,
      sheetName: row.sheetName,
      availableSheets: Array.isArray(row.availableSheetsJson)
        ? (row.availableSheetsJson as unknown as string[])
        : null,
      headers: Array.isArray(row.headersJson) ? (row.headersJson as unknown as string[]) : [],
      mappings: Array.isArray(row.mappingJson)
        ? (row.mappingJson as unknown as RosterColumnMappingDto[])
        : [],
      summary: row.summaryJson as unknown as RosterPreflightSummaryDto,
      overflowPreviews,
      dispatchedBatchId: row.dispatchedBatchId,
      expiresAt: row.expiresAt.toISOString(),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private collectDesignElements(ctx: ResolvedAchievementContext): DesignOverlayElement[] {
    const merged: DesignOverlayElement[] = [];
    if (ctx.certificateDesign && Array.isArray(ctx.certificateDesign.elementsJson)) {
      merged.push(...(ctx.certificateDesign.elementsJson as unknown as DesignOverlayElement[]));
    }
    if (ctx.badgeDesign && Array.isArray(ctx.badgeDesign.elementsJson)) {
      merged.push(...(ctx.badgeDesign.elementsJson as unknown as DesignOverlayElement[]));
    }
    return merged;
  }

  async createPreflight(input: {
    organizationId: string;
    workspaceId: string;
    createdByUserId: string | null;
    dto: CreateRosterPreflightDto;
    file?: { originalname: string; mimetype: string; buffer: Buffer };
    apiKeyMode?: ApiKeyModeValue;
  }): Promise<RosterPreflightDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("batch_ingestion_enabled");
    if (this.billingService) {
      await this.billingService.assertPlanLimit(input.organizationId, "stagedRosters", 1);
    }
    const isTest = this.b2bCredentialsService.resolveIsTestFlag(input.dto.isTest, input.apiKeyMode);

    const [org, orgBranding, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(input.organizationId),
      this.loadOrgBranding(input.organizationId),
      this.resolveAchievementContext(
        input.organizationId,
        input.workspaceId,
        input.dto.achievementId,
      ),
    ]);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    let parsedTable;
    if (input.file) {
      parsedTable = await this.fileParser.parseBuffer({
        buffer: input.file.buffer,
        fileName: input.file.originalname || "roster.csv",
        mimeType: input.file.mimetype,
        sheetName: input.dto.sheetName,
      });
    } else if (typeof input.dto.csvText === "string" && input.dto.csvText.trim().length > 0) {
      parsedTable = this.fileParser.parseCsvText(
        input.dto.csvText,
        input.dto.fileName?.trim() || "roster.csv",
      );
    } else {
      throw new BadRequestException(
        "Provide either a multipart 'file' (.csv or .xlsx) or a non-empty JSON 'csvText' payload.",
      );
    }

    const designElements = this.collectDesignElements(achievementCtx);

    let mappings = this.headerMapper.suggestMappings({
      headers: parsedTable.headers,
      rows: parsedTable.rows,
      designElements: designElements.length > 0 ? designElements : undefined,
    });

    // Apply optional initial mapping overrides (either JSON array or stringified mappingJson)
    let initialOverrides: RosterMappingEntryDto[] | undefined = input.dto.mapping;
    if (!initialOverrides && input.dto.mappingJson) {
      try {
        const decoded = JSON.parse(input.dto.mappingJson) as unknown;
        if (!Array.isArray(decoded)) {
          throw new Error("mappingJson must be a JSON array.");
        }
        const validated: RosterMappingEntryDto[] = [];
        for (let idx = 0; idx < decoded.length; idx += 1) {
          const item = decoded[idx];
          if (!item || typeof item !== "object" || Array.isArray(item)) {
            throw new Error(`mappingJson[${idx}] must be an object.`);
          }
          const rec = item as Record<string, unknown>;
          if (typeof rec.sourceHeader !== "string" || rec.sourceHeader.trim().length === 0) {
            throw new Error(`mappingJson[${idx}].sourceHeader must be a non-empty string.`);
          }
          if (
            rec.columnIndex !== undefined &&
            (typeof rec.columnIndex !== "number" ||
              !Number.isInteger(rec.columnIndex) ||
              rec.columnIndex < 0)
          ) {
            throw new Error(`mappingJson[${idx}].columnIndex must be a non-negative integer.`);
          }
          if (
            rec.targetField !== undefined &&
            rec.targetField !== null &&
            typeof rec.targetField !== "string"
          ) {
            throw new Error(`mappingJson[${idx}].targetField must be a string or null.`);
          }
          validated.push({
            columnIndex: rec.columnIndex as number | undefined,
            sourceHeader: rec.sourceHeader,
            targetField: (rec.targetField ?? null) as RosterMappingEntryDto["targetField"],
          });
        }
        initialOverrides = validated;
      } catch (err) {
        throw new BadRequestException(
          `Invalid mappingJson: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    if (initialOverrides && initialOverrides.length > 0) {
      mappings = this.mergeManualMappings(mappings, initialOverrides);
    }

    const preflightId = generatePrefixedId("rst");
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const evaluated = this.evaluateRows({
      rawRows: parsedTable.rows,
      mappings,
      overrides: {},
      achievementCtx,
      issuerName: org.name,
      baseOrigin,
    });

    const rawStorageKey = `rosters/${input.organizationId}/${preflightId}/parsed-raw.json`;
    await this.uploadRosterObject({
      organizationId: input.organizationId,
      key: rawStorageKey,
      body: Buffer.from(
        JSON.stringify({
          headers: parsedTable.headers,
          rows: parsedTable.rows,
        } satisfies StoredRawRosterPayload),
        "utf8",
      ),
      contentType: "application/json",
    });

    const candidates = this.selectOverflowCandidates(evaluated.normalizedRows);
    const { storageKey: overflowPreviewsStorageKey, previews } =
      await this.generateAndStoreOverflowPreviews({
        organizationId: input.organizationId,
        preflightId,
        designConfig: evaluated.designConfig,
        orgBranding,
        candidates,
        issuerName: org.name,
        baseOrigin,
        isTest,
      });

    const created = await this.rosterPreflightRepository.create({
      id: preflightId,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      achievementId: achievementCtx.achievement?.id ?? null,
      createdByUserId: input.createdByUserId,
      isTest,
      fileName: parsedTable.fileName,
      fileFormat: parsedTable.fileFormat,
      sheetName: parsedTable.sheetName,
      ...(parsedTable.availableSheets
        ? {
            availableSheetsJson: parsedTable.availableSheets as unknown as Prisma.InputJsonValue,
          }
        : {}),
      rawStorageKey,
      overflowPreviewsStorageKey,
      headersJson: parsedTable.headers as unknown as Prisma.InputJsonValue,
      mappingJson: mappings as unknown as Prisma.InputJsonValue,
      summaryJson: evaluated.summary as unknown as Prisma.InputJsonValue,
      totalRows: evaluated.summary.totalRows,
      validCount: evaluated.summary.validCount,
      warningCount: evaluated.summary.warningCount,
      errorCount: evaluated.summary.errorCount,
      expiresAt: new Date(Date.now() + PREFLIGHT_TTL_MS),
    });

    return this.toDto(created, previews);
  }

  async getPreflight(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<RosterPreflightDto> {
    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
    );
    const previews = await this.loadCachedOverflowPreviews(preflight.overflowPreviewsStorageKey);
    return this.toDto(preflight, previews);
  }

  private async loadFilteredNormalizedRows(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    query: { severity?: "all" | "valid" | "warning" | "error"; search?: string },
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<{ preflight: RosterPreflight; filtered: RosterNormalizedRowDto[] }> {
    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
    );

    const [org, rawPayload, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
      this.resolveAchievementContext(organizationId, workspaceId, preflight.achievementId, {
        allowMissing: true,
      }),
    ]);

    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: preflight.mappingJson as unknown as RosterColumnMappingDto[],
      overrides:
        (preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {},
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin: this.didService.getConfiguredBaseOrigin(),
    });

    const severityFilter = query.severity ?? "all";
    const search = query.search?.trim().toLowerCase() ?? "";

    const filtered = evaluated.normalizedRows
      .filter((row) => {
        if (severityFilter !== "all" && row.severity !== severityFilter) {
          return false;
        }
        if (search) {
          const hay =
            `${row.recipientName} ${row.recipientEmail} ${row.achievementName}`.toLowerCase();
          if (!hay.includes(search)) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => a.rowIndex - b.rowIndex);

    return { preflight, filtered };
  }

  async listRows(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    query: ListRosterRowsQueryDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<PaginatedRosterRowsDto> {
    const { preflight, filtered } = await this.loadFilteredNormalizedRows(
      organizationId,
      workspaceId,
      preflightId,
      query,
      apiKeyMode,
    );

    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    const start = (page - 1) * limit;

    return {
      preflightId: preflight.id,
      items: filtered.slice(start, start + limit),
      total: filtered.length,
      page,
      limit,
    };
  }

  async listRowsCursor(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    query: V1ListRosterRowsQueryDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<RosterRowsCursorPaginatedResponseDto<RosterNormalizedRowDto>> {
    const cursor = parseRowIndexCursorOrThrow(query.cursor);
    const limit = normalizeCursorLimit(query.limit, DEFAULT_V1_ROSTER_ROWS_CURSOR_LIMIT);

    const { preflight, filtered } = await this.loadFilteredNormalizedRows(
      organizationId,
      workspaceId,
      preflightId,
      query,
      apiKeyMode,
    );

    const afterCursor =
      cursor !== undefined ? filtered.filter((row) => row.rowIndex > cursor.rowIndex) : filtered;
    const hasMore = afterCursor.length > limit;
    const pageRows = hasMore ? afterCursor.slice(0, limit) : afterCursor;
    const last = pageRows.length > 0 ? pageRows[pageRows.length - 1] : undefined;
    const nextCursor = hasMore && last !== undefined ? encodeRowIndexCursor(last.rowIndex) : null;

    return {
      preflightId: preflight.id,
      data: pageRows,
      nextCursor,
      hasMore,
    };
  }

  async updateMapping(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    dto: UpdateRosterMappingDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<RosterPreflightDto> {
    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
      { requireStaged: true },
    );

    const nextIsTest =
      dto.isTest !== undefined
        ? this.b2bCredentialsService.resolveIsTestFlag(dto.isTest, apiKeyMode)
        : preflight.isTest;

    const nextAchievementId =
      dto.achievementId !== undefined ? dto.achievementId : preflight.achievementId;
    const [org, orgBranding, rawPayload, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.loadOrgBranding(organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
      this.resolveAchievementContext(organizationId, workspaceId, nextAchievementId),
    ]);

    const currentMappings = preflight.mappingJson as unknown as RosterColumnMappingDto[];
    const nextMappings = this.mergeManualMappings(currentMappings, dto.mappings);
    const overrides =
      (preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {};

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: nextMappings,
      overrides,
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin,
    });

    const candidates = this.selectOverflowCandidates(evaluated.normalizedRows);
    const { storageKey: overflowPreviewsStorageKey, previews } =
      await this.generateAndStoreOverflowPreviews({
        organizationId,
        preflightId: preflight.id,
        designConfig: evaluated.designConfig,
        orgBranding,
        candidates,
        issuerName: org?.name ?? "Issuer",
        baseOrigin,
        isTest: nextIsTest,
      });

    const updated = await this.rosterPreflightRepository.updateEvaluation(preflight.id, {
      achievementId: achievementCtx.achievement?.id ?? null,
      isTest: nextIsTest,
      mappingJson: nextMappings as unknown as Prisma.InputJsonValue,
      summaryJson: evaluated.summary as unknown as Prisma.InputJsonValue,
      overflowPreviewsStorageKey,
      validCount: evaluated.summary.validCount,
      warningCount: evaluated.summary.warningCount,
      errorCount: evaluated.summary.errorCount,
    });

    return this.toDto(updated, previews);
  }

  async patchRow(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    rowIndex: number,
    dto: PatchRosterRowDto,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<{ row: RosterNormalizedRowDto; summary: RosterPreflightSummaryDto }> {
    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
      { requireStaged: true },
    );

    if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= preflight.totalRows) {
      throw new NotFoundException(`Row index ${rowIndex} is out of bounds.`);
    }

    const [org, orgBranding, rawPayload, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.loadOrgBranding(organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
      this.resolveAchievementContext(organizationId, workspaceId, preflight.achievementId, {
        allowMissing: true,
      }),
    ]);

    const overrides: Record<string, RosterRowOverrideInput> = {
      ...((preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {}),
    };
    const existingRowOverride = overrides[String(rowIndex)] ?? {};
    const mergedRowOverride: RosterRowOverrideInput = {
      ...existingRowOverride,
      ...(dto.recipientName !== undefined ? { recipientName: dto.recipientName } : {}),
      ...(dto.recipientEmail !== undefined ? { recipientEmail: dto.recipientEmail } : {}),
      ...(dto.achievementName !== undefined ? { achievementName: dto.achievementName } : {}),
      ...(dto.achievementDescription !== undefined
        ? { achievementDescription: dto.achievementDescription }
        : {}),
      ...(dto.achievementCriteriaNarrative !== undefined
        ? { achievementCriteriaNarrative: dto.achievementCriteriaNarrative }
        : {}),
      ...(dto.achievementImageUrl !== undefined
        ? { achievementImageUrl: dto.achievementImageUrl }
        : {}),
      ...(dto.expiresAt !== undefined ? { expiresAt: dto.expiresAt } : {}),
      ...(dto.sendRecipientEmail !== undefined
        ? { sendRecipientEmail: dto.sendRecipientEmail }
        : {}),
      ...(dto.customFields !== undefined ? { customFields: dto.customFields } : {}),
    };
    overrides[String(rowIndex)] = mergedRowOverride;

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: preflight.mappingJson as unknown as RosterColumnMappingDto[],
      overrides,
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin,
    });

    // Regenerate cached overflow previews if this row is or was in the candidate set
    const candidates = this.selectOverflowCandidates(evaluated.normalizedRows);
    const existingPreviews = await this.loadCachedOverflowPreviews(
      preflight.overflowPreviewsStorageKey,
    );
    const touchesCandidate =
      candidates.some((c) => c.rowIndex === rowIndex) ||
      existingPreviews.some((p) => p.rowIndex === rowIndex);

    let overflowPreviewsStorageKey = preflight.overflowPreviewsStorageKey;
    if (touchesCandidate) {
      const regenerated = await this.generateAndStoreOverflowPreviews({
        organizationId,
        preflightId: preflight.id,
        designConfig: evaluated.designConfig,
        orgBranding,
        candidates,
        issuerName: org?.name ?? "Issuer",
        baseOrigin,
        isTest: preflight.isTest,
      });
      overflowPreviewsStorageKey = regenerated.storageKey;
    }

    await this.rosterPreflightRepository.updateEvaluation(preflight.id, {
      rowOverridesJson: overrides as unknown as Prisma.InputJsonValue,
      summaryJson: evaluated.summary as unknown as Prisma.InputJsonValue,
      overflowPreviewsStorageKey,
      validCount: evaluated.summary.validCount,
      warningCount: evaluated.summary.warningCount,
      errorCount: evaluated.summary.errorCount,
    });

    return {
      row: evaluated.normalizedRows[rowIndex],
      summary: evaluated.summary,
    };
  }

  async getRowPreview(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    rowIndex: number,
    formatRaw: string | undefined,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<DesignPreviewResponseDto> {
    const format = (formatRaw?.trim().toLowerCase() || "svg") as string;
    if (format !== "svg" && format !== "png") {
      throw new BadRequestException('format must be "svg" or "png".');
    }

    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
    );

    if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= preflight.totalRows) {
      throw new NotFoundException(`Row index ${rowIndex} is out of bounds.`);
    }

    const [org, orgBranding, rawPayload, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.loadOrgBranding(organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
      this.resolveAchievementContext(organizationId, workspaceId, preflight.achievementId),
    ]);

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: preflight.mappingJson as unknown as RosterColumnMappingDto[],
      overrides:
        (preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {},
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin,
    });

    const row = evaluated.normalizedRows[rowIndex];
    const rendered = await this.renderService.renderPreview({
      organizationId,
      design: evaluated.designConfig,
      orgBranding,
      data: {
        credentialId: `preview-row-${row.rowIndex}`,
        publicCode: `ROW${row.rowIndex + 1}`,
        recipientName: row.recipientName || "Recipient Name",
        achievementName: row.achievementName || "Achievement",
        achievementDescription: row.achievementDescription || "Description",
        issuerName: org?.name ?? "Issuer",
        issuedAt: new Date(),
        validFrom: new Date(),
        expiresAt: row.expiresAt ?? null,
        verificationUrl: `${baseOrigin}/verify?id=preview-${row.rowIndex}`,
        customFields: row.customFields ?? null,
      },
      format,
      isTest: preflight.isTest,
    });

    return {
      contentType: rendered.contentType,
      dataUrlOrSvg: rendered.dataUrl,
      warnings: rendered.warnings,
    };
  }

  async exportErrorsCsv(
    organizationId: string,
    workspaceId: string,
    preflightId: string,
    apiKeyMode?: ApiKeyModeValue,
  ): Promise<{ filename: string; csv: string }> {
    const preflight = await this.loadPreflightOrThrow(
      organizationId,
      workspaceId,
      preflightId,
      apiKeyMode,
    );

    const [org, rawPayload, achievementCtx] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
      this.resolveAchievementContext(organizationId, workspaceId, preflight.achievementId, {
        allowMissing: true,
      }),
    ]);

    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: preflight.mappingJson as unknown as RosterColumnMappingDto[],
      overrides:
        (preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {},
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin: this.didService.getConfiguredBaseOrigin(),
    });

    const issueRows = evaluated.normalizedRows
      .filter((r) => r.severity === "warning" || r.severity === "error")
      .map((r) => [
        r.rowIndex,
        r.severity,
        r.recipientName,
        r.recipientEmail,
        r.achievementName,
        r.rawExpiresAt ?? "",
        r.issues.map((i) => i.code).join("; "),
        r.issues.map((i) => i.message).join(" | "),
      ]);

    const csv = serializeCsvRows(
      [
        "rowIndex",
        "severity",
        "recipientName",
        "recipientEmail",
        "achievementName",
        "rawExpiresAt",
        "issueCodes",
        "issueMessages",
      ],
      issueRows,
    );

    return {
      filename: `roster-issues-${preflight.id}.csv`,
      csv,
    };
  }

  async dispatchPreflight(input: {
    organizationId: string;
    workspaceId: string;
    createdByUserId: string | null;
    preflightId: string;
    dto: DispatchRosterDto;
    apiKeyMode?: ApiKeyModeValue;
    actorUser?: EmailVerificationActorUser | null;
    authKind?: "jwt" | "api_key" | "mcp_oauth";
  }): Promise<DispatchRosterResponseDto> {
    await this.runtimeFlagsService?.assertFeatureEnabled("batch_ingestion_enabled");
    const preflight = await this.loadPreflightOrThrow(
      input.organizationId,
      input.workspaceId,
      input.preflightId,
      input.apiKeyMode,
      { requireStaged: true },
    );

    // Ensure linked achievement (if any) has not been deleted since staging
    const achievementCtx = await this.resolveAchievementContext(
      input.organizationId,
      input.workspaceId,
      preflight.achievementId,
    );

    const [org, rawPayload] = await Promise.all([
      this.organizationRepository.findActiveById(input.organizationId),
      this.loadRawPayload(preflight.rawStorageKey),
    ]);

    const evaluated = this.evaluateRows({
      rawRows: rawPayload.rows,
      mappings: preflight.mappingJson as unknown as RosterColumnMappingDto[],
      overrides:
        (preflight.rowOverridesJson as unknown as Record<string, RosterRowOverrideInput>) ?? {},
      achievementCtx,
      issuerName: org?.name ?? "Issuer",
      baseOrigin: this.didService.getConfiguredBaseOrigin(),
    });

    if (evaluated.summary.errorCount > 0 && input.dto.skipInvalidRows !== true) {
      throw new UnprocessableEntityException({
        code: "ROSTER_HAS_ERRORS",
        message: `Roster has ${evaluated.summary.errorCount} invalid row(s). Fix them inline or pass skipInvalidRows: true.`,
      });
    }

    const achievement = achievementCtx.achievement;
    let dispatchValidFromIso: string | undefined;
    if (input.dto.validFrom !== undefined) {
      const parsedValidFrom = new Date(input.dto.validFrom);
      if (Number.isNaN(parsedValidFrom.getTime())) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: "validFrom must be a valid ISO-8601 date-time.",
        });
      }
      dispatchValidFromIso = parsedValidFrom.toISOString();
    }
    const defaultCryptosuite: CredentialCryptosuiteKey | undefined =
      achievement?.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : undefined;
    const defaultStatusMode = achievement?.defaultStatusMode ?? undefined;
    const defaultMandatoryPointers = Array.isArray(achievement?.defaultMandatoryPointersJson)
      ? achievement.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
      : undefined;
    const defaultAchievementMeta =
      (achievement?.achievementMetadataJson as AchievementMetadataDto | null) ?? undefined;
    const defaultSendEmail = input.dto.sendRecipientEmail ?? true;
    const deduplicateEmails = input.dto.deduplicateEmails === true;
    const seenEmails = new Set<string>();
    const dispatchableItems: StoredBatchItem[] = [];
    let skippedErrorCount = 0;
    let skippedDuplicateCount = 0;

    for (const row of evaluated.normalizedRows) {
      if (row.severity === "error") {
        skippedErrorCount += 1;
        continue;
      }

      if (deduplicateEmails) {
        if (seenEmails.has(row.recipientEmail)) {
          skippedDuplicateCount += 1;
          continue;
        }
        seenEmails.add(row.recipientEmail);
      }

      if (
        dispatchValidFromIso &&
        row.expiresAt &&
        new Date(dispatchValidFromIso).getTime() >= new Date(row.expiresAt).getTime()
      ) {
        throw new BadRequestException({
          code: "INVALID_VALIDITY_WINDOW",
          message: `Row ${row.rowIndex}: validFrom must be strictly before expiresAt.`,
        });
      }

      dispatchableItems.push({
        index: row.rowIndex,
        recipientName: row.recipientName,
        recipientEmail: row.recipientEmail,
        achievementName: row.achievementName,
        achievementDescription: row.achievementDescription,
        ...(row.achievementCriteriaNarrative
          ? { achievementCriteriaNarrative: row.achievementCriteriaNarrative }
          : {}),
        ...(row.achievementImageUrl ? { achievementImageUrl: row.achievementImageUrl } : {}),
        ...(achievement?.achievementType ? { achievementType: achievement.achievementType } : {}),
        ...(defaultAchievementMeta ? { achievementMetadata: defaultAchievementMeta } : {}),
        ...(defaultCryptosuite ? { cryptosuite: defaultCryptosuite } : {}),
        ...(defaultStatusMode ? { statusMode: defaultStatusMode } : {}),
        ...(defaultMandatoryPointers ? { mandatoryPointers: defaultMandatoryPointers } : {}),
        ...(dispatchValidFromIso ? { validFrom: dispatchValidFromIso } : {}),
        ...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
        ...(row.customFields ? { customFields: row.customFields } : {}),
        sendRecipientEmail: preflight.isTest ? false : (row.sendRecipientEmail ?? defaultSendEmail),
      });
    }

    if (dispatchableItems.length === 0) {
      throw new BadRequestException({
        code: "ROSTER_EMPTY_AFTER_FILTERS",
        message: "Zero valid rows remain to dispatch after applying skip/deduplication filters.",
      });
    }

    // F036 §4.3 Vector #3: block ALL live roster rows with sendRecipientEmail !== false for unverified users
    this.emailVerificationGate?.assertCanDispatchLiveRosterEmails(
      input.actorUser,
      preflight.isTest,
      dispatchableItems,
    );

    const enqueued = await this.b2bCredentialsService.enqueuePreparedBatchV2({
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      createdByUserId: input.createdByUserId,
      achievementId: achievement?.id ?? null,
      certificateDesignId: achievementCtx.certificateDesign?.id ?? null,
      badgeDesignId: achievementCtx.badgeDesign?.id ?? null,
      isTest: preflight.isTest,
      sourceFileName: preflight.fileName,
      items: dispatchableItems,
      beforeCommitTx: async (tx) => {
        const claimed = await this.rosterPreflightRepository.claimForDispatchTx(tx, {
          id: preflight.id,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          now: new Date(),
        });
        if (!claimed) {
          throw new ConflictException({
            code: "PREFLIGHT_ALREADY_DISPATCHED",
            message: "This roster preflight was already dispatched or expired concurrently.",
          });
        }
      },
      afterBatchCreateTx: async (tx, batchId) => {
        RequestContextStore.patch({ batchId });
        await this.rosterPreflightRepository.linkDispatchedBatchTx(tx, preflight.id, batchId);
      },
    });

    RequestContextStore.patch({ batchId: enqueued.batchId });

    return {
      preflightId: preflight.id,
      batchId: enqueued.batchId,
      status: "QUEUED",
      totalCount: enqueued.totalCount,
      skippedErrorCount,
      skippedDuplicateCount,
      isTest: preflight.isTest,
    };
  }
}
