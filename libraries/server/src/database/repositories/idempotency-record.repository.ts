import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { IdempotencyRecord, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

@Injectable()
export class IdempotencyRecordRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findByCompositeKey(
    workspaceId: string,
    method: string,
    path: string,
    idempotencyKey: string,
    db: DbClient = this.prisma,
  ): Promise<IdempotencyRecord | null> {
    return db.idempotencyRecord.findUnique({
      where: {
        workspaceId_method_path_idempotencyKey: {
          workspaceId,
          method,
          path,
          idempotencyKey,
        },
      },
    });
  }

  async createInFlight(
    data: {
      workspaceId: string;
      method: string;
      path: string;
      idempotencyKey: string;
      requestHash: string;
      expiresAt: Date;
    },
    db: DbClient = this.prisma,
  ): Promise<IdempotencyRecord> {
    return db.idempotencyRecord.create({
      data: {
        id: generatePrefixedId("idr"),
        ...data,
        statusCode: null,
      },
    });
  }

  async complete(
    id: string,
    statusCode: number,
    responseJson: Prisma.InputJsonValue,
    db: DbClient = this.prisma,
  ): Promise<IdempotencyRecord> {
    return db.idempotencyRecord.update({
      where: { id },
      data: { statusCode, responseJson },
    });
  }

  async deleteById(id: string, db: DbClient = this.prisma): Promise<void> {
    await db.idempotencyRecord.deleteMany({ where: { id } });
  }

  async deleteInFlightById(id: string, db: DbClient = this.prisma): Promise<void> {
    await db.idempotencyRecord.deleteMany({
      where: { id, statusCode: null },
    });
  }

  async deleteStaleInFlightById(
    id: string,
    staleBefore: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.idempotencyRecord.deleteMany({
      where: {
        id,
        statusCode: null,
        createdAt: { lte: staleBefore },
      },
    });
    return res.count;
  }

  async deleteStaleInFlightByCompositeKey(
    workspaceId: string,
    method: string,
    path: string,
    idempotencyKey: string,
    staleBefore: Date,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const res = await db.idempotencyRecord.deleteMany({
      where: {
        workspaceId,
        method,
        path,
        idempotencyKey,
        statusCode: null,
        createdAt: { lte: staleBefore },
      },
    });
    return res.count;
  }

  async deleteExpired(now = new Date(), db: DbClient = this.prisma): Promise<number> {
    const res = await db.idempotencyRecord.deleteMany({
      where: { expiresAt: { lte: now } },
    });
    return res.count;
  }
}
