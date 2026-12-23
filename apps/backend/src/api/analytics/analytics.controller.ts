import { Controller, Get, Param, Query, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { CredentialAnalyticsDetailDto, WorkspaceAnalyticsOverviewDto } from "@credify/helpers";
import { AnalyticsDateRangeQueryDto, AnalyticsService } from "@credify/server";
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

@Controller("analytics")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class AnalyticsController {
  constructor(private readonly analyticsService: AnalyticsService) {}

  @Get("overview")
  @RequireWorkspacePermissions("workspace:analytics:read")
  async getOverview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: AnalyticsDateRangeQueryDto,
  ): Promise<WorkspaceAnalyticsOverviewDto> {
    return this.analyticsService.getWorkspaceOverview(orgId, workspaceId, query);
  }

  @Get("credentials/:id")
  @RequireWorkspacePermissions("workspace:analytics:read")
  async getCredentialAnalytics(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("crd")) credentialId: string,
    @Query() query: AnalyticsDateRangeQueryDto,
  ): Promise<CredentialAnalyticsDetailDto> {
    return this.analyticsService.getCredentialAnalytics(orgId, workspaceId, credentialId, query);
  }

  @Get("export.csv")
  @RequireWorkspacePermissions("workspace:analytics:read")
  async exportCsv(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: AnalyticsDateRangeQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const exported = await this.analyticsService.exportWorkspaceAnalyticsCsv(
      orgId,
      workspaceId,
      query,
    );

    res
      .status(200)
      .setHeader("Content-Type", "text/csv; charset=utf-8")
      .setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`)
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(exported.csv);
  }
}
