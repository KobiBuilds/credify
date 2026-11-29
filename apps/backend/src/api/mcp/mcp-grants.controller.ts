import { Controller, Delete, Get, Param, ParseUUIDPipe, UseGuards } from "@nestjs/common";
import type { McpConnectedGrantDto } from "@credify/helpers";
import { McpOAuthService } from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";

@Controller("mcp/grants")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class McpGrantsController {
  constructor(private readonly mcpOAuthService: McpOAuthService) {}

  @Get()
  @RequireWorkspacePermissions("workspace:api-keys:read")
  async listGrants(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: McpConnectedGrantDto[] }> {
    return this.mcpOAuthService.listConnectedGrants(orgId, workspaceId);
  }

  @Delete(":familyId")
  @RequireWorkspacePermissions("workspace:api-keys:manage")
  async revokeGrant(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("familyId", ParseUUIDPipe) familyId: string,
  ): Promise<{ revoked: true }> {
    return this.mcpOAuthService.revokeGrantFamily(orgId, workspaceId, familyId);
  }
}
