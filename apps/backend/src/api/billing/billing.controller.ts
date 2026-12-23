import { Body, Controller, Get, HttpCode, HttpStatus, Post, UseGuards } from "@nestjs/common";
import {
  BillingService,
  CreateBillingCheckoutDto,
  CreateBillingPortalDto,
  CreateCreditPackCheckoutDto,
} from "@credify/server";
import { GetOrgId, RequireOrgPermissions } from "../../common/decorators/auth.decorators.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";

@Controller("orgs/current/billing")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
export class BillingController {
  constructor(private readonly billingService: BillingService) {}

  @Get()
  @RequireOrgPermissions("org:billing:read")
  async getCurrentBilling(@GetOrgId() organizationId: string) {
    return this.billingService.getBillingSummary(organizationId);
  }

  @Post("checkout")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:billing:manage")
  async createCheckoutSession(
    @GetOrgId() organizationId: string,
    @Body() dto: CreateBillingCheckoutDto,
  ) {
    return this.billingService.createCheckoutSession(organizationId, dto);
  }

  @Post("credit-packs/checkout")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:billing:manage")
  async createCreditPackCheckoutSession(
    @GetOrgId() organizationId: string,
    @Body() dto: CreateCreditPackCheckoutDto,
  ) {
    return this.billingService.createCreditPackCheckoutSession(organizationId, dto);
  }

  @Post("portal")
  @HttpCode(HttpStatus.CREATED)
  @RequireOrgPermissions("org:billing:manage")
  async createPortalSession(
    @GetOrgId() organizationId: string,
    @Body() dto: CreateBillingPortalDto,
  ) {
    return this.billingService.createPortalSession(organizationId, dto);
  }
}
