import { Controller, Get, HttpStatus, Query, Res, UseGuards } from "@nestjs/common";
import type { Response } from "express";
import type { PaginatedAuditLogsDto } from "@credify/helpers";
import { AuditLogService, ExportAuditLogsQueryDto, ListAuditLogsQueryDto } from "@credify/server";
import { GetOrgId, RequireOrgPermissions } from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";

@Controller("orgs/current/audit-logs")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
@RequireOrgPermissions("org:audit:read")
export class AuditLogsController {
  constructor(private readonly auditLogService: AuditLogService) {}

  @Get()
  async listLogs(
    @GetOrgId() organizationId: string,
    @Query() query: ListAuditLogsQueryDto,
  ): Promise<PaginatedAuditLogsDto> {
    return this.auditLogService.listLogs(organizationId, query);
  }

  @Get("export")
  async exportLogs(
    @GetOrgId() organizationId: string,
    @Query() query: ExportAuditLogsQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.auditLogService.exportLogs(organizationId, query);
    res.setHeader("Content-Type", result.contentType);
    res.setHeader("Content-Disposition", `attachment; filename="${result.filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(HttpStatus.OK).send(result.body);
  }
}
