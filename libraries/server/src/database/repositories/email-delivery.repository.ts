import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type {
  EmailDeliveryKind,
  EmailDeliveryStatus,
  Prisma,
} from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

export const EMAIL_DELIVERY_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  credentialId: true,
  recipientEmailHash: true,
  kind: true,
  provider: true,
  providerMessageId: true,
  status: true,
  bounceType: true,
  bounceReason: true,
  errorSummary: true,
  sentAt: true,
  deliveredAt: true,
  openedAt: true,
  clickedAt: true,
  bouncedAt: true,
  complainedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export const EMAIL_DELIVERY_DSAR_SELECT = {
  id: true,
  credentialId: true,
  kind: true,
  provider: true,
  status: true,
  sentAt: true,
  deliveredAt: true,
  openedAt: true,
  bouncedAt: true,
  complainedAt: true,
} as const;

export interface EmailDeliveryRecord {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  credentialId: string | null;
  recipientEmailHash: string;
  kind: EmailDeliveryKind;
  provider: string;
  providerMessageId: string | null;
  status: EmailDeliveryStatus;
  bounceType: string | null;
  bounceReason: string | null;
  errorSummary: string | null;
  sentAt: Date | null;
  deliveredAt: Date | null;
  openedAt: Date | null;
  clickedAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface EmailDeliveryDsarRecord {
  id: string;
  credentialId: string | null;
  kind: EmailDeliveryKind;
  provider: string;
  status: EmailDeliveryStatus;
  sentAt: Date | null;
  deliveredAt: Date | null;
  openedAt: Date | null;
  bouncedAt: Date | null;
  complainedAt: Date | null;
}

/**
 * Monotonic status precedence for webhook correlation (F043 §4.1):
 * QUEUED (0) < SENT (1) < SOFT_BOUNCED (2) < DELIVERED (3) < OPENED (4) < CLICKED (5) < HARD_BOUNCED (6) < COMPLAINED (7).
 * FAILED / SUPPRESSED have rank 0 so a late webhook delivery can still advance them if a provider eventually dispatched.
 */
export const EMAIL_DELIVERY_STATUS_RANK: Readonly<Record<EmailDeliveryStatus, number>> = {
  QUEUED: 0,
  FAILED: 0,
  SUPPRESSED: 0,
  SENT: 1,
  SOFT_BOUNCED: 2,
  DELIVERED: 3,
  OPENED: 4,
  CLICKED: 5,
  HARD_BOUNCED: 6,
  COMPLAINED: 7,
};

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class EmailDeliveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    input: {
      id?: string;
      organizationId: string;
      workspaceId?: string | null;
      credentialId?: string | null;
      recipientEmailHash: string;
      kind: EmailDeliveryKind;
      provider: string;
      providerMessageId?: string | null;
      status: EmailDeliveryStatus;
      bounceType?: string | null;
      bounceReason?: string | null;
      errorSummary?: string | null;
      sentAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<EmailDeliveryRecord> {
    return db.emailDelivery.create({
      data: {
        id: input.id ?? generatePrefixedId("emd"),
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? null,
        credentialId: input.credentialId ?? null,
        recipientEmailHash: input.recipientEmailHash,
        kind: input.kind,
        provider: input.provider,
        providerMessageId: input.providerMessageId ?? null,
        status: input.status,
        bounceType: input.bounceType ?? null,
        bounceReason: input.bounceReason ?? null,
        errorSummary: input.errorSummary ?? null,
        sentAt: input.sentAt ?? null,
      },
      select: EMAIL_DELIVERY_SELECT,
    });
  }

  async listByCredentialId(
    organizationId: string,
    credentialId: string,
    db: DbClient = this.prisma,
  ): Promise<EmailDeliveryRecord[]> {
    return db.emailDelivery.findMany({
      where: { organizationId, credentialId },
      select: EMAIL_DELIVERY_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async updateFromWebhookMonotonic(input: {
    provider: string;
    providerMessageId: string;
    recipientEmailHash?: string | null;
    nextStatus: EmailDeliveryStatus;
    eventTime: Date;
    bounceType?: string | null;
    bounceReason?: string | null;
  }): Promise<number> {
    const providerMessageId = input.providerMessageId.trim();
    if (!providerMessageId) {
      return 0;
    }

    const rows = await this.prisma.emailDelivery.findMany({
      where: {
        provider: input.provider,
        providerMessageId,
        ...(input.recipientEmailHash ? { recipientEmailHash: input.recipientEmailHash } : {}),
      },
      select: EMAIL_DELIVERY_SELECT,
      take: 25,
    });

    if (rows.length === 0) {
      return 0;
    }

    const incomingRank = EMAIL_DELIVERY_STATUS_RANK[input.nextStatus] ?? 0;
    let updatedCount = 0;

    for (const existing of rows) {
      const existingRank = EMAIL_DELIVERY_STATUS_RANK[existing.status] ?? 0;
      const nextData: Prisma.EmailDeliveryUpdateInput = {};

      if (incomingRank > existingRank) {
        nextData.status = input.nextStatus;
      }

      if (input.nextStatus === "DELIVERED" && !existing.deliveredAt) {
        nextData.deliveredAt = input.eventTime;
      }
      if (input.nextStatus === "OPENED" && !existing.openedAt) {
        nextData.openedAt = input.eventTime;
      }
      if (input.nextStatus === "CLICKED" && !existing.clickedAt) {
        nextData.clickedAt = input.eventTime;
      }
      if (input.nextStatus === "SOFT_BOUNCED" || input.nextStatus === "HARD_BOUNCED") {
        if (!existing.bouncedAt) {
          nextData.bouncedAt = input.eventTime;
        }
        if (input.bounceType) {
          if (input.nextStatus === "HARD_BOUNCED" || !existing.bounceType) {
            nextData.bounceType = input.bounceType.slice(0, 64);
          }
        }
        if (input.bounceReason) {
          if (input.nextStatus === "HARD_BOUNCED" || !existing.bounceReason) {
            nextData.bounceReason = input.bounceReason.slice(0, 500);
          }
        }
      }
      if (input.nextStatus === "COMPLAINED" && !existing.complainedAt) {
        nextData.complainedAt = input.eventTime;
      }

      if (Object.keys(nextData).length === 0) {
        continue;
      }

      await this.prisma.emailDelivery.update({
        where: { id: existing.id },
        data: nextData,
        select: { id: true },
      });
      updatedCount += 1;
    }

    return updatedCount;
  }

  async listForDsarExport(
    organizationId: string,
    recipientEmailHash: string,
    db: DbClient = this.prisma,
  ): Promise<EmailDeliveryDsarRecord[]> {
    return db.emailDelivery.findMany({
      where: {
        organizationId,
        recipientEmailHash,
      },
      select: EMAIL_DELIVERY_DSAR_SELECT,
      orderBy: { createdAt: "desc" },
    });
  }

  async anonymizeForDsarErasure(
    organizationId: string,
    recipientEmailHash: string,
    anonymizedEmailHash: string,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.emailDelivery.updateMany({
      where: {
        organizationId,
        recipientEmailHash,
      },
      data: {
        recipientEmailHash: anonymizedEmailHash,
        bounceReason: null,
        errorSummary: null,
      },
    });
    return res.count;
  }

  async pruneOlderThan(cutoff: Date, batchSize = 500): Promise<number> {
    let totalDeleted = 0;
    while (true) {
      const batch = await this.prisma.emailDelivery.findMany({
        where: { createdAt: { lt: cutoff } },
        select: { id: true },
        orderBy: { createdAt: "asc" },
        take: batchSize,
      });
      if (batch.length === 0) {
        break;
      }
      const deleted = await this.prisma.emailDelivery.deleteMany({
        where: { id: { in: batch.map((row) => row.id) } },
      });
      totalDeleted += deleted.count;
      if (batch.length < batchSize) {
        break;
      }
    }
    return totalDeleted;
  }
}
