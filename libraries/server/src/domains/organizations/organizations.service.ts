import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  BRAND_HEX_COLOR_REGEX,
  type OrganizationBrandingDto,
} from "@credify/helpers";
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
import type { UpdateOrgBrandingDto } from "../../dtos/organizations/update-org-branding.dto.js";
import type { UpdateOrganizationDto } from "../../dtos/organizations/update-org.dto.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";

export interface OrganizationContext {
  organization: OrganizationRecord;
  role: RoleRecord;
  permissions: string[];
}

function validateBrandingUrl(
  fieldName: string,
  value: string,
  allowInternalPublicStorage: boolean,
): string {
  const trimmed = value.trim();
  if (trimmed.length > 2048) {
    throw new BadRequestException(`${fieldName} must be at most 2048 characters.`);
  }

  if (allowInternalPublicStorage && trimmed.startsWith("/api/storage/public/")) {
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

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly orgMemberRepository: OrgMemberRepository,
    private readonly rolesService: RolesService,
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
    @Optional()
    private readonly auditLogService?: AuditLogService,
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

    const updated = await this.organizationRepository.updateActive(organizationId, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
      ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_UPDATED,
      resourceType: "organization",
      resourceId: organizationId,
      metadata: {
        fieldsChanged: Object.keys(dto).filter(
          (k) => (dto as Record<string, unknown>)[k] !== undefined,
        ),
      },
    });

    return updated;
  }

  async getBranding(organizationId: string): Promise<{ branding: OrganizationBrandingDto }> {
    const branding = await this.organizationRepository.findBrandingById(organizationId);
    if (!branding) {
      throw new NotFoundException("Organization not found.");
    }
    return { branding };
  }

  async updateBranding(
    organizationId: string,
    dto: UpdateOrgBrandingDto,
  ): Promise<{ branding: OrganizationBrandingDto }> {
    const existing = await this.organizationRepository.findBrandingById(organizationId);
    if (!existing) {
      throw new NotFoundException("Organization not found.");
    }

    const patch: Partial<OrganizationBrandingDto> = {};

    if (dto.logoUrl !== undefined) {
      patch.logoUrl =
        dto.logoUrl === null ? null : validateBrandingUrl("logoUrl", dto.logoUrl, true);
    }
    if (dto.faviconUrl !== undefined) {
      patch.faviconUrl =
        dto.faviconUrl === null ? null : validateBrandingUrl("faviconUrl", dto.faviconUrl, true);
    }
    if (dto.issuerWebsiteUrl !== undefined) {
      patch.issuerWebsiteUrl =
        dto.issuerWebsiteUrl === null
          ? null
          : validateBrandingUrl("issuerWebsiteUrl", dto.issuerWebsiteUrl, false);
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
    if (dto.hideCredifyBranding !== undefined) {
      patch.hideCredifyBranding = dto.hideCredifyBranding;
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

    const updated = await this.organizationRepository.updateBranding(organizationId, patch);

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_UPDATED,
      resourceType: "organization_branding",
      resourceId: organizationId,
      metadata: {
        fieldsChanged: Object.keys(patch),
      },
    });

    return { branding: updated };
  }

  async softDeleteOrganization(organizationId: string): Promise<{ deleted: true }> {
    const result = await this.organizationRepository.softDeleteWithWorkspaces(organizationId);
    const releasedHostnames = result?.releasedHostnames ?? [];
    if (this.domainResolver && typeof this.domainResolver.invalidateDomainCache === "function") {
      await this.domainResolver.invalidateDomainCache(organizationId, releasedHostnames);
    }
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
    const updated = await this.orgMemberRepository.updateRole(
      organizationId,
      targetUserId,
      newRole.id,
    );

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.MEMBER_ROLE_UPDATED,
      resourceType: "org_member",
      resourceId: targetUserId,
      metadata: {
        previousRoleKey: targetMembership.role.key,
        newRoleKey,
      },
    });

    return updated;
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

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.MEMBER_REMOVED,
      resourceType: "org_member",
      resourceId: targetUserId,
      metadata: {
        removedRoleKey: targetMembership.role.key,
      },
    });

    return { removed: true };
  }
}
