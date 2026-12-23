import { Controller, Get, Header, NotFoundException, Param, UseGuards } from "@nestjs/common";
import { isPrefixedId } from "@credify/helpers";
import { StatusListService } from "@credify/server";
import { AuthRateLimit } from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

@Controller("orgs/:orgId/status-lists")
@UseGuards(AuthRateLimitGuard)
@AuthRateLimit({ bucket: "public:status-list", limit: 300, windowSeconds: 60 })
export class StatusListsController {
  constructor(private readonly statusListService: StatusListService) {}

  @Get(":listId")
  @Header("Content-Type", "application/vc+ld+json; charset=utf-8")
  @Header("Cache-Control", "public, max-age=60")
  async getStatusList(
    @Param("orgId") orgId: string,
    @Param("listId") listId: string,
  ): Promise<Record<string, unknown>> {
    if (!isPrefixedId(orgId, "org") || !isPrefixedId(listId, "stl")) {
      throw new NotFoundException("Status list not found.");
    }
    return this.statusListService.getSignedStatusListCredential(orgId, listId);
  }
}
