import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { DsarRequestStatus, DsarRequestType, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const DSAR_REQUEST_SELECT = {
  id: true,
  organizationId: true,
  type: true,
  status: true,
  subjectEmailHash: true,
  requestedByUserId: true,
  affectedCredentialsCount: true,
  affectedEventsCount: true,
  exportStorageKey: true,
  errorMessage: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

export type DataSubjectRequestRecord = Prisma.DataSubjectRequestGetPayload<{
  select: typeof DSAR_REQUEST_SELECT;
}>;

@Injectable()
export class DataSubjectRequestRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id?: string;
      organizationId: string;
      type: DsarRequestType;
      status?: DsarRequestStatus;
      subjectEmailHash: string;
      requestedByUserId?: string | null;
      affectedCredentialsCount?: number;
      affectedEventsCount?: number;
      exportStorageKey?: string | null;
      completedAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<DataSubjectRequestRecord> {
    return db.dataSubjectRequest.create({
      data: {
        id: data.id ?? generatePrefixedId("dsr"),
        organizationId: data.organizationId,
        type: data.type,
        status: data.status ?? "PROCESSING",
        subjectEmailHash: data.subjectEmailHash,
        requestedByUserId: data.requestedByUserId ?? null,
        affectedCredentialsCount: data.affectedCredentialsCount ?? 0,
        affectedEventsCount: data.affectedEventsCount ?? 0,
        exportStorageKey: data.exportStorageKey ?? null,
        completedAt: data.completedAt ?? null,
      },
      select: DSAR_REQUEST_SELECT,
    });
  }

  async findByIdInOrg(
    organizationId: string,
    id: string,
    db: DbClient = this.prisma,
  ): Promise<DataSubjectRequestRecord | null> {
    return db.dataSubjectRequest.findFirst({
      where: { id, organizationId },
      select: DSAR_REQUEST_SELECT,
    });
  }

  async listInOrg(
    organizationId: string,
    limit = 50,
    db: DbClient = this.prisma,
  ): Promise<DataSubjectRequestRecord[]> {
    return db.dataSubjectRequest.findMany({
      where: { organizationId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: DSAR_REQUEST_SELECT,
    });
  }

  async markCompleted(
    id: string,
    data: {
      affectedCredentialsCount: number;
      affectedEventsCount: number;
      exportStorageKey?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<DataSubjectRequestRecord> {
    return db.dataSubjectRequest.update({
      where: { id },
      data: {
        status: "COMPLETED",
        affectedCredentialsCount: data.affectedCredentialsCount,
        affectedEventsCount: data.affectedEventsCount,
        ...(data.exportStorageKey !== undefined ? { exportStorageKey: data.exportStorageKey } : {}),
        errorMessage: null,
        completedAt: new Date(),
      },
      select: DSAR_REQUEST_SELECT,
    });
  }

  async markFailed(
    id: string,
    errorMessage: string,
    db: DbClient = this.prisma,
  ): Promise<DataSubjectRequestRecord> {
    return db.dataSubjectRequest.update({
      where: { id },
      data: {
        status: "FAILED",
        errorMessage: errorMessage.slice(0, 500),
      },
      select: DSAR_REQUEST_SELECT,
    });
  }

  async findExpiredExports(
    cutoff: Date,
    batchSize: number,
    db: DbClient = this.prisma,
  ): Promise<Array<{ id: string; organizationId: string; exportStorageKey: string | null }>> {
    return db.dataSubjectRequest.findMany({
      where: {
        type: "EXPORT",
        exportStorageKey: { not: null },
        createdAt: { lt: cutoff },
      },
      take: batchSize,
      select: {
        id: true,
        organizationId: true,
        exportStorageKey: true,
      },
    });
  }

  async countExpiredExports(cutoff: Date, db: DbClient = this.prisma): Promise<number> {
    return db.dataSubjectRequest.count({
      where: {
        type: "EXPORT",
        exportStorageKey: { not: null },
        createdAt: { lt: cutoff },
      },
    });
  }

  async clearExportStorageKeys(ids: string[], db: DbClient = this.prisma): Promise<number> {
    if (ids.length === 0) return 0;
    const res = await db.dataSubjectRequest.updateMany({
      where: { id: { in: ids } },
      data: { exportStorageKey: null },
    });
    return res.count;
  }
}
