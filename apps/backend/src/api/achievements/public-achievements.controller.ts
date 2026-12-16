import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { PublicPortalService, TemplatesService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/achievements")
export class PublicAchievementsController {
  constructor(
    private readonly templatesService: TemplatesService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get(":templateId")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:achievement-json", limit: 180, windowSeconds: 60 })
  async getPublicAchievement(
    @Param("templateId") templateId: string,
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

    const achievement = await this.templatesService.getPublicAchievementByTemplateId(
      templateId,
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
