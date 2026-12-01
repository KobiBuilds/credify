import {
  Controller,
  ForbiddenException,
  Get,
  Query,
  Req,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { PaginatedAuditLogsDto } from "@credify/helpers";
import { AuditLogService, ListAuditLogsQueryDto, isOrgAdminRole } from "@credify/server";
import { GetOrgId } from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@ApiTags("Governance")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/audit-logs")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1AuditLogsController {
  constructor(private readonly auditLogService: AuditLogService) {}

  @Get()
  @RequireScopes("audit:read")
  @ApiOperation({
    summary:
      "List immutable tenant audit log entries (workspace-pinned for LIVE API keys, org-admin scoped for JWT)",
  })
  async list(
    @GetOrgId() organizationId: string,
    @Query() query: ListAuditLogsQueryDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaginatedAuditLogsDto> {
    if (req.authKind === "api-key") {
      if (req.apiKeyMode !== "LIVE" || !req.apiKey?.workspaceId) {
        throw new ForbiddenException(
          "Only LIVE workspace-scoped API keys with audit:read may access /api/v1/audit-logs.",
        );
      }
      return this.auditLogService.listLogs(organizationId, query, req.apiKey.workspaceId);
    }

    if (!req.orgContext || !isOrgAdminRole(req.orgContext.role.key)) {
      throw new ForbiddenException(
        "Organization OWNER or ADMIN role is required to query /api/v1/audit-logs.",
      );
    }

    return this.auditLogService.listLogs(organizationId, query);
  }
}
