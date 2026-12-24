import { Controller, Get, Headers, Param, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { PortalHostContextDto, PublicPortalCredentialDto } from "@credify/helpers";
import { PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/portal")
@UseGuards(AuthRateLimitGuard)
export class PublicPortalController {
  constructor(private readonly publicPortalService: PublicPortalService) {}

  @Get("host-context")
  @AuthRateLimit({ bucket: "portal:host", limit: 300, windowSeconds: 60 })
  async getHostContext(
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PortalHostContextDto> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    return this.publicPortalService.resolveHostContext(effectiveHost, {
      enforceQuarantine: true,
    });
  }

  @Get("credentials/:id")
  @AuthRateLimit({ bucket: "portal:credential", limit: 300, windowSeconds: 60 })
  async getPortalCredential(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
    @Headers("x-credify-portal-secret") portalSecret: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<PublicPortalCredentialDto> {
    res.vary("Host").vary("X-Credify-Portal-Host");
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
      portalSecret,
    );
    return this.publicPortalService.getPortalCredential(id, effectiveHost);
  }
}
