import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from "@nestjs/common";
import type {
  AttachEndorsementResponseDto,
  DetachEndorsementResponseDto,
  OrgEndorsementsListResponseDto,
} from "@credify/helpers";
import {
  AttachEndorsementDto,
  CreateOrgInviteDto,
  CreateOrganizationDto,
  EndorsementsService,
  InviteTokenDto,
  OrgInvitesService,
  OrganizationsService,
  UpdateOrgBrandingDto,
  UpdateOrgMemberRoleDto,
  UpdateOrganizationDto,
  UploadOrgLogoDto,
  type OrganizationContext,
  type PublicUser,
} from "@credify/server";
import {
  AuthRateLimit,
  CurrentUser,
  GetOrgId,
  OrgContext,
  RequireOrgPermissions,
} from "../../common/decorators/auth.decorators.js";
import { RequiresPlanLimit } from "../../common/decorators/plan-limit.decorator.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../../common/guards/org-context.guard.js";
import { OrgRolesGuard } from "../../common/guards/org-roles.guard.js";
import { PlanGateGuard } from "../../common/guards/plan-gate.guard.js";
import { ParseEntityIdPipe } from "../../common/pipes/parse-entity-id.pipe.js";

@Controller("orgs")
export class OrganizationsController {
  constructor(
    private readonly organizationsService: OrganizationsService,
    private readonly orgInvitesService: OrgInvitesService,
    private readonly endorsementsService: EndorsementsService,
  ) {}

  @Get()
  @UseGuards(JwtAuthGuard)
  async listMyOrganizations(@CurrentUser() user: PublicUser) {
    return this.organizationsService.listUserOrganizations(user.id);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard)
  async createOrganization(@CurrentUser() user: PublicUser, @Body() dto: CreateOrganizationDto) {
    return this.organizationsService.createOrganization(user.id, dto);
  }

  @Get("current")
  @UseGuards(JwtAuthGuard, OrgContextGuard)
  getCurrentOrganization(@OrgContext() ctx: OrganizationContext) {
    return ctx;
  }

  @Patch("current")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:update")
  async updateCurrentOrganization(
    @GetOrgId() organizationId: string,
    @Body() dto: UpdateOrganizationDto,
  ) {
    return this.organizationsService.updateOrganization(organizationId, dto);
  }

  @Get("current/branding")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:read")
  async getCurrentOrganizationBranding(@GetOrgId() organizationId: string) {
    return this.organizationsService.getBranding(organizationId);
  }

  @Patch("current/branding")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:update")
  async updateCurrentOrganizationBranding(
    @GetOrgId() organizationId: string,
    @Body() dto: UpdateOrgBrandingDto,
  ) {
    return this.organizationsService.updateBranding(organizationId, dto);
  }

  @Post("current/branding/logo")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:update")
  async uploadCurrentOrganizationBrandingLogo(
    @GetOrgId() organizationId: string,
    @Body() dto: UploadOrgLogoDto,
  ) {
    return this.organizationsService.uploadBrandingLogo(organizationId, dto);
  }

  @Get("current/endorsements")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:read")
  async listCurrentOrganizationEndorsements(
    @GetOrgId() organizationId: string,
  ): Promise<OrgEndorsementsListResponseDto> {
    return this.endorsementsService.listOrgEndorsements(organizationId);
  }

  @Post("current/endorsements")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:update")
  async attachCurrentOrganizationEndorsement(
    @GetOrgId() organizationId: string,
    @Body() dto: AttachEndorsementDto,
  ): Promise<AttachEndorsementResponseDto> {
    return this.endorsementsService.attachOrgEndorsement(organizationId, dto.endorsement);
  }

  @Delete("current/endorsements/:attachmentId")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:update")
  async detachCurrentOrganizationEndorsement(
    @GetOrgId() organizationId: string,
    @Param("attachmentId", ParseUUIDPipe) attachmentId: string,
  ): Promise<DetachEndorsementResponseDto> {
    return this.endorsementsService.detachOrgEndorsement(organizationId, attachmentId);
  }

  @Delete("current")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:delete")
  async deleteCurrentOrganization(@GetOrgId() organizationId: string) {
    return this.organizationsService.softDeleteOrganization(organizationId);
  }

  @Get("current/members")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:members:read")
  async listCurrentOrgMembers(@GetOrgId() organizationId: string) {
    return this.organizationsService.listMembers(organizationId);
  }

  @Patch("current/members/:userId")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:members:manage")
  async updateCurrentOrgMemberRole(
    @OrgContext() ctx: OrganizationContext,
    @Param("userId", new ParseEntityIdPipe("usr")) userId: string,
    @Body() dto: UpdateOrgMemberRoleDto,
  ) {
    return this.organizationsService.updateMemberRole(
      ctx.organization.id,
      ctx.permissions,
      userId,
      dto.roleKey,
    );
  }

  @Delete("current/members/:userId")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:members:manage")
  async removeCurrentOrgMember(
    @OrgContext() ctx: OrganizationContext,
    @Param("userId", new ParseEntityIdPipe("usr")) userId: string,
  ) {
    return this.organizationsService.removeMember(ctx.organization.id, ctx.permissions, userId);
  }

  @Get("current/invites")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:invites:manage")
  async listCurrentOrgInvites(@GetOrgId() organizationId: string) {
    return this.orgInvitesService.listPendingInvites(organizationId);
  }

  @Post("current/invites")
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard, PlanGateGuard)
  @RequireOrgPermissions("org:invites:manage")
  @RequiresPlanLimit("members")
  async createCurrentOrgInvite(
    @CurrentUser() user: PublicUser,
    @OrgContext() ctx: OrganizationContext,
    @Body() dto: CreateOrgInviteDto,
  ) {
    return this.orgInvitesService.createInvite(ctx.organization.id, user.id, ctx.permissions, dto);
  }

  @Delete("current/invites/:inviteId")
  @UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)
  @RequireOrgPermissions("org:invites:manage")
  async revokeCurrentOrgInvite(
    @GetOrgId() organizationId: string,
    @Param("inviteId", new ParseEntityIdPipe("ogi")) inviteId: string,
  ) {
    return this.orgInvitesService.revokeInvite(organizationId, inviteId);
  }

  @Post("invites/inspect")
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthRateLimitGuard)
  @AuthRateLimit({ bucket: "org:invite-inspect", limit: 30, windowSeconds: 60 })
  async inspectInvite(@Body() dto: InviteTokenDto) {
    return this.orgInvitesService.inspectInvite(dto.token);
  }

  @Post("invites/accept")
  @HttpCode(HttpStatus.OK)
  @UseGuards(JwtAuthGuard)
  async acceptInvite(@CurrentUser() user: PublicUser, @Body() dto: InviteTokenDto) {
    return this.orgInvitesService.acceptInvite(dto.token, user);
  }
}
