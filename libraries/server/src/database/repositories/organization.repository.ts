import { Injectable } from "@nestjs/common";
import {
  generatePrefixedId,
  type EmailConfigModeValue,
  type EmailVerificationStatusValue,
  type VerifiedDomainSourceValue,
} from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";
import { ROLE_PUBLIC_SELECT, type RoleRecord } from "./role.repository.js";

export const ORGANIZATION_PUBLIC_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  issuerWebsiteUrl: true,
  defaultLocale: true,
  searchEngineIndexing: true,
  verifiedDomain: true,
  verifiedDomainSource: true,
  domainVerifiedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const ORGANIZATION_ENDORSEMENTS_SELECT = {
  id: true,
  slug: true,
  attachedEndorsementsJson: true,
} as const;

export const ORGANIZATION_BILLING_SELECT = {
  id: true,
  name: true,
  planKey: true,
  billingInterval: true,
  hasHadSubscription: true,
  trialEndsAt: true,
  planOverridesJson: true,
  quotaGraceAlertedAt: true,
  extraCredits: true,
  periodCredentialsIssued: true,
  periodTestCredentialsIssued: true,
  testPeriodStart: true,
  annualCredentialsIssued: true,
  annualPeriodStart: true,
  annualPeriodEnd: true,
  activeDesignsCount: true,
  storageUsedBytes: true,
  billingPeriodStart: true,
  billingPeriodEnd: true,
  stripeCustomerId: true,
  stripeSubscriptionId: true,
  suspendedAt: true,
  quarantinePublicPortal: true,
} as const;

export const ORGANIZATION_BRANDING_SELECT = {
  logoUrl: true,
  brandPrimaryColor: true,
  faviconUrl: true,
  hideCredifyBranding: true,
  issuerWebsiteUrl: true,
  portalSupportEmail: true,
  portalFooterText: true,
  linkedinOrganizationId: true,
  defaultLocale: true,
  searchEngineIndexing: true,
} as const;

export const ORGANIZATION_BRANDING_INTERNAL_SELECT = {
  ...ORGANIZATION_BRANDING_SELECT,
  logoStorageKey: true,
} as const;

export const ORGANIZATION_PORTAL_SELECT = {
  id: true,
  name: true,
  slug: true,
  logoUrl: true,
  logoStorageKey: true,
  brandPrimaryColor: true,
  faviconUrl: true,
  hideCredifyBranding: true,
  issuerWebsiteUrl: true,
  portalSupportEmail: true,
  portalFooterText: true,
  linkedinOrganizationId: true,
  defaultLocale: true,
  searchEngineIndexing: true,
  verifiedDomain: true,
  verifiedDomainSource: true,
  domainVerifiedAt: true,
  quarantinePublicPortal: true,
} as const;

/**
 * Internal/admin-only select including pending domain verification token.
 * Strictly excluded from ORGANIZATION_PUBLIC_SELECT and ORGANIZATION_PORTAL_SELECT (F036 §3.1).
 */
export const ORGANIZATION_DOMAIN_VERIFICATION_SELECT = {
  id: true,
  verifiedDomain: true,
  verifiedDomainSource: true,
  domainVerifiedAt: true,
  pendingDomainVerificationHost: true,
  pendingDomainVerificationToken: true,
} as const;

export const ORGANIZATION_CONTEXT_SELECT = {
  ...ORGANIZATION_PUBLIC_SELECT,
  suspendedAt: true,
} as const;

export interface OrganizationDomainVerificationRecord {
  id: string;
  verifiedDomain: string | null;
  verifiedDomainSource: string | null;
  domainVerifiedAt: Date | null;
  pendingDomainVerificationHost: string | null;
  pendingDomainVerificationToken: string | null;
}

export interface OrganizationEmailRampState {
  id: string;
  planKey: string;
  verifiedDomain: string | null;
  createdAt: Date;
  smtpConfig: {
    activeMode: EmailConfigModeValue;
    verificationStatus: EmailVerificationStatusValue;
  } | null;
}

export interface OrganizationBrandingRecord {
  logoUrl: string | null;
  brandPrimaryColor: string | null;
  faviconUrl: string | null;
  hideCredifyBranding: boolean;
  issuerWebsiteUrl: string | null;
  portalSupportEmail: string | null;
  portalFooterText: string | null;
  linkedinOrganizationId: string | null;
  defaultLocale?: string;
  searchEngineIndexing?: boolean;
}

export interface OrganizationBrandingInternalRecord extends OrganizationBrandingRecord {
  logoStorageKey: string | null;
}

export interface OrganizationPortalRecord extends OrganizationBrandingRecord {
  id: string;
  name: string;
  slug: string;
  logoStorageKey: string | null;
  verifiedDomain?: string | null;
  verifiedDomainSource?: string | null;
  domainVerifiedAt?: Date | null;
  quarantinePublicPortal?: boolean;
}

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  issuerWebsiteUrl?: string | null;
  defaultLocale?: string;
  searchEngineIndexing?: boolean;
  verifiedDomain?: string | null;
  verifiedDomainSource?: string | null;
  domainVerifiedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrganizationContextRecord extends OrganizationRecord {
  suspendedAt: Date | null;
}

export interface OrganizationSuspensionState {
  id: string;
  suspendedAt: Date | null;
  quarantinePublicPortal: boolean;
}

export interface OrganizationEndorsementsRecord {
  id: string;
  slug: string;
  attachedEndorsementsJson: Prisma.JsonValue | null;
}

export interface OrganizationBillingRecord {
  id: string;
  name: string;
  planKey: string;
  billingInterval: string | null;
  hasHadSubscription: boolean;
  trialEndsAt: Date | null;
  planOverridesJson: Prisma.JsonValue | null;
  quotaGraceAlertedAt: Date | null;
  extraCredits: number;
  periodCredentialsIssued: number;
  periodTestCredentialsIssued?: number;
  testPeriodStart?: Date | null;
  annualCredentialsIssued: number;
  annualPeriodStart: Date | null;
  annualPeriodEnd: Date | null;
  activeDesignsCount: number;
  storageUsedBytes?: bigint;
  billingPeriodStart: Date | null;
  billingPeriodEnd: Date | null;
  stripeCustomerId: string | null;
  stripeSubscriptionId: string | null;
  suspendedAt?: Date | null;
  quarantinePublicPortal?: boolean;
}

export interface UserOrganizationSummary {
  organization: OrganizationRecord;
  role: RoleRecord;
}

@Injectable()
export class OrganizationRepository {
  constructor(private readonly prisma: PrismaService) {}

  async countActive(): Promise<number> {
    return this.prisma.organization.count({
      where: { deletedAt: null },
    });
  }

  async findDomainVerificationById(
    id: string,
  ): Promise<OrganizationDomainVerificationRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_DOMAIN_VERIFICATION_SELECT,
    });
  }

  async setPendingDomainVerification(
    organizationId: string,
    host: string,
    token: string,
  ): Promise<OrganizationDomainVerificationRecord> {
    return this.prisma.organization.update({
      where: { id: organizationId },
      data: {
        pendingDomainVerificationHost: host,
        pendingDomainVerificationToken: token,
      },
      select: ORGANIZATION_DOMAIN_VERIFICATION_SELECT,
    });
  }

  async markDomainVerified(
    organizationId: string,
    domain: string,
    source: VerifiedDomainSourceValue,
    verifiedAt: Date = new Date(),
  ): Promise<OrganizationDomainVerificationRecord> {
    return this.prisma.organization.update({
      where: { id: organizationId },
      data: {
        verifiedDomain: domain,
        verifiedDomainSource: source,
        domainVerifiedAt: verifiedAt,
        ...(source === "dns_txt"
          ? {
              pendingDomainVerificationHost: null,
              pendingDomainVerificationToken: null,
            }
          : {}),
      },
      select: ORGANIZATION_DOMAIN_VERIFICATION_SELECT,
    });
  }

  async setVerifiedDomainIfUnset(
    organizationId: string,
    domain: string,
    source: "custom_domain" | "ses_dkim",
    verifiedAt: Date = new Date(),
  ): Promise<boolean> {
    const res = await this.prisma.organization.updateMany({
      where: {
        id: organizationId,
        deletedAt: null,
        verifiedDomain: null,
      },
      data: {
        verifiedDomain: domain,
        verifiedDomainSource: source,
        domainVerifiedAt: verifiedAt,
      },
    });
    return res.count > 0;
  }

  async recomputeVerifiedDomain(organizationId: string): Promise<void> {
    const org = await this.prisma.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: {
        id: true,
        verifiedDomain: true,
        verifiedDomainSource: true,
      },
    });
    if (!org) {
      return;
    }

    // Preserve standalone DNS TXT verification when backing custom domain or SES DKIM is removed (F036 §4.2)
    if (org.verifiedDomainSource === "dns_txt" && org.verifiedDomain) {
      return;
    }

    const activeCustomDomains = await this.prisma.customDomain.findMany({
      where: {
        organizationId,
        status: "ACTIVE",
        deletedAt: null,
      },
      select: {
        hostname: true,
        isPrimary: true,
        verifiedAt: true,
      },
      orderBy: [{ isPrimary: "desc" }, { verifiedAt: "asc" }],
    });

    if (
      org.verifiedDomainSource === "custom_domain" &&
      org.verifiedDomain &&
      activeCustomDomains.some((d) => d.hostname === org.verifiedDomain)
    ) {
      return;
    }

    if (activeCustomDomains.length > 0) {
      const chosen = activeCustomDomains[0]!;
      await this.prisma.organization.update({
        where: { id: organizationId },
        data: {
          verifiedDomain: chosen.hostname,
          verifiedDomainSource: "custom_domain",
          domainVerifiedAt: chosen.verifiedAt ?? new Date(),
        },
        select: { id: true },
      });
      return;
    }

    const verifiedSes = await this.prisma.smtpConfig.findFirst({
      where: { organizationId, workspaceId: null },
      select: {
        configuredMode: true,
        activeMode: true,
        verificationStatus: true,
        sesDomain: true,
        verifiedAt: true,
      },
    });

    if (
      verifiedSes &&
      verifiedSes.sesDomain &&
      verifiedSes.verificationStatus === "VERIFIED" &&
      (verifiedSes.activeMode === "SES_DKIM" || verifiedSes.configuredMode === "SES_DKIM")
    ) {
      await this.prisma.organization.update({
        where: { id: organizationId },
        data: {
          verifiedDomain: verifiedSes.sesDomain,
          verifiedDomainSource: "ses_dkim",
          domainVerifiedAt: verifiedSes.verifiedAt ?? new Date(),
        },
        select: { id: true },
      });
      return;
    }

    if (org.verifiedDomain !== null || org.verifiedDomainSource !== null) {
      await this.prisma.organization.update({
        where: { id: organizationId },
        data: {
          verifiedDomain: null,
          verifiedDomainSource: null,
          domainVerifiedAt: null,
        },
        select: { id: true },
      });
    }
  }

  async findEmailRampStateById(id: string): Promise<OrganizationEmailRampState | null> {
    const row = await this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        planKey: true,
        verifiedDomain: true,
        createdAt: true,
        smtpConfigs: {
          where: { workspaceId: null },
          select: {
            activeMode: true,
            verificationStatus: true,
          },
          take: 1,
        },
      },
    });
    if (!row) {
      return null;
    }
    const primarySmtp = row.smtpConfigs[0] ?? null;
    return {
      id: row.id,
      planKey: row.planKey,
      verifiedDomain: row.verifiedDomain,
      createdAt: row.createdAt,
      smtpConfig: primarySmtp
        ? {
            activeMode: primarySmtp.activeMode as EmailConfigModeValue,
            verificationStatus: primarySmtp.verificationStatus as EmailVerificationStatusValue,
          }
        : null,
    };
  }

  async findActiveById(
    id: string,
    tx?: Prisma.TransactionClient,
  ): Promise<OrganizationRecord | null> {
    const db = tx ?? this.prisma;
    return db.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_PUBLIC_SELECT,
    });
  }

  async findContextById(id: string): Promise<OrganizationContextRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_CONTEXT_SELECT,
    });
  }

  async findSuspensionStateById(id: string): Promise<OrganizationSuspensionState | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: {
        id: true,
        suspendedAt: true,
        quarantinePublicPortal: true,
      },
    });
  }

  async findAttachedEndorsementsById(id: string): Promise<OrganizationEndorsementsRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_ENDORSEMENTS_SELECT,
    });
  }

  async updateAttachedEndorsements(
    organizationId: string,
    attachedEndorsementsJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput,
  ): Promise<OrganizationEndorsementsRecord> {
    return this.prisma.organization.update({
      where: { id: organizationId },
      data: { attachedEndorsementsJson },
      select: ORGANIZATION_ENDORSEMENTS_SELECT,
    });
  }

  async findPortalProfileById(id: string): Promise<OrganizationPortalRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_PORTAL_SELECT,
    });
  }

  async findBrandingById(id: string): Promise<OrganizationBrandingRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_BRANDING_SELECT,
    });
  }

  async findBrandingInternalById(id: string): Promise<OrganizationBrandingInternalRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_BRANDING_INTERNAL_SELECT,
    });
  }

  async findPublicLogoById(id: string): Promise<{
    id: string;
    logoStorageKey: string | null;
    quarantinePublicPortal: boolean;
  } | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, logoStorageKey: true, quarantinePublicPortal: true },
    });
  }

  async updateBranding(
    organizationId: string,
    data: Partial<OrganizationBrandingInternalRecord>,
  ): Promise<OrganizationBrandingRecord> {
    return this.prisma.organization.update({
      where: { id: organizationId },
      data,
      select: ORGANIZATION_BRANDING_SELECT,
    });
  }

  async findBillingById(id: string): Promise<OrganizationBillingRecord | null> {
    return this.prisma.organization.findFirst({
      where: { id, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
  }

  async findBillingByStripeCustomerId(
    stripeCustomerId: string,
  ): Promise<OrganizationBillingRecord | null> {
    return this.prisma.organization.findFirst({
      where: { stripeCustomerId, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
  }

  async findBillingByStripeSubscriptionId(
    stripeSubscriptionId: string,
  ): Promise<OrganizationBillingRecord | null> {
    return this.prisma.organization.findFirst({
      where: { stripeSubscriptionId, deletedAt: null },
      select: ORGANIZATION_BILLING_SELECT,
    });
  }

  async findActiveOwnerEmails(
    organizationId: string,
  ): Promise<Array<{ email: string; name: string }>> {
    const owners = await this.prisma.orgMember.findMany({
      where: {
        organizationId,
        role: { key: "OWNER", isSystem: true, organizationId: null },
        user: { deletedAt: null },
      },
      select: {
        user: {
          select: {
            email: true,
            name: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });
    return owners.map((m) => ({
      email: m.user.email,
      name: m.user.name,
    }));
  }

  async findActiveBySlug(slug: string): Promise<OrganizationRecord | null> {
    return this.prisma.organization.findFirst({
      where: { slug, deletedAt: null },
      select: ORGANIZATION_PUBLIC_SELECT,
    });
  }

  async findSoleActive(): Promise<OrganizationRecord | null> {
    const orgs = await this.prisma.organization.findMany({
      where: { deletedAt: null },
      select: ORGANIZATION_PUBLIC_SELECT,
      take: 2,
    });
    return orgs.length === 1 ? orgs[0] : null;
  }

  async listActiveForUser(userId: string): Promise<UserOrganizationSummary[]> {
    const memberships = await this.prisma.orgMember.findMany({
      where: {
        userId,
        organization: { deletedAt: null },
      },
      select: {
        organization: { select: ORGANIZATION_PUBLIC_SELECT },
        role: { select: ROLE_PUBLIC_SELECT },
      },
      orderBy: { createdAt: "asc" },
    });

    return memberships.map((m) => ({
      organization: m.organization,
      role: m.role,
    }));
  }

  async suspendOrganization(
    organizationId: string,
    reason: string,
    quarantinePublicPortal = false,
    now: Date = new Date(),
  ): Promise<{ found: boolean; revokedMcpFamilyIds: string[] }> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.organization.findFirst({
        where: { id: organizationId, deletedAt: null },
        select: { id: true },
      });
      if (!existing) {
        return { found: false, revokedMcpFamilyIds: [] };
      }

      await tx.organization.update({
        where: { id: organizationId },
        data: {
          suspendedAt: now,
          suspensionReason: reason,
          quarantinePublicPortal,
        },
        select: { id: true },
      });

      const activeMcpTokens = await tx.mcpOAuthToken.findMany({
        where: { organizationId, revokedAt: null },
        select: { familyId: true },
      });
      const revokedMcpFamilyIds = Array.from(new Set(activeMcpTokens.map((t) => t.familyId)));

      return { found: true, revokedMcpFamilyIds };
    });
  }

  async unsuspendOrganization(organizationId: string): Promise<{ found: boolean }> {
    const existing = await this.prisma.organization.findFirst({
      where: { id: organizationId, deletedAt: null },
      select: { id: true },
    });
    if (!existing) {
      return { found: false };
    }

    await this.prisma.organization.update({
      where: { id: organizationId },
      data: {
        suspendedAt: null,
        suspensionReason: null,
        quarantinePublicPortal: false,
      },
      select: { id: true },
    });

    return { found: true };
  }

  async createWithDefaultWorkspaceAndOwner(input: {
    id?: string;
    name: string;
    slug: string;
    logoUrl?: string | null;
    brandPrimaryColor?: string | null;
    ownerUserId: string;
    ownerRoleId: string;
    planKey?: string;
    freeOrgCap?: {
      maxFreeOrgs: number;
      defaultPlanKey: string;
      onCapExceeded: (currentFreeOrgs: number, maxFreeOrgs: number) => Error;
    };
  }): Promise<{
    organization: OrganizationRecord;
    defaultWorkspace: { id: string; name: string; slug: string; isDefault: boolean };
  }> {
    return this.prisma.$transaction(async (tx) => {
      if (input.freeOrgCap) {
        // Acquire Prisma transaction row lock on User to serialize concurrent POST /api/orgs (F035 §4.2 / AC-3)
        await tx.user.update({
          where: { id: input.ownerUserId },
          data: { updatedAt: new Date() },
          select: { id: true },
        });

        const ownedFreeOrgsCount = await tx.orgMember.count({
          where: {
            userId: input.ownerUserId,
            role: { key: "OWNER", isSystem: true, organizationId: null },
            organization: {
              deletedAt: null,
              planKey: input.freeOrgCap.defaultPlanKey,
            },
          },
        });

        if (ownedFreeOrgsCount >= input.freeOrgCap.maxFreeOrgs) {
          throw input.freeOrgCap.onCapExceeded(ownedFreeOrgsCount, input.freeOrgCap.maxFreeOrgs);
        }
      }

      const organization = await tx.organization.create({
        data: {
          id: input.id ?? generatePrefixedId("org"),
          name: input.name,
          slug: input.slug,
          logoUrl: input.logoUrl ?? null,
          ...(input.brandPrimaryColor ? { brandPrimaryColor: input.brandPrimaryColor } : {}),
          ...(input.planKey ? { planKey: input.planKey } : {}),
        },
        select: ORGANIZATION_PUBLIC_SELECT,
      });

      const defaultWorkspace = await tx.workspace.create({
        data: {
          id: generatePrefixedId("ws"),
          organizationId: organization.id,
          name: "Default",
          slug: "default",
          isDefault: true,
        },
        select: {
          id: true,
          name: true,
          slug: true,
          isDefault: true,
        },
      });

      await tx.orgMember.create({
        data: {
          id: generatePrefixedId("om"),
          organizationId: organization.id,
          userId: input.ownerUserId,
          roleId: input.ownerRoleId,
        },
        select: { id: true },
      });

      return { organization, defaultWorkspace };
    });
  }

  async updateActive(
    organizationId: string,
    data: {
      name?: string;
      slug?: string;
      logoUrl?: string | null;
      logoStorageKey?: string | null;
      defaultLocale?: string;
      searchEngineIndexing?: boolean;
    },
  ): Promise<OrganizationRecord> {
    return this.prisma.organization.update({
      where: { id: organizationId },
      data,
      select: ORGANIZATION_PUBLIC_SELECT,
    });
  }

  async softDeleteWithWorkspaces(organizationId: string): Promise<{
    releasedHostnames: string[];
    releasedWorkspaceIds: string[];
  }> {
    const now = new Date();
    return this.prisma.$transaction(async (tx) => {
      const activeDomains = await tx.customDomain.findMany({
        where: { organizationId, deletedAt: null },
        select: { hostname: true, workspaceId: true },
      });

      const activeWorkspaces = await tx.workspace.findMany({
        where: { organizationId, deletedAt: null },
        select: { id: true },
      });

      await tx.customDomain.updateMany({
        where: { organizationId, deletedAt: null },
        data: { deletedAt: now, isPrimary: false },
      });

      await tx.smtpConfig.updateMany({
        where: { organizationId },
        data: {
          sesDomain: null,
          sesOwnershipToken: null,
          activeMode: "PLATFORM_DEFAULT",
          configuredMode: "PLATFORM_DEFAULT",
          verificationStatus: "UNVERIFIED",
          verifiedAt: null,
        },
      });

      await tx.organizationSesDomain.deleteMany({
        where: { organizationId },
      });

      await tx.workspace.updateMany({
        where: { organizationId, deletedAt: null },
        data: { deletedAt: now },
      });

      await tx.organization.update({
        where: { id: organizationId },
        data: { deletedAt: now },
        select: { id: true },
      });

      const workspaceIdSet = new Set<string>(activeWorkspaces.map((w) => w.id));
      for (const domain of activeDomains) {
        if (domain.workspaceId) {
          workspaceIdSet.add(domain.workspaceId);
        }
      }

      return {
        releasedHostnames: activeDomains.map((d) => d.hostname),
        releasedWorkspaceIds: Array.from(workspaceIdSet),
      };
    });
  }
}
