import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type { AuditLogDto, CursorPaginatedResponseDto } from "@credify/helpers";
import { AuditLogService, V1ListAuditLogsQueryDto, isOrgAdminRole } from "@credify/server";
import { GetOrgId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Governance")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/audit-logs")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1AuditLogsController {
  constructor(private readonly auditLogService: AuditLogService) {}

  @Get()
  @RequireScopes("audit:read")
  @ApiOperation({
    summary:
      "List immutable tenant audit log entries with cursor pagination (workspace-pinned for LIVE API keys, org-admin scoped for JWT)",
  })
  async list(
    @GetOrgId() organizationId: string,
    @Query() query: V1ListAuditLogsQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<AuditLogDto>> {
    let page: CursorPaginatedResponseDto<AuditLogDto>;
    if (req.authKind === "api-key") {
      if (req.apiKeyMode !== "LIVE" || !req.apiKey?.workspaceId) {
        throw new ForbiddenException(
          "Only LIVE workspace-scoped API keys with audit:read may access /api/v1/audit-logs.",
        );
      }
      page = await this.auditLogService.listLogsCursor(
        organizationId,
        query,
        req.apiKey.workspaceId,
      );
    } else {
      if (!req.orgContext || !isOrgAdminRole(req.orgContext.role.key)) {
        throw new ForbiddenException(
          "Organization OWNER or ADMIN role is required to query /api/v1/audit-logs.",
        );
      }
      page = await this.auditLogService.listLogsCursor(organizationId, query);
    }

    setNextPageLinkHeader(
      res,
      "/audit-logs",
      {
        limit: query.limit,
        action: query.action,
        actorType: query.actorType,
        workspaceId: query.workspaceId,
        resourceType: query.resourceType,
        from: query.from,
        to: query.to,
      },
      page.nextCursor,
    );
    return page;
  }
}
