import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { AchievementsService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/achievements")
export class PublicAchievementsController {
  constructor(
    private readonly achievementsService: AchievementsService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get(":id/image")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:achievement-image", limit: 180, windowSeconds: 60 })
  async getPublicAchievementImage(
    @Param("id") id: string,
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

    const image = await this.achievementsService.getPublicAchievementImagePng(
      id,
      verifiedCustomOrgId,
    );

    res
      .status(200)
      .vary("Host")
      .vary("X-Credify-Portal-Host")
      .setHeader("Content-Type", image.contentType)
      .setHeader("Cache-Control", "public, max-age=300")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(image.body);
  }

  @Get(":id")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:achievement-json", limit: 180, windowSeconds: 60 })
  async getPublicAchievement(
    @Param("id") id: string,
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

    const achievement = await this.achievementsService.getPublicAchievementById(
      id,
      verifiedCustomOrgId,
    );

    res
      .status(200)
      .vary("Host")
      .vary("X-Credify-Portal-Host")
      .setHeader("Content-Type", "application/ld+json; charset=utf-8")
      .setHeader("Cache-Control", "public, max-age=300")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(JSON.stringify(achievement));
  }
}
