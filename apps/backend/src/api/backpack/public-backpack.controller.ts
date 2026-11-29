import { Controller, Get, Header, Headers, Param, UseGuards } from "@nestjs/common";
import type { PublicLearnerProfileDto } from "@credify/helpers";
import { LearnerBackpackService, PublicPortalService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("public/profiles")
@UseGuards(AuthRateLimitGuard)
export class PublicBackpackController {
  constructor(
    private readonly learnerBackpackService: LearnerBackpackService,
    private readonly publicPortalService: PublicPortalService,
  ) {}

  @Get(":username")
  @Header("Vary", "Host")
  @AuthRateLimit({ bucket: "public:profiles", limit: 120, windowSeconds: 60 })
  async getPublicProfile(
    @Param("username") username: string,
    @Headers("host") hostHeader: string | undefined,
    @Headers("x-credify-portal-host") forwardedPortalHost: string | undefined,
  ): Promise<PublicLearnerProfileDto> {
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHost,
    );
    return this.learnerBackpackService.getPublicProfile(username, effectiveHost);
  }
}
