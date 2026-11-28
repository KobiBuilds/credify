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
      templateId: string | null;
      isTest: boolean;
      totalCount: number;
      itemsStorageKey: string;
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
