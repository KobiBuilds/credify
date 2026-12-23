import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Res,
  UseGuards,
} from "@nestjs/common";
import type { Response } from "express";
import type { DsarErasureResultDto, DsarRequestDto } from "@credify/helpers";
import {
  DsarEraseRequestDto,
  DsarExportRequestDto,
  PrivacyDsarService,
  type PublicUser,
} from "@credify/server";
import {
  AuthRateLimit,
  CurrentUser,
  GetOrgId,
  RequireOrgPermissions,
} from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("orgs/current/privacy/dsar")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
@RequireOrgPermissions("org:privacy:manage")
export class PrivacyDsarController {
  constructor(private readonly privacyDsarService: PrivacyDsarService) {}

  @Get()
  async listRequests(@GetOrgId() organizationId: string): Promise<{ items: DsarRequestDto[] }> {
    return this.privacyDsarService.listRequests(organizationId);
  }

  @Post("export")
  @HttpCode(HttpStatus.CREATED)
  async exportRecipientData(
    @GetOrgId() organizationId: string,
    @CurrentUser() user: PublicUser,
    @Body() dto: DsarExportRequestDto,
  ): Promise<DsarRequestDto> {
    return this.privacyDsarService.exportRecipientData(organizationId, user.id, dto.email);
  }

  @Get(":id/download")
  async downloadExport(
    @GetOrgId() organizationId: string,
    @Param("id", new ParseEntityIdPipe("dsr")) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, json } = await this.privacyDsarService.downloadExport(organizationId, id);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Cache-Control", "no-store");
    res.status(HttpStatus.OK).send(json);
  }

  @Post("erase")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "org:dsar-erase", limit: 5, windowSeconds: 60 })
  async eraseRecipientData(
    @GetOrgId() organizationId: string,
    @CurrentUser() user: PublicUser,
    @Body() dto: DsarEraseRequestDto,
  ): Promise<DsarErasureResultDto> {
    return this.privacyDsarService.eraseRecipientData(organizationId, user.id, dto);
  }
}
