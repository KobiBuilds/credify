import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  BadRequestException,
  GoneException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  type CreateWebhookEndpointResponseDto,
  type CursorPaginatedResponseDto,
  type PaginatedWebhookDeliveriesDto,
  type RotateWebhookSecretResponseDto,
  type WebhookDeliveryDto,
  type WebhookDeliveryStatusValue,
  type WebhookEndpointDto,
  type WebhookEventType,
} from "@credify/helpers";
import {
  DEFAULT_MCP_CURSOR_LIMIT,
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import type { Prisma, WebhookDelivery } from "../../database/generated/prisma/client.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WebhookDeliveryRepository } from "../../database/repositories/webhook-delivery.repository.js";
import {
  WebhookEndpointRepository,
  type WebhookEndpointPublicRecord,
} from "../../database/repositories/webhook-endpoint.repository.js";
import type { CreateWebhookEndpointDto } from "../../dtos/b2b/create-webhook-endpoint.dto.js";
import type { ListWebhookDeliveriesQueryDto } from "../../dtos/b2b/list-webhook-deliveries-query.dto.js";
import type { UpdateWebhookEndpointDto } from "../../dtos/b2b/update-webhook-endpoint.dto.js";
import type {
  V1ListWebhookDeliveriesQueryDto,
  V1ListWebhooksQueryDto,
} from "../../dtos/b2b/v1-cursor-query.dtos.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import { TemporalClientService } from "../../temporal/temporal-client.service.js";
import { BillingService } from "../billing/billing.service.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import type { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { ASYNC_JOBS_SERVICE } from "../jobs/async-jobs.tokens.js";
import { SsrfSafeHttpClient } from "../verifier/ssrf-safe-http.client.js";

const MAX_PREVIEW_CHARS = 1024;
const DELIVERY_TIMEOUT_MS = 10_000;

export interface WebhookAttemptResult {
  deliveryId: string;
  delivered: boolean;
  retryable: boolean;
  httpStatus: number | null;
  errorMessage: string | null;
}

export function buildWebhookSecretAad(organizationId: string, endpointId: string): string {
  return `org:${organizationId}:webhook:${endpointId}`;
}

export function signWebhookPayloadWithSecrets(
  secrets: string[],
  timestampUnix: number,
  rawBody: string,
): string {
  const signatures = secrets.map((secret) => {
    const digest = createHmac("sha256", secret)
      .update(`${timestampUnix}.${rawBody}`, "utf8")
      .digest("hex");
    return `v1=${digest}`;
  });
  return `t=${timestampUnix},${signatures.join(",")}`;
}

export function signWebhookPayload(secret: string, timestampUnix: number, rawBody: string): string {
  return signWebhookPayloadWithSecrets([secret], timestampUnix, rawBody);
}

function truncateText(value: string | null | undefined, max = MAX_PREVIEW_CHARS): string | null {
  if (!value) return null;
  return value.length <= max ? value : value.slice(0, max);
}

@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    private readonly endpointRepository: WebhookEndpointRepository,
    private readonly deliveryRepository: WebhookDeliveryRepository,
    private readonly encryptionService: EncryptionService,
    private readonly ssrfSafeHttpClient: SsrfSafeHttpClient,
    private readonly temporalClient: TemporalClientService,
    @Optional() private readonly metricsService?: MetricsService,
    @Optional()
    @Inject(ASYNC_JOBS_SERVICE)
    private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly organizationRepository?: OrganizationRepository,
  ) {}

  allowPrivateWebhookTargets(): boolean {
    return process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS?.trim() === "true";
  }

  toEndpointDto(row: WebhookEndpointPublicRecord): WebhookEndpointDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      url: row.url,
      description: row.description,
      events: row.events as WebhookEventType[],
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  toDeliveryDto(row: WebhookDelivery): WebhookDeliveryDto {
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      webhookEndpointId: row.webhookEndpointId,
      eventId: row.eventId,
      eventType: row.eventType as WebhookEventType,
      isTest: row.isTest,
      payloadJson: (row.payloadJson as Record<string, unknown>) ?? {},
      status: row.status as WebhookDeliveryStatusValue,
      attemptCount: row.attemptCount,
      httpStatus: row.httpStatus,
      responseBodyPreview: row.responseBodyPreview,
      errorMessage: row.errorMessage,
      replayedFromDeliveryId: row.replayedFromDeliveryId,
      nextAttemptAt: row.nextAttemptAt ? row.nextAttemptAt.toISOString() : null,
      deliveredAt: row.deliveredAt ? row.deliveredAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async validateWebhookUrl(rawUrl: string): Promise<string> {
    const allowPrivate = this.allowPrivateWebhookTargets();
    const { parsedUrl } = await this.ssrfSafeHttpClient.validateTargetUrl(rawUrl.trim(), {
      allowHttp: allowPrivate,
      allowPrivateIp: allowPrivate,
    });
    return parsedUrl.toString();
  }

  async listEndpoints(
    organizationId: string,
    workspaceId: string,
  ): Promise<{ items: WebhookEndpointDto[] }> {
    const rows = await this.endpointRepository.listActiveInWorkspace(organizationId, workspaceId);
    return { items: rows.map((row) => this.toEndpointDto(row)) };
  }

  async listEndpointsCursor(
    organizationId: string,
    workspaceId: string,
    query: V1ListWebhooksQueryDto = {},
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<WebhookEndpointDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "whk");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);
    const rows = await this.endpointRepository.listActiveInWorkspaceCursor({
      organizationId,
      workspaceId,
      limit,
      cursor,
    });
    return finalizeKeysetPage(rows, limit, (row) => this.toEndpointDto(row));
  }

  async createEndpoint(
    organizationId: string,
    workspaceId: string,
    dto: CreateWebhookEndpointDto,
  ): Promise<CreateWebhookEndpointResponseDto> {
    if (this.billingService && typeof this.billingService.assertPlanLimit === "function") {
      await this.billingService.assertPlanLimit(organizationId, "webhooks", 1);
    }
    const validatedUrl = await this.validateWebhookUrl(dto.url);
    const id = generatePrefixedId("whk");
    const rawSecret = `cred_whs_${randomBytes(16).toString("hex")}`;
    const encryptedSecret = await this.encryptionService.encrypt(
      rawSecret,
      buildWebhookSecretAad(organizationId, id),
    );

    const created = await this.endpointRepository.create({
      id,
      organizationId,
      workspaceId,
      url: validatedUrl,
      description: dto.description?.trim() ?? null,
      events: Array.from(new Set(dto.events)),
      encryptedSecret,
      isActive: dto.isActive ?? true,
    });

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.WEBHOOK_CREATED,
      resourceType: "webhook_endpoint",
      resourceId: created.id,
      metadata: {
        url: created.url,
        events: created.events,
      },
    });

    return {
      endpoint: this.toEndpointDto(created),
      secret: rawSecret,
    };
  }

  async updateEndpoint(
    organizationId: string,
    workspaceId: string,
    endpointId: string,
    dto: UpdateWebhookEndpointDto,
  ): Promise<WebhookEndpointDto> {
    const existing = await this.endpointRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      endpointId,
    );
    if (!existing) {
      throw new NotFoundException("Webhook endpoint not found.");
    }

    const nextUrl = dto.url !== undefined ? await this.validateWebhookUrl(dto.url) : undefined;
    const updated = await this.endpointRepository.update(existing.id, {
      ...(nextUrl !== undefined ? { url: nextUrl } : {}),
      ...(dto.description !== undefined
        ? { description: dto.description === null ? null : dto.description.trim() }
        : {}),
      ...(dto.events !== undefined ? { events: Array.from(new Set(dto.events)) } : {}),
      ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
    });

    return this.toEndpointDto(updated);
  }

  async rotateSecret(
    organizationId: string,
    workspaceId: string,
    endpointId: string,
    gracePeriodHours = 24,
  ): Promise<RotateWebhookSecretResponseDto> {
    if (!Number.isInteger(gracePeriodHours) || gracePeriodHours < 0 || gracePeriodHours > 168) {
      throw new BadRequestException("gracePeriodHours must be an integer between 0 and 168.");
    }

    const rawSecret = `cred_whs_${randomBytes(16).toString("hex")}`;
    const encryptedSecret = await this.encryptionService.encrypt(
      rawSecret,
      buildWebhookSecretAad(organizationId, endpointId),
    );
    const previousSecretExpiresAt =
      gracePeriodHours > 0 ? new Date(Date.now() + gracePeriodHours * 3_600_000) : null;

    const updated = await this.endpointRepository.rotateSecretAtomic({
      organizationId,
      workspaceId,
      id: endpointId,
      newEncryptedSecret: encryptedSecret,
      previousSecretExpiresAt,
    });
    if (!updated) {
      throw new NotFoundException("Webhook endpoint not found.");
    }

    return {
      endpoint: this.toEndpointDto(updated),
      secret: rawSecret,
      previousSecretExpiresAt: previousSecretExpiresAt
        ? previousSecretExpiresAt.toISOString()
        : null,
    };
  }

  async deleteEndpoint(
    organizationId: string,
    workspaceId: string,
    endpointId: string,
  ): Promise<{ deleted: true }> {
    const existing = await this.endpointRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      endpointId,
    );
    if (!existing) {
      throw new NotFoundException("Webhook endpoint not found.");
    }
    await this.endpointRepository.softDelete(existing.id);

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId,
      action: AUDIT_ACTIONS.WEBHOOK_DELETED,
      resourceType: "webhook_endpoint",
      resourceId: existing.id,
      metadata: {
        url: existing.url,
      },
    });

    return { deleted: true };
  }

  async listDeliveries(
    organizationId: string,
    workspaceId: string,
    endpointId: string,
    query: ListWebhookDeliveriesQueryDto,
    expectedIsTest?: boolean,
  ): Promise<PaginatedWebhookDeliveriesDto> {
    const existing = await this.endpointRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      endpointId,
    );
    if (!existing) {
      throw new NotFoundException("Webhook endpoint not found.");
    }

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const { items, total } = await this.deliveryRepository.listByEndpoint({
      organizationId,
      workspaceId,
      webhookEndpointId: endpointId,
      isTest: expectedIsTest,
      page,
      limit,
    });

    return {
      items: items.map((row) => this.toDeliveryDto(row)),
      total,
      page,
      limit,
    };
  }

  async listDeliveriesCursor(
    organizationId: string,
    workspaceId: string,
    endpointId: string,
    query: V1ListWebhookDeliveriesQueryDto = {},
    expectedIsTest?: boolean,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<WebhookDeliveryDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "whd");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);

    const existing = await this.endpointRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      endpointId,
    );
    if (!existing) {
      throw new NotFoundException("Webhook endpoint not found.");
    }

    const rows = await this.deliveryRepository.listByEndpointCursor({
      organizationId,
      workspaceId,
      webhookEndpointId: endpointId,
      isTest: expectedIsTest,
      limit,
      cursor,
    });

    return finalizeKeysetPage(rows, limit, (row) => this.toDeliveryDto(row));
  }

  /**
   * Creates PENDING WebhookDelivery rows for all active subscribed workspace endpoints.
   * Returns created delivery IDs for workflow fan-out.
   */
  async enqueueDeliveriesForEvent(input: {
    organizationId: string;
    workspaceId: string;
    eventType: WebhookEventType;
    isTest: boolean;
    payload: Record<string, unknown>;
    eventId?: string;
  }): Promise<string[]> {
    if (
      this.organizationRepository &&
      typeof this.organizationRepository.findSuspensionStateById === "function"
    ) {
      const susp = await this.organizationRepository.findSuspensionStateById(input.organizationId);
      if (susp?.suspendedAt) {
        return [];
      }
    }

    const endpoints = await this.endpointRepository.findSubscribedForEvent(
      input.organizationId,
      input.workspaceId,
      input.eventType,
    );
    if (endpoints.length === 0) {
      return [];
    }

    if (
      this.billingService &&
      typeof this.billingService.consumeWebhookDeliveryQuota === "function"
    ) {
      const quota = await this.billingService.consumeWebhookDeliveryQuota(
        input.organizationId,
        endpoints.length,
        "async",
      );
      if (!quota.allowed) {
        await this.auditLogService?.recordBestEffort({
          organizationId: input.organizationId,
          workspaceId: input.workspaceId,
          action: AUDIT_ACTIONS.WEBHOOK_DELIVERY_RATE_LIMITED,
          resourceType: "webhook_delivery",
          resourceId: input.eventId ?? "rate_limited",
          metadata: {
            eventType: input.eventType,
            endpointCount: endpoints.length,
            currentUsage: quota.currentUsage,
            effectiveLimit: quota.effectiveLimit,
          },
        });
        return [];
      }
    }

    const eventId = input.eventId ?? randomUUID();
    const envelope: Record<string, unknown> = {
      id: eventId,
      type: input.eventType,
      isTest: input.isTest,
      createdAt: new Date().toISOString(),
      data: input.payload,
    };

    if (typeof input.payload.credentialId === "string" && input.payload.credentialId.length > 0) {
      RequestContextStore.patch({ credentialId: input.payload.credentialId });
    }

    const createdIds: string[] = [];
    for (const endpoint of endpoints) {
      const delivery = await this.deliveryRepository.create({
        organizationId: input.organizationId,
        workspaceId: input.workspaceId,
        webhookEndpointId: endpoint.id,
        eventId,
        eventType: input.eventType,
        isTest: input.isTest,
        payloadJson: envelope as Prisma.InputJsonValue,
      });
      createdIds.push(delivery.id);
      if (this.asyncJobsService) {
        const createdJob = await this.asyncJobsService
          .createJob({
            organizationId: input.organizationId,
            workspaceId: input.workspaceId,
            type: "WEBHOOK_DELIVERY",
            status: "QUEUED",
            isTest: input.isTest,
            resourceType: "webhook_delivery",
            resourceId: delivery.id,
            title: `Webhook — ${input.eventType}`,
            progressCurrent: 0,
            progressTotal: 1,
            metadataJson: {
              eventType: input.eventType,
              eventId,
              webhookEndpointId: endpoint.id,
            },
          })
          .catch(() => null);
        if (createdJob) {
          RequestContextStore.patch({ asyncJobId: createdJob.id });
        }
      }
    }

    return createdIds;
  }

  private extractPayloadCredentialId(payloadJson: unknown): string | undefined {
    if (!payloadJson || typeof payloadJson !== "object" || Array.isArray(payloadJson)) {
      return undefined;
    }
    const record = payloadJson as Record<string, unknown>;
    if (typeof record.credentialId === "string" && record.credentialId.length > 0) {
      return record.credentialId;
    }
    const data = record.data;
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const nested = (data as Record<string, unknown>).credentialId;
      if (typeof nested === "string" && nested.length > 0) {
        return nested;
      }
    }
    return undefined;
  }

  async listWorkspaceDeliveries(
    organizationId: string,
    workspaceId: string,
    query: {
      page?: number;
      limit?: number;
      endpointId?: string;
      status?: WebhookDeliveryStatusValue;
      eventType?: WebhookEventType;
      isTest?: boolean;
    },
  ): Promise<PaginatedWebhookDeliveriesDto> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 20));

    const { items, total } = await this.deliveryRepository.listInWorkspace({
      organizationId,
      workspaceId,
      webhookEndpointId: query.endpointId,
      status: query.status,
      eventType: query.eventType,
      isTest: query.isTest,
      page,
      limit,
    });

    return {
      items: items.map((row) => this.toDeliveryDto(row)),
      total,
      page,
      limit,
    };
  }

  async listWorkspaceDeliveriesCursor(
    organizationId: string,
    workspaceId: string,
    query: {
      cursor?: string;
      limit?: number;
      endpointId?: string;
      status?: WebhookDeliveryStatusValue;
      eventType?: WebhookEventType;
      isTest?: boolean;
    },
    defaultLimit = DEFAULT_MCP_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<WebhookDeliveryDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "whd");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);

    const rows = await this.deliveryRepository.listInWorkspaceCursor({
      organizationId,
      workspaceId,
      webhookEndpointId: query.endpointId,
      status: query.status,
      eventType: query.eventType,
      isTest: query.isTest,
      limit,
      cursor,
    });

    return finalizeKeysetPage(rows, limit, (row) => this.toDeliveryDto(row));
  }

  async replayDelivery(
    organizationId: string,
    workspaceId: string,
    deliveryId: string,
    expectedIsTest?: boolean,
  ): Promise<WebhookDeliveryDto> {
    const original = await this.deliveryRepository.findByIdInWorkspace(
      organizationId,
      workspaceId,
      deliveryId,
    );
    if (!original) {
      throw new NotFoundException("Webhook delivery not found.");
    }
    if (expectedIsTest !== undefined && original.isTest !== expectedIsTest) {
      throw new NotFoundException("Webhook delivery not found.");
    }
    if (
      original.payloadJson &&
      typeof original.payloadJson === "object" &&
      !Array.isArray(original.payloadJson) &&
      (original.payloadJson as Record<string, unknown>).compacted === true
    ) {
      throw new GoneException({
        code: "WEBHOOK_PAYLOAD_COMPACTED",
        message:
          "Webhook delivery payload has expired past the 90-day retention window and cannot be replayed.",
      });
    }

    const originalCredentialId = this.extractPayloadCredentialId(original.payloadJson);
    if (originalCredentialId) {
      RequestContextStore.patch({ credentialId: originalCredentialId });
    }

    const endpoint = await this.endpointRepository.findActiveByIdInWorkspace(
      organizationId,
      workspaceId,
      original.webhookEndpointId,
    );
    if (!endpoint) {
      throw new NotFoundException("Webhook endpoint is no longer active.");
    }

    if (
      this.billingService &&
      typeof this.billingService.consumeWebhookDeliveryQuota === "function"
    ) {
      await this.billingService.consumeWebhookDeliveryQuota(organizationId, 1, "sync");
    }

    const replayed = await this.deliveryRepository.create({
      organizationId: original.organizationId,
      workspaceId: original.workspaceId,
      webhookEndpointId: original.webhookEndpointId,
      eventId: original.eventId,
      eventType: original.eventType,
      isTest: original.isTest,
      payloadJson: original.payloadJson as Prisma.InputJsonValue,
      replayedFromDeliveryId: original.id,
    });

    let replayJobId: string | null = null;
    if (this.asyncJobsService) {
      const createdJob = await this.asyncJobsService
        .createJob({
          organizationId: original.organizationId,
          workspaceId: original.workspaceId,
          type: "WEBHOOK_DELIVERY",
          status: "QUEUED",
          isTest: original.isTest,
          resourceType: "webhook_delivery",
          resourceId: replayed.id,
          title: `Replay Webhook — ${original.eventType}`,
          progressCurrent: 0,
          progressTotal: 1,
          metadataJson: {
            eventType: original.eventType,
            replayedFromDeliveryId: original.id,
            webhookEndpointId: original.webhookEndpointId,
          },
        })
        .catch(() => null);
      replayJobId = createdJob?.id ?? null;
      if (replayJobId) {
        RequestContextStore.patch({ asyncJobId: replayJobId });
      }
    }

    try {
      const { workflowId } = await this.temporalClient.startDeliverWebhookWorkflow({
        deliveryId: replayed.id,
      });
      RequestContextStore.patch({ workflowId });
      if (replayJobId && this.asyncJobsService) {
        await this.asyncJobsService.setWorkflowId(replayJobId, workflowId).catch(() => undefined);
      }
    } catch (err) {
      this.logger.warn(
        `Failed to dispatch deliverWebhookWorkflowV1 for replay ${replayed.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return this.toDeliveryDto(replayed);
  }

  private async syncWebhookDeliveryJob(
    delivery: {
      id: string;
      organizationId: string;
      workspaceId: string;
      eventType: string;
      isTest: boolean;
      webhookEndpointId: string;
    },
    outcome:
      | { kind: "running"; attemptNumber: number }
      | { kind: "succeeded"; attemptNumber: number; httpStatus: number }
      | { kind: "retryable"; attemptNumber: number; message: string }
      | { kind: "failed"; attemptNumber: number; message: string },
  ): Promise<void> {
    if (!this.asyncJobsService) return;
    try {
      let job = await this.asyncJobsService.findLatestByResource({
        organizationId: delivery.organizationId,
        workspaceId: delivery.workspaceId,
        type: "WEBHOOK_DELIVERY",
        resourceType: "webhook_delivery",
        resourceId: delivery.id,
      });
      if (!job) {
        job = await this.asyncJobsService.createJob({
          organizationId: delivery.organizationId,
          workspaceId: delivery.workspaceId,
          type: "WEBHOOK_DELIVERY",
          status: "RUNNING",
          isTest: delivery.isTest,
          resourceType: "webhook_delivery",
          resourceId: delivery.id,
          title: `Webhook — ${delivery.eventType}`,
          progressCurrent: 0,
          progressTotal: 1,
          metadataJson: {
            eventType: delivery.eventType,
            webhookEndpointId: delivery.webhookEndpointId,
          },
        });
      }
      RequestContextStore.patch({
        asyncJobId: job.id,
        ...(job.temporalWorkflowId ? { workflowId: job.temporalWorkflowId } : {}),
      });

      if (outcome.kind === "running") {
        await this.asyncJobsService.markRunning(job.id);
      } else if (outcome.kind === "succeeded") {
        await this.asyncJobsService.recordStep(
          job.id,
          "webhook_dispatched",
          "ok",
          `Delivered HTTP ${outcome.httpStatus} on attempt ${outcome.attemptNumber}.`,
        );
        await this.asyncJobsService.markSucceeded(job.id, {
          progressCurrent: 1,
          progressTotal: 1,
          message: `Webhook delivered (HTTP ${outcome.httpStatus}).`,
        });
      } else if (outcome.kind === "retryable") {
        await this.asyncJobsService.recordStep(
          job.id,
          "webhook_dispatched",
          "warning",
          `Attempt ${outcome.attemptNumber} failed (${outcome.message}); retry scheduled.`,
        );
      } else {
        await this.asyncJobsService.markFailed(job.id, outcome.message, {
          progressCurrent: 0,
          failedCount: 1,
        });
      }
    } catch {
      // Never violate Law #8 webhook no-throw discipline
    }
  }

  /**
   * Executes a single outbound webhook delivery attempt under CONSTITUTION.md Law #8
   * (strict no-throw discipline: catches, logs, persists outcome, and returns structured result).
   */
  async deliverAttempt(
    deliveryId: string,
    attemptNumber: number,
    nextAttemptAt: Date | null = null,
  ): Promise<WebhookAttemptResult> {
    let loadedDelivery: WebhookDelivery | null = null;
    try {
      const delivery = await this.deliveryRepository.findById(deliveryId);
      if (!delivery) {
        return {
          deliveryId,
          delivered: false,
          retryable: false,
          httpStatus: null,
          errorMessage: "Webhook delivery record not found.",
        };
      }
      loadedDelivery = delivery;
      const deliveryCredentialId = this.extractPayloadCredentialId(delivery.payloadJson);
      RequestContextStore.patch({
        orgId: delivery.organizationId,
        workspaceId: delivery.workspaceId,
        ...(deliveryCredentialId ? { credentialId: deliveryCredentialId } : {}),
      });
      await this.syncWebhookDeliveryJob(delivery, { kind: "running", attemptNumber });

      if (
        this.organizationRepository &&
        typeof this.organizationRepository.findSuspensionStateById === "function"
      ) {
        const susp = await this.organizationRepository.findSuspensionStateById(
          delivery.organizationId,
        );
        if (susp?.suspendedAt) {
          const msg = "Organization has been suspended.";
          await this.deliveryRepository.recordAttemptOutcome(delivery.id, {
            status: "FAILED",
            attemptCount: attemptNumber,
            errorMessage: msg,
            nextAttemptAt: null,
          });
          this.metricsService?.recordWebhookDelivery("failed");
          await this.syncWebhookDeliveryJob(delivery, {
            kind: "failed",
            attemptNumber,
            message: msg,
          });
          return {
            deliveryId,
            delivered: false,
            retryable: false,
            httpStatus: null,
            errorMessage: msg,
          };
        }
      }

      const endpoint = await this.endpointRepository.findForDeliveryById(
        delivery.webhookEndpointId,
      );
      if (!endpoint || !endpoint.isActive) {
        const msg = "Webhook endpoint is inactive or deleted.";
        await this.deliveryRepository.recordAttemptOutcome(delivery.id, {
          status: "FAILED",
          attemptCount: attemptNumber,
          errorMessage: msg,
          nextAttemptAt: null,
        });
        this.metricsService?.recordWebhookDelivery("failed");
        await this.syncWebhookDeliveryJob(delivery, {
          kind: "failed",
          attemptNumber,
          message: msg,
        });
        return {
          deliveryId,
          delivered: false,
          retryable: false,
          httpStatus: null,
          errorMessage: msg,
        };
      }

      const aad = buildWebhookSecretAad(endpoint.organizationId, endpoint.id);
      const secret = await this.encryptionService.decrypt(endpoint.encryptedSecret, aad);
      const signingSecrets = [secret];
      if (
        endpoint.previousEncryptedSecret &&
        endpoint.previousSecretExpiresAt &&
        endpoint.previousSecretExpiresAt.getTime() > Date.now()
      ) {
        const previousSecret = await this.encryptionService.decrypt(
          endpoint.previousEncryptedSecret,
          aad,
        );
        if (previousSecret !== secret) {
          signingSecrets.push(previousSecret);
        }
      }
      const rawBody = JSON.stringify(delivery.payloadJson);
      const timestampUnix = Math.floor(Date.now() / 1000);
      const signatureHeader = signWebhookPayloadWithSecrets(signingSecrets, timestampUnix, rawBody);
      const allowPrivate = this.allowPrivateWebhookTargets();

      const response = await this.ssrfSafeHttpClient.requestText(endpoint.url, {
        method: "POST",
        allowHttp: allowPrivate,
        allowPrivateIp: allowPrivate,
        timeoutMs: DELIVERY_TIMEOUT_MS,
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "Credify-Webhooks/1.0",
          "X-Credify-Signature": signatureHeader,
          "X-Credify-Event": delivery.eventType,
          "X-Credify-Delivery": delivery.id,
          "X-Credify-Event-Id": delivery.eventId,
        },
        body: rawBody,
      });

      const bodyPreview = truncateText(response.body);
      if (response.status >= 200 && response.status < 300) {
        await this.deliveryRepository.recordAttemptOutcome(delivery.id, {
          status: "SUCCEEDED",
          attemptCount: attemptNumber,
          httpStatus: response.status,
          responseBodyPreview: bodyPreview,
          errorMessage: null,
          nextAttemptAt: null,
          deliveredAt: new Date(),
        });
        this.metricsService?.recordWebhookDelivery("succeeded");
        await this.syncWebhookDeliveryJob(delivery, {
          kind: "succeeded",
          attemptNumber,
          httpStatus: response.status,
        });
        return {
          deliveryId,
          delivered: true,
          retryable: false,
          httpStatus: response.status,
          errorMessage: null,
        };
      }

      const retryable =
        response.status >= 500 || response.status === 429 || response.status === 408;
      const errMsg = truncateText(`Receiver returned HTTP ${response.status}.`);
      await this.deliveryRepository.recordAttemptOutcome(delivery.id, {
        status: retryable && nextAttemptAt ? "PENDING" : "FAILED",
        attemptCount: attemptNumber,
        httpStatus: response.status,
        responseBodyPreview: bodyPreview,
        errorMessage: errMsg,
        nextAttemptAt: retryable ? nextAttemptAt : null,
      });
      this.metricsService?.recordWebhookDelivery(
        retryable && nextAttemptAt ? "retryable_failed" : "failed",
      );
      await this.syncWebhookDeliveryJob(delivery, {
        kind: retryable && nextAttemptAt ? "retryable" : "failed",
        attemptNumber,
        message: errMsg ?? `Receiver returned HTTP ${response.status}.`,
      });

      return {
        deliveryId,
        delivered: false,
        retryable,
        httpStatus: response.status,
        errorMessage: errMsg,
      };
    } catch (err) {
      const errMsg = truncateText(err instanceof Error ? err.message : String(err));
      const isSsrfBlocked = Boolean(errMsg && errMsg.includes("Blocked SSRF"));
      const retryable = !isSsrfBlocked;
      this.logger.warn(
        `Webhook delivery ${deliveryId} attempt ${attemptNumber} failed: ${errMsg ?? "unknown error"}`,
      );

      try {
        await this.deliveryRepository.recordAttemptOutcome(deliveryId, {
          status: retryable && nextAttemptAt ? "PENDING" : "FAILED",
          attemptCount: attemptNumber,
          httpStatus: null,
          errorMessage: errMsg,
          nextAttemptAt: retryable ? nextAttemptAt : null,
        });
      } catch (dbErr) {
        this.logger.error(
          `Failed to persist webhook failure state for ${deliveryId}: ${dbErr instanceof Error ? dbErr.message : String(dbErr)}`,
        );
      }

      this.metricsService?.recordWebhookDelivery(
        retryable && nextAttemptAt ? "retryable_failed" : "failed",
      );

      if (loadedDelivery) {
        await this.syncWebhookDeliveryJob(loadedDelivery, {
          kind: retryable && nextAttemptAt ? "retryable" : "failed",
          attemptNumber,
          message: errMsg ?? "Webhook delivery attempt failed.",
        });
      }

      return {
        deliveryId,
        delivered: false,
        retryable,
        httpStatus: null,
        errorMessage: errMsg,
      };
    }
  }
}
