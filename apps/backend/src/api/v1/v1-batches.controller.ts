import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type { CursorPaginatedResponseDto, IssuanceBatchDto } from "@credify/helpers";
import { B2bCredentialsService, V1ListBatchesQueryDto } from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Batches")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/batches")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1BatchesController {
  constructor(private readonly b2bCredentialsService: B2bCredentialsService) {}

  @Get()
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "List workspace issuance batches with cursor pagination newest-first" })
  @ApiQuery({ name: "isTest", required: false, enum: ["true", "false"] })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListBatchesQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<IssuanceBatchDto>> {
    const page = await this.b2bCredentialsService.listBatchesCursor(
      orgId,
      workspaceId,
      query,
      req.apiKeyMode,
    );
    setNextPageLinkHeader(
      res,
      "/batches",
      {
        limit: query.limit,
        isTest: query.isTest,
      },
      page.nextCursor,
    );
    return page;
  }

  @Get(":id")
  @RequireScopes("credentials:read")
  @ApiOperation({ summary: "Inspect asynchronous batch issuance progress and failure summary" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("bat")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<IssuanceBatchDto> {
    return this.b2bCredentialsService.getBatch(orgId, workspaceId, id, req.apiKeyMode);
  }
}
