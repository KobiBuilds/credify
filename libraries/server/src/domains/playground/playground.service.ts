import { Injectable, Optional, ServiceUnavailableException } from "@nestjs/common";
import { trimTrailingSlashes, type PublicPlaygroundStarterItemDto } from "@credify/helpers";
import type { PlaygroundPreviewDto } from "../../dtos/playground/playground-preview.dto.js";
import {
  CredentialRenderService,
  type RenderDesignConfig,
} from "../../rendering/credential-render.service.js";
import { StarterAssetService } from "../../rendering/starter-asset.service.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { SafetyLimitExceededException } from "../billing/safety-limit-exceeded.exception.js";

export const MAX_CONCURRENT_PLAYGROUND_RENDERS = 3;
export const DEFAULT_PLAYGROUND_GLOBAL_RENDERS_PER_MIN = 60;
export const PLAYGROUND_PREVIEW_MAX_WIDTH_PX = 800;
export const PLAYGROUND_WATERMARK_TEXT = "SAMPLE PREVIEW";

function resolvePositiveEnvInt(name: string, fallback: number, maxCap: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return fallback;
  return Math.min(maxCap, parsed);
}

@Injectable()
export class PlaygroundService {
  private activeRenders = 0;

  constructor(
    private readonly starterAssetService: StarterAssetService,
    private readonly credentialRenderService: CredentialRenderService,
    @Optional() private readonly rateLimiterService?: RateLimiterService,
  ) {}

  listStarters(): PublicPlaygroundStarterItemDto[] {
    return this.starterAssetService.listCatalog().map((item) => ({
      ...item,
      thumbnailUrl: `/api/public/playground/starters/${encodeURIComponent(item.key)}/thumbnail`,
    }));
  }

  getStarterThumbnail(key: string): Buffer {
    const validKey = this.starterAssetService.assertValidStarterKey(key);
    return this.starterAssetService.getStarterThumbnailPngBuffer(validKey);
  }

  async getStarterThumbnailAsset(
    key: string,
    preferWebp = false,
  ): Promise<{ body: Buffer; contentType: string; etag?: string }> {
    const validKey = this.starterAssetService.assertValidStarterKey(key);
    if (typeof this.starterAssetService.getStarterPreviewAsset === "function") {
      return this.starterAssetService.getStarterPreviewAsset(validKey, {
        thumb: true,
        preferWebp,
        usePlaygroundCache: true,
      });
    }
    return {
      body: this.starterAssetService.getStarterThumbnailPngBuffer(validKey),
      contentType: "image/png",
    };
  }

  getActiveRenderCount(): number {
    return this.activeRenders;
  }

  async renderPreviewPng(dto: PlaygroundPreviewDto): Promise<Buffer> {
    const maxConcurrent = resolvePositiveEnvInt(
      "TRY_PLAYGROUND_MAX_CONCURRENT",
      MAX_CONCURRENT_PLAYGROUND_RENDERS,
      32,
    );
    if (this.activeRenders >= maxConcurrent) {
      throw new ServiceUnavailableException({
        code: "PLAYGROUND_BUSY",
        retryAfterSeconds: 5,
        message: "Playground preview renderer is momentarily at capacity. Please retry shortly.",
      });
    }

    if (this.rateLimiterService) {
      const globalCap = resolvePositiveEnvInt(
        "TRY_PLAYGROUND_GLOBAL_RENDERS_PER_MIN",
        DEFAULT_PLAYGROUND_GLOBAL_RENDERS_PER_MIN,
        10_000,
      );
      const rate = await this.rateLimiterService.consume(
        "playground:preview:global",
        globalCap,
        60,
      );
      if (!rate.allowed) {
        throw new SafetyLimitExceededException({
          code: "PLAYGROUND_GLOBAL_RATE_LIMIT",
          metric: "playgroundGlobalRendersPerMin",
          currentUsage: rate.currentCount ?? globalCap,
          effectiveLimit: globalCap,
          retryAfterSeconds: rate.retryAfterSeconds,
          resetAtUnix: rate.resetAtUnix,
          message: "Playground preview is experiencing high demand. Please retry shortly.",
        });
      }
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
          publicCode: "SAMPLE2027",
          issuerName: dto.issuerName.trim(),
          achievementName: dto.achievementName.trim(),
          achievementDescription: (dto.achievementDescription ?? "").trim(),
          recipientName: dto.recipientName.trim(),
          issuedAt: new Date("2027-01-01T00:00:00.000Z"),
          validFrom: new Date("2027-01-01T00:00:00.000Z"),
          expiresAt: new Date("2029-01-01T00:00:00.000Z"),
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
