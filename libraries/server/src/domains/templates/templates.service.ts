import { randomUUID } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import type {
  AchievementMetadataDto,
  CredentialTemplateDto,
  Obv3AlignmentItem,
  Obv3ResultDescriptionItem,
  RenderWarningDto,
  TemplateFormatValue,
  TemplateOverlayElement,
  TemplatePreviewResponseDto,
} from "@credify/helpers";
import { Prisma, type TemplateFormat } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  CredentialTemplateRepository,
  type CredentialTemplateRecord,
} from "../../database/repositories/credential-template.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { validateObv3RichInputs } from "../../dtos/credentials/obv3-rich.dto.js";
import type { CreateTemplateDto } from "../../dtos/templates/create-template.dto.js";
import type { PreviewTemplateDto } from "../../dtos/templates/preview-template.dto.js";
import type { UpdateTemplateDto } from "../../dtos/templates/update-template.dto.js";
import {
  OBV3_CONTEXT_3_0_3_URL,
  OBV3_EXTENSIONS_CONTEXT_URL,
  W3C_VC_V2_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import {
  SelectiveDisclosurePointerError,
  validateJsonPointerSyntax,
} from "../../providers/credentials/data-integrity-ecdsa-sd.util.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { BillingService } from "../billing/billing.service.js";
import {
  filterAttachedEndorsementsForTarget,
  parseAttachedEndorsementsJson,
} from "../endorsements/endorsements.service.js";
import { DidService } from "../keys/did.service.js";
import { resolveAbsoluteCredentialAssetUrl } from "../portal/portal-url.service.js";
import {
  CredentialRenderService,
  buildDefaultTemplateConfig,
} from "../../rendering/credential-render.service.js";
import { SvgTemplateImporter } from "../../rendering/svg-template-importer.js";

import { canonicalizeStorageKey } from "../../providers/storage/storage-validation.util.js";

const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024; // 5 MB
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

function parsePngDimensions(pngBuf: Buffer): { width: number; height: number } {
  if (pngBuf.length < 24 || !pngBuf.subarray(0, 8).equals(PNG_MAGIC)) {
    throw new BadRequestException("Invalid PNG file: magic header mismatch.");
  }
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  if (width < 256 || width > 4096 || height < 256 || height > 4096) {
    throw new BadRequestException(
      `PNG dimensions (${width}x${height}) must be between 256 and 4096 pixels.`,
    );
  }
  return { width, height };
}

function assertFiniteNumber(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    throw new BadRequestException(`Element "${field}" must be a number between ${min} and ${max}.`);
  }
  return value;
}

function validateElements(elements: unknown, organizationId: string): TemplateOverlayElement[] {
  if (!Array.isArray(elements)) {
    throw new BadRequestException("elements must be an array.");
  }
  if (elements.length > 50) {
    throw new BadRequestException("A template cannot contain more than 50 overlay elements.");
  }

  const allowedOrgPrefix = `public/templates/${organizationId}/`;
  const validated: TemplateOverlayElement[] = [];

  for (const raw of elements) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BadRequestException("Each template overlay element must be an object.");
    }
    const el = raw as Record<string, unknown>;
    if (typeof el.id !== "string" || el.id.trim().length === 0 || el.id.length > 100) {
      throw new BadRequestException("Each template element must have a valid string id.");
    }

    assertFiniteNumber(el.x, "x", 0, 4096);
    assertFiniteNumber(el.y, "y", 0, 4096);

    if (el.type === "text") {
      assertFiniteNumber(el.width, "width", 1, 4096);
      assertFiniteNumber(el.height, "height", 1, 4096);
      const maxFontSize = assertFiniteNumber(el.maxFontSize, "maxFontSize", 6, 400);
      const minFontSize = assertFiniteNumber(el.minFontSize, "minFontSize", 4, 400);
      if (minFontSize > maxFontSize) {
        throw new BadRequestException('Element "minFontSize" cannot exceed "maxFontSize".');
      }
      if (typeof el.binding !== "string" || el.binding.trim().length === 0) {
        throw new BadRequestException("Text element requires a non-empty binding.");
      }
      validated.push(el as unknown as TemplateOverlayElement);
    } else if (el.type === "qr") {
      assertFiniteNumber(el.size, "size", 24, 2048);
      validated.push(el as unknown as TemplateOverlayElement);
    } else if (el.type === "image") {
      assertFiniteNumber(el.width, "width", 1, 4096);
      assertFiniteNumber(el.height, "height", 1, 4096);
      if (typeof el.storageKey !== "string" || el.storageKey.trim().length === 0) {
        throw new BadRequestException("Image element requires a non-empty storageKey.");
      }
      const normalizedKey = canonicalizeStorageKey(el.storageKey.trim());
      if (!normalizedKey.startsWith(allowedOrgPrefix)) {
        throw new BadRequestException(
          "Image element storageKey must reference a public template asset belonging to this organization.",
        );
      }
      validated.push({
        ...(el as unknown as TemplateOverlayElement),
        storageKey: normalizedKey,
      } as TemplateOverlayElement);
    } else {
      throw new BadRequestException(`Unsupported template element type "${String(el.type)}".`);
    }
  }

  return validated;
}

@Injectable()
export class TemplatesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly templateRepository: CredentialTemplateRepository,
    private readonly storageService: StorageService,
    private readonly billingService: BillingService,
    private readonly svgTemplateImporter: SvgTemplateImporter,
    private readonly renderService: CredentialRenderService,
    private readonly didService: DidService,
    @Optional()
    private readonly issuedCredentialRepository?: IssuedCredentialRepository,
  ) {}

  buildPublicAchievementUrl(templateId: string): string {
    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    return `${baseOrigin}/api/public/achievements/${encodeURIComponent(templateId)}`;
  }

  async toDto(row: CredentialTemplateRecord): Promise<CredentialTemplateDto> {
    let backgroundUrl: string | null = null;
    if (row.backgroundStorageKey) {
      backgroundUrl = await this.storageService.getUrl(row.backgroundStorageKey);
    }

    const achievementMetadata =
      (row.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const attachedEndorsements = parseAttachedEndorsementsJson(row.attachedEndorsementsJson);
    const publicAchievementUrl = this.buildPublicAchievementUrl(row.id);
    const canonicalAchievementId =
      achievementMetadata?.externalAchievementId?.trim() || publicAchievementUrl;

    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      name: row.name,
      description: row.description,
      format: row.format as TemplateFormatValue,
      widthPx: row.widthPx,
      heightPx: row.heightPx,
      backgroundStorageKey: row.backgroundStorageKey,
      backgroundContentType: row.backgroundContentType,
      backgroundUrl,
      elements: (row.elementsJson as unknown as TemplateOverlayElement[]) ?? [],
      defaultAchievementName: row.defaultAchievementName,
      defaultAchievementDescription: row.defaultAchievementDescription,
      defaultCriteriaNarrative: row.defaultCriteriaNarrative,
      defaultBadgeImageKey: row.defaultBadgeImageKey,
      achievementType: row.achievementType ?? null,
      achievementMetadata,
      defaultCryptosuite:
        row.defaultCryptosuite === "ecdsa-sd-2023" ? "ecdsa-sd-2023" : "eddsa-rdfc-2022",
      defaultMandatoryPointers: Array.isArray(row.defaultMandatoryPointersJson)
        ? row.defaultMandatoryPointersJson.filter((p): p is string => typeof p === "string")
        : null,
      attachedEndorsements,
      publicAchievementUrl,
      canonicalAchievementId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getPublicAchievementByTemplateId(
    templateId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<Record<string, unknown>> {
    const template = await this.templateRepository.findPublicById(templateId);
    if (!template) {
      throw new NotFoundException("Achievement not found.");
    }
    if (verifiedCustomOrgId && template.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Achievement not found.");
    }
    if (template.deletedAt !== null) {
      const hasIssued = this.issuedCredentialRepository
        ? await this.issuedCredentialRepository.hasAnyActiveForTemplate(template.id)
        : false;
      if (!hasIssued) {
        throw new NotFoundException("Achievement not found.");
      }
    }

    const baseOrigin = this.didService.getConfiguredBaseOrigin();
    const meta = (template.achievementMetadataJson as AchievementMetadataDto | null) ?? null;
    const publicAchievementUrl = this.buildPublicAchievementUrl(template.id);
    const canonicalAchievementId = meta?.externalAchievementId?.trim() || publicAchievementUrl;

    let imageUrl: string | null = null;
    if (template.defaultBadgeImageKey) {
      try {
        const rawUrl = await this.storageService.getUrl(template.defaultBadgeImageKey);
        imageUrl = resolveAbsoluteCredentialAssetUrl(rawUrl, baseOrigin) ?? null;
      } catch {
        imageUrl = null;
      }
    }

    const criteria: Record<string, unknown> = {
      narrative:
        template.defaultCriteriaNarrative?.trim() || template.defaultAchievementDescription,
    };
    if (meta?.criteriaUrl) {
      criteria.id = meta.criteriaUrl;
    }

    const achievementDoc: Record<string, unknown> = {
      "@context": [W3C_VC_V2_CONTEXT_URL, OBV3_CONTEXT_3_0_3_URL, OBV3_EXTENSIONS_CONTEXT_URL],
      id: canonicalAchievementId,
      type: ["Achievement"],
      name: template.defaultAchievementName,
      description: template.defaultAchievementDescription,
      criteria,
    };

    if (imageUrl) {
      achievementDoc.image = { id: imageUrl, type: "Image" };
    }
    if (template.achievementType) {
      achievementDoc.achievementType = template.achievementType;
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
      parseAttachedEndorsementsJson(template.attachedEndorsementsJson),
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

  async listTemplates(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ items: CredentialTemplateDto[] }> {
    const rows = await this.templateRepository.listInWorkspace(organizationId, workspaceId);
    const items = await Promise.all(rows.map((row) => this.toDto(row)));
    return { items };
  }

  async getTemplate(
    organizationId: string,
    workspaceId: string,
    templateId: string,
  ): Promise<CredentialTemplateDto> {
    const row = await this.templateRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      templateId,
    );
    if (!row) {
      throw new NotFoundException("Template not found.");
    }
    return this.toDto(row);
  }

  private async resolveOrgBackgroundStorageKey(
    organizationId: string,
    rawKey: string,
  ): Promise<{ key: string; contentType: string }> {
    const trimmed = rawKey.trim();
    if (!trimmed) {
      throw new BadRequestException("backgroundStorageKey must be a non-empty string.");
    }
    const normalizedKey = canonicalizeStorageKey(trimmed);
    const allowedPrefix = `public/templates/${organizationId}/`;
    if (!normalizedKey.startsWith(allowedPrefix)) {
      if (normalizedKey.startsWith("public/templates/")) {
        throw new ForbiddenException(
          "backgroundStorageKey must reference an asset belonging to this organization.",
        );
      }
      throw new BadRequestException(`backgroundStorageKey must start with "${allowedPrefix}".`);
    }

    const exists = await this.storageService.exists(normalizedKey);
    if (!exists) {
      throw new BadRequestException("Referenced backgroundStorageKey does not exist in storage.");
    }

    const lower = normalizedKey.toLowerCase();
    const contentType = lower.endsWith(".svg")
      ? "image/svg+xml"
      : lower.endsWith(".png")
        ? "image/png"
        : lower.endsWith(".jpg") || lower.endsWith(".jpeg")
          ? "image/jpeg"
          : lower.endsWith(".webp")
            ? "image/webp"
            : "application/octet-stream";

    return { key: normalizedKey, contentType };
  }

  async createTemplate(
    organizationId: string,
    workspaceId: string,
    dto: CreateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | undefined,
    });
    this.validateMandatoryPointersInput(dto.defaultMandatoryPointers);

    const bgSources = [
      Boolean(dto.backgroundSvg),
      Boolean(dto.backgroundPngBase64),
      Boolean(dto.backgroundStorageKey),
    ].filter(Boolean).length;
    if (bgSources > 1) {
      throw new BadRequestException(
        "Provide at most one of backgroundSvg, backgroundPngBase64, or backgroundStorageKey.",
      );
    }

    const templateId = randomUUID();
    let format: TemplateFormatValue = dto.format ?? "CERTIFICATE_A4_LANDSCAPE";
    const preset = buildDefaultTemplateConfig(format);

    let widthPx = dto.widthPx ?? preset.widthPx;
    let heightPx = dto.heightPx ?? preset.heightPx;
    let elements: TemplateOverlayElement[] = dto.elements
      ? validateElements(dto.elements, organizationId)
      : preset.elements;
    let backgroundStorageKey: string | null = null;
    let backgroundContentType: string | null = null;
    let uploadedNewBackgroundKey: string | null = null;

    if (dto.backgroundSvg) {
      const svgBuf = Buffer.from(dto.backgroundSvg, "utf8");
      if (svgBuf.length > MAX_BACKGROUND_BYTES) {
        throw new BadRequestException("Uploaded SVG exceeds the 5 MB size limit.");
      }
      const imported = this.svgTemplateImporter.importSvg(svgBuf);
      format = "CUSTOM_SVG";
      widthPx = dto.widthPx ?? imported.widthPx;
      heightPx = dto.heightPx ?? imported.heightPx;
      if (!dto.elements && imported.extractedElements.length > 0) {
        elements = imported.extractedElements;
      }

      const key = `public/templates/${organizationId}/${templateId}/bg.svg`;
      await this.storageService.upload({
        key,
        body: Buffer.from(imported.cleanedSvg, "utf8"),
        contentType: "image/svg+xml",
      });
      backgroundStorageKey = key;
      backgroundContentType = "image/svg+xml";
      uploadedNewBackgroundKey = key;
    } else if (dto.backgroundPngBase64) {
      const cleanBase64 = dto.backgroundPngBase64.replace(/^data:image\/png;base64,/, "");
      const pngBuf = Buffer.from(cleanBase64, "base64");
      if (pngBuf.length === 0 || pngBuf.length > MAX_BACKGROUND_BYTES) {
        throw new BadRequestException("Uploaded PNG must be non-empty and at most 5 MB.");
      }
      const dims = parsePngDimensions(pngBuf);
      format = "CUSTOM_PNG";
      widthPx = dto.widthPx ?? dims.width;
      heightPx = dto.heightPx ?? dims.height;

      const key = `public/templates/${organizationId}/${templateId}/bg.png`;
      await this.storageService.upload({
        key,
        body: pngBuf,
        contentType: "image/png",
      });
      backgroundStorageKey = key;
      backgroundContentType = "image/png";
      uploadedNewBackgroundKey = key;
    } else if (dto.backgroundStorageKey) {
      const resolvedBg = await this.resolveOrgBackgroundStorageKey(
        organizationId,
        dto.backgroundStorageKey,
      );
      backgroundStorageKey = resolvedBg.key;
      backgroundContentType = resolvedBg.contentType;
    }

    let created;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await this.billingService.reserveTemplatesQuota(tx, organizationId, 1);
        return this.templateRepository.create(
          {
            id: templateId,
            organizationId,
            workspaceId,
            name: dto.name.trim(),
            description: dto.description?.trim() ?? null,
            format: format as TemplateFormat,
            widthPx,
            heightPx,
            backgroundStorageKey,
            backgroundContentType,
            elementsJson: elements as unknown as Prisma.InputJsonValue,
            defaultAchievementName: dto.defaultAchievementName.trim(),
            defaultAchievementDescription: dto.defaultAchievementDescription.trim(),
            defaultCriteriaNarrative: dto.defaultCriteriaNarrative?.trim() ?? null,
            defaultBadgeImageKey: null,
            achievementType: dto.achievementType?.trim() ?? null,
            achievementMetadataJson: dto.achievementMetadata
              ? (dto.achievementMetadata as unknown as Prisma.InputJsonValue)
              : Prisma.JsonNull,
            defaultCryptosuite: dto.defaultCryptosuite ?? "eddsa-rdfc-2022",
            defaultMandatoryPointersJson:
              dto.defaultMandatoryPointers && dto.defaultMandatoryPointers.length > 0
                ? (dto.defaultMandatoryPointers as unknown as Prisma.InputJsonValue)
                : Prisma.JsonNull,
          },
          tx,
        );
      });
    } catch (err) {
      if (uploadedNewBackgroundKey) {
        await this.storageService.delete(uploadedNewBackgroundKey).catch(() => undefined);
      }
      throw err;
    }

    return this.toDto(created);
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

  async updateTemplate(
    organizationId: string,
    workspaceId: string,
    templateId: string,
    dto: UpdateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    validateObv3RichInputs({
      achievementType: dto.achievementType,
      achievementMetadata: dto.achievementMetadata as AchievementMetadataDto | null | undefined,
    });
    this.validateMandatoryPointersInput(dto.defaultMandatoryPointers);

    const bgSources = [
      Boolean(dto.backgroundSvg),
      Boolean(dto.backgroundPngBase64),
      Boolean(dto.backgroundStorageKey),
    ].filter(Boolean).length;
    if (bgSources > 1) {
      throw new BadRequestException(
        "Provide at most one of backgroundSvg, backgroundPngBase64, or backgroundStorageKey.",
      );
    }

    const existing = await this.templateRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      templateId,
    );
    if (!existing) {
      throw new NotFoundException("Template not found.");
    }

    let widthPx = dto.widthPx ?? existing.widthPx;
    let heightPx = dto.heightPx ?? existing.heightPx;
    let format = (dto.format ?? existing.format) as TemplateFormat;
    let backgroundStorageKey = existing.backgroundStorageKey;
    let backgroundContentType = existing.backgroundContentType;
    let elements =
      dto.elements !== undefined
        ? validateElements(dto.elements, organizationId)
        : ((existing.elementsJson as unknown as TemplateOverlayElement[]) ?? []);

    if (dto.backgroundSvg) {
      const svgBuf = Buffer.from(dto.backgroundSvg, "utf8");
      if (svgBuf.length > MAX_BACKGROUND_BYTES) {
        throw new BadRequestException("Uploaded SVG exceeds the 5 MB size limit.");
      }
      const imported = this.svgTemplateImporter.importSvg(svgBuf);
      format = "CUSTOM_SVG";
      widthPx = dto.widthPx ?? imported.widthPx;
      heightPx = dto.heightPx ?? imported.heightPx;
      if (dto.elements === undefined && imported.extractedElements.length > 0) {
        elements = imported.extractedElements;
      }
      const key = `public/templates/${organizationId}/${templateId}/bg.svg`;
      await this.storageService.upload({
        key,
        body: Buffer.from(imported.cleanedSvg, "utf8"),
        contentType: "image/svg+xml",
      });
      backgroundStorageKey = key;
      backgroundContentType = "image/svg+xml";
    } else if (dto.backgroundPngBase64) {
      const cleanBase64 = dto.backgroundPngBase64.replace(/^data:image\/png;base64,/, "");
      const pngBuf = Buffer.from(cleanBase64, "base64");
      if (pngBuf.length === 0 || pngBuf.length > MAX_BACKGROUND_BYTES) {
        throw new BadRequestException("Uploaded PNG must be non-empty and at most 5 MB.");
      }
      const dims = parsePngDimensions(pngBuf);
      format = "CUSTOM_PNG";
      widthPx = dto.widthPx ?? dims.width;
      heightPx = dto.heightPx ?? dims.height;
      const key = `public/templates/${organizationId}/${templateId}/bg.png`;
      await this.storageService.upload({
        key,
        body: pngBuf,
        contentType: "image/png",
      });
      backgroundStorageKey = key;
      backgroundContentType = "image/png";
    } else if (dto.backgroundStorageKey === null) {
      backgroundStorageKey = null;
      backgroundContentType = null;
    } else if (dto.backgroundStorageKey !== undefined) {
      const resolvedBg = await this.resolveOrgBackgroundStorageKey(
        organizationId,
        dto.backgroundStorageKey,
      );
      backgroundStorageKey = resolvedBg.key;
      backgroundContentType = resolvedBg.contentType;
    }

    const updated = await this.templateRepository.update(existing.id, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.description !== undefined
        ? { description: dto.description === null ? null : dto.description.trim() }
        : {}),
      format,
      widthPx,
      heightPx,
      backgroundStorageKey,
      backgroundContentType,
      elementsJson: elements as unknown as Prisma.InputJsonValue,
      ...(dto.defaultAchievementName !== undefined
        ? { defaultAchievementName: dto.defaultAchievementName.trim() }
        : {}),
      ...(dto.defaultAchievementDescription !== undefined
        ? { defaultAchievementDescription: dto.defaultAchievementDescription.trim() }
        : {}),
      ...(dto.defaultCriteriaNarrative !== undefined
        ? {
            defaultCriteriaNarrative:
              dto.defaultCriteriaNarrative === null ? null : dto.defaultCriteriaNarrative.trim(),
          }
        : {}),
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
    });

    return this.toDto(updated);
  }

  async deleteTemplate(
    organizationId: string,
    workspaceId: string,
    templateId: string,
  ): Promise<{ deleted: true }> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await this.templateRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        templateId,
        tx,
      );
      if (!existing) {
        throw new NotFoundException("Template not found.");
      }

      await this.templateRepository.softDelete(existing.id, new Date(), tx);
      await this.billingService.releaseTemplatesQuota(tx, organizationId, 1);
    });

    return { deleted: true };
  }

  async previewTemplate(
    organizationId: string,
    workspaceId: string,
    templateId: string,
    dto: PreviewTemplateDto,
  ): Promise<{
    json: TemplatePreviewResponseDto;
    rawBuffer: Buffer;
    contentType: string;
    warnings: RenderWarningDto[];
  }> {
    const [org, template] = await Promise.all([
      this.organizationRepository.findActiveById(organizationId),
      this.templateRepository.findActiveByIdInWorkspace(organizationId, workspaceId, templateId),
    ]);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }
    if (!template) {
      throw new NotFoundException("Template not found.");
    }

    const sample = dto.sampleData ?? {};
    const recipientName =
      typeof sample.recipientName === "string" && sample.recipientName.trim().length > 0
        ? sample.recipientName.trim()
        : "Ada Lovelace";
    const achievementName =
      typeof sample.achievementName === "string" && sample.achievementName.trim().length > 0
        ? sample.achievementName.trim()
        : template.defaultAchievementName;
    const achievementDescription =
      typeof sample.achievementDescription === "string" &&
      sample.achievementDescription.trim().length > 0
        ? sample.achievementDescription.trim()
        : template.defaultAchievementDescription;

    const rendered = await this.renderService.renderArtifacts({
      organizationId,
      template: {
        widthPx: template.widthPx,
        heightPx: template.heightPx,
        format: template.format as TemplateFormatValue,
        backgroundStorageKey: template.backgroundStorageKey,
        backgroundContentType: template.backgroundContentType,
        elements: (template.elementsJson as unknown as TemplateOverlayElement[]) ?? [],
      },
      data: {
        credentialId: "preview-credential-id",
        recipientName,
        achievementName,
        achievementDescription,
        issuerName: org.name,
        issuedAt: new Date(),
        verificationUrl: `${this.didService.getConfiguredBaseOrigin()}/verify`,
        customFields:
          typeof sample.customFields === "object" && sample.customFields !== null
            ? (sample.customFields as Record<string, string | number | boolean>)
            : null,
      },
      isTest: dto.isTest === true,
    });

    const format = dto.format ?? "png";
    if (format === "svg") {
      return {
        json: {
          contentType: "image/svg+xml",
          dataUrlOrSvg: rendered.svg,
          warnings: rendered.warnings,
        },
        rawBuffer: Buffer.from(rendered.svg, "utf8"),
        contentType: "image/svg+xml; charset=utf-8",
        warnings: rendered.warnings,
      };
    }

    if (format === "pdf") {
      return {
        json: {
          contentType: "application/pdf",
          dataUrlOrSvg: `data:application/pdf;base64,${rendered.pdf.toString("base64")}`,
          warnings: rendered.warnings,
        },
        rawBuffer: rendered.pdf,
        contentType: "application/pdf",
        warnings: rendered.warnings,
      };
    }

    return {
      json: {
        contentType: "image/png",
        dataUrlOrSvg: `data:image/png;base64,${rendered.png.toString("base64")}`,
        warnings: rendered.warnings,
      },
      rawBuffer: rendered.png,
      contentType: "image/png",
      warnings: rendered.warnings,
    };
  }
}
