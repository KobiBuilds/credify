import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { OrganizationsService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("public/orgs")
export class PublicOrganizationsController {
  constructor(
    private readonly organizationsService: OrganizationsService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get(":orgId/logo")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:org-logo", limit: 180, windowSeconds: 60 })
  async getPublicOrgLogo(
    @Param("orgId", new ParseEntityIdPipe("org")) orgId: string,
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

    const logo = await this.organizationsService.getPublicOrgLogo(orgId, verifiedCustomOrgId);

    res
      .status(200)
      .vary("Host")
      .vary("X-Credify-Portal-Host")
      .setHeader("Content-Type", logo.contentType)
      .setHeader("Cache-Control", "public, max-age=3600")
      .setHeader("Cross-Origin-Resource-Policy", "cross-origin")
      .setHeader("X-Content-Type-Options", "nosniff");
    if (logo.isSvg) {
      res.setHeader(
        "Content-Security-Policy",
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
    }
    res.send(logo.body);
  }
}
