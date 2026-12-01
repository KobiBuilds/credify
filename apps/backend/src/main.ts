import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker } from "@credify/helpers";
import { HealthProbeService } from "@credify/server";
import { AppModule } from "./app.module.js";
import { configureBackendApp } from "./app.bootstrap.js";

function logConfigurationDiagnostics(): void {
  const checker = new ConfigurationChecker(process.env);
  const issues = checker.check();

  if (issues.length === 0) {
    Logger.log("Configuration check passed with 0 issues.", "ConfigurationChecker");
    return;
  }

  for (const issue of issues) {
    Logger.warn(
      `[${issue.severity.toUpperCase()}] ${issue.key}: ${issue.message}`,
      "ConfigurationChecker",
    );
  }
  Logger.warn(
    `Configuration diagnostics reported ${issues.length} item(s).`,
    "ConfigurationChecker",
  );
}

async function bootstrap(): Promise<void> {
  process.env.TZ = "UTC";

  const app = await NestFactory.create(AppModule, {
    bodyParser: false,
  });

  app.enableShutdownHooks();
  configureBackendApp(app);

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  // Keep idle connections open longer than upstream ALB/Caddy timeouts (900s)
  const server = app.getHttpServer();
  server.keepAliveTimeout = 905_000;
  server.headersTimeout = 906_000;

  const healthProbe = app.get(HealthProbeService);
  healthProbe.setDrainCallback(() => {
    if (typeof server.closeIdleConnections === "function") {
      server.closeIdleConnections();
    }
  });

  Logger.log(`Credify Backend listening on http://localhost:${port}/api`, "Bootstrap");
  logConfigurationDiagnostics();
}

void bootstrap();
