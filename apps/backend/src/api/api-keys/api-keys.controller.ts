import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Req,
  UseGuards,
} from "@nestjs/common";
import type { ApiKeyDto, CreateApiKeyResponseDto } from "@credify/helpers";
import { ApiKeysService, CreateApiKeyDto } from "@credify/server";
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
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@Controller("api-keys")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class ApiKeysController {
  constructor(private readonly apiKeysService: ApiKeysService) {}

  @Get()
  @RequireWorkspacePermissions("workspace:api-keys:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: ApiKeyDto[] }> {
    return this.apiKeysService.listKeys(orgId, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:api-keys:manage")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateApiKeyDto,
  ): Promise<CreateApiKeyResponseDto> {
    return this.apiKeysService.createKey(
      orgId,
      workspaceId,
      req.user?.id ?? null,
      dto,
      req.orgContext?.permissions,
      req.user ?? null,
    );
  }

  @Delete(":id")
  @RequireWorkspacePermissions("workspace:api-keys:manage")
  async revoke(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("apk")) id: string,
  ): Promise<ApiKeyDto> {
    return this.apiKeysService.revokeKey(orgId, workspaceId, id);
  }
}
