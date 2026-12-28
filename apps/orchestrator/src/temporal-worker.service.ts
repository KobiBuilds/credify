import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from "@nestjs/common";
import type { Context as ActivityContext } from "@temporalio/activity";
import {
  OpenTelemetryActivityInboundInterceptor,
  OpenTelemetryActivityOutboundInterceptor,
  makeWorkflowExporter,
} from "@temporalio/interceptors-opentelemetry-v2";
import { NativeConnection, Worker, type State as WorkerState } from "@temporalio/worker";
import {
  TEMPORAL_TASK_QUEUES,
  TemporalClientService,
  getActiveObservabilityHandle,
  type TemporalTaskQueue,
} from "@credify/server";
import { MainQueueActivities } from "./activities/main-queue.activities.js";
import { RenderQueueActivities } from "./activities/render-queue.activities.js";
import { EmailQueueActivities } from "./activities/email-queue.activities.js";
import { WebhookQueueActivities } from "./activities/webhook-queue.activities.js";
import { CredifyActivityContextInterceptor } from "./interceptors/activity-context.interceptor.js";

const require = createRequire(import.meta.url);

export type OrchestratorHealthStatus = "ok" | "starting" | "degraded" | "stopping";

export interface OrchestratorHealthSnapshot {
  status: OrchestratorHealthStatus;
  connected: boolean;
  namespace: string;
  queues: Record<TemporalTaskQueue, string>;
}

const MAX_CONNECT_ATTEMPTS = 10;
const INITIAL_RETRY_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 5_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePositiveFloat(raw: string | undefined, fallback: number): number {
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw.trim());
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

@Injectable()
export class TemporalWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TemporalWorkerService.name);
  private connection: NativeConnection | null = null;
  private readonly workers = new Map<TemporalTaskQueue, Worker>();
  private readonly workerRunPromises: Array<Promise<void>> = [];
  private startupPromise: Promise<void> | null = null;
  private shuttingDown = false;
  private startupFailed = false;
  private abortSleep: (() => void) | null = null;

  constructor(
    private readonly mainActivities: MainQueueActivities,
    private readonly renderActivities: RenderQueueActivities,
    private readonly emailActivities: EmailQueueActivities,
    private readonly webhookActivities: WebhookQueueActivities,
    @Optional() private readonly temporalClient?: TemporalClientService,
  ) {}

  getNamespace(): string {
    return process.env.TEMPORAL_NAMESPACE?.trim() || "default";
  }

  getAddress(): string {
    return process.env.TEMPORAL_ADDRESS?.trim() || "localhost:7233";
  }

  resolveWorkflowOptions(): { workflowBundle: { codePath: string } } | { workflowsPath: string } {
    const builtBundleInDist = fileURLToPath(new URL("./workflows-bundle.js", import.meta.url));
    if (existsSync(builtBundleInDist)) {
      return { workflowBundle: { codePath: builtBundleInDist } };
    }

    const builtBundleSibling = fileURLToPath(
      new URL("../dist/workflows-bundle.js", import.meta.url),
    );
    if (existsSync(builtBundleSibling)) {
      return { workflowBundle: { codePath: builtBundleSibling } };
    }

    const workflowsJs = fileURLToPath(new URL("./workflows/index.js", import.meta.url));
    if (existsSync(workflowsJs)) {
      return { workflowsPath: workflowsJs };
    }

    const workflowsTs = fileURLToPath(new URL("./workflows/index.ts", import.meta.url));
    return { workflowsPath: workflowsTs };
  }

  onModuleInit(): void {
    this.startupPromise = this.startWorkersWithRetry().catch((err) => {
      if (!this.shuttingDown) {
        this.startupFailed = true;
        this.logger.error(
          `Temporal orchestrator startup failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    });
  }

  getHealthSnapshot(): OrchestratorHealthSnapshot {
    const namespace = this.getNamespace();
    const queues: Record<TemporalTaskQueue, string> = {
      main: this.getQueueState(TEMPORAL_TASK_QUEUES.MAIN),
      render: this.getQueueState(TEMPORAL_TASK_QUEUES.RENDER),
      email: this.getQueueState(TEMPORAL_TASK_QUEUES.EMAIL),
      webhooks: this.getQueueState(TEMPORAL_TASK_QUEUES.WEBHOOKS),
    };

    const states = Object.values(queues);
    const connected = this.connection !== null;

    if (this.shuttingDown) {
      return { status: "stopping", connected, namespace, queues };
    }

    if (this.startupFailed || states.some((state) => state === "FAILED" || state === "STOPPED")) {
      return { status: "degraded", connected, namespace, queues };
    }

    if (connected && states.every((state) => state === "RUNNING")) {
      return { status: "ok", connected: true, namespace, queues };
    }

    return { status: "starting", connected, namespace, queues };
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.abortSleep) {
      this.abortSleep();
      this.abortSleep = null;
    }

    if (this.startupPromise) {
      await this.startupPromise.catch(() => undefined);
    }

    for (const [queue, worker] of this.workers.entries()) {
      try {
        const state = worker.getState();
        if (state === "INITIALIZED" || state === "RUNNING") {
          worker.shutdown();
        }
      } catch (err) {
        this.logger.warn(
          `Error signaling shutdown for worker "${queue}": ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    if (this.workerRunPromises.length > 0) {
      await Promise.allSettled(this.workerRunPromises);
      this.workerRunPromises.length = 0;
    }

    this.workers.clear();

    if (this.connection) {
      const conn = this.connection;
      this.connection = null;
      await conn.close().catch((err) => {
        this.logger.warn(
          `Error closing Temporal NativeConnection: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    }
  }

  private getQueueState(queue: TemporalTaskQueue): WorkerState | "UNINITIALIZED" {
    const worker = this.workers.get(queue);
    if (!worker) {
      return "UNINITIALIZED";
    }
    return worker.getState();
  }

  private async startWorkersWithRetry(): Promise<void> {
    const connection = await this.connectWithRetry();
    if (!connection || this.shuttingDown) {
      if (connection) {
        await connection.close().catch(() => undefined);
      }
      return;
    }

    this.connection = connection;

    const namespace = this.getNamespace();
    const workflowOptions = this.resolveWorkflowOptions();
    const otelEnabled = process.env.OTEL_ENABLED?.trim() === "true";
    const otelHandle = getActiveObservabilityHandle();

    // Always register `sinks.exporter` on main worker so pre-bundled OTel workflow interceptors
    // never throw "Workflow referenced an unregistered external sink" when OTEL_ENABLED=false.
    const exporterSink =
      otelEnabled && otelHandle?.spanProcessor && otelHandle?.resource
        ? makeWorkflowExporter(otelHandle.spanProcessor, otelHandle.resource)
        : {
            export: {
              fn: () => {},
              callDuringReplay: false,
            },
          };

    const credifyContextInterceptorFactory = (ctx: ActivityContext) => ({
      inbound: new CredifyActivityContextInterceptor(ctx),
    });

    const activityInterceptors = otelEnabled
      ? [
          (ctx: ActivityContext) => ({
            inbound: new OpenTelemetryActivityInboundInterceptor(ctx),
            outbound: new OpenTelemetryActivityOutboundInterceptor(ctx),
          }),
          credifyContextInterceptorFactory,
        ]
      : [credifyContextInterceptorFactory];

    const unbundledWorkflowModules =
      "workflowsPath" in workflowOptions
        ? [require.resolve("@temporalio/interceptors-opentelemetry-v2/workflow")]
        : undefined;

    const mainInterceptors = {
      activity: activityInterceptors,
      ...(unbundledWorkflowModules ? { workflowModules: unbundledWorkflowModules } : {}),
    };

    const activityOnlyInterceptors = {
      activity: activityInterceptors,
    };

    const mainMaxConcurrent = parsePositiveInt(process.env.TEMPORAL_MAIN_MAX_CONCURRENT, 20);
    const renderMaxConcurrent = parsePositiveInt(process.env.TEMPORAL_RENDER_MAX_CONCURRENT, 4);
    const emailMaxConcurrent = parsePositiveInt(process.env.TEMPORAL_EMAIL_MAX_CONCURRENT, 10);
    const emailRps = parsePositiveFloat(process.env.TEMPORAL_EMAIL_RPS, 10);
    const webhooksMaxConcurrent = parsePositiveInt(
      process.env.TEMPORAL_WEBHOOKS_MAX_CONCURRENT,
      20,
    );

    const [mainWorker, renderWorker, emailWorker, webhooksWorker] = await Promise.all([
      Worker.create({
        connection,
        namespace,
        taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
        ...workflowOptions,
        sinks: {
          exporter: exporterSink,
        },
        ...(mainInterceptors ? { interceptors: mainInterceptors } : {}),
        activities: {
          probeMainQueue: this.mainActivities.probeMainQueue.bind(this.mainActivities),
          markBatchProcessingV1: this.mainActivities.markBatchProcessingV1.bind(
            this.mainActivities,
          ),
          loadBatchSliceV1: this.mainActivities.loadBatchSliceV1.bind(this.mainActivities),
          signSingleBatchItemV1: this.mainActivities.signSingleBatchItemV1.bind(
            this.mainActivities,
          ),
          recordBatchProgressV1: this.mainActivities.recordBatchProgressV1.bind(
            this.mainActivities,
          ),
          finalizeBatchV1: this.mainActivities.finalizeBatchV1.bind(this.mainActivities),
          markBatchCancelledV1: this.mainActivities.markBatchCancelledV1.bind(this.mainActivities),
          appendBatchErrorsV1: this.mainActivities.appendBatchErrorsV1.bind(this.mainActivities),
          runMaintenanceCleanupV1: this.mainActivities.runMaintenanceCleanupV1.bind(
            this.mainActivities,
          ),
          snapshotActiveHostedCredentialsMeterV1:
            this.mainActivities.snapshotActiveHostedCredentialsMeterV1.bind(this.mainActivities),
          flushPendingBillingMeterEventsV1:
            this.mainActivities.flushPendingBillingMeterEventsV1.bind(this.mainActivities),
        },
        maxConcurrentWorkflowTaskExecutions: 20,
        maxConcurrentActivityTaskExecutions: mainMaxConcurrent,
      }),
      Worker.create({
        connection,
        namespace,
        taskQueue: TEMPORAL_TASK_QUEUES.RENDER,
        ...(activityOnlyInterceptors ? { interceptors: activityOnlyInterceptors } : {}),
        activities: {
          probeRenderQueue: this.renderActivities.probeRenderQueue.bind(this.renderActivities),
          renderAndBakeCredentialV1: this.renderActivities.renderAndBakeCredentialV1.bind(
            this.renderActivities,
          ),
        },
        maxConcurrentActivityTaskExecutions: renderMaxConcurrent,
      }),
      Worker.create({
        connection,
        namespace,
        taskQueue: TEMPORAL_TASK_QUEUES.EMAIL,
        ...(activityOnlyInterceptors ? { interceptors: activityOnlyInterceptors } : {}),
        activities: {
          probeEmailQueue: this.emailActivities.probeEmailQueue.bind(this.emailActivities),
          sendCredentialEmailV1: this.emailActivities.sendCredentialEmailV1.bind(
            this.emailActivities,
          ),
        },
        maxConcurrentActivityTaskExecutions: emailMaxConcurrent,
        maxTaskQueueActivitiesPerSecond: emailRps,
      }),
      Worker.create({
        connection,
        namespace,
        taskQueue: TEMPORAL_TASK_QUEUES.WEBHOOKS,
        ...(activityOnlyInterceptors ? { interceptors: activityOnlyInterceptors } : {}),
        activities: {
          probeWebhooksQueue: this.webhookActivities.probeWebhooksQueue.bind(
            this.webhookActivities,
          ),
          enqueueWebhookDeliveriesV1: this.webhookActivities.enqueueWebhookDeliveriesV1.bind(
            this.webhookActivities,
          ),
          deliverWebhookAttemptV1: this.webhookActivities.deliverWebhookAttemptV1.bind(
            this.webhookActivities,
          ),
        },
        maxConcurrentActivityTaskExecutions: webhooksMaxConcurrent,
      }),
    ]);

    if (this.shuttingDown) {
      await Promise.allSettled([
        mainWorker.shutdown(),
        renderWorker.shutdown(),
        emailWorker.shutdown(),
        webhooksWorker.shutdown(),
      ]);
      return;
    }

    const entries: Array<[TemporalTaskQueue, Worker]> = [
      [TEMPORAL_TASK_QUEUES.MAIN, mainWorker],
      [TEMPORAL_TASK_QUEUES.RENDER, renderWorker],
      [TEMPORAL_TASK_QUEUES.EMAIL, emailWorker],
      [TEMPORAL_TASK_QUEUES.WEBHOOKS, webhooksWorker],
    ];

    for (const [queue, worker] of entries) {
      this.workers.set(queue, worker);
      const runPromise = worker.run().catch((err) => {
        if (!this.shuttingDown) {
          this.startupFailed = true;
          this.logger.error(
            `Temporal worker "${queue}" stopped unexpectedly: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      });
      this.workerRunPromises.push(runPromise);
    }

    this.logger.log(
      `Started 4 Temporal workers on namespace="${namespace}" (${this.getAddress()}): main, render, email, webhooks.`,
    );

    if (process.env.MAINTENANCE_CLEANUP_ENABLED?.trim() !== "false" && this.temporalClient) {
      const cronExpression = process.env.MAINTENANCE_CLEANUP_CRON?.trim() || "0 3 * * *";
      this.temporalClient
        .ensureMaintenanceCleanupSchedule(cronExpression)
        .then((res) => {
          this.logger.log(
            `Maintenance cleanup schedule "${res.scheduleId}" ${res.status} (cron="${cronExpression}").`,
          );
        })
        .catch((err) => {
          this.logger.warn(
            `Best-effort maintenance cleanup schedule registration failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }

    if (process.env.BILLING_ENABLED?.trim() === "true" && this.temporalClient) {
      this.temporalClient
        .ensureBillingMeterSchedules()
        .then((results) => {
          for (const res of results) {
            this.logger.log(`Billing meter schedule "${res.scheduleId}" ${res.status}.`);
          }
        })
        .catch((err) => {
          this.logger.warn(
            `Best-effort billing meter schedule registration failed: ${err instanceof Error ? err.message : String(err)}`,
          );
        });
    }
  }

  private async connectWithRetry(): Promise<NativeConnection | null> {
    const address = this.getAddress();
    const namespace = this.getNamespace();
    const tlsEnabled = process.env.TEMPORAL_TLS?.trim() === "true";
    const apiKey = process.env.TEMPORAL_API_KEY?.trim() || undefined;

    let delayMs = INITIAL_RETRY_DELAY_MS;
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
      if (this.shuttingDown) {
        return null;
      }

      try {
        return await NativeConnection.connect({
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
      } catch (err) {
        lastError = err;
        if (attempt === MAX_CONNECT_ATTEMPTS || this.shuttingDown) {
          break;
        }
        this.logger.warn(
          `Temporal connection attempt ${attempt}/${MAX_CONNECT_ATTEMPTS} failed (${address}): ${err instanceof Error ? err.message : String(err)}. Retrying in ${delayMs}ms...`,
        );
        await this.sleepAbortable(delayMs);
        delayMs = Math.min(delayMs * 2, MAX_RETRY_DELAY_MS);
      }
    }

    if (this.shuttingDown) {
      return null;
    }

    throw lastError instanceof Error
      ? lastError
      : new Error(`Failed to connect to Temporal at ${address}`);
  }

  private sleepAbortable(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.abortSleep = null;
        resolve();
      }, ms);

      this.abortSleep = () => {
        clearTimeout(timer);
        this.abortSleep = null;
        resolve();
      };
    });
  }
}
