import { Controller, Get, Param, Query, UseGuards } from "@nestjs/common";
import type { PaginatedRosterRowsDto } from "@credify/helpers";
import { ListRosterRowsQueryDto, RosterPreflightService } from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("rosters")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class RostersController {
  constructor(private readonly rosterPreflightService: RosterPreflightService) {}

  @Get(":id/rows")
  @RequireWorkspacePermissions("workspace:credentials:read")
  async listRows(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Query() query: ListRosterRowsQueryDto,
  ): Promise<PaginatedRosterRowsDto> {
    return this.rosterPreflightService.listRows(orgId, workspaceId, id, query);
  }
}
