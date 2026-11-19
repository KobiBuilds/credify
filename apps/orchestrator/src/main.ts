import "reflect-metadata";
import { Logger } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";

async function bootstrap(): Promise<void> {
  process.env.TZ = "UTC";

  const app = await NestFactory.create(AppModule);
  const port = Number(process.env.PORT ?? 4100);
  await app.listen(port);

  Logger.log(
    `Credify Orchestrator worker health endpoint listening on http://localhost:${port}/health`,
    "OrchestratorBootstrap",
  );
}

void bootstrap();
