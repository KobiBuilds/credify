import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker } from "@credify/helpers";
import { AppModule } from "./app.module.js";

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

  const app = await NestFactory.create(AppModule);
  app.enableShutdownHooks();

  const port = Number(process.env.PORT ?? 4100);
  await app.listen(port);

  Logger.log(
    `Credify Orchestrator worker health endpoint listening on http://localhost:${port}/health`,
    "OrchestratorBootstrap",
  );
  logConfigurationDiagnostics();
}

void bootstrap();
