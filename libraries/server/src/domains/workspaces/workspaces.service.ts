import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { BRAND_HEX_COLOR_REGEX } from "@credify/helpers";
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
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";
import { RolesService } from "../rbac/roles.service.js";
import {
  SYSTEM_ROLES,
  hasImplicitAllWorkspaceAccess,
  isSystemRoleKey,
  type Permission,
} from "../rbac/rbac.constants.js";
import type { CreateWorkspaceDto } from "../../dtos/workspaces/create-workspace.dto.js";
import type { UpdateWorkspaceDto } from "../../dtos/workspaces/update-workspace.dto.js";
import type { AddWorkspaceMemberDto } from "../../dtos/workspaces/add-workspace-member.dto.js";

const BCP47_LOCALE_REGEX = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

function resolveActorPermissions(
  actorPermissionsOrRoleKey: readonly string[] | string,
): readonly string[] {
  if (typeof actorPermissionsOrRoleKey !== "string") {
    return actorPermissionsOrRoleKey;
  }
  return isSystemRoleKey(actorPermissionsOrRoleKey)
    ? SYSTEM_ROLES[actorPermissionsOrRoleKey].permissions
    : [];
}

function validateWorkspaceBrandingUrl(
  fieldName: string,
  value: string,
  allowInternalPublicStorage: boolean,
): string {
  const trimmed = value.trim();
  if (trimmed.length > 2048) {
    throw new BadRequestException(`${fieldName} must be at most 2048 characters.`);
  }

  if (
    allowInternalPublicStorage &&
    (trimmed.startsWith("/api/storage/public/") || trimmed.startsWith("/api/public/orgs/"))
  ) {
    if (trimmed.includes("..") || /[\r\n\0]/.test(trimmed)) {
      throw new BadRequestException(`${fieldName} contains an invalid storage path.`);
    }
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${fieldName} must be a valid https:// URL.`);
  }

  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  if (parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:")) {
    return trimmed;
  }

  throw new BadRequestException(
    allowHttp ? `${fieldName} must use https:// or http://.` : `${fieldName} must use https://.`,
  );
}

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
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
  ) {}

  async listWorkspaces(
    organizationId: string,
    userId: string,
    orgRoleKey: string,
    orgRolePermissions?: readonly string[],
  ): Promise<VisibleWorkspaceSummary[]> {
    const resolvedPermissions = await this.resolvePermissionsForRole(
      orgRoleKey,
      orgRolePermissions,
      organizationId,
    );
    const hasAllAccess = hasImplicitAllWorkspaceAccess(resolvedPermissions);
    const visible = await this.workspaceRepository.listVisibleForUser(
      organizationId,
      userId,
      hasAllAccess,
    );

    return visible.map(({ memberRole, ...workspace }) => ({
      ...workspace,
      role: hasAllAccess ? orgRoleKey : (memberRole?.key ?? orgRoleKey),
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
    organizationId?: string | null,
  ): Promise<Permission[]> {
    if (explicitPermissions !== undefined) {
      return [...explicitPermissions] as Permission[];
    }
    if (isSystemRoleKey(roleKey)) {
      return [...SYSTEM_ROLES[roleKey].permissions];
    }
    try {
      const role = await this.rolesService.getRequiredRoleByKey(roleKey, organizationId);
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

    const orgPerms = await this.resolvePermissionsForRole(
      orgRoleKey,
      orgRolePermissions,
      organizationId,
    );
    if (hasImplicitAllWorkspaceAccess(orgPerms)) {
      return {
        workspace,
        effectiveRoleKey: orgRoleKey,
        permissions: orgPerms,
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
      permissions: await this.resolvePermissionsForRole(
        effectiveRoleKey,
        explicitPermissions,
        organizationId,
      ),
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

    const patch: Parameters<WorkspaceRepository["update"]>[2] = {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
    };

    if (dto.displayName !== undefined) {
      patch.displayName = dto.displayName === null ? null : dto.displayName.trim().slice(0, 120);
    }
    if (dto.logoUrl !== undefined) {
      patch.logoUrl =
        dto.logoUrl === null ? null : validateWorkspaceBrandingUrl("logoUrl", dto.logoUrl, true);
    }
    if (dto.faviconUrl !== undefined) {
      patch.faviconUrl =
        dto.faviconUrl === null
          ? null
          : validateWorkspaceBrandingUrl("faviconUrl", dto.faviconUrl, true);
    }
    if (dto.issuerWebsiteUrl !== undefined) {
      patch.issuerWebsiteUrl =
        dto.issuerWebsiteUrl === null
          ? null
          : validateWorkspaceBrandingUrl("issuerWebsiteUrl", dto.issuerWebsiteUrl, false);
    }
    if (dto.brandPrimaryColor !== undefined) {
      if (dto.brandPrimaryColor === null) {
        patch.brandPrimaryColor = null;
      } else {
        const hex = dto.brandPrimaryColor.trim();
        if (!BRAND_HEX_COLOR_REGEX.test(hex)) {
          throw new BadRequestException("brandPrimaryColor must be a valid #RRGGBB hex color.");
        }
        patch.brandPrimaryColor = hex;
      }
    }
    if (dto.portalSupportEmail !== undefined) {
      patch.portalSupportEmail =
        dto.portalSupportEmail === null
          ? null
          : dto.portalSupportEmail
              .replace(/[\r\n]+/g, "")
              .trim()
              .toLowerCase();
    }
    if (dto.portalFooterText !== undefined) {
      patch.portalFooterText =
        dto.portalFooterText === null ? null : dto.portalFooterText.trim().slice(0, 280);
    }
    if (dto.linkedinOrganizationId !== undefined) {
      if (dto.linkedinOrganizationId === null) {
        patch.linkedinOrganizationId = null;
      } else {
        const cleaned = dto.linkedinOrganizationId.trim();
        if (!/^\d{1,20}$/.test(cleaned)) {
          throw new BadRequestException("linkedinOrganizationId must contain 1 to 20 digits.");
        }
        patch.linkedinOrganizationId = cleaned;
      }
    }
    if (dto.defaultLocale !== undefined) {
      if (dto.defaultLocale === null) {
        patch.defaultLocale = null;
      } else {
        const cleaned = dto.defaultLocale.trim();
        if (!BCP47_LOCALE_REGEX.test(cleaned)) {
          throw new BadRequestException(
            "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US).",
          );
        }
        patch.defaultLocale = cleaned;
      }
    }
    if (dto.searchEngineIndexing !== undefined) {
      patch.searchEngineIndexing = dto.searchEngineIndexing;
    }
    if (dto.monthlyIssuedCap !== undefined) {
      patch.monthlyIssuedCap = dto.monthlyIssuedCap;
    }

    return this.workspaceRepository.update(organizationId, workspaceId, patch);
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

    const result = await this.workspaceRepository.softDeleteAndPromoteDefaultIfNeeded(
      organizationId,
      workspaceId,
      existing.isDefault,
    );

    const deletedHostnames = result?.deletedHostnames ?? [];
    if (this.domainResolver && typeof this.domainResolver.invalidateDomainCache === "function") {
      await this.domainResolver.invalidateDomainCache(
        organizationId,
        deletedHostnames,
        workspaceId,
      );
    }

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
    actorPermissionsOrRoleKey: readonly string[] | string,
    dto: AddWorkspaceMemberDto,
  ): Promise<WorkspaceMemberSummary> {
    let roleId: string | null = null;
    if (dto.roleKey) {
      const role = await this.rolesService.getRequiredRoleByKey(dto.roleKey, organizationId);
      const actorPermissions = resolveActorPermissions(actorPermissionsOrRoleKey);
      this.rolesService.assertCanManageTargetRole(
        actorPermissions,
        role.permissions,
        role.key,
        role.key === "OWNER" && role.isSystem !== false,
      );
      roleId = role.id;
    }

    const orgMembership = await this.orgMemberRepository.findMembership(organizationId, dto.userId);
    if (!orgMembership) {
      throw new BadRequestException(
        "User must be a member of the organization before being added to a workspace.",
      );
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
