import { EventEmitter } from "node:events";
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  Optional,
  ServiceUnavailableException,
} from "@nestjs/common";
import { Redis } from "ioredis";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  type ApiKeyModeValue,
  type AsyncJobDetailDto,
  type AsyncJobDto,
  type AsyncJobEventDto,
  type AsyncJobEventStatus,
  type AsyncJobEventStep,
  type AsyncJobStatusValue,
  type AsyncJobStreamEventDto,
  type AsyncJobTypeValue,
  type CursorPaginatedResponseDto,
  type IssuanceBatchErrorItem,
  type PaginatedAsyncJobsDto,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import type {
  AsyncJobStatus,
  AsyncJobType,
  Prisma,
} from "../../database/generated/prisma/client.js";
import {
  AsyncJobRepository,
  type AsyncJobEventRecord,
  type AsyncJobRecord,
} from "../../database/repositories/async-job.repository.js";
import { IssuanceBatchRepository } from "../../database/repositories/issuance-batch.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import type { V1ListJobsQueryDto } from "../../dtos/b2b/v1-cursor-query.dtos.js";
import type { ListJobsQueryDto } from "../../dtos/jobs/list-jobs-query.dto.js";
import { redactString } from "../../observability/redact.util.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import { WebhooksService } from "../b2b/webhooks.service.js";
import type { StoredBatchItem } from "../b2b/b2b-credentials.service.js";
import { BillingService } from "../billing/billing.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { serializeCsvRows } from "../rosters/csv-escape.util.js";

const MAX_ERROR_SUMMARY_CHARS = 500;
const MAX_EVENT_MESSAGE_CHARS = 300;
const MAX_SSE_STREAMS_PER_WORKSPACE = 50;

export interface AsyncJobScopeContext {
  organizationId: string;
  workspaceId: string;
  includeOrgDataExports: boolean;
  apiKeyMode?: ApiKeyModeValue;
  actorUserId?: string | null;
}

function sanitizeText(raw: string | null | undefined, maxLen: number): string | null {
  if (!raw) return null;
  const cleaned = redactString(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length <= maxLen ? cleaned : `${cleaned.slice(0, maxLen - 3)}...`;
}

function workspaceChannel(workspaceId: string): string {
  return `credify:jobs:ws:${workspaceId}`;
}

function orgAdminChannel(organizationId: string): string {
  return `credify:jobs:org:${organizationId}`;
}

function isWorkflowNotFoundError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  const name = err.name.toLowerCase();
  const msg = err.message.toLowerCase();
  return (
    name.includes("workflownotfound") ||
    msg.includes("workflow not found") ||
    msg.includes("workflow execution already completed") ||
    msg.includes("not found")
  );
}

@Injectable()
export class AsyncJobsService implements OnModuleDestroy {
  private readonly logger = new Logger(AsyncJobsService.name);
  private readonly localEmitter = new EventEmitter();
  private readonly activeWorkspaceStreams = new Map<string, number>();

  private redisPub: Redis | null = null;
  private redisSub: Redis | null = null;
  private redisSubInitialized = false;
  private readonly channelSubscribers = new Map<string, Set<(payload: string) => void>>();

  constructor(
    private readonly asyncJobRepository: AsyncJobRepository,
    @Optional() private readonly batchRepository?: IssuanceBatchRepository,
    @Optional() private readonly issuedCredentialRepository?: IssuedCredentialRepository,
    @Optional() private readonly storageService?: StorageService,
    @Optional() private readonly temporalClient?: TemporalClientService,
    @Optional() private readonly webhooksService?: WebhooksService,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly orgStorageAccounting?: OrgStorageAccountingService,
  ) {
    this.localEmitter.setMaxListeners(500);
  }

  private shouldUseRedisPubSub(): boolean {
    const redisUrl = process.env.REDIS_URL?.trim();
    if (!redisUrl) return false;
    if (process.env.NODE_ENV === "test" && process.env.FORCE_REDIS_IN_TESTS !== "true") {
      return false;
    }
    return true;
  }

  private getRedisPublisher(): Redis | null {
    if (!this.shouldUseRedisPubSub()) return null;
    if (!this.redisPub) {
      this.redisPub = new Redis(process.env.REDIS_URL!.trim(), {
        lazyConnect: true,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
      });
      this.redisPub.on("error", () => {
        // Non-fatal fallback to local emitter
      });
    }
    return this.redisPub;
  }

  private async ensureRedisSubscriber(): Promise<Redis | null> {
    if (!this.shouldUseRedisPubSub()) return null;
    if (!this.redisSub) {
      this.redisSub = new Redis(process.env.REDIS_URL!.trim(), {
        lazyConnect: true,
        maxRetriesPerRequest: null,
      });
      this.redisSub.on("error", () => {
        // Keep listener resilient
      });
      this.redisSub.on("message", (channel: string, message: string) => {
        const listeners = this.channelSubscribers.get(channel);
        if (!listeners) return;
        for (const fn of listeners) {
          try {
            fn(message);
          } catch {
            // Isolate individual SSE listeners
          }
        }
      });
    }
    if (!this.redisSubInitialized) {
      this.redisSubInitialized = true;
      try {
        if (this.redisSub.status === "wait") {
          await this.redisSub.connect();
        }
      } catch {
        this.redisSubInitialized = false;
        return null;
      }
    }
    return this.redisSub;
  }

  async onModuleDestroy(): Promise<void> {
    this.channelSubscribers.clear();
    this.localEmitter.removeAllListeners();
    const pub = this.redisPub;
    const sub = this.redisSub;
    this.redisPub = null;
    this.redisSub = null;
    this.redisSubInitialized = false;
    await Promise.allSettled([
      pub ? pub.quit().catch(() => pub.disconnect()) : Promise.resolve(),
      sub ? sub.quit().catch(() => sub.disconnect()) : Promise.resolve(),
    ]);
  }

  toDto(row: AsyncJobRecord): AsyncJobDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      type: row.type as AsyncJobTypeValue,
      status: row.status as AsyncJobStatusValue,
      isTest: row.isTest,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      title: row.title,
      progressCurrent: row.progressCurrent,
      progressTotal: row.progressTotal,
      failedCount: row.failedCount,
      attemptCount: row.attemptCount,
      temporalWorkflowId: row.temporalWorkflowId,
      createdByUserId: row.createdByUserId,
      errorSummary: row.errorSummary,
      metadataJson:
        row.metadataJson && typeof row.metadataJson === "object" && !Array.isArray(row.metadataJson)
          ? (row.metadataJson as Record<string, unknown>)
          : null,
      cancelRequestedAt: row.cancelRequestedAt ? row.cancelRequestedAt.toISOString() : null,
      startedAt: row.startedAt ? row.startedAt.toISOString() : null,
      finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toEventDto(row: AsyncJobEventRecord): AsyncJobEventDto {
    return {
      id: row.id,
      jobId: row.jobId,
      step: row.step,
      status: row.status,
      message: row.message,
      detailJson:
        row.detailJson && typeof row.detailJson === "object" && !Array.isArray(row.detailJson)
          ? (row.detailJson as Record<string, unknown>)
          : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  private async publishUpdate(job: AsyncJobDto): Promise<void> {
    const payload: AsyncJobStreamEventDto = {
      event: "job.updated",
      job,
      timestamp: new Date().toISOString(),
    };
    const channel = job.workspaceId
      ? workspaceChannel(job.workspaceId)
      : orgAdminChannel(job.organizationId);
    const serialized = JSON.stringify(payload);

    const pub = this.getRedisPublisher();
    if (pub) {
      try {
        if (pub.status === "wait") {
          await pub.connect();
        }
        await pub.publish(channel, serialized);
        return;
      } catch {
        // Fallback cleanly to local emitter
      }
    }

    this.localEmitter.emit(channel, serialized);
  }

  async subscribeWorkspaceStream(
    ctx: AsyncJobScopeContext,
    listener: (event: AsyncJobStreamEventDto) => void,
  ): Promise<() => Promise<void>> {
    const activeCount = this.activeWorkspaceStreams.get(ctx.workspaceId) ?? 0;
    if (activeCount >= MAX_SSE_STREAMS_PER_WORKSPACE) {
      throw new ConflictException("Too many concurrent live job streams open for this workspace.");
    }
    this.activeWorkspaceStreams.set(ctx.workspaceId, activeCount + 1);

    const channels = [workspaceChannel(ctx.workspaceId)];
    if (ctx.includeOrgDataExports) {
      channels.push(orgAdminChannel(ctx.organizationId));
    }

    const expectedIsTest =
      ctx.apiKeyMode === "TEST" ? true : ctx.apiKeyMode === "LIVE" ? false : undefined;

    const rawHandler = (serialized: string) => {
      try {
        const parsed = JSON.parse(serialized) as AsyncJobStreamEventDto;
        if (parsed.job) {
          if (parsed.job.organizationId !== ctx.organizationId) return;
          if (parsed.job.workspaceId !== null && parsed.job.workspaceId !== ctx.workspaceId) {
            return;
          }
          if (parsed.job.workspaceId === null && !ctx.includeOrgDataExports) {
            return;
          }
          if (expectedIsTest !== undefined && parsed.job.isTest !== expectedIsTest) {
            return;
          }
        }
        listener(parsed);
      } catch {
        // Ignore malformed messages
      }
    };

    const sub = await this.ensureRedisSubscriber();
    if (sub) {
      for (const ch of channels) {
        let set = this.channelSubscribers.get(ch);
        if (!set) {
          set = new Set();
          this.channelSubscribers.set(ch, set);
          await sub.subscribe(ch).catch(() => undefined);
        }
        set.add(rawHandler);
      }
    }
    for (const ch of channels) {
      this.localEmitter.on(ch, rawHandler);
    }

    let cleanedUp = false;
    return async () => {
      if (cleanedUp) return;
      cleanedUp = true;
      const cur = this.activeWorkspaceStreams.get(ctx.workspaceId) ?? 1;
      if (cur <= 1) {
        this.activeWorkspaceStreams.delete(ctx.workspaceId);
      } else {
        this.activeWorkspaceStreams.set(ctx.workspaceId, cur - 1);
      }

      for (const ch of channels) {
        this.localEmitter.off(ch, rawHandler);
        const set = this.channelSubscribers.get(ch);
        if (set) {
          set.delete(rawHandler);
          if (set.size === 0) {
            this.channelSubscribers.delete(ch);
            if (this.redisSub) {
              await this.redisSub.unsubscribe(ch).catch(() => undefined);
            }
          }
        }
      }
    };
  }

  // --- Lifecycle Creation & Progress Tracking (called by domain services / activities) ---

  async createJob(input: {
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
    metadataJson?: Record<string, unknown> | null;
    initialStep?: {
      step: AsyncJobEventStep | string;
      status: AsyncJobEventStatus;
      message: string;
      detailJson?: Record<string, unknown>;
    };
  }): Promise<AsyncJobDto> {
    if (input.type !== "DATA_EXPORT" && !input.workspaceId) {
      throw new BadRequestException(`workspaceId is required for AsyncJob type ${input.type}.`);
    }

    const row = await this.asyncJobRepository.create({
      id: input.id,
      organizationId: input.organizationId,
      workspaceId: input.workspaceId,
      type: input.type,
      status: input.status ?? "QUEUED",
      isTest: input.isTest ?? false,
      resourceType: input.resourceType,
      resourceId: input.resourceId,
      title: sanitizeText(input.title, 200) ?? input.type,
      progressCurrent: input.progressCurrent ?? 0,
      progressTotal: Math.max(1, input.progressTotal ?? 1),
      failedCount: input.failedCount ?? 0,
      attemptCount: input.attemptCount ?? 1,
      temporalWorkflowId: input.temporalWorkflowId ?? null,
      createdByUserId: input.createdByUserId ?? null,
      metadataJson: input.metadataJson
        ? (input.metadataJson as unknown as Prisma.InputJsonValue)
        : undefined,
      startedAt: input.status === "RUNNING" ? new Date() : null,
    });

    if (input.initialStep) {
      await this.asyncJobRepository.createEvent({
        jobId: row.id,
        step: input.initialStep.step,
        status: input.initialStep.status,
        message: sanitizeText(input.initialStep.message, MAX_EVENT_MESSAGE_CHARS) ?? "Job queued.",
        detailJson: input.initialStep.detailJson
          ? (input.initialStep.detailJson as unknown as Prisma.InputJsonValue)
          : undefined,
      });
    } else {
      await this.asyncJobRepository.createEvent({
        jobId: row.id,
        step: "queued",
        status: "info",
        message: "Job queued for background processing.",
      });
    }

    RequestContextStore.patch({
      asyncJobId: row.id,
      ...(row.temporalWorkflowId ? { workflowId: row.temporalWorkflowId } : {}),
    });

    const dto = this.toDto(row);
    await this.publishUpdate(dto);
    return dto;
  }

  async findLatestByResource(input: {
    organizationId: string;
    workspaceId?: string | null;
    type?: AsyncJobType;
    resourceType: string;
    resourceId: string;
  }): Promise<AsyncJobDto | null> {
    const row = await this.asyncJobRepository.findLatestByResource(input);
    return row ? this.toDto(row) : null;
  }

  async setWorkflowId(jobId: string, temporalWorkflowId: string): Promise<AsyncJobDto> {
    RequestContextStore.patch({ asyncJobId: jobId, workflowId: temporalWorkflowId });
    const updated = await this.asyncJobRepository.update(jobId, { temporalWorkflowId });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async recordStep(
    jobId: string,
    step: AsyncJobEventStep | string,
    status: AsyncJobEventStatus,
    message: string,
    detailJson?: Record<string, unknown>,
  ): Promise<AsyncJobEventDto> {
    const event = await this.asyncJobRepository.createEvent({
      jobId,
      step,
      status,
      message: sanitizeText(message, MAX_EVENT_MESSAGE_CHARS) ?? step,
      detailJson: detailJson ? (detailJson as unknown as Prisma.InputJsonValue) : undefined,
    });
    const job = await this.asyncJobRepository.findById(jobId);
    if (job) {
      await this.publishUpdate(this.toDto(job));
    }
    return this.toEventDto(event);
  }

  async markRunning(jobId: string, message?: string): Promise<AsyncJobDto> {
    const updated = await this.asyncJobRepository.update(jobId, {
      status: "RUNNING",
      startedAt: new Date(),
    });
    if (message) {
      await this.asyncJobRepository.createEvent({
        jobId,
        step: "signed",
        status: "info",
        message: sanitizeText(message, MAX_EVENT_MESSAGE_CHARS) ?? "Processing started.",
      });
    }
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async updateProgress(
    jobId: string,
    input: {
      progressCurrent: number;
      progressTotal?: number;
      failedCount?: number;
      status?: AsyncJobStatus;
    },
  ): Promise<AsyncJobDto> {
    const updated = await this.asyncJobRepository.update(jobId, {
      status: input.status ?? "RUNNING",
      progressCurrent: input.progressCurrent,
      ...(input.progressTotal !== undefined ? { progressTotal: input.progressTotal } : {}),
      ...(input.failedCount !== undefined ? { failedCount: input.failedCount } : {}),
    });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async markSucceeded(
    jobId: string,
    options?: {
      progressCurrent?: number;
      progressTotal?: number;
      message?: string;
      metadataJson?: Record<string, unknown>;
    },
  ): Promise<AsyncJobDto> {
    const existing = await this.asyncJobRepository.findById(jobId);
    const total = options?.progressTotal ?? existing?.progressTotal ?? 1;
    const current = options?.progressCurrent ?? total;
    const updated = await this.asyncJobRepository.update(jobId, {
      status: "SUCCEEDED",
      progressCurrent: current,
      progressTotal: total,
      errorSummary: null,
      finishedAt: new Date(),
      ...(options?.metadataJson
        ? { metadataJson: options.metadataJson as unknown as Prisma.InputJsonValue }
        : {}),
    });
    await this.asyncJobRepository.createEvent({
      jobId,
      step: "completed",
      status: "ok",
      message:
        sanitizeText(options?.message, MAX_EVENT_MESSAGE_CHARS) ?? "Job completed successfully.",
    });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async markPartialFailure(
    jobId: string,
    options: {
      progressCurrent: number;
      progressTotal: number;
      failedCount: number;
      summary: string;
    },
  ): Promise<AsyncJobDto> {
    const safeSummary = sanitizeText(options.summary, MAX_ERROR_SUMMARY_CHARS);
    const updated = await this.asyncJobRepository.update(jobId, {
      status: "PARTIAL_FAILURE",
      progressCurrent: options.progressCurrent,
      progressTotal: options.progressTotal,
      failedCount: options.failedCount,
      errorSummary: safeSummary,
      finishedAt: new Date(),
    });
    await this.asyncJobRepository.createEvent({
      jobId,
      step: "completed",
      status: "warning",
      message:
        sanitizeText(options.summary, MAX_EVENT_MESSAGE_CHARS) ??
        "Job completed with partial failures.",
    });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async markFailed(
    jobId: string,
    rawError: string,
    options?: { progressCurrent?: number; failedCount?: number },
  ): Promise<AsyncJobDto> {
    const safeError = sanitizeText(rawError, MAX_ERROR_SUMMARY_CHARS) ?? "Job execution failed.";
    const updated = await this.asyncJobRepository.update(jobId, {
      status: "FAILED",
      ...(options?.progressCurrent !== undefined
        ? { progressCurrent: options.progressCurrent }
        : {}),
      ...(options?.failedCount !== undefined ? { failedCount: options.failedCount } : {}),
      errorSummary: safeError,
      finishedAt: new Date(),
    });
    await this.asyncJobRepository.createEvent({
      jobId,
      step: "failed",
      status: "error",
      message: sanitizeText(safeError, MAX_EVENT_MESSAGE_CHARS) ?? "Job execution failed.",
    });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  async markCancelled(
    jobId: string,
    options?: { progressCurrent?: number; failedCount?: number; reason?: string },
  ): Promise<AsyncJobDto> {
    const safeReason =
      sanitizeText(options?.reason, MAX_ERROR_SUMMARY_CHARS) ?? "Cancelled by operator.";
    const updated = await this.asyncJobRepository.update(jobId, {
      status: "CANCELLED",
      ...(options?.progressCurrent !== undefined
        ? { progressCurrent: options.progressCurrent }
        : {}),
      ...(options?.failedCount !== undefined ? { failedCount: options.failedCount } : {}),
      errorSummary: safeReason,
      finishedAt: new Date(),
    });
    await this.asyncJobRepository.createEvent({
      jobId,
      step: "cancelled",
      status: "warning",
      message: sanitizeText(safeReason, MAX_EVENT_MESSAGE_CHARS) ?? "Job cancelled.",
    });
    const dto = this.toDto(updated);
    await this.publishUpdate(dto);
    return dto;
  }

  // --- Query & Remediation Surface (Dashboard, /v1/jobs, MCP) ---

  private resolveIsTestFilter(
    queryIsTest: string | undefined,
    apiKeyMode?: ApiKeyModeValue,
  ): boolean | undefined {
    if (apiKeyMode === "TEST") return true;
    if (apiKeyMode === "LIVE") return false;
    if (queryIsTest === "true") return true;
    if (queryIsTest === "false") return false;
    return undefined;
  }

  async listJobs(
    ctx: AsyncJobScopeContext,
    query: ListJobsQueryDto = {},
  ): Promise<PaginatedAsyncJobsDto> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));
    const isTestFilter = this.resolveIsTestFilter(query.isTest, ctx.apiKeyMode);

    const { items, total } = await this.asyncJobRepository.listScoped({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: ctx.includeOrgDataExports && !ctx.apiKeyMode,
      type: query.type as AsyncJobType | undefined,
      status: query.status as AsyncJobStatus | undefined,
      isTestFilter,
      search: query.search,
      page,
      limit,
    });

    return {
      items: items.map((row) => this.toDto(row)),
      total,
      page,
      limit,
    };
  }

  async listJobsCursor(
    ctx: AsyncJobScopeContext,
    query: V1ListJobsQueryDto = {},
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<AsyncJobDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "job");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const isTestFilter = this.resolveIsTestFilter(query.isTest, ctx.apiKeyMode);

    const rows = await this.asyncJobRepository.listScopedCursor({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: ctx.includeOrgDataExports && !ctx.apiKeyMode,
      type: query.type as AsyncJobType | undefined,
      status: query.status as AsyncJobStatus | undefined,
      isTestFilter,
      search: query.search,
      limit,
      cursor,
    });

    return finalizeKeysetPage(rows, limit, (row) => this.toDto(row));
  }

  async getJobDetail(ctx: AsyncJobScopeContext, jobId: string): Promise<AsyncJobDetailDto> {
    const isTestFilter = this.resolveIsTestFilter(undefined, ctx.apiKeyMode);
    const job = await this.asyncJobRepository.findByIdScoped({
      id: jobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: ctx.includeOrgDataExports && !ctx.apiKeyMode,
      isTestFilter,
    });
    if (!job) {
      throw new NotFoundException("Async job not found.");
    }
    const events = await this.asyncJobRepository.listEvents(job.id);
    return {
      ...this.toDto(job),
      events: events.map((e) => this.toEventDto(e)),
    };
  }

  async cancelJob(ctx: AsyncJobScopeContext, jobId: string): Promise<AsyncJobDto> {
    RequestContextStore.patch({ asyncJobId: jobId });
    const isTestFilter = this.resolveIsTestFilter(undefined, ctx.apiKeyMode);
    const job = await this.asyncJobRepository.findByIdScoped({
      id: jobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: false,
      isTestFilter,
    });
    if (!job) {
      throw new NotFoundException("Async job not found.");
    }
    if (job.temporalWorkflowId) {
      RequestContextStore.patch({ workflowId: job.temporalWorkflowId });
    }

    if (job.type !== "BATCH_ISSUANCE") {
      throw new ConflictException(
        `Job type "${job.type}" does not support cooperative cancellation.`,
      );
    }
    if (job.status !== "QUEUED" && job.status !== "RUNNING") {
      throw new ConflictException(`Cannot cancel job in terminal status "${job.status}".`);
    }

    const cancelRequestedAt = new Date();
    await this.asyncJobRepository.update(job.id, { cancelRequestedAt });

    if (job.temporalWorkflowId && this.temporalClient) {
      try {
        if (
          job.temporalWorkflowId.startsWith("issue-batch-v4:") ||
          job.temporalWorkflowId.startsWith("issue-batch-v5:")
        ) {
          await this.temporalClient.signalCancelBatchWorkflow(job.temporalWorkflowId);
        } else {
          await this.temporalClient.cancelWorkflow(job.temporalWorkflowId);
        }
      } catch (err) {
        if (isWorkflowNotFoundError(err)) {
          const refreshed = await this.asyncJobRepository.findById(job.id);
          if (refreshed && refreshed.status !== "QUEUED" && refreshed.status !== "RUNNING") {
            throw new ConflictException(
              `Workflow already finished with status "${refreshed.status}".`,
            );
          }
          // Workflow vanished or was never dispatched — finalize batch & job as CANCELLED cleanly
          if (this.batchRepository) {
            await this.batchRepository
              .updateProgress(job.resourceId, { status: "CANCELLED" })
              .catch(() => undefined);
          }
          await this.auditLogService?.recordBestEffort({
            organizationId: ctx.organizationId,
            workspaceId: ctx.workspaceId,
            action: AUDIT_ACTIONS.BATCH_CANCELLED,
            resourceType: "issuance_batch",
            resourceId: job.resourceId,
            metadata: { jobId: job.id },
          });
          return this.markCancelled(job.id, {
            progressCurrent: job.progressCurrent,
            failedCount: job.failedCount,
            reason: "Cancelled before workflow completion.",
          });
        }
        throw err;
      }
    } else {
      if (this.batchRepository) {
        await this.batchRepository
          .updateProgress(job.resourceId, { status: "CANCELLED" })
          .catch(() => undefined);
      }
      await this.auditLogService?.recordBestEffort({
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        action: AUDIT_ACTIONS.BATCH_CANCELLED,
        resourceType: "issuance_batch",
        resourceId: job.resourceId,
        metadata: { jobId: job.id },
      });
      return this.markCancelled(job.id, {
        progressCurrent: job.progressCurrent,
        failedCount: job.failedCount,
        reason: "Cancelled before dispatch.",
      });
    }

    await this.recordStep(
      job.id,
      "cancelled",
      "warning",
      "Cancellation signal sent to batch workflow; stopping remaining chunks.",
    );

    await this.auditLogService?.recordBestEffort({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      action: AUDIT_ACTIONS.BATCH_CANCELLED,
      resourceType: "issuance_batch",
      resourceId: job.resourceId,
      metadata: { jobId: job.id },
    });

    const latest = await this.asyncJobRepository.findById(job.id);
    return this.toDto(latest ?? job);
  }

  async retryJob(ctx: AsyncJobScopeContext, jobId: string): Promise<AsyncJobDto> {
    RequestContextStore.patch({ asyncJobId: jobId });
    const isTestFilter = this.resolveIsTestFilter(undefined, ctx.apiKeyMode);
    const job = await this.asyncJobRepository.findByIdScoped({
      id: jobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: false,
      isTestFilter,
    });
    if (!job) {
      throw new NotFoundException("Async job not found.");
    }
    if (job.temporalWorkflowId) {
      RequestContextStore.patch({ workflowId: job.temporalWorkflowId });
    }

    if (job.status === "QUEUED" || job.status === "RUNNING") {
      throw new ConflictException("Cannot retry a job that is still active.");
    }
    if (job.status === "SUCCEEDED" || job.status === "CANCELLED" || job.type === "DATA_EXPORT") {
      throw new ConflictException(`Job in status "${job.status}" (${job.type}) is not retryable.`);
    }

    if (job.type === "BATCH_ISSUANCE") {
      return this.retryFailedBatchJob(ctx, job);
    }

    if (job.type === "CREDENTIAL_RENDER" || job.type === "CREDENTIAL_RERENDER") {
      return this.retryFailedRenderJob(ctx, job);
    }

    if (job.type === "WEBHOOK_DELIVERY") {
      return this.retryFailedWebhookJob(ctx, job);
    }

    if (job.type === "RECIPIENT_EMAIL") {
      return this.retryFailedRecipientEmailJob(ctx, job);
    }

    throw new ConflictException(`Job type "${job.type}" cannot be retried via this endpoint.`);
  }

  private async loadBatchErrors(batch: {
    errorsStorageKey: string | null;
    errorsJson: unknown;
  }): Promise<IssuanceBatchErrorItem[]> {
    if (batch.errorsStorageKey && this.storageService) {
      try {
        const obj = await this.storageService.get(batch.errorsStorageKey);
        const parsed = JSON.parse(obj.body.toString("utf8")) as unknown;
        if (Array.isArray(parsed)) {
          return parsed as IssuanceBatchErrorItem[];
        }
      } catch (err) {
        this.logger.warn(
          `Failed to load errorsStorageKey "${batch.errorsStorageKey}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return Array.isArray(batch.errorsJson)
      ? (batch.errorsJson as unknown as IssuanceBatchErrorItem[])
      : [];
  }

  private async retryFailedBatchJob(
    ctx: AsyncJobScopeContext,
    job: AsyncJobRecord,
  ): Promise<AsyncJobDto> {
    if (!this.batchRepository || !this.storageService || !this.temporalClient) {
      throw new ConflictException("Batch retry dependencies are unavailable.");
    }

    const batch = await this.batchRepository.findByIdInWorkspace(
      ctx.organizationId,
      ctx.workspaceId,
      job.resourceId,
    );
    if (!batch) {
      throw new NotFoundException("Linked issuance batch not found.");
    }

    const errors = await this.loadBatchErrors(batch);
    if (errors.length === 0) {
      throw new ConflictException("Batch has no recorded failed rows to retry.");
    }

    const itemsObj = await this.storageService.get(batch.itemsStorageKey);
    const originalItems = JSON.parse(itemsObj.body.toString("utf8")) as StoredBatchItem[];
    const failedIndexes = new Set(errors.map((e) => e.index));
    const retryItems = originalItems
      .filter((item) => failedIndexes.has(item.index))
      .map((item, idx) => ({ ...item, index: idx }));

    if (retryItems.length === 0) {
      throw new ConflictException("Unable to match failed rows in staged batch payload.");
    }

    if (this.billingService) {
      await this.billingService.assertConcurrentBatchesLimit(ctx.organizationId);
    }

    const newBatchId = generatePrefixedId("bat");
    const newItemsStorageKey = `batches/${ctx.organizationId}/${newBatchId}/items.json`;
    const retryBody = Buffer.from(JSON.stringify(retryItems), "utf8");

    if (this.orgStorageAccounting) {
      await this.orgStorageAccounting.uploadForOrg({
        organizationId: ctx.organizationId,
        category: "batch",
        key: newItemsStorageKey,
        body: retryBody,
        contentType: "application/json",
      });
    } else {
      await this.storageService.upload({
        key: newItemsStorageKey,
        body: retryBody,
        contentType: "application/json",
      });
    }

    // Quota was already reserved upfront for all net-new rows on initial batch creation (F022 §4.2)!
    await this.batchRepository.create({
      id: newBatchId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      achievementId: batch.achievementId,
      certificateDesignId: batch.certificateDesignId,
      badgeDesignId: batch.badgeDesignId,
      isTest: batch.isTest,
      sourceFileName: batch.sourceFileName ? `retry-${batch.sourceFileName}` : null,
      totalCount: retryItems.length,
      itemsStorageKey: newItemsStorageKey,
      createdByUserId: ctx.actorUserId ?? job.createdByUserId,
    });

    const retryJob = await this.createJob({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      type: "BATCH_ISSUANCE",
      status: "QUEUED",
      isTest: batch.isTest,
      resourceType: "batch",
      resourceId: newBatchId,
      title: `Retry (${retryItems.length} failed rows) — ${job.title}`,
      progressCurrent: 0,
      progressTotal: retryItems.length,
      attemptCount: job.attemptCount + 1,
      createdByUserId: ctx.actorUserId ?? job.createdByUserId,
      metadataJson: {
        retriedFromJobId: job.id,
        retriedFromBatchId: batch.id,
        skipQuotaReservation: true,
      },
      initialStep: {
        step: "queued",
        status: "info",
        message: `Queued retry batch for ${retryItems.length} failed row(s) without re-charging quota.`,
      },
    });

    try {
      const { workflowId } = await this.temporalClient.startIssueBatchWorkflow({
        organizationId: ctx.organizationId,
        workspaceId: ctx.workspaceId,
        batchId: newBatchId,
        achievementId: batch.achievementId,
        certificateDesignId: batch.certificateDesignId,
        badgeDesignId: batch.badgeDesignId,
        isTest: batch.isTest,
        itemsStorageKey: newItemsStorageKey,
      });
      await this.batchRepository.setWorkflowId(newBatchId, workflowId);
      return this.setWorkflowId(retryJob.id, workflowId);
    } catch (err) {
      this.logger.warn(
        `Retry batch ${newBatchId} persisted, but Temporal dispatch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
      return retryJob;
    }
  }

  private async retryFailedRenderJob(
    ctx: AsyncJobScopeContext,
    job: AsyncJobRecord,
  ): Promise<AsyncJobDto> {
    if (!this.issuedCredentialRepository || !this.temporalClient) {
      throw new ConflictException("Render retry dependencies are unavailable.");
    }
    const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      ctx.organizationId,
      ctx.workspaceId,
      job.resourceId,
    );
    if (!credential) {
      throw new NotFoundException("Linked credential not found.");
    }
    if (credential.erasedAt) {
      throw new ConflictException({
        code: "CREDENTIAL_ERASED",
        message: "Cannot re-render a credential that has been erased under GDPR.",
      });
    }

    if (this.billingService) {
      await this.billingService.consumeDailySafetyQuota(
        ctx.organizationId,
        "rerendersPerDay",
        1,
        "sync",
      );
    }

    const retryJobId = generatePrefixedId("job");
    const retryJob = await this.createJob({
      id: retryJobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      type: "CREDENTIAL_RERENDER",
      status: "QUEUED",
      isTest: credential.isTest,
      resourceType: "credential",
      resourceId: credential.id,
      title: `Retry Render — ${credential.achievementName}`,
      progressCurrent: 0,
      progressTotal: 1,
      attemptCount: job.attemptCount + 1,
      createdByUserId: ctx.actorUserId ?? job.createdByUserId,
      metadataJson: {
        retriedFromJobId: job.id,
        revision: credential.revision,
      },
      initialStep: {
        step: "queued",
        status: "info",
        message: `Queued artifact re-render retry for revision ${credential.revision}.`,
      },
    });

    const jobMeta =
      job.metadataJson && typeof job.metadataJson === "object" && !Array.isArray(job.metadataJson)
        ? (job.metadataJson as Record<string, unknown>)
        : null;
    const designSource = jobMeta?.designSource === "snapshot" ? "snapshot" : "live";

    try {
      const { workflowId } = await this.temporalClient.startReRenderCredentialWorkflow(
        {
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          credentialId: credential.id,
          revision: credential.revision,
          designSource,
        },
        { workflowIdSuffix: `retry-${retryJobId}` },
      );
      return this.setWorkflowId(retryJob.id, workflowId);
    } catch (err) {
      this.logger.warn(
        `Failed to start re-render retry workflow for credential ${credential.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return retryJob;
    }
  }

  private async retryFailedWebhookJob(
    ctx: AsyncJobScopeContext,
    job: AsyncJobRecord,
  ): Promise<AsyncJobDto> {
    if (!this.webhooksService) {
      throw new ConflictException("Webhook replay service is unavailable.");
    }
    const isTestFilter = this.resolveIsTestFilter(undefined, ctx.apiKeyMode);
    const replayed = await this.webhooksService.replayDelivery(
      ctx.organizationId,
      ctx.workspaceId,
      job.resourceId,
      isTestFilter,
    );

    const existingReplayJob = await this.findLatestByResource({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      type: "WEBHOOK_DELIVERY",
      resourceType: "webhook_delivery",
      resourceId: replayed.id,
    });
    if (existingReplayJob) {
      const updated = await this.asyncJobRepository.update(existingReplayJob.id, {
        attemptCount: job.attemptCount + 1,
        metadataJson: {
          ...(existingReplayJob.metadataJson ?? {}),
          retriedFromJobId: job.id,
        } as unknown as Prisma.InputJsonValue,
      });
      return this.toDto(updated);
    }

    return this.createJob({
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      type: "WEBHOOK_DELIVERY",
      status: "QUEUED",
      isTest: replayed.isTest,
      resourceType: "webhook_delivery",
      resourceId: replayed.id,
      title: `Replay Webhook — ${replayed.eventType}`,
      progressCurrent: 0,
      progressTotal: 1,
      attemptCount: job.attemptCount + 1,
      createdByUserId: ctx.actorUserId ?? job.createdByUserId,
      metadataJson: {
        retriedFromJobId: job.id,
        eventType: replayed.eventType,
        webhookEndpointId: replayed.webhookEndpointId,
      },
    });
  }

  private async retryFailedRecipientEmailJob(
    ctx: AsyncJobScopeContext,
    job: AsyncJobRecord,
  ): Promise<AsyncJobDto> {
    if (!this.issuedCredentialRepository || !this.temporalClient) {
      throw new ConflictException("Recipient email retry dependencies are unavailable.");
    }
    const credential = await this.issuedCredentialRepository.findIssuerByIdInWorkspace(
      ctx.organizationId,
      ctx.workspaceId,
      job.resourceId,
    );
    if (!credential) {
      throw new NotFoundException("Linked credential not found.");
    }
    const nowMs = Date.now();
    if (
      credential.isTest ||
      credential.erasedAt !== null ||
      credential.status !== "ACTIVE" ||
      credential.validFrom.getTime() > nowMs ||
      (credential.expiresAt !== null && credential.expiresAt.getTime() <= nowMs)
    ) {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
        message: "Only active, non-expired, non-erased live credentials can retry claim emails.",
      });
    }

    const retryJobId = generatePrefixedId("job");
    const retryJob = await this.createJob({
      id: retryJobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      type: "RECIPIENT_EMAIL",
      status: "QUEUED",
      isTest: false,
      resourceType: "credential",
      resourceId: credential.id,
      title: `Retry Recipient Email — ${credential.achievementName}`,
      progressCurrent: 0,
      progressTotal: 1,
      attemptCount: job.attemptCount + 1,
      createdByUserId: ctx.actorUserId ?? job.createdByUserId,
      metadataJson: {
        retriedFromJobId: job.id,
      },
      initialStep: {
        step: "queued",
        status: "info",
        message: "Queued recipient claim email retry.",
      },
    });

    try {
      const { workflowId } = await this.temporalClient.startSendCredentialEmailWorkflow(
        {
          organizationId: ctx.organizationId,
          workspaceId: ctx.workspaceId,
          credentialId: credential.id,
          forceResend: true,
          existingJobId: retryJobId,
        },
        { workflowIdSuffix: `retry-${retryJobId}` },
      );
      return this.setWorkflowId(retryJob.id, workflowId);
    } catch (err) {
      const dispatchMessage = err instanceof Error ? err.message : String(err);
      this.logger.error(
        `Failed to start recipient email retry workflow for credential ${credential.id}; marking job ${retryJob.id} FAILED: ${dispatchMessage}`,
      );
      await this.markFailed(
        retryJob.id,
        `Recipient email retry workflow dispatch failed: ${dispatchMessage}`,
        {
          progressCurrent: 0,
          failedCount: 1,
        },
      ).catch(() => undefined);
      throw new ServiceUnavailableException({
        code: "TEMPORAL_DISPATCH_UNAVAILABLE",
        message: "Recipient email dispatch is temporarily unavailable. Please retry shortly.",
      });
    }
  }

  async exportFailedRowsCsv(
    ctx: AsyncJobScopeContext,
    jobId: string,
  ): Promise<{ filename: string; csv: string }> {
    const isTestFilter = this.resolveIsTestFilter(undefined, ctx.apiKeyMode);
    const job = await this.asyncJobRepository.findByIdScoped({
      id: jobId,
      organizationId: ctx.organizationId,
      workspaceId: ctx.workspaceId,
      includeOrgDataExports: false,
      isTestFilter,
    });
    if (!job) {
      throw new NotFoundException("Async job not found.");
    }
    if (job.type !== "BATCH_ISSUANCE") {
      throw new BadRequestException(
        "Failed-row CSV export is only available for BATCH_ISSUANCE jobs.",
      );
    }
    if (!this.batchRepository) {
      throw new BadRequestException("Batch repository unavailable.");
    }

    const batch = await this.batchRepository.findByIdInWorkspace(
      ctx.organizationId,
      ctx.workspaceId,
      job.resourceId,
    );
    if (!batch) {
      throw new NotFoundException("Linked issuance batch not found.");
    }

    const errors = await this.loadBatchErrors(batch);
    if (errors.length === 0) {
      throw new BadRequestException("This batch job has 0 failed rows.");
    }

    const csv = serializeCsvRows(
      ["row_index", "recipient_email", "reason"],
      errors.map((err) => [err.index, err.recipientEmail ?? "", err.reason]),
    );

    return {
      filename: `job-${job.id}-errors.csv`,
      csv,
    };
  }
}
