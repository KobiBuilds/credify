import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from "@nestjs/common";
import type { OrganizationDidSummaryDto, PublicOrganizationKeyDto } from "@credify/helpers";
import {
  ImportByokKeyDto,
  RevokeOrgKeyDto,
  RotateOrgKeyDto,
  SigningKeyService,
} from "@credify/server";
import { GetOrgId, RequireOrgPermissions } from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";

@Controller("orgs/current/keys")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
export class OrgKeysController {
  constructor(private readonly signingKeyService: SigningKeyService) {}

  @Get()
  @RequireOrgPermissions("org:keys:read")
  async listKeys(@GetOrgId() orgId: string): Promise<OrganizationDidSummaryDto> {
    return this.signingKeyService.listOrganizationKeys(orgId);
  }

  @Post("rotate")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:keys:manage")
  async rotateKey(
    @GetOrgId() orgId: string,
    @Body() dto: RotateOrgKeyDto,
  ): Promise<PublicOrganizationKeyDto> {
    return this.signingKeyService.rotateKey(orgId, dto.keyFragment, dto.algorithm ?? "Ed25519");
  }

  @Post("import")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:keys:manage")
  async importByokKey(
    @GetOrgId() orgId: string,
    @Body() dto: ImportByokKeyDto,
  ): Promise<PublicOrganizationKeyDto> {
    return this.signingKeyService.importByokKey(orgId, dto);
  }

  @Post(":keyId/revoke")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:keys:manage")
  async revokeKey(
    @GetOrgId() orgId: string,
    @Param("keyId") keyId: string,
    @Body() dto: RevokeOrgKeyDto,
  ): Promise<{
    revokedKey: PublicOrganizationKeyDto;
    replacementKey?: PublicOrganizationKeyDto;
  }> {
    return this.signingKeyService.revokeKey(orgId, keyId, dto.reason);
  }
}
