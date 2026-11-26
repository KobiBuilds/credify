import "reflect-metadata";
import { Logger, ValidationPipe } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import cookieParser from "cookie-parser";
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

  const app = await NestFactory.create(AppModule, {
    rawBody: true,
  });

  app.use(cookieParser());

  const frontendUrl = process.env.FRONTEND_URL?.trim() || "http://localhost:3000";
  app.enableCors({
    origin: [frontendUrl],
    credentials: true,
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "x-credify-org",
      "x-credify-workspace",
      "Credify-Version",
    ],
  });

  app.setGlobalPrefix("api");
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  const port = Number(process.env.PORT ?? 4000);
  await app.listen(port);

  // Keep idle connections open longer than upstream ALB/Caddy timeouts (900s)
  const server = app.getHttpServer();
  server.keepAliveTimeout = 905_000;
  server.headersTimeout = 906_000;

  Logger.log(`Credify Backend listening on http://localhost:${port}/api`, "Bootstrap");
  logConfigurationDiagnostics();
}

void bootstrap();
