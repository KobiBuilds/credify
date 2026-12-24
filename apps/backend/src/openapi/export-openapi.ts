import "reflect-metadata";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import {
  AchievementsService,
  ApiKeysService,
  AsyncJobsService,
  AuditLogService,
  B2bCredentialsService,
  BillingService,
  DesignsService,
  EndorsementsService,
  IdempotencyService,
  JwtTokenService,
  OrganizationsService,
  RateLimiterService,
  RosterPreflightService,
  UserRepository,
  WebhooksService,
  WorkspacesService,
} from "@credify/server";
import { V1AchievementsController } from "../api/v1/v1-achievements.controller.js";
import { V1AuditLogsController } from "../api/v1/v1-audit-logs.controller.js";
import { V1BatchesController } from "../api/v1/v1-batches.controller.js";
import { V1CredentialsController } from "../api/v1/v1-credentials.controller.js";
import { V1DesignsController } from "../api/v1/v1-designs.controller.js";
import { V1EndorsementsController } from "../api/v1/v1-endorsements.controller.js";
import { V1JobsController } from "../api/v1/v1-jobs.controller.js";
import { V1OpenApiController } from "../api/v1/v1-openapi.controller.js";
import { V1RostersController } from "../api/v1/v1-rosters.controller.js";
import { V1WebhooksController } from "../api/v1/v1-webhooks.controller.js";
import { configureBackendApp } from "../app.bootstrap.js";
import { AuthRateLimitGuard } from "../common/guards/auth-rate-limit.guard.js";
import { CombinedAuthGuard } from "../common/guards/combined-auth.guard.js";
import { IdempotencyGuard } from "../common/guards/idempotency.guard.js";
import { JwtAuthGuard } from "../common/guards/jwt-auth.guard.js";
import { OrgContextGuard } from "../common/guards/org-context.guard.js";
import { OrgRateLimitGuard } from "../common/guards/org-rate-limit.guard.js";
import { PlanGateGuard } from "../common/guards/plan-gate.guard.js";
import { ScopesGuard } from "../common/guards/scopes.guard.js";
import { WorkspaceContextGuard } from "../common/guards/workspace-context.guard.js";
import { CredifyVersionInterceptor } from "../common/interceptors/credify-version.interceptor.js";
import { IdempotencyInterceptor } from "../common/interceptors/idempotency.interceptor.js";
import { buildV1OpenApiDocument } from "./v1-openapi.builder.js";

@Module({
  controllers: [
    V1AchievementsController,
    V1AuditLogsController,
    V1CredentialsController,
    V1DesignsController,
    V1EndorsementsController,
    V1BatchesController,
    V1JobsController,
    V1WebhooksController,
    V1RostersController,
    V1OpenApiController,
  ],
  providers: [
    AuthRateLimitGuard,
    CombinedAuthGuard,
    JwtAuthGuard,
    OrgContextGuard,
    OrgRateLimitGuard,
    WorkspaceContextGuard,
    ScopesGuard,
    IdempotencyGuard,
    PlanGateGuard,
    IdempotencyInterceptor,
    CredifyVersionInterceptor,
    { provide: AchievementsService, useValue: {} },
    { provide: ApiKeysService, useValue: {} },
    { provide: AsyncJobsService, useValue: {} },
    { provide: AuditLogService, useValue: {} },
    { provide: JwtTokenService, useValue: {} },
    { provide: UserRepository, useValue: {} },
    { provide: OrganizationsService, useValue: {} },
    { provide: WorkspacesService, useValue: {} },
    { provide: IdempotencyService, useValue: {} },
    { provide: BillingService, useValue: {} },
    { provide: B2bCredentialsService, useValue: {} },
    { provide: DesignsService, useValue: {} },
    { provide: EndorsementsService, useValue: {} },
    { provide: WebhooksService, useValue: {} },
    { provide: RateLimiterService, useValue: {} },
    { provide: RosterPreflightService, useValue: {} },
  ],
})
class V1OpenApiExportModule {}

async function main(): Promise<void> {
  const checkOnly = process.argv.includes("--check");
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const repoRoot = path.resolve(__dirname, "../../../..");
  const outPath = path.join(repoRoot, "specs", "openapi", "v1.openapi.json");

  const app = await NestFactory.create(V1OpenApiExportModule, {
    logger: false,
    abortOnError: false,
  });
  configureBackendApp(app);
  const document = buildV1OpenApiDocument(app);
  await app.close();

  const serialized = `${JSON.stringify(document, null, 2)}\n`;

  if (checkOnly) {
    if (!existsSync(outPath)) {
      console.error(
        `[openapi:export] Missing committed OpenAPI spec at ${path.relative(repoRoot, outPath)}. Run "pnpm --filter @credify/backend run openapi:export".`,
      );
      process.exit(1);
    }
    const existing = readFileSync(outPath, "utf8");
    if (existing !== serialized) {
      console.error(
        `[openapi:export] Drift detected in ${path.relative(repoRoot, outPath)}. Run "pnpm --filter @credify/backend run openapi:export" and commit the updated schema.`,
      );
      process.exit(1);
    }
    console.log(`[openapi:export] Verified ${path.relative(repoRoot, outPath)} is up to date.`);
    return;
  }

  mkdirSync(path.dirname(outPath), { recursive: true });
  writeFileSync(outPath, serialized, "utf8");
  console.log(`[openapi:export] Wrote ${path.relative(repoRoot, outPath)}.`);
}

main().catch((err) => {
  console.error("[openapi:export] Failed:", err);
  process.exit(1);
});
