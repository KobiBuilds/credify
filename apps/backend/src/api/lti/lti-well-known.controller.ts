import { Controller, Get, Header } from "@nestjs/common";
import { LmsConnectorService } from "@credify/server";

@Controller()
export class LtiWellKnownController {
  constructor(private readonly lmsConnectorService: LmsConnectorService) {}

  @Get(".well-known/lti-jwks.json")
  @Header("Content-Type", "application/json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getAggregatedLtiJwks(): Promise<{ keys: Array<Record<string, unknown>> }> {
    return this.lmsConnectorService.getAggregatedPublicJwks();
  }
}
