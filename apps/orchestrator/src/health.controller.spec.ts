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
        queues: {
          main: "RUNNING",
          render: "RUNNING",
          email: "RUNNING",
          webhooks: "RUNNING",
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
});
