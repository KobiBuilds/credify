import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import {
  generatePrefixedId,
  type CustomDomainStatusValue,
  type DnsInstructionRecord,
  type DomainProviderId,
} from "@credify/helpers";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const CUSTOM_DOMAIN_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  hostname: true,
  isPrimary: true,
  provider: true,
  providerExternalId: true,
  status: true,
  verificationToken: true,
  cnameTarget: true,
  dnsRecordsJson: true,
  lastCheckedAt: true,
  verifiedAt: true,
  lastError: true,
  createdAt: true,
  updatedAt: true,
} as const;

export interface CustomDomainRecord {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  hostname: string;
  isPrimary: boolean;
  provider: DomainProviderId;
  providerExternalId: string | null;
  status: CustomDomainStatusValue;
  verificationToken: string;
  cnameTarget: string;
  dnsRecordsJson: Prisma.JsonValue;
  lastCheckedAt: Date | null;
  verifiedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ActiveCustomHostMatch {
  organizationId: string;
  workspaceId: string | null;
  organizationSlug: string;
  hostname: string;
  isPrimary: boolean;
}

function mapDomainRow(row: {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  hostname: string;
  isPrimary: boolean;
  provider: string;
  providerExternalId: string | null;
  status: CustomDomainStatusValue;
  verificationToken: string;
  cnameTarget: string;
  dnsRecordsJson: Prisma.JsonValue;
  lastCheckedAt: Date | null;
  verifiedAt: Date | null;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}): CustomDomainRecord {
  return {
    ...row,
    provider: row.provider as DomainProviderId,
  };
}

@Injectable()
export class CustomDomainRepository {
  constructor(private readonly prisma: PrismaService) {}

  async listByOrganization(organizationId: string): Promise<CustomDomainRecord[]> {
    const rows = await this.prisma.customDomain.findMany({
      where: { organizationId, deletedAt: null },
      select: CUSTOM_DOMAIN_SELECT,
      orderBy: [{ isPrimary: "desc" }, { createdAt: "asc" }],
    });
    return rows.map(mapDomainRow);
  }

  async findActiveByIdInOrg(
    organizationId: string,
    id: string,
  ): Promise<CustomDomainRecord | null> {
    const row = await this.prisma.customDomain.findFirst({
      where: { id, organizationId, deletedAt: null },
      select: CUSTOM_DOMAIN_SELECT,
    });
    return row ? mapDomainRow(row) : null;
  }

  async findLiveByHostname(hostname: string): Promise<CustomDomainRecord | null> {
    const row = await this.prisma.customDomain.findFirst({
      where: { hostname, deletedAt: null },
      select: CUSTOM_DOMAIN_SELECT,
    });
    return row ? mapDomainRow(row) : null;
  }

  async findVerifiedActiveByHostname(hostname: string): Promise<ActiveCustomHostMatch | null> {
    const row = await this.prisma.customDomain.findFirst({
      where: {
        hostname,
        status: "ACTIVE",
        deletedAt: null,
        organization: { deletedAt: null },
        OR: [{ workspaceId: null }, { workspace: { deletedAt: null } }],
      },
      select: {
        organizationId: true,
        workspaceId: true,
        hostname: true,
        isPrimary: true,
        organization: {
          select: { slug: true },
        },
      },
    });
    if (!row) {
      return null;
    }
    return {
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      organizationSlug: row.organization.slug,
      hostname: row.hostname,
      isPrimary: row.isPrimary,
    };
  }

  async findPrimaryActiveByScope(
    organizationId: string,
    workspaceId: string | null,
  ): Promise<string | null> {
    const row = await this.prisma.customDomain.findFirst({
      where: {
        organizationId,
        workspaceId: workspaceId ?? null,
        isPrimary: true,
        status: "ACTIVE",
        deletedAt: null,
        organization: { deletedAt: null },
        ...(workspaceId ? { workspace: { deletedAt: null } } : {}),
      },
      select: { hostname: true },
    });
    return row?.hostname ?? null;
  }

  async findPrimaryActiveByOrganizationId(organizationId: string): Promise<string | null> {
    return this.findPrimaryActiveByScope(organizationId, null);
  }

  async isAllowedForCaddyTls(hostname: string): Promise<boolean> {
    const row = await this.prisma.customDomain.findFirst({
      where: {
        hostname,
        status: { in: ["PENDING_TLS", "ACTIVE"] },
        deletedAt: null,
        organization: { deletedAt: null },
        OR: [{ workspaceId: null }, { workspace: { deletedAt: null } }],
      },
      select: { id: true },
    });
    return Boolean(row);
  }

  async countActiveInOrg(
    organizationId: string,
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<number> {
    return db.customDomain.count({
      where: { organizationId, deletedAt: null },
    });
  }

  async create(
    input: {
      organizationId: string;
      workspaceId?: string | null;
      hostname: string;
      provider: DomainProviderId;
      providerExternalId: string | null;
      status: CustomDomainStatusValue;
      verificationToken: string;
      cnameTarget: string;
      dnsRecords: DnsInstructionRecord[];
    },
    db: PrismaService | Prisma.TransactionClient = this.prisma,
  ): Promise<CustomDomainRecord> {
    const row = await db.customDomain.create({
      data: {
        id: generatePrefixedId("dom"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        hostname: input.hostname,
        isPrimary: false,
        provider: input.provider,
        providerExternalId: input.providerExternalId,
        status: input.status,
        verificationToken: input.verificationToken,
        cnameTarget: input.cnameTarget,
        dnsRecordsJson: input.dnsRecords as unknown as Prisma.InputJsonValue,
      },
      select: CUSTOM_DOMAIN_SELECT,
    });
    return mapDomainRow(row);
  }

  async applyVerificationResult(input: {
    organizationId: string;
    id: string;
    status: CustomDomainStatusValue;
    dnsRecords: DnsInstructionRecord[];
    verifiedAt: Date | null;
    lastError: string | null;
  }): Promise<CustomDomainRecord> {
    const now = new Date();
    const row = await this.prisma.$transaction(async (tx) => {
      const current = await tx.customDomain.findFirst({
        where: { id: input.id, organizationId: input.organizationId, deletedAt: null },
        select: { id: true, workspaceId: true, isPrimary: true, verifiedAt: true },
      });
      if (!current) {
        throw new Error("CUSTOM_DOMAIN_NOT_FOUND");
      }

      let nextIsPrimary = current.isPrimary;
      if (input.status === "ACTIVE" && !current.isPrimary) {
        const existingPrimary = await tx.customDomain.findFirst({
          where: {
            organizationId: input.organizationId,
            workspaceId: current.workspaceId,
            isPrimary: true,
            status: "ACTIVE",
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!existingPrimary) {
          nextIsPrimary = true;
        }
      } else if (input.status !== "ACTIVE" && current.isPrimary) {
        nextIsPrimary = false;
      }

      return tx.customDomain.update({
        where: { id: input.id },
        data: {
          status: input.status,
          isPrimary: nextIsPrimary,
          dnsRecordsJson: input.dnsRecords as unknown as Prisma.InputJsonValue,
          lastCheckedAt: now,
          verifiedAt:
            input.status === "ACTIVE" ? (input.verifiedAt ?? current.verifiedAt ?? now) : null,
          lastError: input.lastError,
        },
        select: CUSTOM_DOMAIN_SELECT,
      });
    });

    return mapDomainRow(row);
  }

  async setPrimaryAtomic(organizationId: string, id: string): Promise<CustomDomainRecord> {
    const row = await this.prisma.$transaction(async (tx) => {
      const target = await tx.customDomain.findFirst({
        where: { id, organizationId, deletedAt: null },
        select: { id: true, workspaceId: true, status: true },
      });
      if (!target) {
        throw new NotFoundException(`Custom domain "${id}" not found.`);
      }
      if (target.status !== "ACTIVE") {
        throw new ConflictException({
          code: "DOMAIN_NOT_ACTIVE",
          message: "Only ACTIVE verified custom domains can be marked as primary.",
        });
      }

      await tx.customDomain.updateMany({
        where: {
          organizationId,
          workspaceId: target.workspaceId,
          isPrimary: true,
          deletedAt: null,
          id: { not: id },
        },
        data: { isPrimary: false },
      });

      return tx.customDomain.update({
        where: { id },
        data: { isPrimary: true },
        select: CUSTOM_DOMAIN_SELECT,
      });
    });

    return mapDomainRow(row);
  }

  async softDelete(organizationId: string, id: string): Promise<boolean> {
    const res = await this.prisma.customDomain.updateMany({
      where: { id, organizationId, deletedAt: null },
      data: {
        deletedAt: new Date(),
        isPrimary: false,
      },
    });
    return res.count > 0;
  }
}
