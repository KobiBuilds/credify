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
} from "@nestjs/common";
import type { Response } from "express";
import type {
  AsyncJobDetailDto,
  AsyncJobDto,
  AsyncJobStreamEventDto,
  PaginatedAsyncJobsDto,
} from "@credify/helpers";
import { AsyncJobsService, ListJobsQueryDto, type AsyncJobScopeContext } from "@credify/server";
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

const SSE_HEARTBEAT_INTERVAL_MS = 25_000;

@Controller("jobs")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class JobsController {
  constructor(private readonly asyncJobsService: AsyncJobsService) {}

  private buildScopeContext(
    orgId: string,
    workspaceId: string,
    req: AuthenticatedRequest,
  ): AsyncJobScopeContext {
    const orgRoleKey = req.orgContext?.role?.key;
    const isOrgAdmin =
      (orgRoleKey === "OWNER" || orgRoleKey === "ADMIN") &&
      (req.orgContext?.permissions?.includes("org:privacy:manage") ?? false);
    return {
      organizationId: orgId,
      workspaceId,
      includeOrgDataExports: isOrgAdmin,
      actorUserId: req.user?.id ?? null,
    };
  }

  @Get()
  @RequireWorkspacePermissions("workspace:jobs:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: ListJobsQueryDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaginatedAsyncJobsDto> {
    return this.asyncJobsService.listJobs(this.buildScopeContext(orgId, workspaceId, req), query);
  }

  @Get("stream")
  @RequireWorkspacePermissions("workspace:jobs:read")
  async stream(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const scope = this.buildScopeContext(orgId, workspaceId, req);

    const writeSse = (event: string, payload: unknown): void => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\n`);
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const unsubscribe = await this.asyncJobsService.subscribeWorkspaceStream(
      scope,
      (streamEvent: AsyncJobStreamEventDto) => {
        writeSse(streamEvent.event, streamEvent);
      },
    );

    res.status(HttpStatus.OK);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders?.();

    writeSse("heartbeat", {
      event: "heartbeat",
      timestamp: new Date().toISOString(),
    });

    let closed = false;
    const heartbeatTimer = setInterval(() => {
      writeSse("heartbeat", {
        event: "heartbeat",
        timestamp: new Date().toISOString(),
      });
    }, SSE_HEARTBEAT_INTERVAL_MS);
    heartbeatTimer.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeatTimer);
      process.off("SIGTERM", onSigTerm);
      void unsubscribe().catch(() => undefined);
      if (!res.writableEnded) {
        res.end();
      }
    };

    const onSigTerm = () => cleanup();
    process.once("SIGTERM", onSigTerm);
    req.once("close", cleanup);
    res.once("close", cleanup);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:jobs:read")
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
  @RequireWorkspacePermissions("workspace:jobs:manage")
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
  @RequireWorkspacePermissions("workspace:jobs:manage")
  async cancel(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("job")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<AsyncJobDto> {
    return this.asyncJobsService.cancelJob(this.buildScopeContext(orgId, workspaceId, req), id);
  }

  @Get(":id/errors.csv")
  @RequireWorkspacePermissions("workspace:jobs:read")
  async downloadErrorsCsv(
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
