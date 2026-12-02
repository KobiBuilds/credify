import "reflect-metadata";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { NestFactory } from "@nestjs/core";
import { afterAll, describe, expect, it } from "vitest";
import {
  MetricsService,
  TemporalClientService,
  initObservability,
  startMetricsServer,
} from "@credify/server";
import { AppModule } from "../../src/app.module.js";
import { TemporalWorkerService } from "../../src/temporal-worker.service.js";

describe("F021 Orchestrator Temporal OTel Interceptors & Internal Metrics (Live E2E)", () => {
  const originalEnv = { ...process.env };

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  async function runOrchestratorPingCheck(otelEnabled: boolean): Promise<{
    metricsText: string;
    otlpRequestsReceived: number;
  }> {
    let otlpRequestsReceived = 0;
    let mockOtlpServer: http.Server | null = null;

    if (otelEnabled) {
      mockOtlpServer = http.createServer((req, res) => {
        req.resume();
        req.on("end", () => {
          otlpRequestsReceived += 1;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end("{}");
        });
      });
      await new Promise<void>((resolve) => mockOtlpServer!.listen(0, "127.0.0.1", resolve));
      const otlpPort = (mockOtlpServer.address() as AddressInfo).port;
      process.env.OTEL_ENABLED = "true";
      process.env.OTEL_EXPORTER_OTLP_ENDPOINT = `http://127.0.0.1:${otlpPort}`;
      process.env.OTEL_TRACES_SAMPLER_RATIO = "1";
    } else {
      process.env.OTEL_ENABLED = "false";
      delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    }

    const otelHandle = initObservability({ serviceName: "credify-orchestrator-e2e" });
    const app = await NestFactory.create(AppModule, { logger: false });
    await app.init();

    const workerService = app.get(TemporalWorkerService);
    const temporalClient = app.get(TemporalClientService);
    const metricsService = app.get(MetricsService);
    const metricsServer = await startMetricsServer({
      metricsService,
      host: "127.0.0.1",
      port: 0,
    });

    try {
      const deadline = Date.now() + 25_000;
      while (Date.now() < deadline) {
        if (workerService.getHealthSnapshot().status === "ok") {
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      expect(workerService.getHealthSnapshot().status).toBe("ok");

      const correlationId = otelEnabled ? "f021-otel-on" : "f021-otel-off";
      const ping = await temporalClient.executeSystemPing({ correlationId });
      expect(ping.workflowVersion).toBe("v1");
      expect(ping.correlationId).toBe(correlationId);
      expect(ping.queues.main.ok).toBe(true);
      expect(ping.queues.render.ok).toBe(true);
      expect(ping.queues.email.ok).toBe(true);
      expect(ping.queues.webhooks.ok).toBe(true);

      const scrapeRes = await fetch(`http://${metricsServer.host}:${metricsServer.port}/metrics`);
      expect(scrapeRes.status).toBe(200);
      const metricsText = await scrapeRes.text();

      await otelHandle.shutdown();
      return { metricsText, otlpRequestsReceived };
    } finally {
      await metricsServer.close();
      await app.close();
      await otelHandle.shutdown();
      if (mockOtlpServer) {
        await new Promise<void>((resolve) => mockOtlpServer!.close(() => resolve()));
      }
    }
  }

  it("executes pre-bundled Temporal workflows cleanly with OTEL_ENABLED=false (no-op sink) and OTEL_ENABLED=true (OTel exporter + interceptors) (AC-3, AC-4)", async () => {
    const offResult = await runOrchestratorPingCheck(false);
    expect(offResult.otlpRequestsReceived).toBe(0);
    expect(offResult.metricsText).toContain("credify_render_duration_seconds");

    const onResult = await runOrchestratorPingCheck(true);
    expect(onResult.otlpRequestsReceived).toBeGreaterThanOrEqual(1);
    expect(onResult.metricsText).toContain("credify_email_deliveries_total");
  }, 60_000);
});
