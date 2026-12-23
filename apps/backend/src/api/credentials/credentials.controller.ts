import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from "@nestjs/common";
import type { IssuedCredentialDto, PaginatedCredentialsDto } from "@credify/helpers";
import {
  B2bCredentialsService,
  CreateCredentialDto,
  CredentialsService,
  ListCredentialsQueryDto,
  PatchCredentialDto,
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

@Controller("credentials")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class CredentialsController {
  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly b2bCredentialsService: B2bCredentialsService,
  ) {}

  @Get()
  @RequireWorkspacePermissions("workspace:credentials:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListCredentialsQueryDto,
  ): Promise<PaginatedCredentialsDto> {
    return this.credentialsService.listCredentials(orgId, workspaceId, query);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:credentials:write")
  @RequiresPlanLimit("credentials")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.issueCredentialV1(orgId, workspaceId, dto);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:credentials:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.getCredential(orgId, workspaceId, id);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:credentials:write")
  async patch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: PatchCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.patchCredential(orgId, workspaceId, id, dto);
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:credentials:revoke")
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: RevokeCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.revokeCredential(orgId, workspaceId, id, dto.reason);
  }
}
