import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import {
  OrganizationRepository,
  type OrganizationRecord,
  type UserOrganizationSummary,
} from "../../database/repositories/organization.repository.js";
import {
  OrgMemberRepository,
  type OrgMemberWithUserAndRole,
} from "../../database/repositories/org-member.repository.js";
import type { RoleRecord } from "../../database/repositories/role.repository.js";
import { RolesService } from "../rbac/roles.service.js";
import type { SystemRoleKey } from "../rbac/rbac.constants.js";
import type { CreateOrganizationDto } from "../../dtos/organizations/create-org.dto.js";
import type { UpdateOrganizationDto } from "../../dtos/organizations/update-org.dto.js";

export interface OrganizationContext {
  organization: OrganizationRecord;
  role: RoleRecord;
  permissions: string[];
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly orgMemberRepository: OrgMemberRepository,
    private readonly rolesService: RolesService,
  ) {}

  async listUserOrganizations(userId: string): Promise<UserOrganizationSummary[]> {
    return this.organizationRepository.listActiveForUser(userId);
  }

  async createOrganization(
    userId: string,
    dto: CreateOrganizationDto,
  ): Promise<{
    organization: OrganizationRecord;
    defaultWorkspace: { id: string; name: string; slug: string; isDefault: boolean };
  }> {
    if (process.env.DISABLE_REGISTRATION?.trim() === "true") {
      const activeOrgCount = await this.organizationRepository.countActive();
      if (activeOrgCount > 0) {
        const isExistingOwner = await this.orgMemberRepository.hasAnyOwnerRole(userId);
        if (!isExistingOwner) {
          throw new ForbiddenException(
            "Organization creation is restricted when DISABLE_REGISTRATION=true.",
          );
        }
      }
    }

    const existingSlug = await this.organizationRepository.findAnyBySlug(dto.slug);
    if (existingSlug) {
      throw new ConflictException(`Organization slug "${dto.slug}" is already taken.`);
    }

    const ownerRole = await this.rolesService.getRequiredRoleByKey("OWNER");
    return this.organizationRepository.createWithDefaultWorkspaceAndOwner({
      name: dto.name.trim(),
      slug: dto.slug,
      logoUrl: dto.logoUrl ?? null,
      ownerUserId: userId,
      ownerRoleId: ownerRole.id,
    });
  }

  async getOrganizationContext(
    organizationId: string,
    userId: string,
  ): Promise<OrganizationContext> {
    const context = await this.orgMemberRepository.findActiveContext(organizationId, userId);
    if (!context) {
      throw new ForbiddenException("You do not have access to this organization.");
    }

    return {
      organization: context.organization,
      role: context.role,
      permissions: context.role.permissions,
    };
  }

  async updateOrganization(
    organizationId: string,
    dto: UpdateOrganizationDto,
  ): Promise<OrganizationRecord> {
    if (dto.slug) {
      const existingSlug = await this.organizationRepository.findAnyBySlug(dto.slug);
      if (existingSlug && existingSlug.id !== organizationId) {
        throw new ConflictException(`Organization slug "${dto.slug}" is already taken.`);
      }
    }

    return this.organizationRepository.updateActive(organizationId, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
      ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
    });
  }

  async softDeleteOrganization(organizationId: string): Promise<{ deleted: true }> {
    await this.organizationRepository.softDeleteWithWorkspaces(organizationId);
    return { deleted: true };
  }

  async listMembers(organizationId: string): Promise<OrgMemberWithUserAndRole[]> {
    return this.orgMemberRepository.listByOrganization(organizationId);
  }

  async updateMemberRole(
    organizationId: string,
    actorRoleKey: string,
    targetUserId: string,
    newRoleKey: SystemRoleKey,
  ): Promise<OrgMemberWithUserAndRole> {
    const targetMembership = await this.orgMemberRepository.findMembership(
      organizationId,
      targetUserId,
    );
    if (!targetMembership) {
      throw new NotFoundException("Organization member not found.");
    }

    this.rolesService.assertCanManageTargetRole(
      actorRoleKey,
      targetMembership.role.key,
      newRoleKey,
    );

    if (targetMembership.role.key === "OWNER" && newRoleKey !== "OWNER") {
      const ownerCount = await this.orgMemberRepository.countOwners(organizationId);
      if (ownerCount <= 1) {
        throw new BadRequestException("Cannot demote the last OWNER of an organization.");
      }
    }

    const newRole = await this.rolesService.getRequiredRoleByKey(newRoleKey);
    return this.orgMemberRepository.updateRole(organizationId, targetUserId, newRole.id);
  }

  async removeMember(
    organizationId: string,
    actorRoleKey: string,
    targetUserId: string,
  ): Promise<{ removed: true }> {
    const targetMembership = await this.orgMemberRepository.findMembership(
      organizationId,
      targetUserId,
    );
    if (!targetMembership) {
      throw new NotFoundException("Organization member not found.");
    }

    this.rolesService.assertCanManageTargetRole(actorRoleKey, targetMembership.role.key);

    if (targetMembership.role.key === "OWNER") {
      const ownerCount = await this.orgMemberRepository.countOwners(organizationId);
      if (ownerCount <= 1) {
        throw new BadRequestException("Cannot remove the last OWNER of an organization.");
      }
    }

    await this.orgMemberRepository.removeMemberAndWorkspaceMembers(organizationId, targetUserId);
    return { removed: true };
  }
}
