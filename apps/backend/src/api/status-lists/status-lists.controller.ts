import { Controller, Get, Header, Param } from "@nestjs/common";
import { StatusListService } from "@credify/server";

@Controller("orgs/:slug/status-lists")
export class StatusListsController {
  constructor(private readonly statusListService: StatusListService) {}

  @Get(":listId")
  @Header("Content-Type", "application/vc+ld+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=60")
  async getStatusList(
    @Param("slug") slug: string,
    @Param("listId") listId: string,
  ): Promise<Record<string, unknown>> {
    return this.statusListService.getSignedStatusListCredential(slug, listId);
  }
}
