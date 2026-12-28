import { HttpStatus } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { HealthController } from "./health.controller.js";
import type { TemporalWorkerService } from "./temporal-worker.service.js";

function createMockResponse() {
  const status = vi.fn().mockReturnThis();
  return { status };
}

describe("Orchestrator HealthController", () => {
  it("returns 200 OK when Temporal is connected and all 4 queues are RUNNING", () => {
    const workerService = {
      getHealthSnapshot: () => ({
        status: "ok" as const,
        connected: true,
        namespace: "default",
        enabledQueues: ["main", "render", "email", "webhooks"] as const,
        queues: {
          main: "RUNNING",
          render: "RUNNING",
          email: "RUNNING",
          webhooks: "RUNNING",
        },
      }),
    } as unknown as TemporalWorkerService;

    const controller = new HealthController(workerService);
    const res = createMockResponse();

    const body = controller.getHealth(res);
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(body).toMatchObject({
      status: "ok",
      service: "credify-orchestrator",
      temporal: {
        connected: true,
        namespace: "default",
        enabledQueues: ["main", "render", "email", "webhooks"],
        queues: {
          main: "RUNNING",
          render: "RUNNING",
          email: "RUNNING",
          webhooks: "RUNNING",
        },
      },
    });
  });

  it("returns 200 OK with enabledQueues and DISABLED inactive queues for isolated render pool (F042 AC-3)", () => {
    const workerService = {
      getHealthSnapshot: () => ({
        status: "ok" as const,
        connected: true,
        namespace: "default",
        enabledQueues: ["render"] as const,
        queues: {
          main: "DISABLED",
          render: "RUNNING",
          email: "DISABLED",
          webhooks: "DISABLED",
        },
      }),
    } as unknown as TemporalWorkerService;

    const controller = new HealthController(workerService);
    const res = createMockResponse();

    const body = controller.getReadiness(res);
    expect(res.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(body).toMatchObject({
      status: "ok",
      temporal: {
        connected: true,
        namespace: "default",
        enabledQueues: ["render"],
        queues: {
          main: "DISABLED",
          render: "RUNNING",
          email: "DISABLED",
          webhooks: "DISABLED",
        },
      },
    });
  });

  it("returns 503 Service Unavailable when workers are starting, degraded, or stopping", () => {
    for (const status of ["starting", "degraded", "stopping"] as const) {
      const workerService = {
        getHealthSnapshot: () => ({
          status,
          connected: status !== "starting",
          namespace: "default",
          enabledQueues: ["main", "render", "email", "webhooks"] as const,
          queues: {
            main: "RUNNING",
            render: status === "degraded" ? "FAILED" : "INITIALIZED",
            email: "RUNNING",
            webhooks: "RUNNING",
          },
        }),
      } as unknown as TemporalWorkerService;

      const controller = new HealthController(workerService);
      const res = createMockResponse();

      const body = controller.getHealth(res);
      expect(res.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
      expect(body.status).toBe(status);
    }
  });

  it("/health/live returns 200 for ok/starting/degraded and 503 only on stopping; /health/ready returns 200 iff ok (F019 AC-3)", () => {
    for (const status of ["ok", "starting", "degraded", "stopping"] as const) {
      const workerService = {
        getHealthSnapshot: () => ({
          status,
          connected: status === "ok",
          namespace: "default",
          enabledQueues: ["main", "render", "email", "webhooks"] as const,
          queues: {
            main: status === "ok" ? "RUNNING" : "INITIALIZED",
            render: status === "ok" ? "RUNNING" : "INITIALIZED",
            email: status === "ok" ? "RUNNING" : "INITIALIZED",
            webhooks: status === "ok" ? "RUNNING" : "INITIALIZED",
          },
        }),
      } as unknown as TemporalWorkerService;

      const controller = new HealthController(workerService);
      const liveRes = createMockResponse();
      const liveBody = controller.getLiveness(liveRes);
      expect(liveRes.status).toHaveBeenCalledWith(
        status === "stopping" ? HttpStatus.SERVICE_UNAVAILABLE : HttpStatus.OK,
      );
      expect(liveBody.draining).toBe(status === "stopping");

      const readyRes = createMockResponse();
      controller.getReadiness(readyRes);
      expect(readyRes.status).toHaveBeenCalledWith(
        status === "ok" ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE,
      );
    }
  });
});
