import "reflect-metadata";
import { readFileSync } from "node:fs";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker } from "@credify/helpers";
import {
  HealthProbeService,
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
    serviceRole: "backend",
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

  // Pure-ESM-safe initialization BEFORE dynamically importing AppModule / Express / pg / ioredis
  const otelHandle = initObservability({ serviceName: "credify-backend" });
  initSentry({ serviceName: "credify-backend" });

  const [{ AppModule }, { configureBackendApp }] = await Promise.all([
    import("./app.module.js"),
    import("./app.bootstrap.js"),
  ]);

  const logger = createCredifyLogger("credify-backend");
  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
    logger,
  });

  app.enableShutdownHooks();
  configureBackendApp(app);

  // Fail fast in production before binding HTTP ports when configuration has errors (SEC-L1)
  validateConfigurationDiagnostics();

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  // Keep idle connections open longer than upstream ALB/Caddy timeouts (900s)
  const server = app.getHttpServer();
  server.keepAliveTimeout = 905_000;
  server.headersTimeout = 906_000;

  let metricsServer: MetricsServerHandle | null = null;
  if (process.env.METRICS_ENABLED?.trim() === "true") {
    const metricsService = app.get(MetricsService);
    const metricsPort = Number(process.env.METRICS_PORT?.trim() || 9090);
    metricsServer = await startMetricsServer({
      metricsService,
      port: metricsPort,
    });
    Logger.log(
      `Credify Backend internal metrics listening on http://${metricsServer.host}:${metricsServer.port}/metrics`,
      "MetricsServer",
    );
  }

  const healthProbe = app.get(HealthProbeService);
  healthProbe.setDrainCallback(async () => {
    if (typeof server.closeIdleConnections === "function") {
      server.closeIdleConnections();
    }
    const tasks: Array<Promise<unknown>> = [];
    if (metricsServer) {
      const handle = metricsServer;
      metricsServer = null;
      tasks.push(handle.close());
    }
    tasks.push(shutdownSentry().finally(() => otelHandle.shutdown()));
    await Promise.allSettled(tasks);
  });

  Logger.log(`Credify Backend listening on http://localhost:${port}/api`, "Bootstrap");
}

void bootstrap();
