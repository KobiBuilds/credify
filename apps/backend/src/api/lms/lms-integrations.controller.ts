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
  Query,
  Req,
  UseGuards,
} from "@nestjs/common";
import type {
  CreateLmsCourseRuleResponseDto,
  LmsCourseRuleDto,
  LmsRegistrationDto,
  PaginatedLmsIssuanceEventsDto,
} from "@credify/helpers";
import {
  CreateLmsCourseRuleDto,
  CreateLmsRegistrationDto,
  ListLmsEventsQueryDto,
  LmsConnectorService,
  UpdateLmsCourseRuleDto,
  UpdateLmsRegistrationDto,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresEntitlement } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@Controller("lms")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class LmsIntegrationsController {
  constructor(private readonly lmsConnectorService: LmsConnectorService) {}

  @Get("registrations")
  @RequireWorkspacePermissions("workspace:integrations:read")
  async listRegistrations(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: LmsRegistrationDto[] }> {
    return this.lmsConnectorService.listRegistrations(orgId, workspaceId);
  }

  @Post("registrations")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:integrations:manage")
  @RequiresEntitlement("lms")
  async createRegistration(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateLmsRegistrationDto,
  ): Promise<LmsRegistrationDto> {
    return this.lmsConnectorService.createRegistration(orgId, workspaceId, dto);
  }

  @Patch("registrations/:id")
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:integrations:manage")
  @RequiresEntitlement("lms")
  async updateRegistration(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("lms")) id: string,
    @Body() dto: UpdateLmsRegistrationDto,
  ): Promise<LmsRegistrationDto> {
    return this.lmsConnectorService.updateRegistration(orgId, workspaceId, id, dto);
  }

  @Delete("registrations/:id")
  @RequireWorkspacePermissions("workspace:integrations:manage")
  async deleteRegistration(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("lms")) id: string,
  ): Promise<{ deleted: true }> {
    return this.lmsConnectorService.deleteRegistration(orgId, workspaceId, id);
  }

  @Get("rules")
  @RequireWorkspacePermissions("workspace:integrations:read")
  async listRules(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query("registrationId") registrationId?: string,
  ): Promise<{ items: LmsCourseRuleDto[] }> {
    return this.lmsConnectorService.listCourseRules(orgId, workspaceId, registrationId);
  }

  @Post("rules")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:integrations:manage")
  @RequiresEntitlement("lms")
  async createRule(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateLmsCourseRuleDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<CreateLmsCourseRuleResponseDto> {
    return this.lmsConnectorService.createCourseRule(orgId, workspaceId, dto, req.user ?? null);
  }

  @Patch("rules/:id")
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:integrations:manage")
  @RequiresEntitlement("lms")
  async updateRule(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("lmr")) id: string,
    @Body() dto: UpdateLmsCourseRuleDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<LmsCourseRuleDto> {
    return this.lmsConnectorService.updateCourseRule(orgId, workspaceId, id, dto, req.user ?? null);
  }

  @Post("rules/:id/rotate-secret")
  @HttpCode(HttpStatus.OK)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:integrations:manage")
  @RequiresEntitlement("lms")
  async rotateRuleSecret(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("lmr")) id: string,
  ): Promise<CreateLmsCourseRuleResponseDto> {
    return this.lmsConnectorService.rotateCourseRuleSecret(orgId, workspaceId, id);
  }

  @Delete("rules/:id")
  @RequireWorkspacePermissions("workspace:integrations:manage")
  async deleteRule(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("lmr")) id: string,
  ): Promise<{ deleted: true }> {
    return this.lmsConnectorService.deleteCourseRule(orgId, workspaceId, id);
  }

  @Get("events")
  @RequireWorkspacePermissions("workspace:integrations:read")
  async listEvents(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListLmsEventsQueryDto,
  ): Promise<PaginatedLmsIssuanceEventsDto> {
    return this.lmsConnectorService.listIssuanceEvents(orgId, workspaceId, query);
  }
}
