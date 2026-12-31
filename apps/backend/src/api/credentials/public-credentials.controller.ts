import {
  Controller,
  Get,
  Headers,
  Logger,
  NotAcceptableException,
  Param,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import {
  AnalyticsService,
  CredentialArtifactService,
  CredentialsService,
  PublicPortalService,
} from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { matchesIfNoneMatch } from "../../common/utils/http-cache.util.js";

const SUPPORTED_DATA_INTEGRITY_MEDIA_TYPES = [
  "application/vc+ld+json",
  "application/ld+json",
  "application/json",
] as const;

function negotiatePublicCredentialAccept(
  rawAccept: string | undefined,
  proofFormat: string,
): string | null {
  const preferred: readonly string[] =
    proofFormat === "DATA_INTEGRITY"
      ? SUPPORTED_DATA_INTEGRITY_MEDIA_TYPES
      : ["application/vc+ld+json", "application/ld+json", "application/json"];

  if (!rawAccept || rawAccept.trim().length === 0) {
    return preferred[0] ?? "application/vc+ld+json";
  }

  const ranges = rawAccept
    .split(",")
    .map((part) => {
      const [rawType, ...params] = part.trim().split(";");
      const mediaType = (rawType ?? "").trim().toLowerCase();
      let q = 1;
      for (const param of params) {
        const [k, v] = param.split("=").map((s) => s.trim().toLowerCase());
        if (k === "q" && v !== undefined) {
          const parsed = Number.parseFloat(v);
          if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
            q = parsed;
          } else {
            q = 0;
          }
        }
      }
      return { mediaType, q };
    })
    .filter((entry) => entry.mediaType.length > 0);

  if (ranges.length === 0) {
    return preferred[0] ?? "application/vc+ld+json";
  }

  let bestType: string | null = null;
  let bestQ = 0;
  let bestSpecificity = -1;

  for (const candidate of preferred) {
    const [candMain] = candidate.split("/");
    let matchedQ = -1;
    let matchedSpec = -1;
    for (const range of ranges) {
      let spec = -1;
      if (range.mediaType === candidate) {
        spec = 2;
      } else if (range.mediaType === `${candMain}/*`) {
        spec = 1;
      } else if (range.mediaType === "*/*") {
        spec = 0;
      }
      if (spec > matchedSpec || (spec === matchedSpec && spec >= 0 && range.q > matchedQ)) {
        matchedSpec = spec;
        matchedQ = range.q;
      }
    }
    if (matchedQ > 0) {
      if (matchedQ > bestQ || (matchedQ === bestQ && matchedSpec > bestSpecificity)) {
        bestQ = matchedQ;
        bestSpecificity = matchedSpec;
        bestType = candidate;
      }
    }
  }

  return bestType;
}

@Controller("public/credentials")
export class PublicCredentialsController {
  private readonly logger = new Logger(PublicCredentialsController.name);

  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly credentialArtifactService: CredentialArtifactService,
    private readonly publicPortalService: PublicPortalService,
    private readonly analyticsService: AnalyticsService,
  ) {}

  @Get(":id/preview")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "portal:preview", limit: 120, windowSeconds: 60 })
  async getPublicPreview(
    @Param("id") id: string,
    @Query("artifact") artifact: string | undefined,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Headers("accept") accept: string | undefined,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host").vary("Accept");
    res.setHeader("Cache-Control", "private, no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const preferWebp = typeof accept === "string" && accept.toLowerCase().includes("image/webp");
    const preview = await this.credentialArtifactService.loadPublicPreviewArtifact(
      id,
      artifact,
      effectiveHost,
      { preferWebp },
    );

    if (preview.visibility !== "PUBLIC" || !preview.searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    if (preview.visibility === "PUBLIC") {
      res.setHeader("Cache-Control", "public, max-age=300");
    }

    res
      .setHeader("Content-Disposition", "inline")
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin");

    if (preview.etag) {
      res.setHeader("ETag", preview.etag);
      if (matchesIfNoneMatch(ifNoneMatch, preview.etag)) {
        res.status(304).end();
        return;
      }
    }

    res.status(200).setHeader("Content-Type", preview.contentType).send(preview.body);
  }

  @Get(":id/og-image")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "portal:og-image", limit: 120, windowSeconds: 60 })
  async getPublicOgImage(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "private, no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const artifact = await this.credentialArtifactService.loadPublicOgImageArtifact(
      id,
      effectiveHost,
    );

    if (artifact.visibility !== "PUBLIC" || !artifact.searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    if (artifact.visibility === "PUBLIC") {
      res.setHeader("Cache-Control", "public, max-age=300");
    }

    res
      .status(200)
      .setHeader("Content-Type", artifact.contentType)
      .setHeader("Content-Disposition", "inline")
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .send(artifact.body);
  }

  @Get(":id/download")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "portal:download", limit: 120, windowSeconds: 60 })
  async downloadPublicCredential(
    @Param("id") id: string,
    @Query("artifact") artifactParam: string | undefined,
    @Query("format") format: string | undefined,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "private, no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const artifact = await this.credentialArtifactService.loadPublicDownloadArtifact(
      id,
      { artifact: artifactParam, format },
      effectiveHost,
    );

    if (artifact.visibility !== "PUBLIC" || !artifact.searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }

    try {
      await this.analyticsService.recordDownload(artifact.credentialId, artifact.format);
    } catch (err) {
      this.logger.warn(
        `Failed to record download analytics for credential ${artifact.credentialId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }

    res
      .status(200)
      .setHeader("Content-Type", artifact.contentType)
      .setHeader("Content-Disposition", `attachment; filename="${artifact.fileName}"`)
      .setHeader("X-Content-Type-Options", "nosniff")
      .setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      )
      .send(artifact.body);
  }

  @Get(":id/achievement")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:credential-achievement", limit: 180, windowSeconds: 60 })
  async getPublicCredentialAchievement(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    res.setHeader("Cache-Control", "private, no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const hostContext = await this.publicPortalService.resolveHostContext(effectiveHost);
    const verifiedCustomOrgId = hostContext.isCustomDomain
      ? (hostContext.issuer?.id ?? "__custom_domain_mismatch__")
      : null;
    const verifiedCustomWorkspaceId = hostContext.isCustomDomain
      ? (hostContext.workspaceId ?? null)
      : null;

    const { achievement, visibility, organizationId, workspaceId, achievementId } =
      await this.credentialsService.getPublicCredentialAchievementWithPolicy(
        id,
        verifiedCustomOrgId,
        verifiedCustomWorkspaceId,
      );

    const searchEngineIndexing =
      await this.publicPortalService.resolveCredentialSearchEngineIndexing({
        organizationId,
        workspaceId,
        achievementId,
        visibility,
      });

    if (visibility !== "PUBLIC" || !searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }
    if (visibility === "PUBLIC") {
      res.setHeader("Cache-Control", "public, max-age=300");
    }

    res
      .status(200)
      .setHeader("Content-Type", "application/ld+json; charset=utf-8")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(JSON.stringify(achievement));
  }

  @Get(":id")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:credential-json", limit: 180, windowSeconds: 60 })
  async getPublicCredential(
    @Param("id") id: string,
    @Headers("accept") accept: string | undefined,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Query("format") format: string | undefined,
    @Query("download") download: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    res.vary("Host").vary("X-Credify-Portal-Host").vary("Accept");
    res.setHeader("Cache-Control", "private, no-store");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const hostContext = await this.publicPortalService.resolveHostContext(effectiveHost);
    const verifiedCustomOrgId = hostContext.isCustomDomain
      ? (hostContext.issuer?.id ?? "__custom_domain_mismatch__")
      : null;
    const verifiedCustomWorkspaceId = hostContext.isCustomDomain
      ? (hostContext.workspaceId ?? null)
      : null;

    const credential = await this.credentialsService.getPublicCredential(
      id,
      hostContext.isCustomDomain ? hostContext.hostname : null,
      verifiedCustomOrgId,
      verifiedCustomWorkspaceId,
    );

    const visibility = credential.visibility ?? "PUBLIC";
    const searchEngineIndexing =
      await this.publicPortalService.resolveCredentialSearchEngineIndexing({
        organizationId: credential.organizationId,
        workspaceId: credential.workspaceId,
        achievementId: credential.achievementId ?? null,
        visibility,
      });

    if (visibility !== "PUBLIC" || !searchEngineIndexing) {
      res.setHeader("X-Robots-Tag", "noindex, nofollow");
    }

    const normalizedFormat = format?.trim().toLowerCase();
    const wantsEnvelope = normalizedFormat === "envelope";
    const wantsDownload = download === "1" || download === "true";

    if (wantsEnvelope) {
      res
        .status(200)
        .setHeader("Content-Type", "application/json; charset=utf-8")
        .json({ credential });
      return;
    }

    const negotiatedContentType = negotiatePublicCredentialAccept(
      accept,
      credential.proofFormat ?? "DATA_INTEGRITY",
    );
    if (!negotiatedContentType) {
      throw new NotAcceptableException(
        "Unsupported Accept media type. Supported types: application/vc+ld+json, application/ld+json, application/json.",
      );
    }

    res
      .status(200)
      .setHeader("Content-Type", `${negotiatedContentType}; charset=utf-8`)
      .setHeader("X-Content-Type-Options", "nosniff");
    if (wantsDownload) {
      try {
        await this.analyticsService.recordDownload(credential.id, "jsonld");
      } catch (err) {
        this.logger.warn(
          `Failed to record jsonld download analytics for credential ${credential.id}: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="credential-${credential.id}.json"`,
      );
    }
    res.send(JSON.stringify(credential.signedPayloadJson));
  }
}
