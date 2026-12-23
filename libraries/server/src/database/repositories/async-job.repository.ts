import { Injectable } from "@nestjs/common";
import { generatePrefixedId } from "@credify/helpers";
import type { AsyncJobStatus, AsyncJobType, Prisma } from "../generated/prisma/client.js";
import { PrismaService } from "../prisma.service.js";

type DbClient = PrismaService | Prisma.TransactionClient;

export const ASYNC_JOB_SELECT = {
  id: true,
  organizationId: true,
  workspaceId: true,
  type: true,
  status: true,
  isTest: true,
  resourceType: true,
  resourceId: true,
  title: true,
  progressCurrent: true,
  progressTotal: true,
  failedCount: true,
  attemptCount: true,
  temporalWorkflowId: true,
  createdByUserId: true,
  errorSummary: true,
  metadataJson: true,
  cancelRequestedAt: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.AsyncJobSelect;

export type AsyncJobRecord = Prisma.AsyncJobGetPayload<{ select: typeof ASYNC_JOB_SELECT }>;

export const ASYNC_JOB_EVENT_SELECT = {
  id: true,
  jobId: true,
  step: true,
  status: true,
  message: true,
  detailJson: true,
  createdAt: true,
} as const satisfies Prisma.AsyncJobEventSelect;

export type AsyncJobEventRecord = Prisma.AsyncJobEventGetPayload<{
  select: typeof ASYNC_JOB_EVENT_SELECT;
}>;

@Injectable()
export class AsyncJobRepository {
  constructor(private readonly prisma: PrismaService) {}

  async create(
    data: {
      id?: string;
      organizationId: string;
      workspaceId: string | null;
      type: AsyncJobType;
      status?: AsyncJobStatus;
      isTest?: boolean;
      resourceType: string;
      resourceId: string;
      title: string;
      progressCurrent?: number;
      progressTotal?: number;
      failedCount?: number;
      attemptCount?: number;
      temporalWorkflowId?: string | null;
      createdByUserId?: string | null;
      errorSummary?: string | null;
      metadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      startedAt?: Date | null;
      finishedAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobRecord> {
    return db.asyncJob.create({
      data: {
        id: data.id ?? generatePrefixedId("job"),
        organizationId: data.organizationId,
        workspaceId: data.workspaceId,
        type: data.type,
        status: data.status ?? "QUEUED",
        isTest: data.isTest ?? false,
        resourceType: data.resourceType,
        resourceId: data.resourceId,
        title: data.title,
        progressCurrent: data.progressCurrent ?? 0,
        progressTotal: data.progressTotal ?? 1,
        failedCount: data.failedCount ?? 0,
        attemptCount: data.attemptCount ?? 1,
        temporalWorkflowId: data.temporalWorkflowId ?? null,
        createdByUserId: data.createdByUserId ?? null,
        errorSummary: data.errorSummary ?? null,
        ...(data.metadataJson !== undefined ? { metadataJson: data.metadataJson } : {}),
        startedAt: data.startedAt ?? null,
        finishedAt: data.finishedAt ?? null,
      },
      select: ASYNC_JOB_SELECT,
    });
  }

  async createEvent(
    data: {
      jobId: string;
      step: string;
      status: string;
      message: string;
      detailJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobEventRecord> {
    return db.asyncJobEvent.create({
      data: {
        id: generatePrefixedId("jbe"),
        jobId: data.jobId,
        step: data.step,
        status: data.status,
        message: data.message,
        ...(data.detailJson !== undefined ? { detailJson: data.detailJson } : {}),
      },
      select: ASYNC_JOB_EVENT_SELECT,
    });
  }

  async findById(id: string, db: DbClient = this.prisma): Promise<AsyncJobRecord | null> {
    return db.asyncJob.findUnique({
      where: { id },
      select: ASYNC_JOB_SELECT,
    });
  }

  async findByIdScoped(
    input: {
      id: string;
      organizationId: string;
      workspaceId: string;
      includeOrgDataExports: boolean;
      isTestFilter?: boolean;
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobRecord | null> {
    const scopeOr: Prisma.AsyncJobWhereInput[] = [
      { organizationId: input.organizationId, workspaceId: input.workspaceId },
    ];
    if (input.includeOrgDataExports) {
      scopeOr.push({
        organizationId: input.organizationId,
        workspaceId: null,
        type: "DATA_EXPORT",
      });
    }

    return db.asyncJob.findFirst({
      where: {
        id: input.id,
        OR: scopeOr,
        ...(input.isTestFilter !== undefined ? { isTest: input.isTestFilter } : {}),
      },
      select: ASYNC_JOB_SELECT,
    });
  }

  async findLatestByResource(
    input: {
      organizationId: string;
      workspaceId?: string | null;
      type?: AsyncJobType;
      resourceType: string;
      resourceId: string;
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobRecord | null> {
    return db.asyncJob.findFirst({
      where: {
        organizationId: input.organizationId,
        ...(input.workspaceId !== undefined ? { workspaceId: input.workspaceId } : {}),
        ...(input.type ? { type: input.type } : {}),
        resourceType: input.resourceType,
        resourceId: input.resourceId,
      },
      orderBy: { createdAt: "desc" },
      select: ASYNC_JOB_SELECT,
    });
  }

  async update(
    id: string,
    data: {
      status?: AsyncJobStatus;
      title?: string;
      progressCurrent?: number;
      progressTotal?: number;
      failedCount?: number;
      attemptCount?: number;
      temporalWorkflowId?: string | null;
      errorSummary?: string | null;
      metadataJson?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
      cancelRequestedAt?: Date | null;
      startedAt?: Date | null;
      finishedAt?: Date | null;
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobRecord> {
    return db.asyncJob.update({
      where: { id },
      data,
      select: ASYNC_JOB_SELECT,
    });
  }

  private buildScopedWhere(input: {
    organizationId: string;
    workspaceId: string;
    includeOrgDataExports: boolean;
    type?: AsyncJobType;
    status?: AsyncJobStatus;
    isTestFilter?: boolean;
    search?: string;
    cursor?: { createdAt: Date; id: string };
  }): Prisma.AsyncJobWhereInput {
    const scopeOr: Prisma.AsyncJobWhereInput[] = [
      { organizationId: input.organizationId, workspaceId: input.workspaceId },
    ];
    if (input.includeOrgDataExports) {
      scopeOr.push({
        organizationId: input.organizationId,
        workspaceId: null,
        type: "DATA_EXPORT",
      });
    }

    const andConditions: Prisma.AsyncJobWhereInput[] = [{ OR: scopeOr }];
    if (input.type) {
      andConditions.push({ type: input.type });
    }
    if (input.status) {
      andConditions.push({ status: input.status });
    }
    if (input.isTestFilter !== undefined) {
      andConditions.push({ isTest: input.isTestFilter });
    }
    if (input.search && input.search.trim().length > 0) {
      const q = input.search.trim();
      andConditions.push({
        OR: [
          { title: { contains: q, mode: "insensitive" } },
          { resourceId: { contains: q, mode: "insensitive" } },
          { errorSummary: { contains: q, mode: "insensitive" } },
        ],
      });
    }
    if (input.cursor) {
      andConditions.push({
        OR: [
          { createdAt: { lt: input.cursor.createdAt } },
          { createdAt: input.cursor.createdAt, id: { lt: input.cursor.id } },
        ],
      });
    }

    return { AND: andConditions };
  }

  async listScoped(
    input: {
      organizationId: string;
      workspaceId: string;
      includeOrgDataExports: boolean;
      type?: AsyncJobType;
      status?: AsyncJobStatus;
      isTestFilter?: boolean;
      search?: string;
      page: number;
      limit: number;
    },
    db: DbClient = this.prisma,
  ): Promise<{ items: AsyncJobRecord[]; total: number }> {
    const where = this.buildScopedWhere(input);

    const [items, total] = await Promise.all([
      db.asyncJob.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        skip: (input.page - 1) * input.limit,
        take: input.limit,
        select: ASYNC_JOB_SELECT,
      }),
      db.asyncJob.count({ where }),
    ]);

    return { items, total };
  }

  async listScopedCursor(
    input: {
      organizationId: string;
      workspaceId: string;
      includeOrgDataExports: boolean;
      type?: AsyncJobType;
      status?: AsyncJobStatus;
      isTestFilter?: boolean;
      search?: string;
      limit: number;
      cursor?: { createdAt: Date; id: string };
    },
    db: DbClient = this.prisma,
  ): Promise<AsyncJobRecord[]> {
    const where = this.buildScopedWhere(input);
    return db.asyncJob.findMany({
      where,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: input.limit + 1,
      select: ASYNC_JOB_SELECT,
    });
  }

  async listEvents(jobId: string, db: DbClient = this.prisma): Promise<AsyncJobEventRecord[]> {
    return db.asyncJobEvent.findMany({
      where: { jobId },
      orderBy: { createdAt: "asc" },
      select: ASYNC_JOB_EVENT_SELECT,
    });
  }

  async countTerminalOlderThan(cutoff: Date, db: DbClient = this.prisma): Promise<number> {
    return db.asyncJob.count({
      where: {
        status: { in: ["SUCCEEDED", "PARTIAL_FAILURE", "FAILED", "CANCELLED"] },
        createdAt: { lt: cutoff },
      },
    });
  }

  async deleteTerminalOlderThanBatch(
    cutoff: Date,
    batchSize: number,
    db: DbClient = this.prisma,
  ): Promise<number> {
    const candidates = await db.asyncJob.findMany({
      where: {
        status: { in: ["SUCCEEDED", "PARTIAL_FAILURE", "FAILED", "CANCELLED"] },
        createdAt: { lt: cutoff },
      },
      orderBy: { createdAt: "asc" },
      take: batchSize,
      select: { id: true },
    });
    if (candidates.length === 0) {
      return 0;
    }
    const deleted = await db.asyncJob.deleteMany({
      where: { id: { in: candidates.map((c) => c.id) } },
    });
    return deleted.count;
  }
}
