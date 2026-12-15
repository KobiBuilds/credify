import { HttpStatus } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APP_VERSION } from "@credify/helpers";
import { HealthProbeService } from "@credify/server";
import { HealthController } from "./health.controller.js";

function createMockResponse() {
  const status = vi.fn().mockReturnThis();
  return { status } as unknown as Response & { status: ReturnType<typeof vi.fn> };
}

describe("HealthController (F019 Probes)", () => {
  const savedVersion = process.env.CREDIFY_VERSION;

  afterEach(() => {
    if (savedVersion === undefined) delete process.env.CREDIFY_VERSION;
    else process.env.CREDIFY_VERSION = savedVersion;
  });

  it("returns ok health payload for backwards-compatible GET /api/health with dynamic CREDIFY_VERSION", async () => {
    delete process.env.CREDIFY_VERSION;
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
    }).compile();

    const controller = moduleRef.get(HealthController);
    const result = controller.getHealth();

    expect(result.status).toBe("ok");
    expect(result.service).toBe("credify-backend");
    expect(result.version).toBe(DEFAULT_APP_VERSION);
    expect(typeof result.timestamp).toBe("string");

    process.env.CREDIFY_VERSION = "v0.5.0";
    expect(controller.getHealth().version).toBe("0.5.0");
  });

  it("returns 200 on /api/health/live while running and 503 when draining (AC-1)", async () => {
    let draining = false;
    const probeMock = {
      isDraining: () => draining,
      checkBackendReadiness: vi.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthProbeService, useValue: probeMock }],
    }).compile();

    const controller = moduleRef.get(HealthController);

    const resOk = createMockResponse();
    const okBody = controller.getLiveness(resOk);
    expect(resOk.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(okBody.status).toBe("ok");
    expect(okBody.draining).toBe(false);

    draining = true;
    const resDrain = createMockResponse();
    const drainBody = controller.getLiveness(resDrain);
    expect(resDrain.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(drainBody.status).toBe("draining");
    expect(drainBody.draining).toBe(true);
  });

  it("returns 200 when /api/health/ready is ok and 503 when degraded (AC-2)", async () => {
    const probeMock = {
      isDraining: () => false,
      checkBackendReadiness: vi
        .fn()
        .mockResolvedValueOnce({
          status: "ok",
          service: "credify-backend",
          version: "0.1.0",
          timestamp: new Date().toISOString(),
          draining: false,
          checks: {
            database: { status: "ok", latencyMs: 2 },
            redis: { status: "ok", latencyMs: 1 },
            temporal: { status: "ok", latencyMs: 3 },
            encryption: { status: "ok", latencyMs: 1 },
            storage: { status: "ok", latencyMs: 1 },
          },
        })
        .mockResolvedValueOnce({
          status: "degraded",
          service: "credify-backend",
          version: "0.1.0",
          timestamp: new Date().toISOString(),
          draining: false,
          checks: {
            database: {
              status: "error",
              latencyMs: 5,
              detail: "Database connectivity check failed",
            },
          },
        }),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [{ provide: HealthProbeService, useValue: probeMock }],
    }).compile();

    const controller = moduleRef.get(HealthController);

    const resOk = createMockResponse();
    const okBody = await controller.getReadiness(resOk);
    expect(resOk.status).toHaveBeenCalledWith(HttpStatus.OK);
    expect(okBody.status).toBe("ok");

    const resDeg = createMockResponse();
    const degBody = await controller.getReadiness(resDeg);
    expect(resDeg.status).toHaveBeenCalledWith(HttpStatus.SERVICE_UNAVAILABLE);
    expect(degBody.status).toBe("degraded");
  });
});
