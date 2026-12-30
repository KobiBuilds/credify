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
  Req,
  UseGuards,
} from "@nestjs/common";
import type {
  EmailDeliverySummaryDto,
  IssuedCredentialDto,
  PaginatedCredentialsDto,
  ReRenderCredentialResponseDto,
  ResendCredentialEmailResponseDto,
} from "@credify/helpers";
import {
  B2bCredentialsService,
  CreateCredentialDto,
  CredentialsService,
  ListCredentialsQueryDto,
  PatchCredentialDto,
  ReRenderCredentialDto,
  RevokeCredentialDto,
  SuspendCredentialDto,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

function hasSingleExternalId(req: AuthenticatedRequest): boolean {
  const body = req.body as Record<string, unknown> | undefined;
  return typeof body?.["externalId"] === "string" && body["externalId"].trim().length > 0;
}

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
  @RequiresPlanLimit("credentials", () => 1, (req) => hasSingleExternalId(req))
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuedCredentialDto> {
    return this.b2bCredentialsService.issueCredentialV1(orgId, workspaceId, dto, undefined, {
      actorUser: req.user ?? null,
      authKind: "jwt",
    });
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:credentials:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.getCredential(orgId, workspaceId, id);
  }

  @Get(":id/email-deliveries")
  @RequireWorkspacePermissions("workspace:credentials:read")
  async listEmailDeliveries(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
  ): Promise<{ items: EmailDeliverySummaryDto[] }> {
    return this.credentialsService.listCredentialEmailDeliveries(orgId, workspaceId, id);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:credentials:write")
  async patch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: PatchCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.patchCredential(orgId, workspaceId, id, dto);
  }

  @Post(":id/re-render")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireWorkspacePermissions("workspace:credentials:write")
  async reRender(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: ReRenderCredentialDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<ReRenderCredentialResponseDto> {
    return this.credentialsService.reRenderCredential(orgId, workspaceId, id, dto, {
      actorUserId: req.user?.id ?? null,
    });
  }

  @Post(":id/resend-email")
  @HttpCode(HttpStatus.ACCEPTED)
  @UseGuards(OrgRateLimitGuard)
  @RequireWorkspacePermissions("workspace:credentials:write")
  async resendEmail(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<ResendCredentialEmailResponseDto> {
    return this.b2bCredentialsService.resendCredentialEmail(orgId, workspaceId, id, undefined, {
      actorUser: req.user ?? null,
      authKind: "jwt",
    });
  }

  @Post(":id/revoke")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:credentials:revoke")
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: RevokeCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.revokeCredential(orgId, workspaceId, id, dto.reason);
  }

  @Post(":id/suspend")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:credentials:revoke")
  async suspend(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
    @Body() dto: SuspendCredentialDto,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.suspendCredential(orgId, workspaceId, id, dto?.reason);
  }

  @Post(":id/reinstate")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:credentials:revoke")
  async reinstate(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) id: string,
  ): Promise<IssuedCredentialDto> {
    return this.credentialsService.reinstateCredential(orgId, workspaceId, id);
  }
}
