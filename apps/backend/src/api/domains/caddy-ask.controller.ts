import { Controller, Get, Headers, Query, UseGuards } from "@nestjs/common";
import { DomainsService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("domains/caddy")
export class CaddyAskController {
  constructor(private readonly domainsService: DomainsService) {}

  @Get("ask")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "domains:caddy-ask", limit: 120, windowSeconds: 60 })
  async checkAsk(
    @Query("domain") domain: string | undefined,
    @Query("secret") secretQuery: string | undefined,
    @Headers("x-credify-caddy-secret") secretHeader: string | undefined,
  ) {
    return this.domainsService.checkCaddyAsk(domain, secretHeader ?? secretQuery);
  }
}
