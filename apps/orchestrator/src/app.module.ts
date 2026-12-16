import path from "node:path";
import { fileURLToPath } from "node:url";
import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { ServerModule } from "@credify/server";
import { HealthController } from "./health.controller.js";
import { TemporalWorkerService } from "./temporal-worker.service.js";
import { MainQueueActivities } from "./activities/main-queue.activities.js";
import { RenderQueueActivities } from "./activities/render-queue.activities.js";
import { EmailQueueActivities } from "./activities/email-queue.activities.js";
import { WebhookQueueActivities } from "./activities/webhook-queue.activities.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ENV_FILE_PATHS = [
  ...new Set([path.resolve(process.cwd(), ".env"), path.resolve(__dirname, "../../../.env")]),
];

@Module({
  imports: [ConfigModule.forRoot({ isGlobal: true, envFilePath: ENV_FILE_PATHS }), ServerModule],
  controllers: [HealthController],
  providers: [
    MainQueueActivities,
    RenderQueueActivities,
    EmailQueueActivities,
    WebhookQueueActivities,
    TemporalWorkerService,
  ],
})
export class AppModule {}
