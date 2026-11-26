import "reflect-metadata";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { BadRequestException, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TEMPORAL_TASK_QUEUES, TemporalClientService } from "@credify/server";
import { AppModule } from "../../src/app.module.js";

function assertSafeE2eDatabaseUrl(databaseUrl = process.env.DATABASE_URL): string {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error(
      "DATABASE_URL must be set to a *_test PostgreSQL database before running @credify/orchestrator E2E tests.",
    );
  }

  const parsed = new URL(databaseUrl);
  const dbName = parsed.pathname.replace(/^\/+/, "");
  const allowReset = process.env.CREDIFY_E2E_ALLOW_RESET === "true";

  if (!dbName.endsWith("_test") && !allowReset) {
    throw new Error(
      `Refusing to run orchestrator E2E suite against database "${dbName || "(empty)"}". ` +
        `Use a *_test database (e.g. credify_test) or set CREDIFY_E2E_ALLOW_RESET="true".`,
    );
  }

  return databaseUrl;
}

describe("F004 Temporal Orchestrator Live E2E (PG 18.7 + Temporal + 4 DI Queues)", () => {
  let app: INestApplication;
  let baseUrl: string;
  let temporalClient: TemporalClientService;

  beforeAll(async () => {
    assertSafeE2eDatabaseUrl();

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      process.env.JWT_SECRET = randomBytes(32).toString("hex");
    }
    if (
      !process.env.ENCRYPTION_LOCAL_KEY ||
      process.env.ENCRYPTION_LOCAL_KEY.trim().length !== 64
    ) {
      process.env.ENCRYPTION_LOCAL_KEY = randomBytes(32).toString("hex");
    }
    process.env.TEMPORAL_ADDRESS ??= "localhost:7233";
    process.env.TEMPORAL_NAMESPACE ??= "default";
    process.env.STORAGE_PROVIDER ??= "local";
    process.env.EMAIL_PROVIDER ??= "console";
    process.env.BILLING_ENABLED ??= "false";

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    app.enableShutdownHooks();
    await app.listen(0, "127.0.0.1");

    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    temporalClient = app.get(TemporalClientService);
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it("transitions GET /health to 200 OK once all 4 Temporal workers are RUNNING and executes systemPingWorkflowV1", async () => {
    const deadline = Date.now() + 25_000;
    let healthStatus = 0;
    let healthBody: Record<string, unknown> = {};

    while (Date.now() < deadline) {
      const res = await fetch(`${baseUrl}/health`);
      healthStatus = res.status;
      healthBody = (await res.json()) as Record<string, unknown>;
      if (healthStatus === 200) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }

    expect(healthStatus).toBe(200);
    expect(healthBody).toMatchObject({
      status: "ok",
      service: "credify-orchestrator",
      temporal: {
        connected: true,
        namespace: process.env.TEMPORAL_NAMESPACE,
        queues: {
          main: "RUNNING",
          render: "RUNNING",
          email: "RUNNING",
          webhooks: "RUNNING",
        },
      },
    });

    const correlationId = `e2e-${Date.now()}`;
    const ping = await temporalClient.executeSystemPing({ correlationId });

    expect(ping.workflowVersion).toBe("v1");
    expect(ping.correlationId).toBe(correlationId);
    expect(ping.queues.main).toMatchObject({
      queue: "main",
      ok: true,
    });
    expect(ping.queues.main.systemRoleCount).toBeGreaterThanOrEqual(4);
    expect(ping.queues.render).toMatchObject({
      queue: "render",
      ok: true,
      storageProvider: "local",
    });
    expect(ping.queues.email).toMatchObject({
      queue: "email",
      ok: true,
      emailProvider: "console",
    });
    expect(ping.queues.webhooks).toMatchObject({
      queue: "webhooks",
      ok: true,
      billingEnabled: false,
    });
  });

  it("enforces zero-binary payload rejection on the live TemporalClientService", async () => {
    await expect(
      temporalClient.startWorkflow({
        workflowType: "systemPingWorkflowV1",
        taskQueue: TEMPORAL_TASK_QUEUES.MAIN,
        workflowId: `reject-bin-${Date.now()}`,
        args: [{ pdfBytes: Buffer.from("%PDF-1.7") }],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
