import "reflect-metadata";
import { readFileSync } from "node:fs";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker } from "@credify/helpers";
import {
  MetricsService,
  createCredifyLogger,
  initObservability,
  initSentry,
  shutdownSentry,
  startMetricsServer,
  type MetricsServerHandle,
} from "@credify/server";

function validateConfigurationDiagnostics(): void {
  const checker = new ConfigurationChecker(process.env, {
    readFileSync: (filePath) => readFileSync(filePath, "utf8"),
    serviceRole: "orchestrator",
  });
  const issues = checker.check();

  if (issues.length === 0) {
    Logger.log("Configuration check passed with 0 issues.", "ConfigurationChecker");
    return;
  }

  for (const issue of issues) {
    if (issue.severity === "error") {
      Logger.error(`[ERROR] ${issue.key}: ${issue.message}`, undefined, "ConfigurationChecker");
    } else {
      Logger.warn(`[WARNING] ${issue.key}: ${issue.message}`, "ConfigurationChecker");
    }
  }

  if (process.env.NODE_ENV === "production" && checker.hasErrors()) {
    checker.assertValid();
  }

  Logger.warn(
    `Configuration diagnostics reported ${issues.length} item(s).`,
    "ConfigurationChecker",
  );
}

async function bootstrap(): Promise<void> {
  process.env.TZ = "UTC";

  // Pure-ESM-safe initialization BEFORE dynamically importing AppModule
  const otelHandle = initObservability({ serviceName: "credify-orchestrator" });
  initSentry({ serviceName: "credify-orchestrator" });

  const { AppModule } = await import("./app.module.js");

  const logger = createCredifyLogger("credify-orchestrator");
  const app = await NestFactory.create(AppModule, { logger });
  app.enableShutdownHooks();

  // Fail fast in production before binding health ports when configuration has errors (SEC-L1)
  validateConfigurationDiagnostics();

  const port = Number(process.env.ORCHESTRATOR_PORT?.trim() || process.env.PORT?.trim() || 4100);
  await app.listen(port);

  let metricsServer: MetricsServerHandle | null = null;
  if (process.env.METRICS_ENABLED?.trim() === "true") {
    const metricsService = app.get(MetricsService);
    const metricsPort = Number(process.env.METRICS_PORT?.trim() || 9091);
    metricsServer = await startMetricsServer({
      metricsService,
      port: metricsPort,
    });
    Logger.log(
      `Credify Orchestrator internal metrics listening on http://${metricsServer.host}:${metricsServer.port}/metrics`,
      "MetricsServer",
    );
  }

  const cleanupObservability = () => {
    if (metricsServer) {
      void metricsServer.close();
      metricsServer = null;
    }
    void shutdownSentry().finally(() => otelHandle.shutdown());
  };
  process.once("SIGTERM", cleanupObservability);
  process.once("SIGINT", cleanupObservability);

  Logger.log(
    `Credify Orchestrator worker health endpoint listening on http://localhost:${port}/health`,
    "OrchestratorBootstrap",
  );
}

void bootstrap();
