import { Controller, Get, Header, Param, UseGuards } from "@nestjs/common";
import { StatusListService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("orgs/:slug/status-lists")
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:status-list", limit: 300, windowSeconds: 60 })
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
