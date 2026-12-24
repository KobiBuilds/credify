import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { PrismaService } from "../../database/prisma.service.js";
import {
  WorkspaceRepository,
  type WorkspaceRecord,
} from "../../database/repositories/workspace.repository.js";
import {
  WorkspaceMemberRepository,
  type WorkspaceMemberWithUser,
} from "../../database/repositories/workspace-member.repository.js";
import { OrgMemberRepository } from "../../database/repositories/org-member.repository.js";
import { BillingService } from "../billing/billing.service.js";
import { RolesService } from "../rbac/roles.service.js";
import {
  SYSTEM_ROLES,
  isOrgAdminRole,
  isSystemRoleKey,
  type Permission,
} from "../rbac/rbac.constants.js";
import type { CreateWorkspaceDto } from "../../dtos/workspaces/create-workspace.dto.js";
import type { UpdateWorkspaceDto } from "../../dtos/workspaces/update-workspace.dto.js";
import type { AddWorkspaceMemberDto } from "../../dtos/workspaces/add-workspace-member.dto.js";

export interface VisibleWorkspaceSummary extends WorkspaceRecord {
  role: string;
}

export interface WorkspaceContext {
  workspace: WorkspaceRecord;
  effectiveRoleKey: string;
  permissions: Permission[];
}

export interface WorkspaceMemberSummary extends WorkspaceMemberWithUser {
  effectiveRoleKey: string;
}

@Injectable()
export class WorkspacesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly workspaceRepository: WorkspaceRepository,
    private readonly workspaceMemberRepository: WorkspaceMemberRepository,
    private readonly orgMemberRepository: OrgMemberRepository,
    private readonly rolesService: RolesService,
    private readonly billingService: BillingService,
  ) {}

  async listWorkspaces(
    organizationId: string,
    userId: string,
    orgRoleKey: string,
  ): Promise<VisibleWorkspaceSummary[]> {
    const isAdmin = isOrgAdminRole(orgRoleKey);
    const visible = await this.workspaceRepository.listVisibleForUser(
      organizationId,
      userId,
      isAdmin,
    );

    return visible.map(({ memberRole, ...workspace }) => ({
      ...workspace,
      role: isAdmin ? orgRoleKey : (memberRole?.key ?? orgRoleKey),
    }));
  }

  async createWorkspace(organizationId: string, dto: CreateWorkspaceDto): Promise<WorkspaceRecord> {
    return this.prisma.$transaction(async (tx) => {
      await this.billingService.assertWorkspaceCreationQuotaTx(tx, organizationId);

      const existingSlug = await this.workspaceRepository.findActiveBySlugInOrg(
        organizationId,
        dto.slug,
        tx,
      );
      if (existingSlug) {
        throw new ConflictException(
          `Workspace slug "${dto.slug}" already exists in this organization.`,
        );
      }

      return this.workspaceRepository.create(
        {
          organizationId,
          name: dto.name.trim(),
          slug: dto.slug,
          isDefault: false,
        },
        tx,
      );
    });
  }

  private async resolvePermissionsForRole(
    roleKey: string,
    explicitPermissions?: readonly string[],
  ): Promise<Permission[]> {
    if (explicitPermissions && explicitPermissions.length > 0) {
      return [...explicitPermissions] as Permission[];
    }
    if (isSystemRoleKey(roleKey)) {
      return [...SYSTEM_ROLES[roleKey].permissions];
    }
    try {
      const role = await this.rolesService.getRequiredRoleByKey(roleKey);
      return [...role.permissions] as Permission[];
    } catch {
      return [];
    }
  }

  async resolveWorkspaceContext(
    organizationId: string,
    workspaceId: string,
    userId: string,
    orgRoleKey: string,
    orgRolePermissions?: readonly string[],
  ): Promise<WorkspaceContext> {
    const workspace = await this.workspaceRepository.findActiveByIdInOrg(
      organizationId,
      workspaceId,
    );
    if (!workspace) {
      throw new ForbiddenException("You do not have access to this workspace.");
    }

    if (isOrgAdminRole(orgRoleKey)) {
      return {
        workspace,
        effectiveRoleKey: orgRoleKey,
        permissions: await this.resolvePermissionsForRole(orgRoleKey, orgRolePermissions),
      };
    }

    const membership = await this.workspaceMemberRepository.findMembership(workspaceId, userId);
    if (!membership) {
      throw new ForbiddenException("You do not have access to this workspace.");
    }

    const effectiveRoleKey = membership.role?.key ?? orgRoleKey;
    const explicitPermissions = membership.role?.permissions ?? orgRolePermissions;

    return {
      workspace,
      effectiveRoleKey,
      permissions: await this.resolvePermissionsForRole(effectiveRoleKey, explicitPermissions),
    };
  }

  async updateWorkspace(
    organizationId: string,
    workspaceId: string,
    dto: UpdateWorkspaceDto,
  ): Promise<WorkspaceRecord> {
    const existing = await this.workspaceRepository.findActiveByIdInOrg(
      organizationId,
      workspaceId,
    );
    if (!existing) {
      throw new NotFoundException("Workspace not found.");
    }

    if (dto.slug && dto.slug !== existing.slug) {
      const conflict = await this.workspaceRepository.findActiveBySlugInOrg(
        organizationId,
        dto.slug,
      );
      if (conflict && conflict.id !== workspaceId) {
        throw new ConflictException(
          `Workspace slug "${dto.slug}" already exists in this organization.`,
        );
      }
    }

    return this.workspaceRepository.update(organizationId, workspaceId, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
    });
  }

  async softDeleteWorkspace(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.workspaceRepository.findActiveByIdInOrg(
      organizationId,
      workspaceId,
    );
    if (!existing) {
      throw new NotFoundException("Workspace not found.");
    }

    const activeCount = await this.workspaceRepository.countActiveInOrg(organizationId);
    if (activeCount <= 1) {
      throw new BadRequestException("Cannot delete the last active workspace in an organization.");
    }

    await this.workspaceRepository.softDeleteAndPromoteDefaultIfNeeded(
      organizationId,
      workspaceId,
      existing.isDefault,
    );

    return { deleted: true };
  }

  async listWorkspaceMembers(
    organizationId: string,
    workspaceId: string,
  ): Promise<WorkspaceMemberSummary[]> {
    const [workspaceMembers, orgMembers] = await Promise.all([
      this.workspaceMemberRepository.listByWorkspace(workspaceId),
      this.orgMemberRepository.listByOrganization(organizationId),
    ]);

    const orgRoleByUserId = new Map<string, string>(
      orgMembers.map((member) => [member.userId, member.role.key]),
    );

    return workspaceMembers.map((member) => ({
      ...member,
      effectiveRoleKey: member.role?.key ?? orgRoleByUserId.get(member.userId) ?? "VIEWER",
    }));
  }

  async addWorkspaceMember(
    organizationId: string,
    workspaceId: string,
    actorRoleKey: string,
    dto: AddWorkspaceMemberDto,
  ): Promise<WorkspaceMemberSummary> {
    if (dto.roleKey) {
      this.rolesService.assertCanManageTargetRole(actorRoleKey, null, dto.roleKey);
    }

    const orgMembership = await this.orgMemberRepository.findMembership(organizationId, dto.userId);
    if (!orgMembership) {
      throw new BadRequestException(
        "User must be a member of the organization before being added to a workspace.",
      );
    }

    let roleId: string | null = null;
    if (dto.roleKey) {
      const role = await this.rolesService.getRequiredRoleByKey(dto.roleKey);
      roleId = role.id;
    }

    const member = await this.workspaceMemberRepository.upsertMember({
      workspaceId,
      userId: dto.userId,
      roleId,
    });

    return {
      ...member,
      effectiveRoleKey: member.role?.key ?? orgMembership.role.key,
    };
  }

  async removeWorkspaceMember(
    organizationId: string,
    workspaceId: string,
    targetUserId: string,
  ): Promise<{ removed: true }> {
    const workspace = await this.workspaceRepository.findActiveByIdInOrg(
      organizationId,
      workspaceId,
    );
    if (!workspace) {
      throw new NotFoundException("Workspace not found.");
    }

    const removed = await this.workspaceMemberRepository.removeMember(workspaceId, targetUserId);
    if (!removed) {
      throw new NotFoundException("Workspace member not found.");
    }

    return { removed: true };
  }
}
