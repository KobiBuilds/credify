import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { AuditActorType, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const AUDIT_LOG_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  actorType: true,
  actorId: true,
  actorLabel: true,
  action: true,
  resourceType: true,
  resourceId: true,
  metadataJson: true,
  ipHash: true,
  requestId: true,
  traceId: true,
  createdAt: true,
} as const;

export type AuditLogRecord = Prisma.AuditLogGetPayload<{
  select: typeof AUDIT_LOG_SELECT;
}>;

export interface ListAuditLogsFilter {
  organizationId: string;
  workspaceId?: string;
  action?: string;
  actorType?: AuditActorType;
  resourceType?: string;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
}

/**
 * Strictly append-only AuditLog repository (F023 §4.2, AC-3).
 * Exposes ZERO update or delete methods.
 */
@Injectable()
export class AuditLogRepository {
  constructor(private readonly prisma: PrismaService) {}

  async append(
    data: {
      organizationId: string;
      workspaceId?: string | null;
      actorType: AuditActorType;
      actorId?: string | null;
      actorLabel?: string | null;
      action: string;
      resourceType: string;
      resourceId?: string | null;
      metadataJson?: Prisma.InputJsonValue;
      ipHash?: string | null;
      requestId?: string | null;
      traceId?: string | null;
    },
    db: DbClient = this.prisma,
  ): Promise<AuditLogRecord> {
    return db.auditLog.create({
      data: {
        id: generatePrefixedId("aud"),
        organizationId: data.organizationId,
        workspaceId: data.workspaceId ?? null,
        actorType: data.actorType,
        actorId: data.actorId ?? null,
        actorLabel: data.actorLabel ?? null,
        action: data.action,
        resourceType: data.resourceType,
        resourceId: data.resourceId ?? null,
        ...(data.metadataJson !== undefined ? { metadataJson: data.metadataJson } : {}),
        ipHash: data.ipHash ?? null,
        requestId: data.requestId ?? null,
        traceId: data.traceId ?? null,
      },
      select: AUDIT_LOG_SELECT,
    });
  }

  private buildWhere(
    filter: Omit<ListAuditLogsFilter, "page" | "limit">,
  ): Prisma.AuditLogWhereInput {
    const createdAt: Prisma.DateTimeFilter = {};
    if (filter.from) createdAt.gte = filter.from;
    if (filter.to) createdAt.lte = filter.to;

    return {
      organizationId: filter.organizationId,
      ...(filter.workspaceId ? { workspaceId: filter.workspaceId } : {}),
      ...(filter.action ? { action: filter.action } : {}),
      ...(filter.actorType ? { actorType: filter.actorType } : {}),
      ...(filter.resourceType ? { resourceType: filter.resourceType } : {}),
      ...(filter.from || filter.to ? { createdAt } : {}),
    };
  }

  async listPaginated(
    filter: ListAuditLogsFilter,
    db: DbClient = this.prisma,
  ): Promise<{ items: AuditLogRecord[]; total: number }> {
    const where = this.buildWhere(filter);
    const [items, total] = await Promise.all([
      db.auditLog.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (filter.page - 1) * filter.limit,
        take: filter.limit,
        select: AUDIT_LOG_SELECT,
      }),
      db.auditLog.count({ where }),
    ]);

    return { items, total };
  }

  async listCursor(
    filter: Omit<ListAuditLogsFilter, "page"> & { cursor?: { createdAt: Date; id: string } },
    db: DbClient = this.prisma,
  ): Promise<AuditLogRecord[]> {
    const baseWhere = this.buildWhere(filter);
    const where: Prisma.AuditLogWhereInput = filter.cursor
      ? {
          AND: [
            baseWhere,
            {
              OR: [
                { createdAt: { lt: filter.cursor.createdAt } },
                { createdAt: filter.cursor.createdAt, id: { lt: filter.cursor.id } },
              ],
            },
          ],
        }
      : baseWhere;

    return db.auditLog.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: filter.limit + 1,
      select: AUDIT_LOG_SELECT,
    });
  }

  async listForExport(
    filter: Omit<ListAuditLogsFilter, "page" | "limit"> & { maxRows: number },
    db: DbClient = this.prisma,
  ): Promise<AuditLogRecord[]> {
    const where = this.buildWhere(filter);
    return db.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filter.maxRows,
      select: AUDIT_LOG_SELECT,
    });
  }
}
