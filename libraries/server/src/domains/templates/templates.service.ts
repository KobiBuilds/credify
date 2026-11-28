import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable, NotFoundException } from "@nestjs/common";
import type {
  CredentialTemplateDto,
  RenderWarningDto,
  TemplateFormatValue,
  TemplateOverlayElement,
  TemplatePreviewResponseDto,
} from "@credify/helpers";
import type { Prisma, TemplateFormat } from "../../database/generated/prisma/client.js";
import { PrismaService } from "../../database/prisma.service.js";
import {
  CredentialTemplateRepository,
  type CredentialTemplateRecord,
} from "../../database/repositories/credential-template.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type { CreateTemplateDto } from "../../dtos/templates/create-template.dto.js";
import type { PreviewTemplateDto } from "../../dtos/templates/preview-template.dto.js";
import type { UpdateTemplateDto } from "../../dtos/templates/update-template.dto.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { BillingService } from "../billing/billing.service.js";
import { DidService } from "../keys/did.service.js";
import {
  CredentialRenderService,
  buildDefaultTemplateConfig,
} from "../../rendering/credential-render.service.js";
import { SvgTemplateImporter } from "../../rendering/svg-template-importer.js";

const MAX_BACKGROUND_BYTES = 5 * 1024 * 1024; // 5 MB
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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

function validateElements(elements: unknown): TemplateOverlayElement[] {
  if (!Array.isArray(elements)) {
    throw new BadRequestException("elements must be an array.");
  }
  if (elements.length > 50) {
    throw new BadRequestException("A template cannot contain more than 50 overlay elements.");
  }
  return elements as TemplateOverlayElement[];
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
  ) {}

  async toDto(row: CredentialTemplateRecord): Promise<CredentialTemplateDto> {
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
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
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

  async createTemplate(
    organizationId: string,
    workspaceId: string,
    dto: CreateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    if (dto.backgroundSvg && dto.backgroundPngBase64) {
      throw new BadRequestException(
        "Provide either backgroundSvg or backgroundPngBase64, not both.",
      );
    }

    const templateId = randomUUID();
    let format: TemplateFormatValue = dto.format ?? "CERTIFICATE_A4_LANDSCAPE";
    const preset = buildDefaultTemplateConfig(format);

    let widthPx = dto.widthPx ?? preset.widthPx;
    let heightPx = dto.heightPx ?? preset.heightPx;
    let elements: TemplateOverlayElement[] = dto.elements
      ? validateElements(dto.elements)
      : preset.elements;
    let backgroundStorageKey: string | null = null;
    let backgroundContentType: string | null = null;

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
    }

    const created = await this.prisma.$transaction(async (tx) => {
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
        },
        tx,
      );
    });

    return this.toDto(created);
  }

  async updateTemplate(
    organizationId: string,
    workspaceId: string,
    templateId: string,
    dto: UpdateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    if (dto.backgroundSvg && dto.backgroundPngBase64) {
      throw new BadRequestException(
        "Provide either backgroundSvg or backgroundPngBase64, not both.",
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
        ? validateElements(dto.elements)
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
