import { Body, Controller, Get, HttpCode, HttpStatus, Post, Put, UseGuards } from "@nestjs/common";
import {
  InitOrgSesDkimDto,
  OrgEmailService,
  RevertOrgEmailDto,
  TestOrgSmtpDto,
  UpsertOrgSmtpConfigDto,
} from "@credify/server";
import {
  AuthRateLimit,
  GetOrgId,
  RequireOrgPermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresEntitlement } from "../../common/decorators/plan-limit.decorator.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";

@Controller("orgs/current/email-config")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
export class OrgEmailController {
  constructor(private readonly orgEmailService: OrgEmailService) {}

  @Get()
  @RequireOrgPermissions("org:email:read")
  async getConfig(@GetOrgId() organizationId: string) {
    return this.orgEmailService.getConfig(organizationId);
  }

  @Put("smtp")
  @RequireOrgPermissions("org:email:manage")
  @UseGuards(PlanGateGuard)
  @RequiresEntitlement("customEmail")
  async upsertSmtpConfig(@GetOrgId() organizationId: string, @Body() dto: UpsertOrgSmtpConfigDto) {
    return this.orgEmailService.upsertSmtpConfig(organizationId, dto);
  }

  @Post("smtp/test")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:email:manage")
  @UseGuards(PlanGateGuard, AuthRateLimitGuard)
  @RequiresEntitlement("customEmail")
  @AuthRateLimit({ bucket: "email-config:smtp-test", limit: 10, windowSeconds: 60 })
  async testSmtpConfig(@GetOrgId() organizationId: string, @Body() dto: TestOrgSmtpDto) {
    return this.orgEmailService.testSmtpConfig(organizationId, dto);
  }

  @Post("ses/init")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:email:manage")
  @UseGuards(PlanGateGuard, AuthRateLimitGuard)
  @RequiresEntitlement("customEmail")
  @AuthRateLimit({ bucket: "email-config:ses-init", limit: 10, windowSeconds: 60 })
  async initSesDkim(@GetOrgId() organizationId: string, @Body() dto: InitOrgSesDkimDto) {
    return this.orgEmailService.initSesDkim(organizationId, dto);
  }

  @Post("ses/verify")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:email:manage")
  @UseGuards(PlanGateGuard, AuthRateLimitGuard)
  @RequiresEntitlement("customEmail")
  @AuthRateLimit({ bucket: "email-config:ses-verify", limit: 20, windowSeconds: 60 })
  async verifySesDkim(@GetOrgId() organizationId: string) {
    return this.orgEmailService.verifySesDkim(organizationId);
  }

  @Post("revert-default")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:email:manage")
  async revertToDefault(@GetOrgId() organizationId: string, @Body() dto: RevertOrgEmailDto) {
    return this.orgEmailService.revertToDefault(organizationId, dto);
  }
}
