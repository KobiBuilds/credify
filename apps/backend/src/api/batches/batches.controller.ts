import { Controller, Get, Query, UseGuards } from "@nestjs/common";
import type { PaginatedBatchesDto } from "@credify/helpers";
import { B2bCredentialsService, ListBatchesQueryDto } from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";

@Controller("batches")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class BatchesController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get()
  @RequireWorkspacePermissions("workspace:credentials:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListBatchesQueryDto,
  ): Promise<PaginatedBatchesDto> {
    return this.b2bCredentialsService.listBatches(orgId, workspaceId, query);
  }
}
