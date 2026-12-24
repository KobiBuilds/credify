import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { Prisma, WebhookDelivery, WebhookDeliveryStatus } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class WebhookDeliveryRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      organizationId: string;
      workspaceId: string;
      webhookEndpointId: string;
      eventId: string;
      eventType: string;
      isTest: boolean;
      payloadJson: Prisma.InputJsonValue;
      replayedFromDeliveryId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookDelivery> {
    return db.webhookDelivery.create({
      data: {
        id: generatePrefixedId("whd"),
        ...data,
        status: "PENDING",
      },
    });
  }

  async findById(id: string, db: DbClient = this.prisma): Promise<WebhookDelivery | null> {
    return db.webhookDelivery.findUnique({ where: { id } });
  }

  async findByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<WebhookDelivery | null> {
    return db.webhookDelivery.findFirst({
      where: { id, organizationId, workspaceId },
    });
  }

  async listByEndpoint(
    input: {
      organizationId: string;
      workspaceId: string;
      webhookEndpointId: string;
      isTest?: boolean;
      page: number;
      limit: number;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: WebhookDelivery[]; total: number }> {
    const where: Prisma.WebhookDeliveryWhereInput = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      webhookEndpointId: input.webhookEndpointId,
      ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
    };

    const [items, total] = await Promise.all([
      db.webhookDelivery.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.webhookDelivery.count({ where }),
    ]);

    return { items, total };
  }

  async listByEndpointCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      webhookEndpointId: string;
      isTest?: boolean;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookDelivery[]> {
    const andFilters: Prisma.WebhookDeliveryWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        webhookEndpointId: input.webhookEndpointId,
        ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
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
    return db.webhookDelivery.findMany({
      where: { AND: andFilters },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async listInWorkspace(
    input: {
      organizationId: string;
      workspaceId: string;
      webhookEndpointId?: string;
      status?: WebhookDeliveryStatus;
      eventType?: string;
      isTest?: boolean;
      page: number;
      limit: number;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: WebhookDelivery[]; total: number }> {
    const where: Prisma.WebhookDeliveryWhereInput = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      ...(input.webhookEndpointId ? { webhookEndpointId: input.webhookEndpointId } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.eventType ? { eventType: input.eventType } : {}),
      ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
    };

    const [items, total] = await Promise.all([
      db.webhookDelivery.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.webhookDelivery.count({ where }),
    ]);

    return { items, total };
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      webhookEndpointId?: string;
      status?: WebhookDeliveryStatus;
      eventType?: string;
      isTest?: boolean;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookDelivery[]> {
    const andFilters: Prisma.WebhookDeliveryWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        ...(input.webhookEndpointId ? { webhookEndpointId: input.webhookEndpointId } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.eventType ? { eventType: input.eventType } : {}),
        ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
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
    return db.webhookDelivery.findMany({
      where: { AND: andFilters },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async recordAttemptOutcome(
    id: string,
    data: {
      status: WebhookDeliveryStatus;
      attemptCount: number;
      httpStatus?: number | null;
      responseBodyPreview?: string | null;
      errorMessage?: string | null;
      nextAttemptAt?: Date | null;
      deliveredAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<WebhookDelivery> {
    return db.webhookDelivery.update({
      where: { id },
      data,
    });
  }
}
