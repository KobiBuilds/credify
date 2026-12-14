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
  UseGuards,
  UseInterceptors,
} from "@nestjs/common";
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiTags } from "@nestjs/swagger";
import type {
  AttachEndorsementResponseDto,
  CredentialTemplateDto,
  DetachEndorsementResponseDto,
  TemplatePreviewResponseDto,
} from "@credify/helpers";
import {
  AttachEndorsementDto,
  CreateTemplateDto,
  EndorsementsService,
  PreviewTemplateDto,
  TemplatesService,
  UpdateTemplateDto,
} from "@credify/server";
import { GetOrgId, GetWorkspaceId } from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { RequireScopes } from "../../common/decorators/scopes.decorator.js";
import { CombinedAuthGuard } from "../../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../../common/guards/idempotency.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ScopesGuard } from "../../common/guards/scopes.guard.js";
import { CredifyVersionInterceptor } from "../../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../../common/interceptors/idempotency.interceptor.js";

@ApiTags("Templates")
@ApiBearerAuth()
@ApiHeader({ name: "Credify-Version", required: false })
@Controller("v1/templates")
@UseGuards(CombinedAuthGuard, ScopesGuard)
@UseInterceptors(CredifyVersionInterceptor)
export class V1TemplatesController {
  constructor(
    private readonly templatesService: TemplatesService,
    private readonly endorsementsService: EndorsementsService,
  ) {}

  @Get()
  @RequireScopes("templates:read")
  @ApiOperation({ summary: "List active credential templates in the workspace" })
  async list(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
  ): Promise<{ items: CredentialTemplateDto[] }> {
    return this.templatesService.listTemplates(orgId, workspaceId);
  }

  @Get(":id")
  @RequireScopes("templates:read")
  @ApiOperation({ summary: "Fetch a single credential template by ID" })
  async getById(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.getTemplate(orgId, workspaceId, id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)
  @UseInterceptors(IdempotencyInterceptor)
  @RequireScopes("templates:manage")
  @RequiresPlanLimit("templates", () => 1)
  @ApiHeader({
    name: "Idempotency-Key",
    required: false,
    description: "24-hour idempotency key (1–128 URL-safe chars).",
  })
  @ApiOperation({ summary: "Create a new credential template in the workspace" })
  async create(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Body() dto: CreateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.createTemplate(orgId, workspaceId, dto);
  }

  @Patch(":id")
  @RequireScopes("templates:manage")
  @ApiOperation({ summary: "Update an existing credential template in the workspace" })
  async update(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: UpdateTemplateDto,
  ): Promise<CredentialTemplateDto> {
    return this.templatesService.updateTemplate(orgId, workspaceId, id, dto);
  }

  @Delete(":id")
  @RequireScopes("templates:manage")
  @ApiOperation({ summary: "Soft-delete a credential template and release template quota" })
  async remove(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
  ): Promise<{ deleted: true }> {
    return this.templatesService.deleteTemplate(orgId, workspaceId, id);
  }

  @Post(":id/endorsements")
  @HttpCode(HttpStatus.CREATED)
  @RequireScopes("templates:manage")
  @ApiOperation({
    summary: "Verify and attach a signed OB 3.0 EndorsementCredential to a template Achievement",
  })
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
  @RequireScopes("templates:manage")
  @ApiOperation({ summary: "Detach an attached EndorsementCredential from a template" })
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
  @RequireScopes("templates:read")
  @ApiOperation({
    summary: "Render a deterministic zero-Chromium SVG, PNG, or PDF preview of a template",
  })
  async preview(
    @GetOrgId() orgId: string,
    @GetWorkspaceId() workspaceId: string,
    @Param("id") id: string,
    @Body() dto: PreviewTemplateDto,
  ): Promise<TemplatePreviewResponseDto> {
    const result = await this.templatesService.previewTemplate(orgId, workspaceId, id, dto);
    return result.json;
  }
}
