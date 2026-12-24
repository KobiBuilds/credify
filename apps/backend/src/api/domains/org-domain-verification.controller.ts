import { Body, Controller, Get, HttpCode, HttpStatus, Post, Req, UseGuards } from "@nestjs/common";
import type {
  InitOrgDomainVerificationResponseDto,
  OrgDomainVerificationStatusDto,
} from "@credify/helpers";
import { InitOrgDomainVerificationDto, OrgDomainVerificationService } from "@credify/server";
import {
  AuthRateLimit,
  GetOrgId,
  RequireOrgPermissions,
} from "../../common/decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import type { AuthenticatedRequest } from "../../common/types/request-context.js";

@Controller("orgs/current/domain-verification")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
export class OrgDomainVerificationController {
  constructor(private readonly orgDomainVerificationService: OrgDomainVerificationService) {}

  @Get()
  @RequireOrgPermissions("org:domains:read")
  async getStatus(
    @GetOrgId() organizationId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<OrgDomainVerificationStatusDto> {
    const canManage = Boolean(req.orgContext?.permissions?.includes("org:domains:manage"));
    return this.orgDomainVerificationService.getStatus(organizationId, canManage);
  }

  @Post("init")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:domains:manage")
  async initVerification(
    @GetOrgId() organizationId: string,
    @Body() dto: InitOrgDomainVerificationDto,
  ): Promise<InitOrgDomainVerificationResponseDto> {
    return this.orgDomainVerificationService.initVerification(organizationId, dto.domain);
  }

  @Post("verify")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:domains:manage")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "orgs:domain-verify", limit: 10, windowSeconds: 60 })
  async verifyDomain(@GetOrgId() organizationId: string): Promise<OrgDomainVerificationStatusDto> {
    return this.orgDomainVerificationService.verifyDomain(organizationId);
  }
}
