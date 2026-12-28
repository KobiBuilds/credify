import { Injectable } from "@nestjs/common";
import type { Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

/**
 * Public webhook endpoint projection (CONSTITUTION.md Law #4 & scripts/repo-check.mjs).
 * Strictly omits `encryptedSecret`.
 */
export const WEBHOOK_ENDPOINT_PUBLIC_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  url: true,
  description: true,
  events: true,
  isActive: true,
  deletedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

const WEBHOOK_ENDPOINT_DELIVERY_SELECT = {
  ...WEBHOOK_ENDPOINT_PUBLIC_SELECT,
  encryptedSecret: true,
  previousEncryptedSecret: true,
  previousSecretExpiresAt: true,
} as const;

export interface WebhookEndpointPublicRecord {
  id: string;
  organizationId: string;
  workspaceId: string;
  url: string;
  description: string | null;
  events: string[];
  isActive: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WebhookEndpointDeliveryRecord extends WebhookEndpointPublicRecord {
  encryptedSecret: string;
  previousEncryptedSecret: string | null;
  previousSecretExpiresAt: Date | null;
}

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class WebhookEndpointRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      url: string;
      description: string | null;
      events: string[];
      encryptedSecret: string;
      isActive: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord> {
    return db.webhookEndpoint.create({
      data,
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
    });
  }

  async listActiveInWorkspace(
    organizationId: string,
    workspaceId: string,
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord[]> {
    return db.webhookEndpoint.findMany({
      where: { organizationId, workspaceId, deletedAt: null },
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
  }

  async listActiveInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord[]> {
    const andFilters: Prisma.WebhookEndpointWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        deletedAt: null,
      },
    ];
    if (input.cursor) {
      andFilters.push({
        OR: [
          { createdAt: { lt: input.cursor.createdAt } },
          { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
        ],
      });
    }
    return db.webhookEndpoint.findMany({
      where: { AND: andFilters },
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async findActiveByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord | null> {
    return db.webhookEndpoint.findFirst({
      where: { id, organizationId, workspaceId, deletedAt: null },
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
    });
  }

  async findSubscribedForEvent(
    organizationId: string,
    workspaceId: string,
    eventType: string,
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord[]> {
    return db.webhookEndpoint.findMany({
      where: {
        organizationId,
        workspaceId,
        isActive: true,
        deletedAt: null,
        events: { has: eventType },
      },
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
    });
  }

  async findForDeliveryById(
    id: string,
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointDeliveryRecord | null> {
    return db.webhookEndpoint.findFirst({
      where: { id, deletedAt: null },
      select: WEBHOOK_ENDPOINT_DELIVERY_SELECT,
    });
  }

  async rotateSecretAtomic(input: {
    organizationId: string;
    workspaceId: string;
    id: string;
    newEncryptedSecret: string;
    previousSecretExpiresAt: Date | null;
  }): Promise<WebhookEndpointPublicRecord | null> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.webhookEndpoint.findFirst({
        where: {
          id: input.id,
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          deletedAt: null,
        },
        select: { id: true, encryptedSecret: true },
      });
      if (!existing) {
        return null;
      }
      return tx.webhookEndpoint.update({
        where: { id: existing.id },
        data: {
          encryptedSecret: input.newEncryptedSecret,
          previousEncryptedSecret: input.previousSecretExpiresAt ? existing.encryptedSecret : null,
          previousSecretExpiresAt: input.previousSecretExpiresAt,
        },
        select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
      });
    });
  }

  async update(
    id: string,
    data: {
      url?: string;
      description?: string | null;
      events?: string[];
      isActive?: boolean;
      encryptedSecret?: string;
      previousEncryptedSecret?: string | null;
      previousSecretExpiresAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord> {
    return db.webhookEndpoint.update({
      where: { id },
      data,
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
    });
  }

  async softDelete(
    id: string,
    deletedAt = new Date(),
    db: DbClient = this.prisma,
  ): Promise<WebhookEndpointPublicRecord> {
    return db.webhookEndpoint.update({
      where: { id },
      data: { deletedAt, isActive: false },
      select: WEBHOOK_ENDPOINT_PUBLIC_SELECT,
    });
  }
}
