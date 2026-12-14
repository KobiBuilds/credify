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
} from "@nestjs/common";
import type { Response } from "express";
import type {
  AttachEndorsementResponseDto,
  CredentialTemplateDto,
  DetachEndorsementResponseDto,
} from "@credify/helpers";
import {
  AttachEndorsementDto,
  CreateTemplateDto,
  EndorsementsService,
  PreviewTemplateDto,
  TemplatesService,
  UpdateTemplateDto,
} from "@credify/server";
import {
  GetOrgId,
  GetWorkspaceId,
  RequireWorkspacePermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { WorkspaceContextGuard } from "../../common/guards/workspace-context.guard.js";
import { WorkspaceRolesGuard } from "../../common/guards/workspace-roles.guard.js";

@Controller("templates")
@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)
export class TemplatesController {
  constructor(
    private readonly templatesService: TemplatesService,
    private readonly endorsementsService: EndorsementsService,
  ) {}

  @Get()
  @RequireWorkspacePermissions("workspace:templates:read")
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: CredentialTemplateDto[] }> {
    return this.templatesService.listTemplates(orgId, workspaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireWorkspacePermissions("workspace:templates:manage")
  @RequiresPlanLimit("templates")
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.createTemplate(orgId, workspaceId, dto);
  }

  @Get(":id")
  @RequireWorkspacePermissions("workspace:templates:read")
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.getTemplate(orgId, workspaceId, id);
  }

  @Patch(":id")
  @RequireWorkspacePermissions("workspace:templates:manage")
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: UpdateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.updateTemplate(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireWorkspacePermissions("workspace:templates:manage")
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
  ): Promise<{ deleted: true }> {
    return this.templatesService.deleteTemplate(orgId, workspaceId, id);
  }

  @Post(":id/endorsements")
  @HttpCode(HttpStatus.CREATED)
  @RequireWorkspacePermissions("workspace:templates:manage")
  async attachEndorsement(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: AttachEndorsementDto,
  ): Promise<AttachEndorsementResponseDto> {
    return this.endorsementsService.attachTemplateEndorsement(
      orgId,
      workspaceId,
      id,
      dto.endorsement,
    );
  }

  @Delete(":id/endorsements/:attachmentId")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:templates:manage")
  async detachEndorsement(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Param("attachmentId") attachmentId: string,
  ): Promise<DetachEndorsementResponseDto> {
    return this.endorsementsService.detachTemplateEndorsement(orgId, workspaceId, id, attachmentId);
  }

  @Post(":id/preview")
  @HttpCode(HttpStatus.OK)
  @RequireWorkspacePermissions("workspace:templates:read")
  async preview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: PreviewTemplateDto,
    @Query("raw") raw: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const result = await this.templatesService.previewTemplate(orgId, workspaceId, id, dto);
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
