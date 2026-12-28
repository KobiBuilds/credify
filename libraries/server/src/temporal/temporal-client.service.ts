import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import {
  Client,
  Connection,
  ScheduleOverlapPolicy,
  type WorkflowHandleWithFirstExecutionRunId,
} from "@temporalio/client";
import { OpenTelemetryWorkflowClientInterceptor } from "@temporalio/interceptors-opentelemetry-v2";
import type { MaintenanceCleanupResultDto } from "@credify/helpers";
import {
  BILLING_ACTIVE_HOSTED_SNAPSHOT_SCHEDULE_ID,
  BILLING_METER_FLUSH_SCHEDULE_ID,
  CANCEL_BATCH_SIGNAL,
  DELIVER_WEBHOOK_WORKFLOW_V1,
  FLUSH_BILLING_METERS_WORKFLOW_V1,
  ISSUE_BATCH_WORKFLOW_V1,
  ISSUE_CREDENTIAL_WORKFLOW_V1,
  MAINTENANCE_CLEANUP_SCHEDULE_ID,
  MAINTENANCE_CLEANUP_WORKFLOW_V1,
  MAX_TEMPORAL_PAYLOAD_BYTES,
  RE_RENDER_CREDENTIAL_WORKFLOW_V1,
  SEND_CREDENTIAL_EMAIL_WORKFLOW_V1,
  SYSTEM_PING_WORKFLOW_V1,
  TEMPORAL_TASK_QUEUES,
  buildIssueBatchWorkflowId,
  type DeliverWebhookWorkflowInput,
  type FlushBillingMetersWorkflowInput,
  type FlushBillingMetersWorkflowResult,
  type IssueBatchWorkflowInput,
  type IssueCredentialWorkflowInput,
  type MaintenanceCleanupWorkflowInput,
  type ReRenderCredentialWorkflowInput,
  type SendCredentialEmailWorkflowInput,
  type SystemPingInput,
  type SystemPingResult,
  type TemporalTaskQueue,
} from "./temporal.contracts.js";

type TemporalWorkflowTimeout = Parameters<
  Client["workflow"]["start"]
>[1]["workflowExecutionTimeout"];

export interface StartTemporalWorkflowOptions<TArgs extends unknown[] = unknown[]> {
  workflowType: string;
  taskQueue: TemporalTaskQueue;
  workflowId: string;
  args: TArgs;
  workflowExecutionTimeout?: TemporalWorkflowTimeout;
}

export interface TemporalHealthStatus {
  connected: boolean;
  address: string;
  namespace: string;
}

const HEALTH_CHECK_TIMEOUT_MS = 3_000;

function assertNoBinaryValues(value: unknown, path: string, seen: WeakSet<object>): void {
  if (value === null || value === undefined || typeof value !== "object") {
    return;
  }

  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
    throw new BadRequestException(
      `Temporal workflow payload rejected at "${path}": binary buffers (ArrayBuffer/Buffer/TypedArray) must never be passed through Temporal payloads. Persist binaries via StorageService and pass storage keys instead.`,
    );
  }

  if (seen.has(value)) {
    throw new BadRequestException(
      `Temporal workflow payload rejected at "${path}": circular reference detected.`,
    );
  }
  seen.add(value);

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoBinaryValues(value[i], `${path}[${i}]`, seen);
    }
    return;
  }

  for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
    assertNoBinaryValues(nested, `${path}.${key}`, seen);
  }
}

export function assertValidTemporalPayload(args: unknown[]): void {
  const seen = new WeakSet<object>();
  assertNoBinaryValues(args, "args", seen);

  let serialized: string;
  try {
    serialized = JSON.stringify(args);
  } catch (err) {
    throw new BadRequestException(
      `Temporal workflow payload is not JSON-serializable: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const byteLength = Buffer.byteLength(serialized ?? "", "utf8");
  if (byteLength > MAX_TEMPORAL_PAYLOAD_BYTES) {
    throw new BadRequestException(
      `Temporal workflow payload size (${byteLength} bytes) exceeds the ${MAX_TEMPORAL_PAYLOAD_BYTES}-byte limit. Store large payloads in StorageService and pass storage keys instead.`,
    );
  }
}

@Injectable()
export class TemporalClientService implements OnModuleDestroy {
  private readonly logger = new Logger(TemporalClientService.name);
  private connection: Connection | null = null;
  private clientPromise: Promise<Client> | null = null;

  getAddress(): string {
    return process.env.TEMPORAL_ADDRESS?.trim() || "localhost:7233";
  }

  getNamespace(): string {
    return process.env.TEMPORAL_NAMESPACE?.trim() || "default";
  }

  async getClient(): Promise<Client> {
    if (this.clientPromise) {
      return this.clientPromise;
    }

    const address = this.getAddress();
    const namespace = this.getNamespace();
    const tlsEnabled = process.env.TEMPORAL_TLS?.trim() === "true";
    const apiKey = process.env.TEMPORAL_API_KEY?.trim() || undefined;
    const otelEnabled = process.env.OTEL_ENABLED?.trim() === "true";

    const pending = (async (): Promise<Client> => {
      const connection = await Connection.connect({
        address,
        ...(tlsEnabled ? { tls: true } : {}),
        ...(apiKey
          ? {
              apiKey,
              metadata: {
                "temporal-namespace": namespace,
              },
            }
          : {}),
      });
      this.connection = connection;
      return new Client({
        connection,
        namespace,
        ...(otelEnabled
          ? {
              interceptors: {
                workflow: [new OpenTelemetryWorkflowClientInterceptor()],
              },
            }
          : {}),
      });
    })();

    this.clientPromise = pending;

    try {
      return await pending;
    } catch (err) {
      if (this.clientPromise === pending) {
        this.clientPromise = null;
      }
      if (this.connection) {
        await this.connection.close().catch(() => undefined);
        this.connection = null;
      }
      throw err;
    }
  }

  async startWorkflow<TArgs extends unknown[]>(
    options: StartTemporalWorkflowOptions<TArgs>,
  ): Promise<WorkflowHandleWithFirstExecutionRunId> {
    assertValidTemporalPayload(options.args);
    const client = await this.getClient();
    return client.workflow.start(options.workflowType, {
      taskQueue: options.taskQueue,
      workflowId: options.workflowId,
      args: options.args,
      ...(options.workflowExecutionTimeout !== undefined
        ? { workflowExecutionTimeout: options.workflowExecutionTimeout }
        : {}),
    });
  }

  async executeWorkflow<TResult, TArgs extends unknown[]>(
    options: StartTemporalWorkflowOptions<TArgs>,
  ): Promise<TResult> {
    assertValidTemporalPayload(options.args);
    const client = await this.getClient();
    return client.workflow.execute(options.workflowType, {
      taskQueue: options.taskQueue,
      workflowId: options.workflowId,
      args: options.args,
      ...(options.workflowExecutionTimeout !== undefined
        ? { workflowExecutionTimeout: options.workflowExecutionTimeout }
        : {}),
    }) as Promise<TResult>;
  }

  async executeSystemPing(input?: SystemPingInput): Promise<SystemPingResult> {
    const correlationId = input?.correlationId?.trim() || randomUUID();
    return this.executeWorkflow<SystemPingResult, [SystemPingInput]>({
      workflowType: SYSTEM_PING_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId: `system-ping:${correlationId}`,
      args: [{ correlationId }],
      workflowExecutionTimeout: "30s",
    });
  }

  async startIssueCredentialWorkflow(
    input: IssueCredentialWorkflowInput,
  ): Promise<{ workflowId: string }> {
    const workflowId = `issue-credential:${input.credentialId}:r${input.revision}`;
    await this.startWorkflow<[IssueCredentialWorkflowInput]>({
      workflowType: ISSUE_CREDENTIAL_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "15m",
    });
    return { workflowId };
  }

  async startReRenderCredentialWorkflow(
    input: ReRenderCredentialWorkflowInput,
    options?: { workflowIdSuffix?: string },
  ): Promise<{ workflowId: string }> {
    const suffix = options?.workflowIdSuffix?.trim();
    const workflowId = suffix
      ? `re-render-credential:${input.credentialId}:r${input.revision}:${suffix}`
      : `re-render-credential:${input.credentialId}:r${input.revision}`;
    await this.startWorkflow<[ReRenderCredentialWorkflowInput]>({
      workflowType: RE_RENDER_CREDENTIAL_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "15m",
    });
    return { workflowId };
  }

  async startIssueBatchWorkflow(input: IssueBatchWorkflowInput): Promise<{ workflowId: string }> {
    const workflowId = buildIssueBatchWorkflowId(input.batchId);
    await this.startWorkflow<[IssueBatchWorkflowInput]>({
      workflowType: ISSUE_BATCH_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "4h",
    });
    return { workflowId };
  }

  async signalCancelBatchWorkflow(workflowId: string): Promise<void> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    await handle.signal(CANCEL_BATCH_SIGNAL);
  }

  async cancelWorkflow(workflowId: string): Promise<void> {
    const client = await this.getClient();
    const handle = client.workflow.getHandle(workflowId);
    await handle.cancel();
  }

  async executeMaintenanceCleanup(
    input: MaintenanceCleanupWorkflowInput = {},
  ): Promise<MaintenanceCleanupResultDto> {
    const workflowId = `maintenance-cleanup:${randomUUID()}`;
    return this.executeWorkflow<MaintenanceCleanupResultDto, [MaintenanceCleanupWorkflowInput]>({
      workflowType: MAINTENANCE_CLEANUP_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "30m",
    });
  }

  async ensureMaintenanceCleanupSchedule(
    cronExpression = process.env.MAINTENANCE_CLEANUP_CRON?.trim() || "0 3 * * *",
  ): Promise<{ scheduleId: string; status: "created" | "updated" }> {
    const client = await this.getClient();
    const scheduleSpec = {
      cronExpressions: [cronExpression],
    };

    try {
      await client.schedule.create({
        scheduleId: MAINTENANCE_CLEANUP_SCHEDULE_ID,
        spec: scheduleSpec,
        action: {
          type: "startWorkflow",
          workflowType: MAINTENANCE_CLEANUP_WORKFLOW_V1,
          taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
          args: [{ dryRun: false, batchSize: 500 }],
          workflowExecutionTimeout: "30m",
        },
        policies: {
          overlap: ScheduleOverlapPolicy.SKIP,
        },
      });
      return { scheduleId: MAINTENANCE_CLEANUP_SCHEDULE_ID, status: "created" };
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      const msg = err instanceof Error ? err.message : String(err);
      if (
        name === "ScheduleAlreadyRunning" ||
        msg.toLowerCase().includes("already exists") ||
        msg.toLowerCase().includes("already running")
      ) {
        const handle = client.schedule.getHandle(MAINTENANCE_CLEANUP_SCHEDULE_ID);
        await handle.update((prev) => ({
          ...prev,
          spec: {
            cronExpressions: [cronExpression],
          },
          policies: {
            ...prev.policies,
            overlap: ScheduleOverlapPolicy.SKIP,
          },
        }));
        return { scheduleId: MAINTENANCE_CLEANUP_SCHEDULE_ID, status: "updated" };
      }
      throw err;
    }
  }

  async startDeliverWebhookWorkflow(
    input: DeliverWebhookWorkflowInput,
  ): Promise<{ workflowId: string }> {
    const workflowId = `deliver-webhook:${input.deliveryId}`;
    await this.startWorkflow<[DeliverWebhookWorkflowInput]>({
      workflowType: DELIVER_WEBHOOK_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "36h",
    });
    return { workflowId };
  }

  async startSendCredentialEmailWorkflow(
    input: SendCredentialEmailWorkflowInput,
    options?: { workflowIdSuffix?: string },
  ): Promise<{ workflowId: string }> {
    const suffix = options?.workflowIdSuffix?.trim() || input.validFromIso?.trim() || randomUUID();
    const workflowId = `send-credential-email:${input.credentialId}:${suffix}`;
    await this.startWorkflow<[SendCredentialEmailWorkflowInput]>({
      workflowType: SEND_CREDENTIAL_EMAIL_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
    });
    return { workflowId };
  }

  private async ensureCronSchedule(input: {
    scheduleId: string;
    cronExpression: string;
    workflowType: string;
    args: unknown[];
    workflowExecutionTimeout: TemporalWorkflowTimeout;
  }): Promise<{ scheduleId: string; status: "created" | "updated" }> {
    const client = await this.getClient();
    const scheduleSpec = {
      cronExpressions: [input.cronExpression],
    };

    try {
      await client.schedule.create({
        scheduleId: input.scheduleId,
        spec: scheduleSpec,
        action: {
          type: "startWorkflow",
          workflowType: input.workflowType,
          taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
          args: input.args,
          workflowExecutionTimeout: input.workflowExecutionTimeout,
        },
        policies: {
          overlap: ScheduleOverlapPolicy.SKIP,
        },
      });
      return { scheduleId: input.scheduleId, status: "created" };
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      const msg = err instanceof Error ? err.message : String(err);
      if (
        name === "ScheduleAlreadyRunning" ||
        msg.toLowerCase().includes("already exists") ||
        msg.toLowerCase().includes("already running")
      ) {
        const handle = client.schedule.getHandle(input.scheduleId);
        await handle.update((prev) => ({
          ...prev,
          spec: {
            cronExpressions: [input.cronExpression],
          },
          policies: {
            ...prev.policies,
            overlap: ScheduleOverlapPolicy.SKIP,
          },
        }));
        return { scheduleId: input.scheduleId, status: "updated" };
      }
      throw err;
    }
  }

  async ensureBillingMeterSchedules(options?: {
    flushCron?: string;
    snapshotCron?: string;
  }): Promise<Array<{ scheduleId: string; status: "created" | "updated" }>> {
    const flushCron =
      options?.flushCron?.trim() || process.env.BILLING_METER_FLUSH_CRON?.trim() || "0 * * * *";
    const snapshotCron =
      options?.snapshotCron?.trim() ||
      process.env.BILLING_ACTIVE_HOSTED_SNAPSHOT_CRON?.trim() ||
      "15 0 * * *";

    const [flushResult, snapshotResult] = await Promise.all([
      this.ensureCronSchedule({
        scheduleId: BILLING_METER_FLUSH_SCHEDULE_ID,
        cronExpression: flushCron,
        workflowType: FLUSH_BILLING_METERS_WORKFLOW_V1,
        args: [{ includeActiveHostedSnapshot: false }],
        workflowExecutionTimeout: "15m",
      }),
      this.ensureCronSchedule({
        scheduleId: BILLING_ACTIVE_HOSTED_SNAPSHOT_SCHEDULE_ID,
        cronExpression: snapshotCron,
        workflowType: FLUSH_BILLING_METERS_WORKFLOW_V1,
        args: [{ includeActiveHostedSnapshot: true }],
        workflowExecutionTimeout: "15m",
      }),
    ]);

    return [flushResult, snapshotResult];
  }

  async executeFlushBillingMeters(
    input: FlushBillingMetersWorkflowInput = {},
  ): Promise<FlushBillingMetersWorkflowResult> {
    const workflowId = `flush-billing-meters:sync:${randomUUID()}`;
    return this.executeWorkflow<
      FlushBillingMetersWorkflowResult,
      [FlushBillingMetersWorkflowInput]
    >({
      workflowType: FLUSH_BILLING_METERS_WORKFLOW_V1,
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId,
      args: [input],
      workflowExecutionTimeout: "15m",
    });
  }

  async startFlushBillingMetersBestEffort(
    input: FlushBillingMetersWorkflowInput = {},
  ): Promise<void> {
    const minuteBucket = new Date().toISOString().slice(0, 16);
    const workflowId = `flush-billing-meters:${minuteBucket}`;
    try {
      await this.startWorkflow<[FlushBillingMetersWorkflowInput]>({
        workflowType: FLUSH_BILLING_METERS_WORKFLOW_V1,
        taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
        workflowId,
        args: [input],
        workflowExecutionTimeout: "15m",
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      const msg = err instanceof Error ? err.message : String(err);
      if (
        name === "WorkflowExecutionAlreadyStartedError" ||
        msg.includes("Workflow execution already started")
      ) {
        return;
      }
      this.logger.warn(`Best-effort startFlushBillingMeters failed (${workflowId}): ${msg}`);
    }
  }

  async checkHealth(): Promise<TemporalHealthStatus> {
    const address = this.getAddress();
    const namespace = this.getNamespace();

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const checkPromise = (async () => {
        const client = await this.getClient();
        await client.connection.workflowService.getSystemInfo({});
        return true;
      })();

      const timeoutPromise = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), HEALTH_CHECK_TIMEOUT_MS);
      });

      const connected = await Promise.race([checkPromise, timeoutPromise]);
      return { connected, address, namespace };
    } catch (err) {
      this.logger.warn(
        `Temporal health check failed (${address}, namespace=${namespace}): ${err instanceof Error ? err.message : String(err)}`,
      );
      return { connected: false, address, namespace };
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    const pending = this.clientPromise;
    this.clientPromise = null;

    if (pending) {
      try {
        await pending;
      } catch {
        // Ignore failed connection initialization during shutdown
      }
    }

    if (this.connection) {
      const conn = this.connection;
      this.connection = null;
      await conn.close().catch(() => undefined);
    }
  }
}
