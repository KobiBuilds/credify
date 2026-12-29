import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type {
  DnsInstructionRecord,
  EmailConfigModeValue,
  EmailVerificationStatusValue,
} from "@credify/helpers";
import { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const SMTP_CONFIG_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  activeMode: true,
  configuredMode: true,
  verificationStatus: true,
  fromName: true,
  fromAddress: true,
  replyTo: true,
  smtpHost: true,
  smtpPort: true,
  smtpSecure: true,
  smtpUsername: true,
  sesDomain: true,
  sesRegion: true,
  sesDkimRecordsJson: true,
  verifiedAt: true,
  lastTestedAt: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

const SMTP_CONFIG_INTERNAL_SELECT = {
  ...SMTP_CONFIG_PUBLIC_SELECT,
  encryptedPassword: true,
  sesOwnershipToken: true,
  sesDkimTokensJson: true,
} as const;

export interface SafeOrgEmailConfigRecord {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  activeMode: EmailConfigModeValue;
  configuredMode: EmailConfigModeValue;
  verificationStatus: EmailVerificationStatusValue;
  fromName: string | null;
  fromAddress: string | null;
  replyTo: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  hasSmtpPassword: boolean;
  sesDomain: string | null;
  sesRegion: string | null;
  sesDkimRecordsJson: Prisma.JsonValue | null;
  verifiedAt: Date | null;
  lastTestedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface InternalOrgEmailConfigRecord extends SafeOrgEmailConfigRecord {
  encryptedPassword: string | null;
  sesOwnershipToken: string | null;
  sesDkimTokensJson: Prisma.JsonValue | null;
}

function toSafeRecord(row: {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  activeMode: EmailConfigModeValue;
  configuredMode: EmailConfigModeValue;
  verificationStatus: EmailVerificationStatusValue;
  fromName: string | null;
  fromAddress: string | null;
  replyTo: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecure: boolean;
  smtpUsername: string | null;
  encryptedPassword: string | null;
  sesDomain: string | null;
  sesRegion: string | null;
  sesDkimRecordsJson: Prisma.JsonValue | null;
  verifiedAt: Date | null;
  lastTestedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): SafeOrgEmailConfigRecord {
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    activeMode: row.activeMode,
    configuredMode: row.configuredMode,
    verificationStatus: row.verificationStatus,
    fromName: row.fromName,
    fromAddress: row.fromAddress,
    replyTo: row.replyTo,
    smtpHost: row.smtpHost,
    smtpPort: row.smtpPort,
    smtpSecure: row.smtpSecure,
    smtpUsername: row.smtpUsername,
    hasSmtpPassword: row.encryptedPassword !== null,
    sesDomain: row.sesDomain,
    sesRegion: row.sesRegion,
    sesDkimRecordsJson: row.sesDkimRecordsJson,
    verifiedAt: row.verifiedAt,
    lastTestedAt: row.lastTestedAt,
    lastError: row.lastError,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

@Injectable()
export class OrgEmailConfigRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findSafeByOrganizationId(
    organizationId: string,
    workspaceId: string | null = null,
  ): Promise<SafeOrgEmailConfigRecord | null> {
    const row = await this.prisma.smtpConfig.findFirst({
      where: { organizationId, workspaceId },
      select: {
        ...SMTP_CONFIG_PUBLIC_SELECT,
        encryptedPassword: true,
      },
    });
    return row ? toSafeRecord(row) : null;
  }

  /**
   * Internal-only lookup returning encrypted SMTP password and SES ownership token.
   * Must never be returned directly to HTTP controllers.
   */
  async findInternalByOrganizationId(
    organizationId: string,
    workspaceId: string | null = null,
  ): Promise<InternalOrgEmailConfigRecord | null> {
    const row = await this.prisma.smtpConfig.findFirst({
      where: { organizationId, workspaceId },
      select: SMTP_CONFIG_INTERNAL_SELECT,
    });
    if (!row) {
      return null;
    }
    return {
      ...toSafeRecord(row),
      encryptedPassword: row.encryptedPassword,
      sesOwnershipToken: row.sesOwnershipToken,
      sesDkimTokensJson: row.sesDkimTokensJson,
    };
  }

  /**
   * Resolves effective internal email config for a workspace:
   * workspace-scoped active config first, falling back to org-level (workspaceId: null) config.
   */
  async findEffectiveInternalForWorkspace(
    organizationId: string,
    workspaceId?: string | null,
  ): Promise<InternalOrgEmailConfigRecord | null> {
    if (!workspaceId) {
      return this.findInternalByOrganizationId(organizationId, null);
    }

    const rows = await this.prisma.smtpConfig.findMany({
      where: {
        organizationId,
        OR: [{ workspaceId }, { workspaceId: null }],
      },
      select: SMTP_CONFIG_INTERNAL_SELECT,
    });

    const workspaceRow = rows.find((r) => r.workspaceId === workspaceId) ?? null;
    const orgRow = rows.find((r) => r.workspaceId === null) ?? null;

    const chosen =
      workspaceRow && workspaceRow.activeMode !== "PLATFORM_DEFAULT"
        ? workspaceRow
        : (orgRow ?? workspaceRow);

    if (!chosen) {
      return null;
    }

    return {
      ...toSafeRecord(chosen),
      encryptedPassword: chosen.encryptedPassword,
      sesOwnershipToken: chosen.sesOwnershipToken,
      sesDkimTokensJson: chosen.sesDkimTokensJson,
    };
  }

  async listActiveOrgSesDomainsExcludingOrg(
    excludeOrganizationId: string,
  ): Promise<Array<{ organizationId: string; sesDomain: string }>> {
    return this.prisma.organizationSesDomain.findMany({
      where: {
        organizationId: { not: excludeOrganizationId },
        organization: { deletedAt: null },
      },
      select: {
        organizationId: true,
        sesDomain: true,
      },
    });
  }

  async countOtherActiveOrgsUsingSesDomain(
    sesDomain: string,
    excludeOrganizationId: string,
  ): Promise<number> {
    return this.prisma.organizationSesDomain.count({
      where: {
        sesDomain,
        organizationId: { not: excludeOrganizationId },
        organization: { deletedAt: null },
      },
    });
  }

  async upsertSmtpConfig(input: {
    id: string;
    organizationId: string;
    workspaceId?: string | null;
    fromName: string;
    fromAddress: string;
    replyTo: string | null;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUsername: string | null;
    encryptedPassword: string | null;
  }): Promise<SafeOrgEmailConfigRecord> {
    const scopeWorkspaceId = input.workspaceId ?? null;
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.smtpConfig.findFirst({
        where: { organizationId: input.organizationId, workspaceId: scopeWorkspaceId },
        select: { id: true },
      });

      if (existing) {
        return tx.smtpConfig.update({
          where: { id: existing.id },
          data: {
            activeMode: "PLATFORM_DEFAULT",
            configuredMode: "CUSTOM_SMTP",
            verificationStatus: "PENDING",
            fromName: input.fromName,
            fromAddress: input.fromAddress,
            replyTo: input.replyTo,
            smtpHost: input.smtpHost,
            smtpPort: input.smtpPort,
            smtpSecure: input.smtpSecure,
            smtpUsername: input.smtpUsername,
            encryptedPassword: input.encryptedPassword,
            verifiedAt: null,
            lastError: null,
          },
          select: {
            ...SMTP_CONFIG_PUBLIC_SELECT,
            encryptedPassword: true,
          },
        });
      }

      return tx.smtpConfig.create({
        data: {
          id: input.id,
          organizationId: input.organizationId,
          workspaceId: scopeWorkspaceId,
          activeMode: "PLATFORM_DEFAULT",
          configuredMode: "CUSTOM_SMTP",
          verificationStatus: "PENDING",
          fromName: input.fromName,
          fromAddress: input.fromAddress,
          replyTo: input.replyTo,
          smtpHost: input.smtpHost,
          smtpPort: input.smtpPort,
          smtpSecure: input.smtpSecure,
          smtpUsername: input.smtpUsername,
          encryptedPassword: input.encryptedPassword,
          verifiedAt: null,
          lastError: null,
        },
        select: {
          ...SMTP_CONFIG_PUBLIC_SELECT,
          encryptedPassword: true,
        },
      });
    });

    return toSafeRecord(row);
  }

  async markSmtpTestSuccess(
    organizationId: string,
    activateOnSuccess: boolean,
    workspaceId: string | null = null,
  ): Promise<SafeOrgEmailConfigRecord> {
    const now = new Date();
    const existing = await this.prisma.smtpConfig.findFirst({
      where: { organizationId, workspaceId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException("Organization email configuration not found.");
    }
    const row = await this.prisma.smtpConfig.update({
      where: { id: existing.id },
      data: {
        verificationStatus: "VERIFIED",
        verifiedAt: now,
        lastTestedAt: now,
        lastError: null,
        ...(activateOnSuccess ? { activeMode: "CUSTOM_SMTP" } : {}),
      },
      select: {
        ...SMTP_CONFIG_PUBLIC_SELECT,
        encryptedPassword: true,
      },
    });
    return toSafeRecord(row);
  }

  async markTestOrVerifyFailure(
    organizationId: string,
    errorMessage: string,
    workspaceId: string | null = null,
  ): Promise<SafeOrgEmailConfigRecord> {
    const existing = await this.prisma.smtpConfig.findFirst({
      where: { organizationId, workspaceId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException("Organization email configuration not found.");
    }
    const row = await this.prisma.smtpConfig.update({
      where: { id: existing.id },
      data: {
        verificationStatus: "FAILED",
        lastTestedAt: new Date(),
        lastError: errorMessage,
      },
      select: {
        ...SMTP_CONFIG_PUBLIC_SELECT,
        encryptedPassword: true,
      },
    });
    return toSafeRecord(row);
  }

  async upsertSesInitConfig(input: {
    id: string;
    organizationId: string;
    workspaceId?: string | null;
    fromName: string;
    fromAddress: string;
    replyTo: string | null;
    sesDomain: string;
    sesOwnershipToken: string;
    sesRegion: string;
    sesDkimTokens: string[];
    sesDkimRecords: DnsInstructionRecord[];
  }): Promise<SafeOrgEmailConfigRecord> {
    const scopeWorkspaceId = input.workspaceId ?? null;
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.smtpConfig.findFirst({
        where: { organizationId: input.organizationId, workspaceId: scopeWorkspaceId },
        select: { id: true, sesDomain: true },
      });

      const existingClaim = await tx.organizationSesDomain.findUnique({
        where: { sesDomain: input.sesDomain },
        select: { organizationId: true },
      });
      if (existingClaim && existingClaim.organizationId !== input.organizationId) {
        throw new ConflictException({
          code: "SES_DOMAIN_ALREADY_IN_USE",
          message: `SES sender domain "${input.sesDomain}" is already claimed by another organization.`,
        });
      }
      if (!existingClaim) {
        await tx.organizationSesDomain.create({
          data: {
            sesDomain: input.sesDomain,
            organizationId: input.organizationId,
          },
          select: { sesDomain: true },
        });
      }

      const saved = existing
        ? await tx.smtpConfig.update({
            where: { id: existing.id },
            data: {
              activeMode: "PLATFORM_DEFAULT",
              configuredMode: "SES_DKIM",
              verificationStatus: "PENDING",
              fromName: input.fromName,
              fromAddress: input.fromAddress,
              replyTo: input.replyTo,
              sesDomain: input.sesDomain,
              sesOwnershipToken: input.sesOwnershipToken,
              sesRegion: input.sesRegion,
              sesDkimTokensJson: input.sesDkimTokens as unknown as Prisma.InputJsonValue,
              sesDkimRecordsJson: input.sesDkimRecords as unknown as Prisma.InputJsonValue,
              verifiedAt: null,
              lastError: null,
            },
            select: {
              ...SMTP_CONFIG_PUBLIC_SELECT,
              encryptedPassword: true,
            },
          })
        : await tx.smtpConfig.create({
            data: {
              id: input.id,
              organizationId: input.organizationId,
              workspaceId: scopeWorkspaceId,
              activeMode: "PLATFORM_DEFAULT",
              configuredMode: "SES_DKIM",
              verificationStatus: "PENDING",
              fromName: input.fromName,
              fromAddress: input.fromAddress,
              replyTo: input.replyTo,
              sesDomain: input.sesDomain,
              sesOwnershipToken: input.sesOwnershipToken,
              sesRegion: input.sesRegion,
              sesDkimTokensJson: input.sesDkimTokens as unknown as Prisma.InputJsonValue,
              sesDkimRecordsJson: input.sesDkimRecords as unknown as Prisma.InputJsonValue,
              verifiedAt: null,
              lastError: null,
            },
            select: {
              ...SMTP_CONFIG_PUBLIC_SELECT,
              encryptedPassword: true,
            },
          });

      if (existing?.sesDomain && existing.sesDomain !== input.sesDomain) {
        const remainingCount = await tx.smtpConfig.count({
          where: {
            organizationId: input.organizationId,
            sesDomain: existing.sesDomain,
          },
        });
        if (remainingCount === 0) {
          await tx.organizationSesDomain.deleteMany({
            where: {
              organizationId: input.organizationId,
              sesDomain: existing.sesDomain,
            },
          });
        }
      }

      return saved;
    });

    return toSafeRecord(row);
  }

  async updateSesVerificationResult(input: {
    organizationId: string;
    workspaceId?: string | null;
    status: EmailVerificationStatusValue;
    sesDkimTokens: string[];
    sesDkimRecords: DnsInstructionRecord[];
    lastError: string | null;
  }): Promise<SafeOrgEmailConfigRecord> {
    const now = new Date();
    const scopeWorkspaceId = input.workspaceId ?? null;
    const existing = await this.prisma.smtpConfig.findFirst({
      where: { organizationId: input.organizationId, workspaceId: scopeWorkspaceId },
      select: { id: true },
    });
    if (!existing) {
      throw new NotFoundException("Organization email configuration not found.");
    }

    const row = await this.prisma.smtpConfig.update({
      where: { id: existing.id },
      data: {
        verificationStatus: input.status,
        sesDkimTokensJson: input.sesDkimTokens as unknown as Prisma.InputJsonValue,
        sesDkimRecordsJson: input.sesDkimRecords as unknown as Prisma.InputJsonValue,
        lastTestedAt: now,
        lastError: input.lastError,
        ...(input.status === "VERIFIED"
          ? {
              activeMode: "SES_DKIM",
              verifiedAt: now,
            }
          : {}),
      },
      select: {
        ...SMTP_CONFIG_PUBLIC_SELECT,
        encryptedPassword: true,
      },
    });
    return toSafeRecord(row);
  }

  async revertToDefault(
    organizationId: string,
    clearSavedConfig: boolean,
    workspaceId: string | null = null,
  ): Promise<SafeOrgEmailConfigRecord | null> {
    const row = await this.prisma.$transaction(async (tx) => {
      const existing = await tx.smtpConfig.findFirst({
        where: { organizationId, workspaceId },
        select: { id: true, sesDomain: true },
      });
      if (!existing) {
        return null;
      }

      const updated = await tx.smtpConfig.update({
        where: { id: existing.id },
        data: {
          activeMode: "PLATFORM_DEFAULT",
          configuredMode: "PLATFORM_DEFAULT",
          verificationStatus: "UNVERIFIED",
          verifiedAt: null,
          lastError: null,
          ...(clearSavedConfig
            ? {
                fromName: null,
                fromAddress: null,
                replyTo: null,
                smtpHost: null,
                smtpPort: null,
                smtpSecure: false,
                smtpUsername: null,
                encryptedPassword: null,
                sesDomain: null,
                sesOwnershipToken: null,
                sesRegion: null,
                sesDkimTokensJson: Prisma.JsonNull,
                sesDkimRecordsJson: Prisma.JsonNull,
              }
            : {}),
        },
        select: {
          ...SMTP_CONFIG_PUBLIC_SELECT,
          encryptedPassword: true,
        },
      });

      if (clearSavedConfig && existing.sesDomain) {
        const remainingCount = await tx.smtpConfig.count({
          where: {
            organizationId,
            sesDomain: existing.sesDomain,
          },
        });
        if (remainingCount === 0) {
          await tx.organizationSesDomain.deleteMany({
            where: {
              organizationId,
              sesDomain: existing.sesDomain,
            },
          });
        }
      }

      return updated;
    });

    return row ? toSafeRecord(row) : null;
  }
}
