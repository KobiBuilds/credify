import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type {
  DesignStarterCatalogItemDto,
  DesignTemplateDto,
  UploadDesignAssetResponseDto,
} from "@credify/helpers";
import {
  CloneDesignDto,
  CreateDesignDto,
  DesignsService,
  PreviewDesignDto,
  UpdateDesignDto,
  UploadDesignAssetDto,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRateLimitGuard } from "../../common/guards/org-rate-limit.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";
import { matchesIfNoneMatch } from "../../common/utils/http-cache.util.js";

@Controller("designs")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class DesignsController {
  constructor(private readonly designsService: DesignsService) {}

  @Get("starters")
  @RequireWorkspacePermissions("workspace:designs:read")
  listStarters(): { items: DesignStarterCatalogItemDto[] } {
    return this.designsService.listStarters();
  }

  @Get("starters/:key/preview")
  @RequireWorkspacePermissions("workspace:designs:read")
  async getStarterPreview(
    @GetOrgId() orgId: string,
    @Param("key") key: string,
    @Query("tintMode") tintMode: string | undefined,
    @Query("accentColorHex") accentColorHex: string | undefined,
    @Query("thumb") thumb: string | undefined,
    @Headers("accept") accept: string | undefined,
    @Headers("if-none-match") ifNoneMatch: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const preferWebp = typeof accept === "string" && accept.toLowerCase().includes("image/webp");
    const normalizedTintMode = tintMode?.trim().toUpperCase();
    const isImmutableTint = normalizedTintMode === "CUSTOM" || normalizedTintMode === "ORIGINAL";
    const result = await this.designsService.getStarterPreviewPng(
      orgId,
      key,
      tintMode,
      accentColorHex,
      thumb === "true",
      preferWebp,
    );
    res
      .vary("x-credify-org")
      .vary("Accept")
      .setHeader("Cache-Control", isImmutableTint ? "private, max-age=3600" : "private, no-cache")
      .setHeader("X-Content-Type-Options", "nosniff");

    if (result.etag) {
      res.setHeader("ETag", result.etag);
      if (matchesIfNoneMatch(ifNoneMatch, result.etag)) {
        res.status(304).end();
        return;
      }
    }

    res.status(200).setHeader("Content-Type", result.contentType).send(result.body);
  }

  @Post("assets")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(OrgRateLimitGuard)
  @RequireWorkspacePermissions("workspace:designs:manage")
  async uploadAsset(
    @GetOrgId() orgId: string,
    @Body() dto: UploadDesignAssetDto,
  ): Promise<UploadDesignAssetResponseDto> {
    return this.designsService.uploadDesignAsset(orgId, dto);
  }

  @Get()
  @RequireWorkspacePermissions("workspace:designs:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Query("kind") kind?: string,
  ): Promise<{ items: DesignTemplateDto[] }> {
    return this.designsService.listDesigns(orgId, workspaceId, kind);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:designs:manage")
  @RequiresPlanLimit("designs")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateDesignDto,
  ): Promise<DesignTemplateDto> {
    return this.designsService.createDesign(orgId, workspaceId, dto);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:designs:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
  ): Promise<DesignTemplateDto> {
    return this.designsService.getDesign(orgId, workspaceId, id);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:designs:manage")
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Body() dto: UpdateDesignDto,
  ): Promise<DesignTemplateDto> {
    return this.designsService.updateDesign(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireWorkspacePermissions("workspace:designs:manage")
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
  ): Promise<{ deleted: true }> {
    return this.designsService.deleteDesign(orgId, workspaceId, id);
  }

  @Post(":id/clone")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:designs:manage")
  @RequiresPlanLimit("designs")
  async clone(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Body() dto: CloneDesignDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<DesignTemplateDto> {
    return this.designsService.cloneDesign(orgId, workspaceId, id, dto, {
      actorUserId: req.user?.id ?? null,
    });
  }

  @Post(":id/preview")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:designs:read")
  async preview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id", new ParseEntityIdPipe("dsn")) id: string,
    @Body() dto: PreviewDesignDto,
    @Query("raw") raw: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.designsService.previewDesign(orgId, workspaceId, id, dto);
    if (raw === "true") {
      res
        .status(200)
        .setHeader("Content-Type", result.contentType)
        .setHeader("X-Content-Type-Options", "nosniff");
      if (result.contentType.startsWith("image/svg+xml")) {
        res.setHeader(
          "Content-Security-Policy",
          "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        );
      }
      res.send(result.rawBuffer);
      return;
    }

    res.status(200).json(result.json);
  }
}
