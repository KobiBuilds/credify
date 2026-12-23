import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import type { IssuedEndorsementDto, PaginatedEndorsementsDto } from "@credify/helpers";
import {
  CreateEndorsementDto,
  EndorsementsService,
  ListEndorsementsQueryDto,
  RevokeCredentialDto,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("endorsements")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class EndorsementsController {
  constructor(private readonly endorsementsService: EndorsementsService) {}

  @Get()
  @RequireWorkspacePermissions("workspace:credentials:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListEndorsementsQueryDto,
  ): Promise<PaginatedEndorsementsDto> {
    return this.endorsementsService.listEndorsements(orgId, workspaceId, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:credentials:write")
  @RequiresPlanLimit("credentials", () => 1, (req) => req.body?.isTest === true)
  async issue(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateEndorsementDto,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.issueEndorsement(orgId, workspaceId, dto);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:credentials:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("end")) id: string,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.getEndorsement(orgId, workspaceId, id);
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:credentials:revoke")
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("end")) id: string,
    @Body() dto: RevokeCredentialDto,
  ): Promise<IssuedEndorsementDto> {
    return this.endorsementsService.revokeEndorsement(orgId, workspaceId, id, dto.reason);
  }
}
