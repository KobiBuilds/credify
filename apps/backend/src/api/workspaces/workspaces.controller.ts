import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import {
  AddWorkspaceMemberDto,
  CreateWorkspaceDto,
  UpdateWorkspaceDto,
  WorkspacesService,
  type OrganizationContext,
  type PublicUser,
  type WorkspaceContext,
} from "@credify/server";
import {
  CurrentUser,
  CurrentWorkspaceContext,
  GetOrgId,
  GetWorkspaceId,
  OrgContext,
  RequireOrgRoles,
  RequireWorkspaceRoles,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("workspaces")
@UseGuards(JwtAuthGuard, OrgContextGuard)
export class WorkspacesController {
  constructor(private readonly workspacesService: WorkspacesService) {}

  @Get()
  async listWorkspaces(@CurrentUser() user: PublicUser, @OrgContext() orgCtx: OrganizationContext) {
    return this.workspacesService.listWorkspaces(orgCtx.organization.id, user.id, orgCtx.role.key);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(OrgRolesGuard, PlanGateGuard)
  @RequireOrgRoles("OWNER", "ADMIN")
  @RequiresPlanLimit("workspaces")
  async createWorkspace(@GetOrgId() organizationId: string, @Body() dto: CreateWorkspaceDto) {
    return this.workspacesService.createWorkspace(organizationId, dto);
  }

  @Get("current")
  @UseGuards(WorkspaceContextGuard)
  getCurrentWorkspace(@CurrentWorkspaceContext() wsCtx: WorkspaceContext) {
    return wsCtx;
  }

  @Patch("current")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspaceRoles("OWNER", "ADMIN")
  async updateCurrentWorkspace(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return this.workspacesService.updateWorkspace(organizationId, workspaceId, dto);
  }

  @Delete("current")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspaceRoles("OWNER", "ADMIN")
  async deleteCurrentWorkspace(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
  ) {
    return this.workspacesService.softDeleteWorkspace(organizationId, workspaceId);
  }

  @Get("current/members")
  @UseGuards(WorkspaceContextGuard)
  async listCurrentWorkspaceMembers(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
  ) {
    return this.workspacesService.listWorkspaceMembers(organizationId, workspaceId);
  }

  @Post("current/members")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspaceRoles("OWNER", "ADMIN")
  async addCurrentWorkspaceMember(
    @GetOrgId() organizationId: string,
    @CurrentWorkspaceContext() wsCtx: WorkspaceContext,
    @Body() dto: AddWorkspaceMemberDto,
  ) {
    return this.workspacesService.addWorkspaceMember(
      organizationId,
      wsCtx.workspace.id,
      wsCtx.effectiveRoleKey,
      dto,
    );
  }

  @Delete("current/members/:userId")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspaceRoles("OWNER", "ADMIN")
  async removeCurrentWorkspaceMember(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("userId", new ParseEntityIdPipe("usr")) userId: string,
  ) {
    return this.workspacesService.removeWorkspaceMember(organizationId, workspaceId, userId);
  }
}
