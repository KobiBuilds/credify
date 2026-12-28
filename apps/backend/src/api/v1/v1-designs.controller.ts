import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiQuery, ApiTags } from "@nestjs/swagger";
import type { Response } from "express";
import type {
  CursorPaginatedResponseDto,
  DesignPreviewResponseDto,
  DesignStarterCatalogItemDto,
  DesignTemplateDto,
  UploadDesignAssetResponseDto,
} from "@credify/helpers";
import {
  CreateDesignDto,
  DesignsService,
  PreviewDesignDto,
  UpdateDesignDto,
  UploadDesignAssetDto,
  V1ListDesignsQueryDto,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import { setNextPageLinkHeader } from "../../common/utils/cursor-link-header.util.js";

@ApiTags("Designs")
@ApiBearerAuth()
@ApiHeader({
  name: "Credify-Version",
  required: false,
  description: "Pinned Credify B2B API version (default: 2027-01-01).",
})
@Controller("v1/designs")
@UseGuards(CombinedAuthGuard, OrgRateLimitGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1DesignsController {
  constructor(private readonly designsService: DesignsService) {}

  @Get("starters")
  @RequireScopes("designs:read")
  @ApiOperation({ summary: "List built-in curated Certificate & Digital Badge starter designs" })
  @ApiQuery({ name: "kind", required: false, enum: ["CERTIFICATE", "BADGE"] })
  listStarters(@Query("kind") kind?: string): { items: DesignStarterCatalogItemDto[] } {
    return this.designsService.listStarters(kind);
  }

  @Get("starters/:key/preview")
  @RequireScopes("designs:read")
  @ApiOperation({ summary: "Render a brand-tinted PNG thumbnail of a built-in starter design" })
  @ApiQuery({ name: "tintMode", required: false, enum: ["ORG_BRAND", "CUSTOM", "ORIGINAL"] })
  @ApiQuery({ name: "accentColorHex", required: false })
  async getStarterPreview(
    @GetOrgId() orgId: string,
    @Param("key") key: string,
    @Query("tintMode") tintMode: string | undefined,
    @Query("accentColorHex") accentColorHex: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.designsService.getStarterPreviewPng(
      orgId,
      key,
      tintMode,
      accentColorHex,
    );
    res
      .status(200)
      .setHeader("Content-Type", result.contentType)
      .setHeader("Cache-Control", "private, max-age=300")
      .setHeader("X-Content-Type-Options", "nosniff")
      .send(result.body);
  }

  @Post("assets")
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes("designs:manage")
  @ApiOperation({
    summary:
      "Upload a validated overlay image or signature asset (PNG, JPEG, WebP, or sanitized SVG <= 3 MiB)",
  })
  async uploadAsset(
    @GetOrgId() orgId: string,
    @Body() dto: UploadDesignAssetDto,
  ): Promise<UploadDesignAssetResponseDto> {
    return this.designsService.uploadDesignAsset(orgId, dto);
  }

  @Get()
  @RequireScopes("designs:read")
  @ApiOperation({
    summary:
      "List active Certificate and Badge visual designs in the workspace with cursor pagination",
  })
  @ApiQuery({ name: "kind", required: false, enum: ["CERTIFICATE", "BADGE"] })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query() query: V1ListDesignsQueryDto,
    @Res({ passthrough: true }) res: Response,
  ): Promise<CursorPaginatedResponseDto<DesignTemplateDto>> {
    const page = await this.designsService.listDesignsCursor(orgId, workspaceId, query);
    setNextPageLinkHeader(
      res,
      "/designs",
      {
        limit: query.limit,
        kind: query.kind,
      },
      page.nextCursor,
    );
    return page;
  }

  @Get(":id")
  @RequireScopes("designs:read")
  @ApiOperation({ summary: "Fetch a single visual design by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
  ): Promise<DesignTemplateDto> {
    return this.designsService.getDesign(orgId, workspaceId, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("designs:manage")
  @RequiresPlanLimit("designs", () => 1)
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({ summary: "Create a new Certificate or Digital Badge visual design" })
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateDesignDto,
  ): Promise<DesignTemplateDto> {
    return this.designsService.createDesign(orgId, workspaceId, dto);
  }

  @Patch(":id")
  @RequireScopes("designs:manage")
  @ApiOperation({ summary: "Update an existing visual design (kind is immutable)" })
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Body() dto: UpdateDesignDto,
  ): Promise<DesignTemplateDto> {
    return this.designsService.updateDesign(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireScopes("designs:manage")
  @ApiOperation({ summary: "Soft-delete a visual design and release workspace design quota" })
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
  ): Promise<{ deleted: true }> {
    return this.designsService.deleteDesign(orgId, workspaceId, id);
  }

  @Post(":id/preview")
  @HttpCode(HttpStatus.OK)
  @RequireScopes("designs:read")
  @ApiOperation({
    summary: "Render a deterministic zero-Chromium SVG, PNG, or PDF preview of a visual design",
  })
  async preview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Body() dto: PreviewDesignDto,
  ): Promise<DesignPreviewResponseDto> {
    const result = await this.designsService.previewDesign(orgId, workspaceId, id, dto);
    return result.json;
  }
}
