import { Controller, Get, Header, Headers, Param, UseGuards } from "@nestjs/common";
import type { PortalHostContextDto, PublicPortalCredentialDto } from "@credify/helpers";
import { PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/portal")
@UseGuards(AuthRateLimitGuard)
export class PublicPortalController {
  constructor(private readonly publicPortalService: PublicPortalService) {}

  @Get("host-context")
  @Header("Vary", "Host")
  @AuthRateLimit({ bucket: "portal:host", limit: 300, windowSeconds: 60 })
  async getHostContext(
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
  ): Promise<PortalHostContextDto> {
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
    );
    return this.publicPortalService.resolveHostContext(effectiveHost);
  }

  @Get("credentials/:id")
  @Header("Vary", "Host")
  @AuthRateLimit({ bucket: "portal:credential", limit: 300, windowSeconds: 60 })
  async getPortalCredential(
    @Param("id") id: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
  ): Promise<PublicPortalCredentialDto> {
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
    );
    return this.publicPortalService.getPortalCredential(id, effectiveHost);
  }
}
