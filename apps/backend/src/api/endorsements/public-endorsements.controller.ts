import { Controller, Get, Headers, Param, Query, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import { EndorsementsService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/endorsements")
export class PublicEndorsementsController {
  constructor(
    private readonly endorsementsService: EndorsementsService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get(":id")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "public:endorsement-json", limit: 180, windowSeconds: 60 })
  async getPublicEndorsement(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Query("format") format: string | undefined,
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

    const endorsement = await this.endorsementsService.getPublicEndorsement(
      id,
      verifiedCustomOrgId,
    );

    res.vary("Host").vary("X-Credify-Portal-Host").vary("Accept");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (format?.trim().toLowerCase() === "envelope") {
      res
        .status(200)
        .setHeader("Content-Type", "application/json; charset=utf-8")
        .json({ endorsement });
      return;
    }

    res
      .status(200)
      .setHeader("Content-Type", "application/vc+ld+json; charset=utf-8")
      .send(JSON.stringify(endorsement.signedPayloadJson));
  }
}
