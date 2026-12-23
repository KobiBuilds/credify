import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { nativeConnectMock, workerCreateMock, closeConnectionMock } = vi.hoisted(() => ({
  nativeConnectMock: vi.fn(),
  workerCreateMock: vi.fn(),
  closeConnectionMock: vi.fn(),
}));

vi.mock("@temporalio/worker", () => ({
  NativeConnection: {
    connect: nativeConnectMock,
  },
  Worker: {
    create: workerCreateMock,
  },
}));

import type { Context as ActivityContext } from "@temporalio/activity";
import { OpenTelemetryActivityInboundInterceptor } from "@temporalio/interceptors-opentelemetry-v2";
import { TemporalWorkerService } from "./temporal-worker.service.js";
import { CredifyActivityContextInterceptor } from "./interceptors/activity-context.interceptor.js";
import type { MainQueueActivities } from "./activities/main-queue.activities.js";
import type { RenderQueueActivities } from "./activities/render-queue.activities.js";
import type { EmailQueueActivities } from "./activities/email-queue.activities.js";
import type { WebhookQueueActivities } from "./activities/webhook-queue.activities.js";

interface FakeWorker {
  taskQueue: string;
  options: Record<string, unknown>;
  state: string;
  shutdown: ReturnType<typeof vi.fn>;
  run: ReturnType<typeof vi.fn>;
  getState: () => string;
  resolveRun: () => void;
}

function createFakeWorker(options: Record<string, unknown>): FakeWorker {
  let resolveRun!: () => void;
  const runPromise = new Promise<void>((resolve) => {
    resolveRun = resolve;
  });

  const worker: FakeWorker = {
    taskQueue: String(options.taskQueue),
    options,
    state: "INITIALIZED",
    shutdown: vi.fn(() => {
      worker.state = "STOPPING";
      resolveRun();
      worker.state = "STOPPED";
    }),
    run: vi.fn(() => {
      worker.state = "RUNNING";
      return runPromise;
    }),
    getState: () => worker.state,
    resolveRun,
  };
  return worker;
}

describe("TemporalWorkerService", () => {
  const originalEnv = { ...process.env };
  let createdWorkers: FakeWorker[];

  const mainActs = {
    probeMainQueue: vi.fn(),
    markBatchProcessingV1: vi.fn(),
    loadBatchSliceV1: vi.fn(),
    signSingleBatchItemV1: vi.fn(),
    loadBatchSliceV2: vi.fn(),
    signSingleBatchItemV2: vi.fn(),
    signSingleBatchItemV3: vi.fn(),
    recordBatchProgressV1: vi.fn(),
    finalizeBatchV1: vi.fn(),
    markBatchCancelledV1: vi.fn(),
    appendBatchErrorsV1: vi.fn(),
    runMaintenanceCleanupV1: vi.fn(),
    snapshotActiveHostedCredentialsMeterV1: vi.fn(),
    flushPendingBillingMeterEventsV1: vi.fn(),
  } as unknown as MainQueueActivities;
  const renderActs = {
    probeRenderQueue: vi.fn(),
    renderAndBakeCredentialV1: vi.fn(),
    renderAndBakeCredentialV2: vi.fn(),
  } as unknown as RenderQueueActivities;
  const emailActs = {
    probeEmailQueue: vi.fn(),
    sendCredentialEmailV1: vi.fn(),
  } as unknown as EmailQueueActivities;
  const webhookActs = {
    probeWebhooksQueue: vi.fn(),
    enqueueWebhookDeliveriesV1: vi.fn(),
    deliverWebhookAttemptV1: vi.fn(),
  } as unknown as WebhookQueueActivities;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    createdWorkers = [];
    closeConnectionMock.mockResolvedValue(undefined);
    nativeConnectMock.mockResolvedValue({ close: closeConnectionMock });
    workerCreateMock.mockImplementation(async (options: Record<string, unknown>) => {
      const w = createFakeWorker(options);
      createdWorkers.push(w);
      return w;
    });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("shares 1 NativeConnection across 4 task queues with workflow config only on main and RPS on email", async () => {
    process.env.TEMPORAL_MAIN_MAX_CONCURRENT = "25";
    process.env.TEMPORAL_RENDER_MAX_CONCURRENT = "3";
    process.env.TEMPORAL_EMAIL_MAX_CONCURRENT = "8";
    process.env.TEMPORAL_EMAIL_RPS = "12.5";
    process.env.TEMPORAL_WEBHOOKS_MAX_CONCURRENT = "18";

    const service = new TemporalWorkerService(mainActs, renderActs, emailActs, webhookActs);
    expect(service.getHealthSnapshot().status).toBe("starting");

    service.onModuleInit();
    await vi.waitFor(() => {
      expect(service.getHealthSnapshot().status).toBe("ok");
    });

    expect(nativeConnectMock).toHaveBeenCalledTimes(1);
    expect(workerCreateMock).toHaveBeenCalledTimes(4);

    const byQueue = new Map(createdWorkers.map((w) => [w.taskQueue, w]));
    const mainWorker = byQueue.get("main")!;
    const renderWorker = byQueue.get("render")!;
    const emailWorker = byQueue.get("email")!;
    const webhooksWorker = byQueue.get("webhooks")!;

    expect(mainWorker.options.maxConcurrentActivityTaskExecutions).toBe(25);
    expect(Boolean(mainWorker.options.workflowBundle || mainWorker.options.workflowsPath)).toBe(
      true,
    );

    expect(renderWorker.options.workflowBundle).toBeUndefined();
    expect(renderWorker.options.workflowsPath).toBeUndefined();
    expect(renderWorker.options.maxConcurrentActivityTaskExecutions).toBe(3);

    expect(emailWorker.options.workflowBundle).toBeUndefined();
    expect(emailWorker.options.workflowsPath).toBeUndefined();
    expect(emailWorker.options.maxConcurrentActivityTaskExecutions).toBe(8);
    expect(emailWorker.options.maxTaskQueueActivitiesPerSecond).toBe(12.5);

    expect(webhooksWorker.options.workflowBundle).toBeUndefined();
    expect(webhooksWorker.options.workflowsPath).toBeUndefined();
    expect(webhooksWorker.options.maxConcurrentActivityTaskExecutions).toBe(18);

    // Simulate one queue failing -> degraded
    renderWorker.state = "FAILED";
    expect(service.getHealthSnapshot().status).toBe("degraded");
    renderWorker.state = "RUNNING";

    await service.onModuleDestroy();
    expect(service.getHealthSnapshot().status).toBe("stopping");
    for (const worker of createdWorkers) {
      expect(worker.shutdown).toHaveBeenCalledTimes(1);
    }
    expect(closeConnectionMock).toHaveBeenCalledTimes(1);
  });

  it("aborts startup retry immediately when onModuleDestroy is called during backoff", async () => {
    nativeConnectMock.mockRejectedValue(new Error("Temporal still booting"));

    const service = new TemporalWorkerService(mainActs, renderActs, emailActs, webhookActs);
    service.onModuleInit();

    await vi.waitFor(() => {
      expect(nativeConnectMock).toHaveBeenCalledTimes(1);
    });

    await service.onModuleDestroy();
    expect(service.getHealthSnapshot().status).toBe("stopping");
    expect(workerCreateMock).not.toHaveBeenCalled();
  });

  it("registers CredifyActivityContextInterceptor on all 4 workers unconditionally and after OTel when OTEL_ENABLED=true (F029 AC-4)", async () => {
    const fakeCtx = {
      info: {
        workflowExecution: { workflowId: "wf-1", runId: "run-1" },
        activityId: "act-1",
        activityType: "probeMainQueue",
        taskQueue: "main",
        attempt: 1,
      },
    } as unknown as ActivityContext;

    // 1. OTEL_ENABLED=false -> strictly [CredifyActivityContextInterceptor] on all 4 queues
    delete process.env.OTEL_ENABLED;
    const serviceNoOtel = new TemporalWorkerService(mainActs, renderActs, emailActs, webhookActs);
    serviceNoOtel.onModuleInit();
    await vi.waitFor(() => {
      expect(serviceNoOtel.getHealthSnapshot().status).toBe("ok");
    });

    expect(createdWorkers).toHaveLength(4);
    for (const worker of createdWorkers) {
      const interceptors = worker.options.interceptors as {
        activity?: Array<(ctx: ActivityContext) => { inbound?: unknown }>;
      };
      expect(interceptors?.activity).toHaveLength(1);
      expect(interceptors.activity![0]!(fakeCtx).inbound).toBeInstanceOf(
        CredifyActivityContextInterceptor,
      );
    }
    await serviceNoOtel.onModuleDestroy();

    // 2. OTEL_ENABLED=true -> [OpenTelemetryActivityInboundInterceptor, CredifyActivityContextInterceptor] in order
    createdWorkers = [];
    process.env.OTEL_ENABLED = "true";
    const serviceWithOtel = new TemporalWorkerService(mainActs, renderActs, emailActs, webhookActs);
    serviceWithOtel.onModuleInit();
    await vi.waitFor(() => {
      expect(serviceWithOtel.getHealthSnapshot().status).toBe("ok");
    });

    expect(createdWorkers).toHaveLength(4);
    for (const worker of createdWorkers) {
      const interceptors = worker.options.interceptors as {
        activity?: Array<(ctx: ActivityContext) => { inbound?: unknown }>;
      };
      expect(interceptors?.activity).toHaveLength(2);
      expect(interceptors.activity![0]!(fakeCtx).inbound).toBeInstanceOf(
        OpenTelemetryActivityInboundInterceptor,
      );
      expect(interceptors.activity![1]!(fakeCtx).inbound).toBeInstanceOf(
        CredifyActivityContextInterceptor,
      );
    }
    await serviceWithOtel.onModuleDestroy();
  });
});
