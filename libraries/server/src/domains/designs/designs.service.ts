import { createHash, randomUUID } from "node:crypto";
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  ALL_DESIGN_DATE_FORMATS,
  ALL_DESIGN_FONT_FAMILIES,
  ALL_DESIGN_KINDS,
  ALL_DESIGN_TINT_MODES,
  AUDIT_ACTIONS,
  BRAND_HEX_COLOR_REGEX,
  DESIGN_PRESET_DIMENSIONS,
  IMAGE_BINDING_REGEX,
  ORG_FONT_FAMILY_REGEX,
  computeContrastRatio,
  generatePrefixedId,
  resolveMaxUploadDesignBytes,
  type CursorPaginatedResponseDto,
  type DesignKindValue,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignPreviewResponseDto,
  type DesignStarterCatalogItemDto,
  type DesignStarterKey,
  type DesignTintModeValue,
  type DesignTemplateDto,
  type RenderWarningDto,
  type UploadDesignAssetResponseDto,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPageAsync,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import {
  type DesignKind,
  type DesignPreset,
  type DesignTintMode,
  type Prisma,
} from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import {
  DesignTemplateRepository,
  type DesignTemplateRecord,
} from "../../database/repositories/design-template.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { CloneDesignDto } from "../../dtos/common/clone-resource.dto.js";
import type { CreateDesignDto } from "../../dtos/designs/create-design.dto.js";
import type { PreviewDesignDto } from "../../dtos/designs/preview-design.dto.js";
import type { UpdateDesignDto } from "../../dtos/designs/update-design.dto.js";
import type { UploadDesignAssetDto } from "../../dtos/designs/upload-design-asset.dto.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import {
  assertSafeSvgPayload,
  canonicalizeStorageKey,
} from "../../providers/storage/storage-validation.util.js";
import { toRenderDesignConfig } from "../../rendering/credential-artifact.service.js";
import {
  CredentialRenderService,
  buildDefaultDesignConfig,
} from "../../rendering/credential-render.service.js";
import { StarterAssetService } from "../../rendering/starter-asset.service.js";
import { SvgTemplateImporter } from "../../rendering/svg-template-importer.js";
import { BillingService } from "../billing/billing.service.js";
import { PortalQuarantinedException } from "../billing/suspension.exceptions.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DidService } from "../keys/did.service.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from("RIFF", "ascii");
const WEBP_MAGIC = Buffer.from("WEBP", "ascii");
const MAX_OVERLAY_ASSET_BYTES = 3 * 1024 * 1024;
const DESIGN_ASSET_FILENAME_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|svg)$/i;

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

const BUILTIN_FONT_FAMILY_SET = new Set<string>(ALL_DESIGN_FONT_FAMILIES);
const MIN_QR_CONTRAST_RATIO = 4.5;

function validateDesignElements(elements: unknown, organizationId: string): DesignOverlayElement[] {
  if (!Array.isArray(elements)) {
    throw new BadRequestException("elements must be an array.");
  }
  if (elements.length > 50) {
    throw new BadRequestException("A design cannot contain more than 50 overlay elements.");
  }

  const allowedOrgPrefix = `public/designs/${organizationId}/`;
  const validated: DesignOverlayElement[] = [];

  for (const raw of elements) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new BadRequestException("Each design overlay element must be an object.");
    }
    const el = raw as Record<string, unknown>;
    if (typeof el.id !== "string" || el.id.trim().length === 0 || el.id.length > 100) {
      throw new BadRequestException("Each design element must have a valid string id.");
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
      if (el.fontFamily !== undefined) {
        if (
          typeof el.fontFamily !== "string" ||
          (!BUILTIN_FONT_FAMILY_SET.has(el.fontFamily) &&
            !ORG_FONT_FAMILY_REGEX.test(el.fontFamily))
        ) {
          throw new BadRequestException(
            `Text element fontFamily "${String(el.fontFamily)}" must be a built-in font family or match org_font:<id>.`,
          );
        }
      }
      if (el.dateFormat !== undefined) {
        if (
          typeof el.dateFormat !== "string" ||
          !(ALL_DESIGN_DATE_FORMATS as readonly string[]).includes(el.dateFormat)
        ) {
          throw new BadRequestException({
            code: "INVALID_DESIGN_DATE_FORMAT",
            message: `Text element dateFormat "${String(el.dateFormat)}" must be one of: ${ALL_DESIGN_DATE_FORMATS.join(", ")}.`,
          });
        }
      }
      validated.push(el as unknown as DesignOverlayElement);
    } else if (el.type === "qr") {
      assertFiniteNumber(el.size, "size", 24, 2048);
      const fg =
        el.foregroundColor !== undefined
          ? typeof el.foregroundColor === "string"
            ? el.foregroundColor.trim()
            : ""
          : "#0f172a";
      const bg =
        el.backgroundColor !== undefined
          ? typeof el.backgroundColor === "string"
            ? el.backgroundColor.trim()
            : ""
          : "#ffffff";
      if (!BRAND_HEX_COLOR_REGEX.test(fg)) {
        throw new BadRequestException(
          'QR element "foregroundColor" must be a valid #RRGGBB hex color.',
        );
      }
      if (!BRAND_HEX_COLOR_REGEX.test(bg)) {
        throw new BadRequestException(
          'QR element "backgroundColor" must be a valid #RRGGBB hex color.',
        );
      }
      if (computeContrastRatio(fg, bg) < MIN_QR_CONTRAST_RATIO) {
        throw new BadRequestException({
          code: "QR_LOW_CONTRAST",
          message:
            "QR element foregroundColor and backgroundColor must meet at least a 4.5:1 WCAG contrast ratio.",
        });
      }
      validated.push({
        ...(el as unknown as DesignOverlayElement),
        ...(el.foregroundColor !== undefined ? { foregroundColor: fg } : {}),
        ...(el.backgroundColor !== undefined ? { backgroundColor: bg } : {}),
      } as DesignOverlayElement);
    } else if (el.type === "logo") {
      assertFiniteNumber(el.width, "width", 16, 4096);
      assertFiniteNumber(el.height, "height", 16, 4096);
      if (el.objectFit !== undefined && el.objectFit !== "contain" && el.objectFit !== "cover") {
        throw new BadRequestException('Logo element objectFit must be "contain" or "cover".');
      }
      validated.push({
        id: el.id.trim(),
        type: "logo",
        x: el.x as number,
        y: el.y as number,
        width: el.width as number,
        height: el.height as number,
        ...(el.objectFit ? { objectFit: el.objectFit as "contain" | "cover" } : {}),
      });
    } else if (el.type === "image") {
      assertFiniteNumber(el.width, "width", 1, 4096);
      assertFiniteNumber(el.height, "height", 1, 4096);
      if (el.objectFit !== undefined && el.objectFit !== "contain" && el.objectFit !== "cover") {
        throw new BadRequestException('Image element objectFit must be "contain" or "cover".');
      }
      if (el.borderRadius !== undefined) {
        assertFiniteNumber(el.borderRadius, "borderRadius", 0, 512);
      }
      const source = el.source ?? "storage";
      if (source !== "storage" && source !== "binding") {
        throw new BadRequestException('Image element source must be "storage" or "binding".');
      }

      if (source === "binding") {
        if (typeof el.binding !== "string" || !IMAGE_BINDING_REGEX.test(el.binding.trim())) {
          throw new BadRequestException(
            'Image element with source "binding" requires a valid {{custom.<field>}} binding.',
          );
        }
        let normalizedKey: string | undefined;
        if (el.storageKey !== undefined) {
          if (typeof el.storageKey !== "string" || el.storageKey.trim().length === 0) {
            throw new BadRequestException("Image element storageKey must be a non-empty string.");
          }
          normalizedKey = canonicalizeStorageKey(el.storageKey.trim());
          if (!normalizedKey.startsWith(allowedOrgPrefix)) {
            throw new BadRequestException(
              "Image element storageKey must reference a public design asset belonging to this organization.",
            );
          }
        }
        validated.push({
          ...(el as unknown as DesignOverlayElement),
          source: "binding",
          binding: el.binding.trim(),
          ...(normalizedKey ? { storageKey: normalizedKey } : {}),
        } as DesignOverlayElement);
      } else {
        if (typeof el.storageKey !== "string" || el.storageKey.trim().length === 0) {
          throw new BadRequestException("Image element requires a non-empty storageKey.");
        }
        const normalizedKey = canonicalizeStorageKey(el.storageKey.trim());
        if (!normalizedKey.startsWith(allowedOrgPrefix)) {
          throw new BadRequestException(
            "Image element storageKey must reference a public design asset belonging to this organization.",
          );
        }
        validated.push({
          ...(el as unknown as DesignOverlayElement),
          storageKey: normalizedKey,
        } as DesignOverlayElement);
      }
    } else {
      throw new BadRequestException(`Unsupported design element type "${String(el.type)}".`);
    }
  }

  return validated;
}

function normalizeTintSettings(
  tintMode: DesignTintModeValue,
  accentColorHex: string | null | undefined,
): { tintMode: DesignTintMode; accentColorHex: string | null } {
  if (tintMode === "CUSTOM") {
    const cleaned = accentColorHex?.trim() ?? "";
    if (!BRAND_HEX_COLOR_REGEX.test(cleaned)) {
      throw new BadRequestException(
        'accentColorHex must be a valid #RRGGBB hex color when tintMode is "CUSTOM".',
      );
    }
    return { tintMode: "CUSTOM", accentColorHex: cleaned };
  }
  return { tintMode: tintMode as DesignTintMode, accentColorHex: null };
}

@Injectable()
export class DesignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizationRepository: OrganizationRepository,
    private readonly designRepository: DesignTemplateRepository,
    private readonly storageService: StorageService,
    private readonly billingService: BillingService,
    private readonly svgTemplateImporter: SvgTemplateImporter,
    private readonly renderService: CredentialRenderService,
    private readonly starterAssetService: StarterAssetService,
    private readonly didService: DidService,
    @Optional()
    private readonly issuedCredentialRepository?: IssuedCredentialRepository,
    @Optional()
    private readonly achievementRepository?: AchievementRepository,
    @Optional()
    private readonly auditLogService?: AuditLogService,
    @Optional()
    private readonly orgStorageAccounting?: OrgStorageAccountingService,
  ) {}

  private async uploadDesignBackground(input: {
    organizationId: string;
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId: input.organizationId,
        category: "design_bg",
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

  private async deleteDesignBackground(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key).catch(() => undefined);
    } else {
      await this.storageService.delete(key).catch(() => undefined);
    }
  }

  listStarters(kindRaw?: string): { items: DesignStarterCatalogItemDto[] } {
    const items = this.starterAssetService.listCatalog();
    if (!kindRaw || kindRaw.trim().length === 0) {
      return { items };
    }
    const normalized = kindRaw.trim().toUpperCase();
    if (normalized !== "CERTIFICATE" && normalized !== "BADGE") {
      throw new BadRequestException('kind must be either "CERTIFICATE" or "BADGE".');
    }
    return { items: items.filter((item) => item.kind === normalized) };
  }

  async getStarterPreviewPng(
    organizationId: string,
    key: string,
    tintModeRaw?: string,
    accentColorHex?: string,
    thumb = false,
    preferWebp = false,
  ): Promise<{ body: Buffer; contentType: string; etag?: string }> {
    const starter = this.starterAssetService.getStarterDefinition(key);
    if (!starter) {
      throw new NotFoundException(`Unknown starter design "${key}".`);
    }

    const tintMode: DesignTintModeValue = tintModeRaw
      ? (ALL_DESIGN_TINT_MODES as readonly string[]).includes(tintModeRaw)
        ? (tintModeRaw as DesignTintModeValue)
        : (() => {
            throw new BadRequestException(
              `tintMode must be one of: ${ALL_DESIGN_TINT_MODES.join(", ")}.`,
            );
          })()
      : "ORG_BRAND";

    if (
      tintMode === "CUSTOM" &&
      (!accentColorHex || !BRAND_HEX_COLOR_REGEX.test(accentColorHex.trim()))
    ) {
      throw new BadRequestException(
        'accentColorHex must be a valid #RRGGBB hex color when tintMode is "CUSTOM".',
      );
    }

    const orgBranding =
      tintMode === "ORG_BRAND"
        ? await this.organizationRepository.findBrandingById(organizationId)
        : null;
    const tintOptions = {
      tintMode,
      accentColorHex: accentColorHex?.trim() ?? null,
      orgBrandPrimaryColor: orgBranding?.brandPrimaryColor ?? null,
    };

    if (typeof this.starterAssetService.getStarterPreviewAsset === "function") {
      return this.starterAssetService.getStarterPreviewAsset(starter.key, {
        ...tintOptions,
        thumb,
        preferWebp,
      });
    }

    const pngBuf = thumb
      ? this.starterAssetService.getStarterThumbnailPngBuffer(starter.key, tintOptions)
      : this.starterAssetService.getStarterPngBuffer(starter.key, tintOptions);

    return {
      body: pngBuf,
      contentType: "image/png",
    };
  }

  async toDto(row: DesignTemplateRecord): Promise<DesignTemplateDto> {
    let backgroundUrl: string | null = null;
    if (row.backgroundStorageKey) {
      backgroundUrl = await this.storageService.getUrl(row.backgroundStorageKey);
    }

    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      name: row.name,
      description: row.description,
      kind: row.kind as DesignKindValue,
      preset: row.preset as DesignPresetValue,
      widthPx: row.widthPx,
      heightPx: row.heightPx,
      transparentBg: row.transparentBg,
      starterKey: (row.starterKey as DesignStarterKey | null) ?? null,
      tintMode: row.tintMode as DesignTintModeValue,
      accentColorHex: row.accentColorHex,
      backgroundStorageKey: row.backgroundStorageKey,
      backgroundContentType: row.backgroundContentType,
      backgroundUrl,
      elements: (row.elementsJson as unknown as DesignOverlayElement[]) ?? [],
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private parseDesignKindFilter(kindRaw?: string): DesignKind | undefined {
    if (!kindRaw || kindRaw.trim().length === 0) {
      return undefined;
    }
    const normalized = kindRaw.trim().toUpperCase();
    if (!(ALL_DESIGN_KINDS as readonly string[]).includes(normalized)) {
      throw new BadRequestException(`kind must be one of: ${ALL_DESIGN_KINDS.join(", ")}.`);
    }
    return normalized as DesignKind;
  }

  async listDesigns(
    organizationId: string,
    workspaceId: string,
    kindRaw?: string,
  ): Promise<{ items: DesignTemplateDto[] }> {
    const kind = this.parseDesignKindFilter(kindRaw);
    const rows = await this.designRepository.listInWorkspace(organizationId, workspaceId, kind);
    const items = await Promise.all(rows.map((row) => this.toDto(row)));
    return { items };
  }

  async listDesignsCursor(
    organizationId: string,
    workspaceId: string,
    query: { cursor?: string; limit?: number; kind?: string } = {},
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<DesignTemplateDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "dsn");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const kind = this.parseDesignKindFilter(query.kind);

    const rows = await this.designRepository.listInWorkspaceCursor({
      organizationId,
      workspaceId,
      kind,
      limit,
      cursor,
    });

    return finalizeKeysetPageAsync(rows, limit, (pageRows) =>
      Promise.all(pageRows.map((row) => this.toDto(row))),
    );
  }

  async getDesign(
    organizationId: string,
    workspaceId: string,
    designId: string,
  ): Promise<DesignTemplateDto> {
    const row = await this.designRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      designId,
    );
    if (!row) {
      throw new NotFoundException("Design not found.");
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
    const allowedPrefix = `public/designs/${organizationId}/`;
    if (!normalizedKey.startsWith(allowedPrefix)) {
      if (normalizedKey.startsWith("public/designs/")) {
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

  async createDesign(
    organizationId: string,
    workspaceId: string,
    dto: CreateDesignDto,
  ): Promise<DesignTemplateDto> {
    const bgSources = [
      Boolean(dto.starterKey),
      Boolean(dto.backgroundSvg),
      Boolean(dto.backgroundPngBase64),
      Boolean(dto.backgroundStorageKey),
    ].filter(Boolean).length;
    if (bgSources > 1) {
      throw new BadRequestException(
        "Provide at most one of starterKey, backgroundSvg, backgroundPngBase64, or backgroundStorageKey.",
      );
    }

    const starter = dto.starterKey
      ? this.starterAssetService.getStarterDefinition(dto.starterKey)
      : null;
    if (dto.starterKey && !starter) {
      throw new BadRequestException(`Unknown starterKey "${dto.starterKey}".`);
    }

    const kind: DesignKindValue = dto.kind ?? starter?.kind ?? "CERTIFICATE";
    if (starter && starter.kind !== kind) {
      throw new BadRequestException(
        `Starter "${starter.key}" has kind "${starter.kind}" and cannot be used with kind "${kind}".`,
      );
    }

    const defaultPreset: DesignPresetValue =
      starter?.preset ?? (kind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE");
    let preset: DesignPresetValue = dto.preset ?? defaultPreset;

    const fallbackConfig = buildDefaultDesignConfig(kind, preset);
    const presetDims = preset !== "CUSTOM" ? DESIGN_PRESET_DIMENSIONS[preset] : null;
    let widthPx = dto.widthPx ?? starter?.widthPx ?? presetDims?.widthPx ?? fallbackConfig.widthPx;
    let heightPx =
      dto.heightPx ?? starter?.heightPx ?? presetDims?.heightPx ?? fallbackConfig.heightPx;
    const transparentBg =
      dto.transparentBg ?? starter?.transparentBg ?? (kind === "BADGE" ? true : false);

    let elements: DesignOverlayElement[] =
      dto.elements !== undefined
        ? validateDesignElements(dto.elements, organizationId)
        : starter
          ? starter.defaultElements
          : fallbackConfig.elements;

    const { tintMode, accentColorHex } = normalizeTintSettings(
      dto.tintMode ?? "ORG_BRAND",
      dto.accentColorHex,
    );

    const designId = generatePrefixedId("dsn");
    const starterKey: string | null = starter ? starter.key : null;
    let backgroundStorageKey: string | null = null;
    let backgroundContentType: string | null = null;
    let uploadedNewBackgroundKey: string | null = null;

    const maxBgBytes = resolveMaxUploadDesignBytes();
    if (dto.backgroundSvg) {
      const svgBuf = Buffer.from(dto.backgroundSvg, "utf8");
      if (svgBuf.length > maxBgBytes) {
        throw new BadRequestException(`Uploaded SVG exceeds the ${maxBgBytes} byte size limit.`);
      }
      const imported = this.svgTemplateImporter.importSvg(svgBuf);
      if (!dto.preset) {
        preset = "CUSTOM";
      }
      widthPx = dto.widthPx ?? imported.widthPx;
      heightPx = dto.heightPx ?? imported.heightPx;
      if (dto.elements === undefined && imported.extractedElements.length > 0) {
        elements = imported.extractedElements;
      }

      const cleanedBuf = Buffer.from(imported.cleanedSvg, "utf8");
      const shortHash = createHash("sha256").update(cleanedBuf).digest("hex").slice(0, 12);
      const key = `public/designs/${organizationId}/${designId}/bg-${shortHash}.svg`;
      await this.uploadDesignBackground({
        organizationId,
        key,
        body: cleanedBuf,
        contentType: "image/svg+xml",
      });
      backgroundStorageKey = key;
      backgroundContentType = "image/svg+xml";
      uploadedNewBackgroundKey = key;
    } else if (dto.backgroundPngBase64) {
      const cleanBase64 = dto.backgroundPngBase64.replace(/^data:image\/png;base64,/i, "");
      const pngBuf = Buffer.from(cleanBase64, "base64");
      if (pngBuf.length === 0 || pngBuf.length > maxBgBytes) {
        throw new BadRequestException(
          `Uploaded PNG must be non-empty and at most ${maxBgBytes} bytes.`,
        );
      }
      const dims = parsePngDimensions(pngBuf);
      if (!dto.preset) {
        preset = "CUSTOM";
      }
      widthPx = dto.widthPx ?? dims.width;
      heightPx = dto.heightPx ?? dims.height;

      const shortHash = createHash("sha256").update(pngBuf).digest("hex").slice(0, 12);
      const key = `public/designs/${organizationId}/${designId}/bg-${shortHash}.png`;
      await this.uploadDesignBackground({
        organizationId,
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

    let created: DesignTemplateRecord;
    try {
      created = await this.prisma.$transaction(async (tx) => {
        await this.billingService.reserveDesignsQuota(tx, organizationId, 1);
        return this.designRepository.create(
          {
            id: designId,
            organizationId,
            workspaceId,
            name: dto.name.trim(),
            description: dto.description ? dto.description.trim() : null,
            kind: kind as DesignKind,
            preset: preset as DesignPreset,
            widthPx,
            heightPx,
            transparentBg,
            starterKey,
            tintMode,
            accentColorHex,
            backgroundStorageKey,
            backgroundContentType,
            elementsJson: elements as unknown as Prisma.InputJsonValue,
          },
          tx,
        );
      });
    } catch (err) {
      if (uploadedNewBackgroundKey) {
        await this.deleteDesignBackground(organizationId, uploadedNewBackgroundKey);
      }
      throw err;
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.DESIGN_CREATED,
      resourceType: "design",
      resourceId: created.id,
      metadata: {
        kind: created.kind,
        preset: created.preset,
        starterKey: created.starterKey,
      },
    });

    return this.toDto(created);
  }

  async cloneDesign(
    organizationId: string,
    workspaceId: string,
    designId: string,
    dto?: CloneDesignDto,
    actor?: { actorUserId?: string | null },
  ): Promise<DesignTemplateDto> {
    const source = await this.designRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      designId,
    );
    if (!source) {
      throw new NotFoundException("Design not found.");
    }

    const requestedName = dto?.name?.trim();
    const clonedName = requestedName
      ? requestedName.slice(0, 160)
      : `${source.name.slice(0, 153)} (Copy)`;
    const clonedId = generatePrefixedId("dsn");

    const created = await this.prisma.$transaction(async (tx) => {
      await this.billingService.reserveDesignsQuota(tx, organizationId, 1);
      return this.designRepository.create(
        {
          id: clonedId,
          organizationId,
          workspaceId,
          name: clonedName,
          description: source.description,
          kind: source.kind,
          preset: source.preset,
          widthPx: source.widthPx,
          heightPx: source.heightPx,
          transparentBg: source.transparentBg,
          starterKey: source.starterKey,
          tintMode: source.tintMode,
          accentColorHex: source.accentColorHex,
          backgroundStorageKey: source.backgroundStorageKey,
          backgroundContentType: source.backgroundContentType,
          elementsJson: (source.elementsJson ?? []) as unknown as Prisma.InputJsonValue,
        },
        tx,
      );
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      ...(actor?.actorUserId ? { actorType: "USER", actorId: actor.actorUserId } : {}),
      action: AUDIT_ACTIONS.DESIGN_CREATED,
      resourceType: "design",
      resourceId: created.id,
      metadata: {
        kind: created.kind,
        preset: created.preset,
        starterKey: created.starterKey,
        clonedFromId: source.id,
      },
    });

    return this.toDto(created);
  }

  async updateDesign(
    organizationId: string,
    workspaceId: string,
    designId: string,
    dto: UpdateDesignDto,
  ): Promise<DesignTemplateDto> {
    const bgSources = [
      Boolean(dto.starterKey),
      Boolean(dto.backgroundSvg),
      Boolean(dto.backgroundPngBase64),
      Boolean(dto.backgroundStorageKey),
    ].filter(Boolean).length;
    if (bgSources > 1) {
      throw new BadRequestException(
        "Provide at most one of starterKey, backgroundSvg, backgroundPngBase64, or backgroundStorageKey.",
      );
    }

    const existing = await this.designRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      designId,
    );
    if (!existing) {
      throw new NotFoundException("Design not found.");
    }

    let preset = (dto.preset ?? existing.preset) as DesignPresetValue;
    let widthPx = dto.widthPx ?? existing.widthPx;
    let heightPx = dto.heightPx ?? existing.heightPx;
    let transparentBg = dto.transparentBg ?? existing.transparentBg;
    let starterKey = existing.starterKey;
    let backgroundStorageKey = existing.backgroundStorageKey;
    let backgroundContentType = existing.backgroundContentType;
    let elements =
      dto.elements !== undefined
        ? validateDesignElements(dto.elements, organizationId)
        : ((existing.elementsJson as unknown as DesignOverlayElement[]) ?? []);

    const nextTintMode: DesignTintModeValue =
      dto.tintMode ?? (existing.tintMode as DesignTintModeValue);
    const nextAccentColorInput =
      dto.accentColorHex !== undefined ? dto.accentColorHex : existing.accentColorHex;
    const { tintMode, accentColorHex } = normalizeTintSettings(nextTintMode, nextAccentColorInput);

    let uploadedNewBackgroundKey: string | null = null;
    const previousBackgroundKey = existing.backgroundStorageKey;
    const maxBgBytes = resolveMaxUploadDesignBytes();

    if (dto.starterKey === null) {
      starterKey = null;
    }

    if (dto.starterKey !== undefined && dto.starterKey !== null) {
      const starter = this.starterAssetService.getStarterDefinition(dto.starterKey);
      if (!starter) {
        throw new BadRequestException(`Unknown starterKey "${dto.starterKey}".`);
      }
      if (starter.kind !== existing.kind) {
        throw new BadRequestException(
          `Starter "${starter.key}" has kind "${starter.kind}" and cannot be applied to a "${existing.kind}" design.`,
        );
      }
      starterKey = starter.key;
      backgroundStorageKey = null;
      backgroundContentType = null;
      if (dto.preset === undefined) preset = starter.preset;
      if (dto.widthPx === undefined) widthPx = starter.widthPx;
      if (dto.heightPx === undefined) heightPx = starter.heightPx;
      if (dto.transparentBg === undefined) transparentBg = starter.transparentBg;
    } else if (dto.backgroundSvg) {
      const svgBuf = Buffer.from(dto.backgroundSvg, "utf8");
      if (svgBuf.length > maxBgBytes) {
        throw new BadRequestException(`Uploaded SVG exceeds the ${maxBgBytes} byte size limit.`);
      }
      const imported = this.svgTemplateImporter.importSvg(svgBuf);
      if (dto.preset === undefined) preset = "CUSTOM";
      widthPx = dto.widthPx ?? imported.widthPx;
      heightPx = dto.heightPx ?? imported.heightPx;
      if (dto.elements === undefined && imported.extractedElements.length > 0) {
        elements = imported.extractedElements;
      }
      const cleanedBuf = Buffer.from(imported.cleanedSvg, "utf8");
      const shortHash = createHash("sha256").update(cleanedBuf).digest("hex").slice(0, 12);
      const key = `public/designs/${organizationId}/${designId}/bg-${shortHash}.svg`;
      await this.uploadDesignBackground({
        organizationId,
        key,
        body: cleanedBuf,
        contentType: "image/svg+xml",
      });
      starterKey = null;
      backgroundStorageKey = key;
      backgroundContentType = "image/svg+xml";
      uploadedNewBackgroundKey = key;
    } else if (dto.backgroundPngBase64) {
      const cleanBase64 = dto.backgroundPngBase64.replace(/^data:image\/png;base64,/i, "");
      const pngBuf = Buffer.from(cleanBase64, "base64");
      if (pngBuf.length === 0 || pngBuf.length > maxBgBytes) {
        throw new BadRequestException(
          `Uploaded PNG must be non-empty and at most ${maxBgBytes} bytes.`,
        );
      }
      const dims = parsePngDimensions(pngBuf);
      if (dto.preset === undefined) preset = "CUSTOM";
      widthPx = dto.widthPx ?? dims.width;
      heightPx = dto.heightPx ?? dims.height;

      const shortHash = createHash("sha256").update(pngBuf).digest("hex").slice(0, 12);
      const key = `public/designs/${organizationId}/${designId}/bg-${shortHash}.png`;
      await this.uploadDesignBackground({
        organizationId,
        key,
        body: pngBuf,
        contentType: "image/png",
      });
      starterKey = null;
      backgroundStorageKey = key;
      backgroundContentType = "image/png";
      uploadedNewBackgroundKey = key;
    } else if (dto.backgroundStorageKey === null) {
      backgroundStorageKey = null;
      backgroundContentType = null;
    } else if (dto.backgroundStorageKey !== undefined) {
      const resolvedBg = await this.resolveOrgBackgroundStorageKey(
        organizationId,
        dto.backgroundStorageKey,
      );
      starterKey = null;
      backgroundStorageKey = resolvedBg.key;
      backgroundContentType = resolvedBg.contentType;
    }

    let updated: DesignTemplateRecord;
    try {
      updated = await this.designRepository.update(existing.id, {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description === null ? null : dto.description.trim() }
          : {}),
        preset: preset as DesignPreset,
        widthPx,
        heightPx,
        transparentBg,
        starterKey,
        tintMode,
        accentColorHex,
        backgroundStorageKey,
        backgroundContentType,
        elementsJson: elements as unknown as Prisma.InputJsonValue,
      });
    } catch (err) {
      if (uploadedNewBackgroundKey && uploadedNewBackgroundKey !== previousBackgroundKey) {
        await this.deleteDesignBackground(organizationId, uploadedNewBackgroundKey);
      }
      throw err;
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.DESIGN_UPDATED,
      resourceType: "design",
      resourceId: updated.id,
      metadata: {
        kind: updated.kind,
        preset: updated.preset,
        starterKey: updated.starterKey,
      },
    });

    return this.toDto(updated);
  }

  async deleteDesign(
    organizationId: string,
    workspaceId: string,
    designId: string,
  ): Promise<{ deleted: true }> {
    await this.prisma.$transaction(async (tx) => {
      const existing = await this.designRepository.findActiveByIdInWorkspace(
        organizationId,
        workspaceId,
        designId,
        tx,
      );
      if (!existing) {
        throw new NotFoundException("Design not found.");
      }

      await this.designRepository.softDelete(existing.id, new Date(), tx);
      await this.billingService.releaseDesignsQuota(tx, organizationId, 1);
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.DESIGN_DELETED,
      resourceType: "design",
      resourceId: designId,
      metadata: {},
    });

    return { deleted: true };
  }

  async previewDesign(
    organizationId: string,
    workspaceId: string,
    designId: string,
    dto: PreviewDesignDto,
  ): Promise<{
    json: DesignPreviewResponseDto;
    rawBuffer: Buffer;
    contentType: string;
    warnings: RenderWarningDto[];
  }> {
    const [org, design] = await Promise.all([
      this.organizationRepository.findPortalProfileById(organizationId),
      this.designRepository.findActiveByIdInWorkspace(organizationId, workspaceId, designId),
    ]);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }
    if (!design) {
      throw new NotFoundException("Design not found.");
    }

    const format = dto.format ?? "png";
    if (format === "pdf" && design.kind === "BADGE") {
      throw new BadRequestException("PDF preview is not supported for BADGE designs.");
    }

    // F041 §4.2: Merge validated in-memory draft without mutating the persisted DesignTemplate row
    let effectiveDesign: DesignTemplateRecord = design;
    if (dto.draft) {
      const draft = dto.draft;
      const effectiveElements =
        draft.elements !== undefined
          ? validateDesignElements(draft.elements, organizationId)
          : (design.elementsJson as unknown as DesignOverlayElement[]);

      let effectiveStarterKey: string | null = design.starterKey;
      let effectiveBackgroundStorageKey: string | null = design.backgroundStorageKey;
      let effectiveBackgroundContentType: string | null = design.backgroundContentType;

      if (draft.starterKey !== undefined) {
        if (draft.starterKey === null) {
          effectiveStarterKey = null;
        } else {
          const validStarterKey = this.starterAssetService.assertValidStarterKey(draft.starterKey);
          const starterDef = this.starterAssetService.getStarterDefinition(validStarterKey);
          if (!starterDef || starterDef.kind !== design.kind) {
            throw new BadRequestException(
              `Starter "${validStarterKey}" is not valid for a ${design.kind} design.`,
            );
          }
          effectiveStarterKey = validStarterKey;
          if (validStarterKey !== design.starterKey) {
            effectiveBackgroundStorageKey = null;
            effectiveBackgroundContentType = null;
          }
        }
      }

      const requestedTintMode = (draft.tintMode ?? design.tintMode) as DesignTintModeValue;
      const requestedAccentHex =
        draft.accentColorHex !== undefined ? draft.accentColorHex : design.accentColorHex;
      const normalizedTint = normalizeTintSettings(requestedTintMode, requestedAccentHex);

      effectiveDesign = {
        ...design,
        name: draft.name !== undefined ? draft.name.trim() || design.name : design.name,
        widthPx: draft.widthPx ?? design.widthPx,
        heightPx: draft.heightPx ?? design.heightPx,
        transparentBg: draft.transparentBg ?? design.transparentBg,
        starterKey: effectiveStarterKey,
        tintMode: normalizedTint.tintMode,
        accentColorHex: normalizedTint.accentColorHex,
        backgroundStorageKey: effectiveBackgroundStorageKey,
        backgroundContentType: effectiveBackgroundContentType,
        elementsJson: effectiveElements as unknown as Prisma.JsonValue,
      };
    }

    const sample = dto.sampleData ?? {};
    const recipientName =
      typeof sample.recipientName === "string" && sample.recipientName.trim().length > 0
        ? sample.recipientName.trim()
        : "Ada Lovelace";
    const achievementName =
      typeof sample.achievementName === "string" && sample.achievementName.trim().length > 0
        ? sample.achievementName.trim()
        : effectiveDesign.name;
    const achievementDescription =
      typeof sample.achievementDescription === "string" &&
      sample.achievementDescription.trim().length > 0
        ? sample.achievementDescription.trim()
        : (effectiveDesign.description ?? "Demonstrated mastery of all curriculum requirements.");
    const issuerName =
      typeof sample.issuerName === "string" && sample.issuerName.trim().length > 0
        ? sample.issuerName.trim()
        : org.name;
    const now = new Date();
    const defaultExpiresAt = new Date(now.getTime() + 730 * 86_400_000);
    const parseOptionalSampleDate = (raw: unknown, field: string, fallback: Date): Date => {
      if (raw === undefined || raw === null) {
        return fallback;
      }
      if (typeof raw !== "string") {
        throw new BadRequestException(`sampleData.${field} must be a valid ISO date string.`);
      }
      const trimmed = raw.trim();
      if (trimmed.length === 0) {
        return fallback;
      }
      const ymdMatch = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(trimmed);
      const parsed = new Date(
        ymdMatch && trimmed.length === 10 ? `${trimmed}T00:00:00.000Z` : trimmed,
      );
      if (Number.isNaN(parsed.getTime())) {
        throw new BadRequestException(`sampleData.${field} "${trimmed}" is not a valid date.`);
      }
      if (ymdMatch) {
        const y = Number(ymdMatch[1]);
        const m = Number(ymdMatch[2]);
        const d = Number(ymdMatch[3]);
        const cal = new Date(Date.UTC(y, m - 1, d));
        if (cal.getUTCFullYear() !== y || cal.getUTCMonth() + 1 !== m || cal.getUTCDate() !== d) {
          throw new BadRequestException(
            `sampleData.${field} "${trimmed}" is not a valid calendar date.`,
          );
        }
      }
      return parsed;
    };

    const sampleIssuedAt = parseOptionalSampleDate(sample.issuedAt, "issuedAt", now);
    const sampleValidFrom = parseOptionalSampleDate(sample.validFrom, "validFrom", sampleIssuedAt);
    const sampleExpiresAt = parseOptionalSampleDate(
      sample.expiresAt,
      "expiresAt",
      defaultExpiresAt,
    );
    const samplePublicCode =
      typeof sample.publicCode === "string" && sample.publicCode.trim().length > 0
        ? sample.publicCode.trim()
        : "CRED2027PREVIEW";

    const preview = await this.renderService.renderPreview({
      organizationId,
      design: toRenderDesignConfig(effectiveDesign),
      orgBranding: {
        brandPrimaryColor: org.brandPrimaryColor,
        logoStorageKey: org.logoStorageKey,
        logoUrl: org.logoUrl,
      },
      data: {
        credentialId: "preview-credential-id",
        publicCode: samplePublicCode,
        recipientName,
        achievementName,
        achievementDescription,
        issuerName,
        issuedAt: sampleIssuedAt,
        validFrom: sampleValidFrom,
        expiresAt: sampleExpiresAt,
        verificationUrl: `${this.didService.getConfiguredBaseOrigin()}/verify`,
        customFields:
          typeof sample.customFields === "object" && sample.customFields !== null
            ? (sample.customFields as Record<string, string | number | boolean>)
            : null,
      },
      format,
      maxWidthPx: effectiveDesign.kind === "BADGE" ? Math.min(effectiveDesign.widthPx, 512) : 1024,
      isTest: dto.isTest === true,
    });

    const dataUrlOrSvg = format === "svg" ? preview.rawBuffer.toString("utf8") : preview.dataUrl;

    return {
      json: {
        contentType: preview.contentType,
        dataUrlOrSvg,
        warnings: preview.warnings,
      },
      rawBuffer: preview.rawBuffer,
      contentType: format === "svg" ? "image/svg+xml; charset=utf-8" : preview.contentType,
      warnings: preview.warnings,
    };
  }

  /**
   * Uploads a validated overlay image or signature asset under `public/designs/{orgId}/assets/{uuid}.{ext}`
   * while atomically enforcing organization storage quotas (F041 §4.2).
   */
  async uploadDesignAsset(
    organizationId: string,
    dto: UploadDesignAssetDto,
  ): Promise<UploadDesignAssetResponseDto> {
    const rawBase64 = dto.dataBase64.replace(/^data:[^;]+;base64,/i, "").trim();
    const buf = Buffer.from(rawBase64, "base64");
    if (buf.length === 0) {
      throw new BadRequestException("Asset payload is empty or invalid base64.");
    }
    if (buf.length > MAX_OVERLAY_ASSET_BYTES) {
      throw new BadRequestException(
        `Overlay asset exceeds maximum size of ${MAX_OVERLAY_ASSET_BYTES / (1024 * 1024)} MiB.`,
      );
    }

    let ext: "png" | "jpg" | "webp" | "svg";
    if (dto.mimeType === "image/png") {
      if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_MAGIC)) {
        throw new BadRequestException("Invalid PNG asset: file header magic mismatch.");
      }
      ext = "png";
    } else if (dto.mimeType === "image/jpeg") {
      if (buf.length < 3 || !buf.subarray(0, 3).equals(JPEG_MAGIC)) {
        throw new BadRequestException("Invalid JPEG asset: file header magic mismatch.");
      }
      ext = "jpg";
    } else if (dto.mimeType === "image/webp") {
      if (
        buf.length < 12 ||
        !buf.subarray(0, 4).equals(RIFF_MAGIC) ||
        !buf.subarray(8, 12).equals(WEBP_MAGIC)
      ) {
        throw new BadRequestException("Invalid WebP asset: file header magic mismatch.");
      }
      ext = "webp";
    } else if (dto.mimeType === "image/svg+xml") {
      assertSafeSvgPayload(dto.fileName || "design-overlay.svg", "image/svg+xml", buf, {
        blockExternalUris: true,
      });
      ext = "svg";
    } else {
      throw new BadRequestException("Unsupported overlay asset mimeType.");
    }

    const fileName = `${randomUUID()}.${ext}`;
    const storageKey = `public/designs/${organizationId}/assets/${fileName}`;

    await this.uploadDesignBackground({
      organizationId,
      key: storageKey,
      body: buf,
      contentType: dto.mimeType,
    });

    return {
      storageKey,
      contentType: dto.mimeType,
      sizeBytes: buf.length,
      url: `/api/public/designs/assets/${encodeURIComponent(organizationId)}/${encodeURIComponent(fileName)}`,
    };
  }

  /**
   * Serves a tenant-scoped public design overlay asset via StorageService (F041 §4.2).
   */
  async getPublicDesignAsset(
    organizationId: string,
    fileName: string,
  ): Promise<{ body: Buffer; contentType: string }> {
    const trimmedName = fileName.trim();
    if (!DESIGN_ASSET_FILENAME_REGEX.test(trimmedName)) {
      throw new NotFoundException("Design asset not found.");
    }

    const org = await this.organizationRepository.findPortalProfileById(organizationId);
    if (!org) {
      throw new NotFoundException("Design asset not found.");
    }
    if (org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    const key = `public/designs/${organizationId}/assets/${trimmedName}`;
    try {
      const obj = await this.storageService.get(key);
      const lower = trimmedName.toLowerCase();
      const contentType = lower.endsWith(".svg")
        ? "image/svg+xml; charset=utf-8"
        : lower.endsWith(".png")
          ? "image/png"
          : lower.endsWith(".webp")
            ? "image/webp"
            : "image/jpeg";
      return { body: obj.body, contentType };
    } catch {
      throw new NotFoundException("Design asset not found.");
    }
  }

  /**
   * Public emblem renderer for GET /api/public/designs/:id/emblem.png (F030 §4.4).
   * Only serves BADGE designs that match custom-domain org AND are referenced by at least
   * one active issued credential or active achievement (prevents private design enumeration).
   */
  async getPublicBadgeEmblemPng(
    designId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<{ body: Buffer; contentType: string }> {
    const design = await this.designRepository.findPublicById(designId);
    if (!design || design.kind !== "BADGE") {
      throw new NotFoundException("Badge design emblem not found.");
    }
    if (verifiedCustomOrgId && design.organizationId !== verifiedCustomOrgId) {
      throw new NotFoundException("Badge design emblem not found.");
    }

    const [usedByCredential, usedByAchievement] = await Promise.all([
      this.issuedCredentialRepository
        ? this.issuedCredentialRepository.hasAnyActiveForBadgeDesign(design.id)
        : Promise.resolve(false),
      this.achievementRepository
        ? this.achievementRepository.hasAnyActiveForBadgeDesign(design.id)
        : Promise.resolve(false),
    ]);

    if (!usedByCredential && !usedByAchievement) {
      throw new NotFoundException("Badge design emblem not found.");
    }

    const org = await this.organizationRepository.findPortalProfileById(design.organizationId);
    if (!org) {
      throw new NotFoundException("Badge design emblem not found.");
    }
    if (org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    const pngBuf = await this.renderService.renderStaticBadgeEmblemPng({
      organizationId: design.organizationId,
      design: toRenderDesignConfig(design),
      orgBranding: {
        brandPrimaryColor: org.brandPrimaryColor,
        logoStorageKey: org.logoStorageKey,
        logoUrl: org.logoUrl,
      },
      achievementName: design.name,
      issuerName: org.name,
      targetWidthPx: 512,
    });

    return {
      body: pngBuf,
      contentType: "image/png",
    };
  }
}
