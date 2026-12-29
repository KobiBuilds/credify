import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Optional,
  Param,
  Patch,
  Post,
  ServiceUnavailableException,
  UseGuards,
} from "@nestjs/common";
import type { QuickIssueSelfResponseDto, WorkspaceActivationStatusDto } from "@credify/helpers";
import {
  AddWorkspaceMemberDto,
  CreateWorkspaceDto,
  UpdateWorkspaceDto,
  WorkspaceActivationService,
  WorkspacesService,
  type OrganizationContext,
  type PublicUser,
  type WorkspaceContext,
} from "@credify/server";
import {
  AuthRateLimit,
  CurrentUser,
  CurrentWorkspaceContext,
  GetOrgId,
  GetWorkspaceId,
  OrgContext,
  RequireOrgPermissions,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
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
  constructor(
    private readonly workspacesService: WorkspacesService,
    @Optional() private readonly workspaceActivationService?: WorkspaceActivationService,
  ) {}

  @Get()
  async listWorkspaces(@CurrentUser() user: PublicUser, @OrgContext() orgCtx: OrganizationContext) {
    return this.workspacesService.listWorkspaces(
      orgCtx.organization.id,
      user.id,
      orgCtx.role.key,
      orgCtx.permissions,
    );
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(OrgRolesGuard, PlanGateGuard)
  @RequireOrgPermissions("workspace:create")
  @RequiresPlanLimit("workspaces")
  async createWorkspace(@GetOrgId() organizationId: string, @Body() dto: CreateWorkspaceDto) {
    return this.workspacesService.createWorkspace(organizationId, dto);
  }

  @Get("current")
  @UseGuards(WorkspaceContextGuard)
  getCurrentWorkspace(@CurrentWorkspaceContext() wsCtx: WorkspaceContext) {
    return wsCtx;
  }

  @Get("current/activation-status")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspacePermissions("workspace:read")
  async getCurrentWorkspaceActivationStatus(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<WorkspaceActivationStatusDto> {
    if (!this.workspaceActivationService) {
      throw new ServiceUnavailableException("Workspace activation service unavailable.");
    }
    return this.workspaceActivationService.getActivationStatus(organizationId, workspaceId);
  }

  @Post("current/activation/quick-issue-self")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard, PlanGateGuard, AuthRateLimitGuard)
  @RequireWorkspacePermissions("workspace:credentials:write")
  @RequiresPlanLimit("credentials")
  @AuthRateLimit({ bucket: "workspace:quick-issue-self", limit: 5, windowSeconds: 3600 })
  async quickIssueSelf(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
    @CurrentUser() actorUser: PublicUser,
  ): Promise<QuickIssueSelfResponseDto> {
    if (!this.workspaceActivationService) {
      throw new ServiceUnavailableException("Workspace activation service unavailable.");
    }
    return this.workspaceActivationService.quickIssueSelf(organizationId, workspaceId, actorUser);
  }

  @Patch("current")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspacePermissions("workspace:update")
  async updateCurrentWorkspace(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: UpdateWorkspaceDto,
  ) {
    return this.workspacesService.updateWorkspace(organizationId, workspaceId, dto);
  }

  @Delete("current")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspacePermissions("workspace:delete")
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
  @RequireWorkspacePermissions("workspace:members:manage")
  async addCurrentWorkspaceMember(
    @GetOrgId() organizationId: string,
    @CurrentWorkspaceContext() wsCtx: WorkspaceContext,
    @Body() dto: AddWorkspaceMemberDto,
  ) {
    return this.workspacesService.addWorkspaceMember(
      organizationId,
      wsCtx.workspace.id,
      wsCtx.permissions,
      dto,
    );
  }

  @Delete("current/members/:userId")
  @UseGuards(WorkspaceContextGuard, WorkspaceRolesGuard)
  @RequireWorkspacePermissions("workspace:members:manage")
  async removeCurrentWorkspaceMember(
    @GetOrgId() organizationId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("userId", new ParseEntityIdPipe("usr")) userId: string,
  ) {
    return this.workspacesService.removeWorkspaceMember(organizationId, workspaceId, userId);
  }
}
