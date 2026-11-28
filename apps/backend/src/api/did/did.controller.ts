import { Controller, Get, Header, Headers, Param } from "@nestjs/common";
import { DidService, type DidDocument } from "@credify/server";

@Controller()
export class DidController {
  constructor(private readonly didService: DidService) {}

  @Get(".well-known/did.json")
  @Header("Content-Type", "application/did+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getRootDidDocument(@Headers("host") host?: string): Promise<DidDocument> {
    return this.didService.resolveRootDidDocument(host);
  }

  @Get("orgs/:slug/did.json")
  @Header("Content-Type", "application/did+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=300")
  async getOrganizationDidDocument(
    @Param("slug") slug: string,
    @Headers("host") host?: string,
  ): Promise<DidDocument> {
    return this.didService.resolveOrgPathDidDocument(slug, host);
  }
}
