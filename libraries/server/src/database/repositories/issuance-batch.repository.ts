import { Injectable } from "@nestjs/common";
import type { BatchStatus, IssuanceBatch, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IssuanceBatchRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      achievementId: string | null;
      certificateDesignId?: string | null;
      badgeDesignId?: string | null;
      isTest: boolean;
      sourceFileName?: string | null;
      totalCount: number;
      itemsStorageKey: string;
      temporalWorkflowId?: string | null;
      createdByUserId: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuanceBatch> {
    return db.issuanceBatch.create({
      data: {
        ...data,
        status: "QUEUED",
      },
    });
  }

  async findByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    db: DbClient = this.prisma,
    isTest?: boolean,
  ): Promise<IssuanceBatch | null> {
    return db.issuanceBatch.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        ...(isTest !== undefined ? { isTest } : {}),
      },
    });
  }

  async listInWorkspace(
    input: {
      organizationId: string;
      workspaceId: string;
      isTest?: boolean;
      page: number;
      limit: number;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: IssuanceBatch[]; total: number }> {
    const where: Prisma.IssuanceBatchWhereInput = {
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      ...(input.isTest !== undefined ? { isTest: input.isTest } : {}),
    };

    const [items, total] = await Promise.all([
      db.issuanceBatch.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
      }),
      db.issuanceBatch.count({ where }),
    ]);

    return { items, total };
  }

  async listInWorkspaceCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      isTest?: boolean;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<IssuanceBatch[]> {
    const andFilters: Prisma.IssuanceBatchWhereInput[] = [
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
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
    return db.issuanceBatch.findMany({
      where: { AND: andFilters },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
    });
  }

  async findById(id: string, db: DbClient = this.prisma): Promise<IssuanceBatch | null> {
    return db.issuanceBatch.findUnique({ where: { id } });
  }

  async setWorkflowId(
    id: string,
    temporalWorkflowId: string,
    db: DbClient = this.prisma,
  ): Promise<IssuanceBatch> {
    return db.issuanceBatch.update({
      where: { id },
      data: { temporalWorkflowId },
    });
  }

  async updateProgress(
    id: string,
    data: {
      status?: BatchStatus;
      processedCount?: number;
      failedCount?: number;
      errorsStorageKey?: string | null;
      errorsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    db: DbClient = this.prisma,
  ): Promise<IssuanceBatch> {
    return db.issuanceBatch.update({
      where: { id },
      data,
    });
  }
}
