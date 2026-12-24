import { Injectable, ServiceUnavailableException } from "@nestjs/common";
import { trimTrailingSlashes, type PublicPlaygroundStarterItemDto } from "@credify/helpers";
import type { PlaygroundPreviewDto } from "../../dtos/playground/playground-preview.dto.js";
import {
  CredentialRenderService,
  type RenderDesignConfig,
} from "../../rendering/credential-render.service.js";
import { StarterAssetService } from "../../rendering/starter-asset.service.js";

export const MAX_CONCURRENT_PLAYGROUND_RENDERS = 3;
export const PLAYGROUND_PREVIEW_MAX_WIDTH_PX = 800;
export const PLAYGROUND_WATERMARK_TEXT = "SAMPLE PREVIEW";

@Injectable()
export class PlaygroundService {
  private activeRenders = 0;

  constructor(
    private readonly starterAssetService: StarterAssetService,
    private readonly credentialRenderService: CredentialRenderService,
  ) {}

  listStarters(): PublicPlaygroundStarterItemDto[] {
    return this.starterAssetService.listCatalog().map((item) => ({
      ...item,
      thumbnailUrl: `/api/public/playground/starters/${encodeURIComponent(item.key)}/thumbnail`,
    }));
  }

  getStarterThumbnail(key: string): Buffer {
    const validKey = this.starterAssetService.assertValidStarterKey(key);
    return this.starterAssetService.loadRawStarterPng(validKey);
  }

  getActiveRenderCount(): number {
    return this.activeRenders;
  }

  async renderPreviewPng(dto: PlaygroundPreviewDto): Promise<Buffer> {
    if (this.activeRenders >= MAX_CONCURRENT_PLAYGROUND_RENDERS) {
      throw new ServiceUnavailableException({
        code: "PLAYGROUND_BUSY",
        message: "Playground preview renderer is momentarily at capacity. Please retry shortly.",
      });
    }

    const validKey = this.starterAssetService.assertValidStarterKey(dto.starterKey);
    const starter = this.starterAssetService.getStarterDefinition(validKey);
    if (!starter) {
      throw new ServiceUnavailableException({
        code: "STARTER_UNAVAILABLE",
        message: "Starter definition unavailable.",
      });
    }

    this.activeRenders += 1;
    try {
      const normalizedAccent = dto.accentColorHex?.trim() || null;
      const design: RenderDesignConfig = {
        kind: starter.kind,
        preset: starter.preset,
        widthPx: starter.widthPx,
        heightPx: starter.heightPx,
        transparentBg: starter.transparentBg,
        starterKey: starter.key,
        tintMode: normalizedAccent ? "CUSTOM" : "ORIGINAL",
        accentColorHex: normalizedAccent,
        elements: starter.defaultElements,
      };

      const frontendBase = trimTrailingSlashes(
        process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000",
      );

      const rendered = await this.credentialRenderService.renderPreview({
        design,
        data: {
          credentialId: "crd_sample_preview",
          issuerName: dto.issuerName.trim(),
          achievementName: dto.achievementName.trim(),
          achievementDescription: (dto.achievementDescription ?? "").trim(),
          recipientName: dto.recipientName.trim(),
          issuedAt: new Date("2027-01-01T00:00:00.000Z"),
          verificationUrl: `${frontendBase}/try`,
        },
        format: "png",
        maxWidthPx: PLAYGROUND_PREVIEW_MAX_WIDTH_PX,
        isTest: false,
        watermarkText: PLAYGROUND_WATERMARK_TEXT,
        usePlaygroundCache: true,
      });

      return rendered.rawBuffer;
    } finally {
      this.activeRenders = Math.max(0, this.activeRenders - 1);
    }
  }
}
