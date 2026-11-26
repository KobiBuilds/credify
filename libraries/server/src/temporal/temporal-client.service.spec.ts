import { BadRequestException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { connectMock, closeMock, getSystemInfoMock, workflowStartMock, workflowExecuteMock } =
  vi.hoisted(() => ({
    connectMock: vi.fn(),
    closeMock: vi.fn(),
    getSystemInfoMock: vi.fn(),
    workflowStartMock: vi.fn(),
    workflowExecuteMock: vi.fn(),
  }));

vi.mock("@temporalio/client", () => {
  class MockClient {
    connection: unknown;
    namespace: string;
    workflow = {
      start: workflowStartMock,
      execute: workflowExecuteMock,
    };

    constructor(opts: { connection: unknown; namespace: string }) {
      this.connection = opts.connection;
      this.namespace = opts.namespace;
    }
  }

  return {
    Connection: {
      connect: connectMock,
    },
    Client: MockClient,
  };
});

import { TemporalClientService, assertValidTemporalPayload } from "./temporal-client.service.js";
import {
  MAX_TEMPORAL_PAYLOAD_BYTES,
  SYSTEM_PING_WORKFLOW_V1,
  TEMPORAL_TASK_QUEUES,
} from "./temporal.contracts.js";

describe("TemporalClientService", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    vi.clearAllMocks();
    process.env = { ...originalEnv };
    delete process.env.TEMPORAL_ADDRESS;
    delete process.env.TEMPORAL_NAMESPACE;
    delete process.env.TEMPORAL_TLS;
    delete process.env.TEMPORAL_API_KEY;

    closeMock.mockResolvedValue(undefined);
    getSystemInfoMock.mockResolvedValue({ serverVersion: "1.28.1" });
    connectMock.mockResolvedValue({
      close: closeMock,
      workflowService: {
        getSystemInfo: getSystemInfoMock,
      },
    });
    workflowStartMock.mockResolvedValue({ workflowId: "wf-1" });
    workflowExecuteMock.mockResolvedValue({ ok: true });
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("connects lazily on first getClient() call and coalesces concurrent callers onto one Connection.connect", async () => {
    const service = new TemporalClientService();
    expect(connectMock).not.toHaveBeenCalled();

    const [clientA, clientB, clientC] = await Promise.all([
      service.getClient(),
      service.getClient(),
      service.getClient(),
    ]);

    expect(connectMock).toHaveBeenCalledTimes(1);
    expect(connectMock).toHaveBeenCalledWith({ address: "localhost:7233" });
    expect(clientA).toBe(clientB);
    expect(clientB).toBe(clientC);

    await service.onModuleDestroy();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("clears the cached connection promise on dial failure so subsequent calls retry cleanly", async () => {
    const service = new TemporalClientService();
    connectMock.mockRejectedValueOnce(new Error("ECONNREFUSED"));

    await expect(service.getClient()).rejects.toThrow("ECONNREFUSED");

    const client = await service.getClient();
    expect(client).toBeDefined();
    expect(connectMock).toHaveBeenCalledTimes(2);

    await service.onModuleDestroy();
  });

  it("passes TLS and API key namespace metadata when configured", async () => {
    process.env.TEMPORAL_ADDRESS = "cloud.tmprl.cloud:7233";
    process.env.TEMPORAL_NAMESPACE = "credify-prod.abc12";
    process.env.TEMPORAL_TLS = "true";
    process.env.TEMPORAL_API_KEY = "unit-temporal-api-token";

    const service = new TemporalClientService();
    await service.getClient();

    expect(connectMock).toHaveBeenCalledWith({
      address: "cloud.tmprl.cloud:7233",
      tls: true,
      apiKey: "unit-temporal-api-token",
      metadata: {
        "temporal-namespace": "credify-prod.abc12",
      },
    });

    await service.onModuleDestroy();
  });

  it("rejects raw binary payloads (Buffer, Uint8Array, ArrayBuffer) before JSON toJSON() serialization and before dialing Temporal", async () => {
    const service = new TemporalClientService();

    expect(() => assertValidTemporalPayload([{ pdf: Buffer.from("PDF-BYTES") }])).toThrow(
      BadRequestException,
    );
    expect(() =>
      assertValidTemporalPayload([{ nested: { bytes: new Uint8Array([1, 2, 3]) } }]),
    ).toThrow(BadRequestException);
    expect(() => assertValidTemporalPayload([[new ArrayBuffer(8)]])).toThrow(BadRequestException);

    await expect(
      service.startWorkflow({
        workflowType: "testWorkflow",
        taskQueue: TEMPORAL_TASK_QUEUES.RENDER,
        workflowId: "wf-bin",
        args: [{ data: Buffer.from("binary") }],
      }),
    ).rejects.toThrow(BadRequestException);

    expect(connectMock).not.toHaveBeenCalled();
    expect(workflowStartMock).not.toHaveBeenCalled();
  });

  it("rejects payloads exceeding 64 KB before dispatching to Temporal", async () => {
    const service = new TemporalClientService();
    const oversized = "x".repeat(MAX_TEMPORAL_PAYLOAD_BYTES + 1);

    await expect(
      service.executeWorkflow({
        workflowType: "testWorkflow",
        taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
        workflowId: "wf-big",
        args: [{ blob: oversized }],
      }),
    ).rejects.toThrow(BadRequestException);

    expect(connectMock).not.toHaveBeenCalled();
    expect(workflowExecuteMock).not.toHaveBeenCalled();
  });

  it("executes systemPingWorkflowV1 on the main queue with a deterministic workflowId", async () => {
    const service = new TemporalClientService();
    const fakeResult = {
      workflowVersion: "v1" as const,
      correlationId: "ping-123",
      queues: {
        main: {
          queue: "main" as const,
          ok: true as const,
          workerPid: 1,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
        },
        render: {
          queue: "render" as const,
          ok: true as const,
          workerPid: 1,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
        },
        email: {
          queue: "email" as const,
          ok: true as const,
          workerPid: 1,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
        },
        webhooks: {
          queue: "webhooks" as const,
          ok: true as const,
          workerPid: 1,
          checkedAtIso: "2026-11-25T00:00:00.000Z",
        },
      },
    };
    workflowExecuteMock.mockResolvedValueOnce(fakeResult);

    const result = await service.executeSystemPing({ correlationId: "ping-123" });
    expect(result).toEqual(fakeResult);
    expect(workflowExecuteMock).toHaveBeenCalledWith(SYSTEM_PING_WORKFLOW_V1, {
      taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
      workflowId: "system-ping:ping-123",
      args: [{ correlationId: "ping-123" }],
      workflowExecutionTimeout: "30s",
    });

    await service.onModuleDestroy();
  });

  it("returns structured health status without throwing when Temporal is unreachable", async () => {
    const service = new TemporalClientService();

    const healthy = await service.checkHealth();
    expect(healthy).toEqual({
      connected: true,
      address: "localhost:7233",
      namespace: "default",
    });

    getSystemInfoMock.mockRejectedValueOnce(new Error("unavailable"));
    const degraded = await service.checkHealth();
    expect(degraded).toEqual({
      connected: false,
      address: "localhost:7233",
      namespace: "default",
    });

    await service.onModuleDestroy();
  });
});
