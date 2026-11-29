import { Injectable } from "@nestjs/common";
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

  async findSafeByOrganizationId(organizationId: string): Promise<SafeOrgEmailConfigRecord | null> {
    const row = await this.prisma.smtpConfig.findUnique({
      where: { organizationId },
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
  ): Promise<InternalOrgEmailConfigRecord | null> {
    const row = await this.prisma.smtpConfig.findUnique({
      where: { organizationId },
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

  async listActiveOrgSesDomainsExcludingOrg(
    excludeOrganizationId: string,
  ): Promise<Array<{ organizationId: string; sesDomain: string }>> {
    const rows = await this.prisma.smtpConfig.findMany({
      where: {
        organizationId: { not: excludeOrganizationId },
        sesDomain: { not: null },
        organization: { deletedAt: null },
      },
      select: {
        organizationId: true,
        sesDomain: true,
      },
    });
    return rows.filter(
      (r): r is { organizationId: string; sesDomain: string } => typeof r.sesDomain === "string",
    );
  }

  async countOtherActiveOrgsUsingSesDomain(
    sesDomain: string,
    excludeOrganizationId: string,
  ): Promise<number> {
    return this.prisma.smtpConfig.count({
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
    fromName: string;
    fromAddress: string;
    replyTo: string | null;
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUsername: string | null;
    encryptedPassword: string | null;
  }): Promise<SafeOrgEmailConfigRecord> {
    const row = await this.prisma.smtpConfig.upsert({
      where: { organizationId: input.organizationId },
      create: {
        id: input.id,
        organizationId: input.organizationId,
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
      update: {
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

    return toSafeRecord(row);
  }

  async markSmtpTestSuccess(
    organizationId: string,
    activateOnSuccess: boolean,
  ): Promise<SafeOrgEmailConfigRecord> {
    const now = new Date();
    const row = await this.prisma.smtpConfig.update({
      where: { organizationId },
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
  ): Promise<SafeOrgEmailConfigRecord> {
    const row = await this.prisma.smtpConfig.update({
      where: { organizationId },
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
    fromName: string;
    fromAddress: string;
    replyTo: string | null;
    sesDomain: string;
    sesOwnershipToken: string;
    sesRegion: string;
    sesDkimTokens: string[];
    sesDkimRecords: DnsInstructionRecord[];
  }): Promise<SafeOrgEmailConfigRecord> {
    const row = await this.prisma.smtpConfig.upsert({
      where: { organizationId: input.organizationId },
      create: {
        id: input.id,
        organizationId: input.organizationId,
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
      update: {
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
    return toSafeRecord(row);
  }

  async updateSesVerificationResult(input: {
    organizationId: string;
    status: EmailVerificationStatusValue;
    sesDkimTokens: string[];
    sesDkimRecords: DnsInstructionRecord[];
    lastError: string | null;
  }): Promise<SafeOrgEmailConfigRecord> {
    const now = new Date();
    const row = await this.prisma.smtpConfig.update({
      where: { organizationId: input.organizationId },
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
  ): Promise<SafeOrgEmailConfigRecord | null> {
    const existing = await this.prisma.smtpConfig.findUnique({
      where: { organizationId },
      select: { id: true },
    });
    if (!existing) {
      return null;
    }

    const row = await this.prisma.smtpConfig.update({
      where: { organizationId },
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
    return toSafeRecord(row);
  }
}
