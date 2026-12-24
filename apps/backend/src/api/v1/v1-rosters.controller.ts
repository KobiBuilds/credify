import {
  BadRequestException,
  Body,
  CallHandler,
  Controller,
  ExecutionContext,
  Get,
  HttpCode,
  HttpStatus,
  Injectable,
  NestInterceptor,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { ApiBearerAuth, ApiConsumes, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import {
  resolveMaxUploadRosterBytes,
  type DesignPreviewResponseDto,
  type DispatchRosterResponseDto,
  type RosterNormalizedRowDto,
  type RosterPreflightDto,
  type RosterPreflightSummaryDto,
  type RosterRowsCursorPaginatedResponseDto,
} from "@credify/helpers";
import {
  CreateRosterPreflightDto,
  DispatchRosterDto,
  PatchRosterRowDto,
  RosterPreflightService,
  UpdateRosterMappingDto,
  V1ListRosterRowsQueryDto,
} from "@credify/server";
import {
  AuthRateLimit,
  GetOrgId,
  GetWorkspaceId,
} from "../../common/decorators/auth.decorators.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

/**
 * Evaluates MAX_UPLOAD_ROSTER_BYTES at request time rather than static module-load time (F035 §4.2).
 */
@Injectable()
class DynamicRosterFileInterceptor implements NestInterceptor {
  async intercept(context: ExecutionContext, next: CallHandler) {
    const Delegate = FileInterceptor("file", {
      limits: { fileSize: resolveMaxUploadRosterBytes() },
    });
    const instance = new Delegate();
    return instance.intercept(context, next);
  }
}

@ApiTags("Rosters")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/rosters")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1RostersController {
  constructor(private readonly rosterPreflightService: RosterPreflightService) {}

  @Post("preflight")
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes(["rosters:write", "credentials:write"])
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "rosters:preflight", limit: 20, windowSeconds: 60 })
  @UseInterceptors(DynamicRosterFileInterceptor)
  @ApiConsumes("multipart/form-data", "application/json")
  @ApiOperation({
    summary:
      "Parse and validate a CSV/XLSX roster (up to 5,000 rows), suggest fuzzy column mappings, and precompute zero-Chromium overflow previews",
  })
  async preflight(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Req() req: AuthenticatedRequest,
    @Body() dto: CreateRosterPreflightDto,
    @UploadedFile() file?: Express.Multer.File,
  ): Promise<RosterPreflightDto> {
    return this.rosterPreflightService.createPreflight({
      organizationId: orgId,
      workspaceId,
      createdByUserId: req.user?.id ?? null,
      dto,
      file: file
        ? {
            originalname: file.originalname,
            mimetype: file.mimetype,
            buffer: file.buffer,
          }
        : undefined,
      apiKeyMode: req.apiKeyMode,
    });
  }

  @Get(":id")
  @RequireScopes("credentials:read")
  @ApiOperation({
    summary: "Retrieve staged roster preflight summary, mappings, and cached overflow previews",
  })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<RosterPreflightDto> {
    return this.rosterPreflightService.getPreflight(orgId, workspaceId, id, req.apiKeyMode);
  }

  @Get(":id/rows")
  @RequireScopes("credentials:read")
  @ApiOperation({
    summary: "Cursor-paginate normalized roster rows with severity and search filters",
  })
  async listRows(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Query() query: V1ListRosterRowsQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<RosterRowsCursorPaginatedResponseDto<RosterNormalizedRowDto>> {
    const page = await this.rosterPreflightService.listRowsCursor(
      orgId,
      workspaceId,
      id,
      query,
      req.apiKeyMode,
    );
    setNextPageLinkHeader(
      res,
      `/rosters/${id}/rows`,
      {
        limit: query.limit,
        severity: query.severity,
        search: query.search,
      },
      page.nextCursor,
    );
    return page;
  }

  @Patch(":id/mapping")
  @RequireScopes(["rosters:write", "credentials:write"])
  @ApiOperation({
    summary: "Override column mappings or achievement selection and re-evaluate staged roster",
  })
  async updateMapping(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Body() dto: UpdateRosterMappingDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<RosterPreflightDto> {
    return this.rosterPreflightService.updateMapping(orgId, workspaceId, id, dto, req.apiKeyMode);
  }

  @Patch(":id/rows/:rowIndex")
  @RequireScopes(["rosters:write", "credentials:write"])
  @ApiOperation({
    summary: "Fix or clear fields on an individual staged roster row inline without re-uploading",
  })
  async patchRow(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Param("rowIndex", ParseIntPipe) rowIndex: number,
    @Body() dto: PatchRosterRowDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<{ row: RosterNormalizedRowDto; summary: RosterPreflightSummaryDto }> {
    if (rowIndex < 0) {
      throw new BadRequestException("rowIndex must be a non-negative integer.");
    }
    return this.rosterPreflightService.patchRow(
      orgId,
      workspaceId,
      id,
      rowIndex,
      dto,
      req.apiKeyMode,
    );
  }

  @Get(":id/rows/:rowIndex/preview")
  @RequireScopes("credentials:read")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "rosters:row-preview", limit: 30, windowSeconds: 60 })
  @ApiOperation({
    summary:
      "Render an on-demand lightweight zero-Chromium SVG or PNG preview for a staged roster row",
  })
  async getRowPreview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Param("rowIndex", ParseIntPipe) rowIndex: number,
    @Query("format") format: string | undefined,
    @Req() req: AuthenticatedRequest,
  ): Promise<DesignPreviewResponseDto> {
    if (rowIndex < 0) {
      throw new BadRequestException("rowIndex must be a non-negative integer.");
    }
    return this.rosterPreflightService.getRowPreview(
      orgId,
      workspaceId,
      id,
      rowIndex,
      format,
      req.apiKeyMode,
    );
  }

  @Get(":id/errors.csv")
  @RequireScopes("credentials:read")
  @ApiOperation({
    summary: "Export warning and error rows as a formula-injection-neutralized CSV file",
  })
  async exportErrorsCsv(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const exported = await this.rosterPreflightService.exportErrorsCsv(
      orgId,
      workspaceId,
      id,
      req.apiKeyMode,
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${exported.filename}"`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.send(exported.csv);
  }

  @Post(":id/dispatch")
  @HttpCode(HttpStatus.ACCEPTED)
  @RequireScopes(["rosters:write", "credentials:write"])
  @UseGuards(IdempotencyGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @ApiHeader({ name: "Idempotency-Key", required: false })
  @ApiOperation({
    summary:
      "Atomically reserve quota and dispatch a staged roster preflight into high-scale Temporal issueBatchWorkflowV1",
  })
  async dispatch(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("rst")) id: string,
    @Body() dto: DispatchRosterDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<DispatchRosterResponseDto> {
    return this.rosterPreflightService.dispatchPreflight({
      organizationId: orgId,
      workspaceId,
      createdByUserId: req.user?.id ?? null,
      preflightId: id,
      dto,
      apiKeyMode: req.apiKeyMode,
      actorUser: req.user ?? null,
      authKind: req.authKind === "api-key" ? "api_key" : "jwt",
    });
  }
}
