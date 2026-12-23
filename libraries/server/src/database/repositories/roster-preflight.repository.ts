import { Injectable } from "@nestjs/common";
import type { Prisma, RosterPreflight, RosterPreflightStatus } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class RosterPreflightRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id: string;
      organizationId: string;
      workspaceId: string;
      achievementId: string | null;
      createdByUserId: string | null;
      isTest: boolean;
      fileName: string;
      fileFormat: string;
      sheetName: string | null;
      availableSheetsJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      rawStorageKey: string;
      overflowPreviewsStorageKey: string | null;
      headersJson: Prisma.InputJsonValue;
      mappingJson: Prisma.InputJsonValue;
      rowOverridesJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      summaryJson: Prisma.InputJsonValue;
      totalRows: number;
      validCount: number;
      warningCount: number;
      errorCount: number;
      expiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<RosterPreflight> {
    return db.rosterPreflight.create({
      data: {
        ...data,
        status: "STAGED",
      },
    });
  }

  async findByIdInWorkspace(
    organizationId: string,
    workspaceId: string,
    id: string,
    isTest?: boolean,
    db: DbClient = this.prisma,
  ): Promise<RosterPreflight | null> {
    return db.rosterPreflight.findFirst({
      where: {
        id,
        organizationId,
        workspaceId,
        ...(isTest !== undefined ? { isTest } : {}),
      },
    });
  }

  async updateEvaluation(
    id: string,
    data: {
      achievementId?: string | null;
      isTest?: boolean;
      mappingJson?: Prisma.InputJsonValue;
      rowOverridesJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      summaryJson: Prisma.InputJsonValue;
      overflowPreviewsStorageKey?: string | null;
      validCount: number;
      warningCount: number;
      errorCount: number;
    },
    db: DbClient = this.prisma,
  ): Promise<RosterPreflight> {
    return db.rosterPreflight.update({
      where: { id },
      data,
    });
  }

  async markExpiredIfStaged(
    id: string,
    organizationId: string,
    workspaceId: string,
    db: DbClient = this.prisma,
  ): Promise<boolean> {
    const res = await db.rosterPreflight.updateMany({
      where: {
        id,
        organizationId,
        workspaceId,
        status: "STAGED",
      },
      data: {
        status: "EXPIRED" satisfies RosterPreflightStatus,
      },
    });
    return res.count > 0;
  }

  async claimForDispatchTx(
    tx: Prisma.TransactionClient,
    input: {
      id: string;
      organizationId: string;
      workspaceId: string;
      now: Date;
    },
  ): Promise<boolean> {
    const res = await tx.rosterPreflight.updateMany({
      where: {
        id: input.id,
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        status: "STAGED",
        expiresAt: { gt: input.now },
      },
      data: {
        status: "DISPATCHED" satisfies RosterPreflightStatus,
      },
    });
    return res.count === 1;
  }

  async linkDispatchedBatchTx(
    tx: Prisma.TransactionClient,
    id: string,
    batchId: string,
  ): Promise<void> {
    await tx.rosterPreflight.update({
      where: { id },
      data: { dispatchedBatchId: batchId },
      select: { id: true },
    });
  }
}
