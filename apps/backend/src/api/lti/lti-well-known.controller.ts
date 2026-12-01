import { Controller, Get, Header, UseGuards } from "@nestjs/common";
import { LmsConnectorService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller()
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:lti-jwks", limit: 300, windowSeconds: 60 })
export class LtiWellKnownController {
  constructor(private readonly lmsConnectorService: LmsConnectorService) {}

  @Get(".well-known/lti-jwks.json")
  @Header("Content-Type", "application/json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getAggregatedLtiJwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
    return this.lmsConnectorService.getAggregatedPublicJwks();
  }
}
