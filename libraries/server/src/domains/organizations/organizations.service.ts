import { createHash } from "node:crypto";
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
  isReservedOrgSlug,
  resolveMaxFreeOrgsPerUser,
  resolveMaxUploadLogoBytes,
  type OrganizationBrandingDto,
} from "@credify/helpers";
import {
  OrganizationRepository,
  type OrganizationBrandingInternalRecord,
  type OrganizationRecord,
  type UserOrganizationSummary,
} from "../../database/repositories/organization.repository.js";
import {
  OrgMemberRepository,
  type OrgMemberWithUserAndRole,
} from "../../database/repositories/org-member.repository.js";
import type { RoleRecord } from "../../database/repositories/role.repository.js";
import { RolesService } from "../rbac/roles.service.js";
import { SYSTEM_ROLES, isSystemRoleKey } from "../rbac/rbac.constants.js";
import { BillingService } from "../billing/billing.service.js";
import { PlanLimitExceededException } from "../billing/plan-limit-exceeded.exception.js";
import { markQuotaRejectionRecorded } from "../billing/safety-limit-exceeded.exception.js";
import {
  PortalQuarantinedException,
  createOrganizationSuspendedException,
} from "../billing/suspension.exceptions.js";
import type { CreateOrganizationDto } from "../../dtos/organizations/create-org.dto.js";
import type { UpdateOrgBrandingDto } from "../../dtos/organizations/update-org-branding.dto.js";
import type { UpdateOrganizationDto } from "../../dtos/organizations/update-org.dto.js";
import type { UploadOrgLogoDto } from "../../dtos/organizations/upload-org-logo.dto.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { assertSafeSvgPayload } from "../../providers/storage/storage-validation.util.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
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
    @Optional()
    private readonly storageService?: StorageService,
    @Optional()
    private readonly billingService?: BillingService,
    @Optional()
    private readonly orgStorageAccounting?: OrgStorageAccountingService,
  ) {}

  private async deleteOrgLogoKey(organizationId: string, key: string): Promise<void> {
    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.deleteForOrg(organizationId, key).catch(() => undefined);
    } else if (this.storageService) {
      await this.storageService.delete(key).catch(() => undefined);
    }
  }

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

    if (isReservedOrgSlug(dto.slug, process.env.EXTRA_RESERVED_SLUGS)) {
      throw new BadRequestException({
        code: "RESERVED_ORGANIZATION_SLUG",
        message: `Organization slug "${dto.slug}" is reserved and cannot be used.`,
      });
    }

    const existingSlug = await this.organizationRepository.findActiveBySlug(dto.slug);
    if (existingSlug) {
      throw new ConflictException(`Organization slug "${dto.slug}" is already taken.`);
    }

    const ownerRole = await this.rolesService.getRequiredRoleByKey("OWNER");
    const billingEnabled = this.billingService?.isBillingEnabled() === true;
    const defaultPlanKey = billingEnabled ? this.billingService!.getDefaultPlanKey() : undefined;
    const maxFreeOrgs = resolveMaxFreeOrgsPerUser();

    const brandPrimaryColor = dto.brandPrimaryColor?.trim();
    if (brandPrimaryColor && !BRAND_HEX_COLOR_REGEX.test(brandPrimaryColor)) {
      throw new BadRequestException("brandPrimaryColor must be a valid #RRGGBB hex color.");
    }

    return this.organizationRepository.createWithDefaultWorkspaceAndOwner({
      name: dto.name.trim(),
      slug: dto.slug,
      logoUrl: dto.logoUrl ?? null,
      ...(brandPrimaryColor ? { brandPrimaryColor } : {}),
      ownerUserId: userId,
      ownerRoleId: ownerRole.id,
      ...(defaultPlanKey ? { planKey: defaultPlanKey } : {}),
      ...(billingEnabled && defaultPlanKey
        ? {
            freeOrgCap: {
              maxFreeOrgs,
              defaultPlanKey,
              onCapExceeded: (currentUsage: number, effectiveLimit: number) => {
                this.billingService?.recordQuotaRejection(
                  "PLAN_LIMIT_EXCEEDED",
                  "freeOrganizationsPerUser",
                  402,
                  null,
                  userId,
                );
                return markQuotaRejectionRecorded(
                  new PlanLimitExceededException({
                    metric: "freeOrganizationsPerUser",
                    planKey: defaultPlanKey,
                    currentUsage,
                    requestedDelta: 1,
                    effectiveLimit,
                  }),
                );
              },
            },
          }
        : {}),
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
    if (
      context.organization.suspendedAt !== null &&
      context.organization.suspendedAt !== undefined
    ) {
      throw createOrganizationSuspendedException();
    }

    const { suspendedAt: _suspendedAt, ...organization } = context.organization;
    return {
      organization,
      role: context.role,
      permissions: context.role.permissions,
    };
  }

  async updateOrganization(
    organizationId: string,
    dto: UpdateOrganizationDto,
  ): Promise<OrganizationRecord> {
    if (dto.slug) {
      if (isReservedOrgSlug(dto.slug, process.env.EXTRA_RESERVED_SLUGS)) {
        throw new BadRequestException({
          code: "RESERVED_ORGANIZATION_SLUG",
          message: `Organization slug "${dto.slug}" is reserved and cannot be used.`,
        });
      }
      const existingSlug = await this.organizationRepository.findActiveBySlug(dto.slug);
      if (existingSlug && existingSlug.id !== organizationId) {
        throw new ConflictException(`Organization slug "${dto.slug}" is already taken.`);
      }
    }

    let nextDefaultLocale: string | undefined;
    if (dto.defaultLocale !== undefined) {
      const cleanedLocale = dto.defaultLocale.trim();
      if (!BCP47_LOCALE_REGEX.test(cleanedLocale)) {
        throw new BadRequestException(
          "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US).",
        );
      }
      nextDefaultLocale = cleanedLocale;
    }

    let staleLogoStorageKey: string | null = null;
    let nextLogoStorageKey: string | null | undefined = undefined;
    if (dto.logoUrl !== undefined) {
      const existingBranding =
        await this.organizationRepository.findBrandingInternalById(organizationId);
      const selfLogoPrefix = `/api/public/orgs/${encodeURIComponent(organizationId)}/logo`;
      const keepsUploadedLogo =
        typeof dto.logoUrl === "string" &&
        (dto.logoUrl === selfLogoPrefix || dto.logoUrl.startsWith(`${selfLogoPrefix}?`));
      if (!keepsUploadedLogo && existingBranding?.logoStorageKey) {
        nextLogoStorageKey = null;
        staleLogoStorageKey = existingBranding.logoStorageKey;
      }
    }

    const updated = await this.organizationRepository.updateActive(organizationId, {
      ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
      ...(dto.slug !== undefined ? { slug: dto.slug } : {}),
      ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl } : {}),
      ...(nextLogoStorageKey !== undefined ? { logoStorageKey: nextLogoStorageKey } : {}),
      ...(nextDefaultLocale !== undefined ? { defaultLocale: nextDefaultLocale } : {}),
      ...(dto.searchEngineIndexing !== undefined
        ? { searchEngineIndexing: dto.searchEngineIndexing }
        : {}),
    });

    if (staleLogoStorageKey) {
      await this.deleteOrgLogoKey(organizationId, staleLogoStorageKey);
    }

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
    const entitlements = this.billingService
      ? await this.billingService.getEffectiveEntitlements(organizationId)
      : { hideCredifyBranding: true };
    return {
      branding: {
        ...branding,
        canHideCredifyBranding: entitlements.hideCredifyBranding,
      },
    };
  }

  async updateBranding(
    organizationId: string,
    dto: UpdateOrgBrandingDto,
  ): Promise<{ branding: OrganizationBrandingDto }> {
    const existing = await this.organizationRepository.findBrandingInternalById(organizationId);
    if (!existing) {
      throw new NotFoundException("Organization not found.");
    }

    if (dto.hideCredifyBranding === true && this.billingService) {
      await this.billingService.assertEntitlement(organizationId, "hideCredifyBranding");
    }

    const patch: Partial<OrganizationBrandingInternalRecord> = {};
    let staleLogoStorageKey: string | null = null;

    if (dto.logoUrl !== undefined) {
      const nextLogoUrl =
        dto.logoUrl === null ? null : validateBrandingUrl("logoUrl", dto.logoUrl, true);
      patch.logoUrl = nextLogoUrl;

      const selfLogoPrefix = `/api/public/orgs/${encodeURIComponent(organizationId)}/logo`;
      const keepsUploadedLogo =
        typeof nextLogoUrl === "string" &&
        (nextLogoUrl === selfLogoPrefix || nextLogoUrl.startsWith(`${selfLogoPrefix}?`));
      if (!keepsUploadedLogo && existing.logoStorageKey) {
        patch.logoStorageKey = null;
        staleLogoStorageKey = existing.logoStorageKey;
      }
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
    if (dto.defaultLocale !== undefined) {
      const cleanedLocale = dto.defaultLocale.trim();
      if (!BCP47_LOCALE_REGEX.test(cleanedLocale)) {
        throw new BadRequestException(
          "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US).",
        );
      }
      patch.defaultLocale = cleanedLocale;
    }
    if (dto.searchEngineIndexing !== undefined) {
      patch.searchEngineIndexing = dto.searchEngineIndexing;
    }

    const updated = await this.organizationRepository.updateBranding(organizationId, patch);

    if (staleLogoStorageKey) {
      await this.deleteOrgLogoKey(organizationId, staleLogoStorageKey);
    }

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

  async uploadBrandingLogo(
    organizationId: string,
    dto: UploadOrgLogoDto,
  ): Promise<{ branding: OrganizationBrandingDto }> {
    if (!this.storageService && !this.orgStorageAccounting) {
      throw new BadRequestException("Storage service is not configured.");
    }

    const hasPng = typeof dto.pngBase64 === "string" && dto.pngBase64.trim().length > 0;
    const hasSvg = typeof dto.svg === "string" && dto.svg.trim().length > 0;
    if (hasPng === hasSvg) {
      throw new BadRequestException("Provide exactly one of pngBase64 or svg.");
    }

    const existing = await this.organizationRepository.findBrandingInternalById(organizationId);
    if (!existing) {
      throw new NotFoundException("Organization not found.");
    }

    const maxLogoBytes = resolveMaxUploadLogoBytes();
    let body: Buffer;
    let contentType: "image/png" | "image/svg+xml";
    let ext: "png" | "svg";

    if (hasPng) {
      const cleanBase64 = dto.pngBase64!.trim().replace(/^data:image\/png;base64,/i, "");
      body = Buffer.from(cleanBase64, "base64");
      if (body.length === 0 || body.length > maxLogoBytes) {
        throw new BadRequestException(
          `Uploaded logo PNG must be non-empty and at most ${maxLogoBytes} bytes.`,
        );
      }
      if (body.length < 24 || !body.subarray(0, 8).equals(PNG_MAGIC)) {
        throw new BadRequestException("Invalid PNG logo: magic header mismatch.");
      }
      const width = body.readUInt32BE(16);
      const height = body.readUInt32BE(20);
      if (width < 16 || width > 4096 || height < 16 || height > 4096) {
        throw new BadRequestException(
          `Logo PNG dimensions (${width}x${height}) must be between 16 and 4096 pixels.`,
        );
      }
      contentType = "image/png";
      ext = "png";
    } else {
      body = Buffer.from(dto.svg!, "utf8");
      if (body.length === 0 || body.length > maxLogoBytes) {
        throw new BadRequestException(
          `Uploaded logo SVG must be non-empty and at most ${maxLogoBytes} bytes.`,
        );
      }
      assertSafeSvgPayload("org-logo.svg", "image/svg+xml", body, {
        blockExternalUris: true,
      });
      contentType = "image/svg+xml";
      ext = "svg";
    }

    const shortHash = createHash("sha256").update(body).digest("hex").slice(0, 12);
    const key = `public/orgs/${organizationId}/logo-${shortHash}.${ext}`;
    const publicLogoUrl = `/api/public/orgs/${encodeURIComponent(organizationId)}/logo?v=${shortHash}`;

    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId,
        category: "org_logo",
        replacingKey: existing.logoStorageKey,
        key,
        body,
        contentType,
      });
    } else {
      await this.storageService!.upload({
        key,
        body,
        contentType,
      });
    }

    let updated: OrganizationBrandingDto;
    try {
      updated = await this.organizationRepository.updateBranding(organizationId, {
        logoStorageKey: key,
        logoUrl: publicLogoUrl,
      });
    } catch (err) {
      if (existing.logoStorageKey !== key) {
        await this.deleteOrgLogoKey(organizationId, key);
      }
      throw err;
    }

    if (existing.logoStorageKey && existing.logoStorageKey !== key) {
      await this.deleteOrgLogoKey(organizationId, existing.logoStorageKey);
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.ORG_UPDATED,
      resourceType: "organization_branding",
      resourceId: organizationId,
      metadata: {
        fieldsChanged: ["logoUrl", "logoStorageKey"],
      },
    });

    return { branding: updated };
  }

  async getPublicOrgLogo(
    organizationId: string,
    verifiedCustomOrgId?: string | null,
  ): Promise<{ body: Buffer; contentType: string; isSvg: boolean }> {
    if (!this.storageService) {
      throw new NotFoundException("Organization logo not found.");
    }
    const org = await this.organizationRepository.findPublicLogoById(organizationId);
    if (!org || !org.logoStorageKey) {
      throw new NotFoundException("Organization logo not found.");
    }
    if (verifiedCustomOrgId && org.id !== verifiedCustomOrgId) {
      throw new NotFoundException("Organization logo not found.");
    }
    if (org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    let obj: { body: Buffer; contentType: string };
    try {
      obj = await this.storageService.get(org.logoStorageKey);
    } catch {
      throw new NotFoundException("Organization logo not found.");
    }

    const isSvg =
      org.logoStorageKey.toLowerCase().endsWith(".svg") ||
      obj.contentType.toLowerCase().includes("svg");
    return {
      body: obj.body,
      contentType: isSvg ? "image/svg+xml; charset=utf-8" : "image/png",
      isSvg,
    };
  }

  /**
   * Blocks direct `/api/storage/public/*` delivery for org-owned assets (logos, design backgrounds,
   * public credential OG images) when `quarantinePublicPortal` is enabled (F035 §4.6).
   */
  async assertPublicStorageKeyNotQuarantined(rawKey: string): Promise<void> {
    const normalized = rawKey.replace(/^\/+/, "");
    const match = /^public\/(?:orgs|designs|credentials)\/([^/]+)\//.exec(normalized);
    if (!match?.[1]) {
      return;
    }
    let decodedOrgId = match[1];
    try {
      decodedOrgId = decodeURIComponent(decodedOrgId);
    } catch {
      // Malformed percent-encoding will be rejected downstream by StorageService
    }
    if (typeof this.organizationRepository.findSuspensionStateById !== "function") {
      return;
    }
    const susp = await this.organizationRepository.findSuspensionStateById(decodedOrgId);
    if (susp?.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }
  }

  async softDeleteOrganization(organizationId: string): Promise<{ deleted: true }> {
    const result = await this.organizationRepository.softDeleteWithWorkspaces(organizationId);
    const releasedHostnames = result?.releasedHostnames ?? [];
    const releasedWorkspaceIds = result?.releasedWorkspaceIds ?? [];
    if (this.domainResolver && typeof this.domainResolver.invalidateDomainCache === "function") {
      await this.domainResolver.invalidateDomainCache(
        organizationId,
        releasedHostnames,
        releasedWorkspaceIds,
      );
    }
    return { deleted: true };
  }

  async listMembers(organizationId: string): Promise<OrgMemberWithUserAndRole[]> {
    return this.orgMemberRepository.listByOrganization(organizationId);
  }

  async updateMemberRole(
    organizationId: string,
    actorPermissionsOrRoleKey: readonly string[] | string,
    targetUserId: string,
    newRoleKey: string,
  ): Promise<OrgMemberWithUserAndRole> {
    const targetMembership = await this.orgMemberRepository.findMembership(
      organizationId,
      targetUserId,
    );
    if (!targetMembership) {
      throw new NotFoundException("Organization member not found.");
    }

    const actorPermissions = resolveActorPermissions(actorPermissionsOrRoleKey);
    const newRole = await this.rolesService.getRequiredRoleByKey(newRoleKey, organizationId);

    const targetCurrentIsSystemOwner =
      targetMembership.role.key === "OWNER" && targetMembership.role.isSystem !== false;
    const targetNewIsSystemOwner = newRole.key === "OWNER" && newRole.isSystem !== false;

    this.rolesService.assertCanManageTargetRole(
      actorPermissions,
      targetMembership.role.permissions,
      targetMembership.role.key,
      targetCurrentIsSystemOwner,
    );
    this.rolesService.assertCanManageTargetRole(
      actorPermissions,
      newRole.permissions,
      newRole.key,
      targetNewIsSystemOwner,
    );

    if (targetCurrentIsSystemOwner && !targetNewIsSystemOwner) {
      const ownerCount = await this.orgMemberRepository.countOwners(organizationId);
      if (ownerCount <= 1) {
        throw new BadRequestException("Cannot demote the last OWNER of an organization.");
      }
    }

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
    actorPermissionsOrRoleKey: readonly string[] | string,
    targetUserId: string,
  ): Promise<{ removed: true }> {
    const targetMembership = await this.orgMemberRepository.findMembership(
      organizationId,
      targetUserId,
    );
    if (!targetMembership) {
      throw new NotFoundException("Organization member not found.");
    }

    const actorPermissions = resolveActorPermissions(actorPermissionsOrRoleKey);
    const targetIsSystemOwner =
      targetMembership.role.key === "OWNER" && targetMembership.role.isSystem !== false;

    this.rolesService.assertCanManageTargetRole(
      actorPermissions,
      targetMembership.role.permissions,
      targetMembership.role.key,
      targetIsSystemOwner,
    );

    if (targetIsSystemOwner) {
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
