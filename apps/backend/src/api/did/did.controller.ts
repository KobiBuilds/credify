import { Controller, Get, Header, Headers, Param, UseGuards } from "@nestjs/common";
import { DidService, type DidDocument } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller()
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:did", limit: 300, windowSeconds: 60 })
export class DidController {
  constructor(private readonly didService: DidService) {}

  @Get(".well-known/did.json")
  @Header("Content-Type", "application/did+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getRootDidDocument(@Headers("host") host?: string): Promise<DidDocument> {
    return this.didService.resolveRootDidDocument(host);
  }

  @Get("orgs/:orgId/did.json")
  @Header("Content-Type", "application/did+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getOrganizationDidDocument(
    @Param("orgId") orgId: string,
    @Headers("host") host?: string,
  ): Promise<DidDocument> {
    return this.didService.resolveOrgPathDidDocument(orgId, host);
  }
}
