import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type { AsyncJobDetailDto, AsyncJobDto, CursorPaginatedResponseDto } from "@credify/helpers";
import { AsyncJobsService, V1ListJobsQueryDto, type AsyncJobScopeContext } from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Jobs")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/jobs")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1JobsController {
  constructor(private readonly asyncJobsService: AsyncJobsService) {}

  private buildScopeContext(
    orgId: string,
    workspaceId: string,
    req: AuthenticatedRequest,
  ): AsyncJobScopeContext {
    return {
      organizationId: orgId,
      workspaceId,
      includeOrgDataExports: false,
      apiKeyMode: req.apiKeyMode,
      actorUserId: req.user?.id ?? null,
    };
  }

  @Get()
  @RequireScopes("jobs:read")
  @ApiOperation({ summary: "List workspace asynchronous jobs cursor-paginated newest-first" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListJobsQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<AsyncJobDto>> {
    const page = await this.asyncJobsService.listJobsCursor(
      this.buildScopeContext(orgId, workspaceId, req),
      query,
    );
    setNextPageLinkHeader(
      res,
      "/jobs",
      {
        limit: query.limit,
        type: query.type,
        status: query.status,
        isTest: query.isTest,
        search: query.search,
      },
      page.nextCursor,
    );
    return page;
  }

  @Get(":id")
  @RequireScopes("jobs:read")
  @ApiOperation({
    summary: "Inspect an asynchronous job and its ordered step-level event timeline",
  })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("job")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<AsyncJobDetailDto> {
    return this.asyncJobsService.getJobDetail(this.buildScopeContext(orgId, workspaceId, req), id);
  }

  @Post(":id/retry")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes("jobs:manage")
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({ name: "Idempotency-Key", required: false })
  @ApiOperation({
    summary:
      "Retry a failed batch, render, or webhook delivery job safely without double-charging quota",
  })
  async retry(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("job")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<AsyncJobDto> {
    return this.asyncJobsService.retryJob(this.buildScopeContext(orgId, workspaceId, req), id);
  }

  @Post(":id/cancel")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes("jobs:manage")
  @ApiOperation({ summary: "Cooperatively cancel an active queued or running batch issuance job" })
  async cancel(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("job")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<AsyncJobDto> {
    return this.asyncJobsService.cancelJob(this.buildScopeContext(orgId, workspaceId, req), id);
  }

  @Get(":id/errors.csv")
  @RequireScopes("jobs:read")
  @ApiOperation({
    summary: "Download formula-injection-neutralized CSV of failed rows for a batch issuance job",
  })
  async exportErrorsCsv(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("job")) id: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, csv } = await this.asyncJobsService.exportFailedRowsCsv(
      this.buildScopeContext(orgId, workspaceId, req),
      id,
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.status(HttpStatus.OK).send(csv);
  }
}
