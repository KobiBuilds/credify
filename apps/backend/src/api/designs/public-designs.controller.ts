import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { DesignsService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("public/designs")
export class PublicDesignsController {
  constructor(
    private readonly designsService: DesignsService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get("assets/:orgId/:fileName")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:design-asset", limit: 180, windowSeconds: 60 })
  async getPublicDesignAsset(
    @Param("orgId", new ParseEntityIdPipe("org")) orgId: string,
    @Param("fileName") fileName: string,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.designsService.getPublicDesignAsset(orgId, fileName);
    res
      .status(200)
      .setHeader("Content-Type", result.contentType)
      .setHeader("Cache-Control", "public, max-age=31536000, immutable")
      .setHeader("Content-Security-Policy", "default-src 'none'; img-src 'self' data:; sandbox")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(result.body);
  }

  @Get(":id/emblem.png")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:design-emblem", limit: 180, windowSeconds: 60 })
  async getPublicBadgeEmblem(
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    const hostContext = await this.publicPortalService.resolveHostContext(effectiveHost);
    const verifiedCustomOrgId = hostContext.isCustomDomain
      ? (hostContext.issuer?.id ?? "__custom_domain_mismatch__")
      : null;

    const result = await this.designsService.getPublicBadgeEmblemPng(id, verifiedCustomOrgId);

    res
      .status(200)
      .vary("Host")
      .vary("X-Credify-Portal-Host")
      .setHeader("Content-Type", result.contentType)
      .setHeader("Cache-Control", "public, max-age=300")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(result.body);
  }
}
