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
  UseGuards,
} from "@nestjs/common";
import { CreateCustomDomainDto, DomainsService } from "@credify/server";
import {
  AuthRateLimit,
  GetOrgId,
  RequireOrgPermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("orgs/current/domains")
@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
export class DomainsController {
  constructor(private readonly domainsService: DomainsService) {}

  @Get()
  @RequireOrgPermissions("org:domains:read")
  async listDomains(@GetOrgId() organizationId: string) {
    return this.domainsService.listDomains(organizationId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(PlanGateGuard)
  @RequireOrgPermissions("org:domains:manage")
  @RequiresPlanLimit("customDomains")
  async createDomain(@GetOrgId() organizationId: string, @Body() dto: CreateCustomDomainDto) {
    return this.domainsService.createDomain(organizationId, dto);
  }

  @Post(":id/verify")
  @HttpCode(HttpStatus.OK)
  @RequireOrgPermissions("org:domains:manage")
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "domains:verify", limit: 20, windowSeconds: 60 })
  async verifyDomain(
    @GetOrgId() organizationId: string,
    @Param("id", new ParseEntityIdPipe("dom")) id: string,
  ) {
    return this.domainsService.verifyDomain(organizationId, id);
  }

  @Patch(":id/primary")
  @RequireOrgPermissions("org:domains:manage")
  async setPrimaryDomain(
    @GetOrgId() organizationId: string,
    @Param("id", new ParseEntityIdPipe("dom")) id: string,
  ) {
    return this.domainsService.setPrimaryDomain(organizationId, id);
  }

  @Delete(":id")
  @RequireOrgPermissions("org:domains:manage")
  async deleteDomain(
    @GetOrgId() organizationId: string,
    @Param("id", new ParseEntityIdPipe("dom")) id: string,
    @Query("force") force?: string,
  ) {
    return this.domainsService.deleteDomain(organizationId, id, {
      force: force?.trim().toLowerCase() === "true",
    });
  }
}
