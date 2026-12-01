---
id: F022
title: Unified User Async Jobs Center (/jobs, Workspace AsyncJob Ledger, SSE/SWR Live Progress, Retry/Cancel/Replay, /v1/jobs + MCP) & Scheduled Data-Hygiene Cleanup Cron
milestone: M4
wedge: W2 / W3
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F004, F010, F016, F021]
---

# F022 — Unified User Async Jobs Center (`/jobs`) & Scheduled Data-Hygiene Cleanup Cron

> **Implementation Sequencing Note:** `F022` depends on `F021` (`approved`); implementation must begin only after `F021` reaches `verified`.

## 1. Objective & Market Link

Give workspace operators, B2B API developers, and AI agents a single real-time control plane for every asynchronous background operation in Credify (`W2 / W3`, `ADR-009`), while introducing automated database & object-storage retention hygiene so long-running deployments never grow unbounded:

- **Tenant-Scoped `AsyncJob` Ledger (`PostgreSQL` + Temporal Activity Sync):** Materialize async operations (`BATCH_ISSUANCE`, `CREDENTIAL_RENDER`, `CREDENTIAL_RERENDER`, `RECIPIENT_EMAIL`, `WEBHOOK_DELIVERY`, `LMS_ISSUANCE`, and admin-only org-scoped `DATA_EXPORT`) into indexed Prisma models (`AsyncJob` and `AsyncJobEvent`) updated cleanly by domain services invoked from Temporal activities — avoiding direct multi-tenant Temporal gRPC scans while preserving 100% Temporal determinism (`CONSTITUTION.md` Law #7).
- **Real-Time `/jobs` Activity Center (`apps/frontend` + `libraries/react-shared`):** Owned native UI (`Law #10`) providing live job status streaming (authenticated `fetch` SSE stream against `/api/jobs/stream` with automatic SWR polling fallback), filterable by job type, status, and mode (`LIVE` vs. `TEST`), step-level execution timelines (`Queued → Signed → Rendered → Baked → Email Sent → Webhook Dispatched`), downloadable failed-row CSV reports, and role-gated one-click **Retry**, **Cancel** (cooperative batch cancellation via new versioned `issueBatchWorkflowV4`), **Replay Webhook**, and **Re-render Asset** controls.
- **Programmatic API, MIT SDK & MCP Parity:** Expose `/api/v1/jobs` (`GET`, `GET /:id`, `POST /:id/retry`, `POST /:id/cancel`, `GET /:id/errors.csv`) in OpenAPI 3.1 (`specs/openapi/v1.openapi.json`), expose typed `client.jobs.*` methods in MIT-licensed `@credify/sdk` (`Law #2`), and add MCP tools (`list_jobs`, `get_job_status`, `retry_job`, `cancel_job`).
- **Scheduled Data-Hygiene Cleanup (`maintenanceCleanupWorkflowV1` + Temporal Schedule):** Durable Temporal maintenance workflow, idempotent Temporal Schedule (`credify-maintenance-cleanup-v1`), and `@credify/commands` CLI (`maintenance:cleanup`) that safely purge expired tokens, idempotency rows, expired `RosterPreflight` rows (+ orphaned storage files), and aged webhook/job rows beyond configurable retention floors — **never** deleting `IssuedCredential`, `StatusList`, `OrganizationKey`, or `AuditLog` rows (`Law #5`).

---

## 2. Explicit Non-Goals

- Modifying any deployed Temporal workflow file (`issueBatchWorkflowV1`, `issueBatchWorkflowV2`, `issueBatchWorkflowV3`, `issueCredentialWorkflowV1`, `reRenderCredentialWorkflowV1`, `deliverWebhookWorkflowV1`, `flushBillingMetersWorkflowV1`) or changing existing activity parameter signatures (`CONSTITUTION.md` Law #7).
- Exposing raw Temporal Web UI or cross-tenant Temporal cluster internals to end-users.
- Introducing any third-party React UI component library, table library, or charting package for `/jobs` (`CONSTITUTION.md` Law #10).
- Purging active or revoked `IssuedCredential` records, `StatusList` bitstrings, `OrganizationKey`s, or `AuditLog` entries (`F023`) during data-hygiene runs.

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f022_async_jobs_ledger_and_batch_cancelled`).

### 3.1 Enum Updates & New Models

1. **Extend `BatchStatus` Enum & `IssuanceBatch` Storage Key:**
   - Add `CANCELLED` to `enum BatchStatus { QUEUED PROCESSING COMPLETED PARTIAL_FAILURE FAILED CANCELLED @@map("batch_status") }`.
   - Mirror `"CANCELLED"` in `BatchStatusValue` (`libraries/helpers/src/contracts/b2b.contracts.ts`) and `BATCH_STATUSES` (`apps/backend/src/openapi/v1-openapi.builder.ts`).
   - Add optional `errorsStorageKey String? @map("errors_storage_key")` on `IssuanceBatch` so batches exceeding `MAX_CARRIED_ERRORS = 100` persist full failure lists in `StorageService` (`private/batches/${organizationId}/${batchId}/errors.json`) without inflating Temporal payloads (`Law #7`).

2. **New Enums:**
   - `enum AsyncJobType { BATCH_ISSUANCE CREDENTIAL_RENDER CREDENTIAL_RERENDER RECIPIENT_EMAIL WEBHOOK_DELIVERY LMS_ISSUANCE DATA_EXPORT @@map("async_job_type") }`
   - `enum AsyncJobStatus { QUEUED RUNNING SUCCEEDED PARTIAL_FAILURE FAILED CANCELLED @@map("async_job_status") }`

3. **`AsyncJob`** (`@@map("async_jobs")`):
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String? @map("workspace_id")` (FK → `Workspace.id`, `onDelete: SetNull`) — **required (`non-null`) for all workspace-scoped job types**; nullable (`null`) **strictly** for org-wide admin-only `DATA_EXPORT` (`F023`) jobs so admin DSAR exports are never exposed to `MEMBER`/`VIEWER` workspace users!
   - `type AsyncJobType`
   - `status AsyncJobStatus @default(QUEUED)`
   - `isTest Boolean @default(false) @map("is_test")`
   - `resourceType String @map("resource_type")` — `"batch" | "credential" | "webhook_delivery" | "lms_event" | "dsar_request"`
   - `resourceId String @map("resource_id")` — UUID of the linked entity
   - `title String` — sanitized human-readable summary
   - `progressCurrent Int @default(0) @map("progress_current")`
   - `progressTotal Int @default(1) @map("progress_total")`
   - `failedCount Int @default(0) @map("failed_count")`
   - `attemptCount Int @default(1) @map("attempt_count")`
   - `temporalWorkflowId String? @map("temporal_workflow_id")`
   - `createdByUserId String? @map("created_by_user_id")` (FK → `User.id`, `onDelete: SetNull`)
   - `errorSummary String? @map("error_summary")` — sanitized summary (`<= 500` chars, zero secrets/stack traces)
   - `metadataJson Json? @map("metadata_json")` — bounded non-secret summary
   - `cancelRequestedAt DateTime? @map("cancel_requested_at")`
   - `startedAt DateTime? @map("started_at")`
   - `finishedAt DateTime? @map("finished_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`, `workspace Workspace?`, `createdBy User?`, `events AsyncJobEvent[]`
   - Indexes:
     - `@@index([organizationId, workspaceId, createdAt])`
     - `@@index([workspaceId, status, createdAt])`
     - `@@index([workspaceId, type, isTest, createdAt])`
     - `@@index([workspaceId, resourceType, resourceId])`
     - `@@index([temporalWorkflowId])`

4. **`AsyncJobEvent`** (`@@map("async_job_events")`):
   - `id String @id @default(uuid())`
   - `jobId String @map("job_id")` (FK → `AsyncJob.id`, `onDelete: Cascade`)
   - `step String` — `"queued" | "signed" | "rendered" | "baked" | "email_sent" | "webhook_dispatched" | "cancelled" | "failed" | "completed"`
   - `status String` — `"info" | "ok" | "warning" | "error"`
   - `message String` — sanitized concise event description (`<= 300` chars)
   - `detailJson Json? @map("detail_json")` — optional safe structured context (zero secrets/PII)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Relations: `job AsyncJob`
   - Indexes: `@@index([jobId, createdAt])`

5. **Inverse Relations & Mechanical `select` Projections (`Law #4`, `ADR-008`):**
   - Add `asyncJobs AsyncJob[]` inverse relations on `Organization`, `Workspace`, and `User`.
   - Register `"asyncJob"` and `"asyncJobEvent"` in `SENSITIVE_PRISMA_MODELS` inside `scripts/repo-check.mjs` so explicit `select` projections are mechanically enforced across `AsyncJobRepository`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts, RBAC Permissions & API Key Scopes (`libraries/helpers` & `libraries/server`)

1. **Contracts (`libraries/helpers/src/contracts/jobs.contracts.ts`):**
   - Export `AsyncJobTypeValue`, `AsyncJobStatusValue`, `AsyncJobDto`, `AsyncJobEventDto`, `AsyncJobDetailDto`, `PaginatedAsyncJobsDto`, `AsyncJobStreamEventDto`, and `MaintenanceCleanupResultDto`.
2. **RBAC Permissions (`libraries/server/src/domains/rbac/rbac.constants.ts` + `libraries/server/src/database/prisma/seed.ts`):**
   - Add `"workspace:jobs:read"` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and `"workspace:jobs:manage"` (`OWNER`, `ADMIN`, `MEMBER`) to `Permission` and `SYSTEM_ROLES` (idempotently upserted by `seed.ts`).
3. **API Key & MCP OAuth Scopes:**
   - Add `"jobs:read"` (mapped to `"workspace:jobs:read"`) and `"jobs:manage"` (mapped to `"workspace:jobs:manage"`) to `ApiKeyScope` & `ALL_API_KEY_SCOPES` (`libraries/helpers/src/contracts/b2b.contracts.ts`) and `API_KEY_SCOPE_TO_PERMISSION` (`libraries/server/src/domains/b2b/api-keys.service.ts`). `McpOAuthService` (`libraries/server/src/domains/mcp/mcp-oauth.service.ts`) reads `ALL_API_KEY_SCOPES` automatically, enabling MCP OAuth clients to request `jobs:read` / `jobs:manage`.

### 4.2 `AsyncJobsService` & Lifecycle Integration (`libraries/server/src/domains/jobs/`)

- **`AsyncJobsService` (`async-jobs.service.ts`):**
  - `createJob(input)`, `recordStep(jobId, step, status, message, detail?)`, `updateProgress(jobId, { progressCurrent, progressTotal, failedCount })`, `markSucceeded(jobId, summary?)`, `markPartialFailure(jobId, summary)`, `markFailed(jobId, sanitizedError)`, `markCancelled(jobId, reason?)`.
  - **Pub/Sub Stream Fan-Out (`Redis` + Memory Fallback):** Uses a **dedicated `ioredis` subscriber connection** (separate from the publisher client, because `ioredis` clients in `SUBSCRIBE` mode cannot execute `PUBLISH`), disabled cleanly when `NODE_ENV === "test" && !FORCE_REDIS_IN_TESTS` (falling back to an in-process `EventEmitter`) and closed deterministically in `OnModuleDestroy`. Publishes workspace job notifications on `credify:jobs:ws:<workspaceId>` (and org admin notifications on `credify:jobs:org:<organizationId>` for `workspaceId: null` `DATA_EXPORT` jobs).
  - **Lifecycle Hooks (Zero Breaking Changes to Deployed Workflows, `Law #7`):**
    - `B2bCredentialsService` (`issueBatchV1`, `enqueuePreparedBatchV2`, `markBatchProcessing`, `recordBatchProgress`, `finalizeBatch`, `markBatchCancelled`): both `issueBatchV1` and `enqueuePreparedBatchV2` dispatch new versioned `issueBatchWorkflowV4` (reusing `loadBatchSliceV2` / `signSingleBatchItemV2`) and create/update `BATCH_ISSUANCE` jobs (persisting full error lists to `errorsStorageKey` whenever failures occur).
    - `CredentialArtifactService.renderAndBakeAndStore()` (`libraries/server/src/rendering/credential-artifact.service.ts`) & `TemporalCredentialAssetLifecycleAdapter` track `CREDENTIAL_RENDER` and `CREDENTIAL_RERENDER` step events (`queued → rendered → baked → completed/failed`).
    - `B2bCredentialsService.sendCredentialEmail()` (invoked by `EmailQueueActivities.sendCredentialEmailV1` in `apps/orchestrator/src/activities/email-queue.activities.ts`) records `RECIPIENT_EMAIL` step events.
    - `WebhooksService` creates/updates `WEBHOOK_DELIVERY` jobs on enqueue/attempt/succeed/fail/replay.
    - `LmsConnectorService` creates/updates `LMS_ISSUANCE` jobs on LTI launch / webhook auto-issuance.
  - **User Remediation Actions (Strictly Scoped & Quota-Safe):**
    - `cancelJob(ctx, jobId)`: allowed for `QUEUED | RUNNING` `BATCH_ISSUANCE` jobs; sets `cancelRequestedAt`, signals `cancelBatch` on `issueBatchWorkflowV4` via `TemporalClientService.signalCancelBatchWorkflow(workflowId)` (or calls `TemporalClientService.cancelWorkflow(workflowId)` for legacy `v1`–`v3` runs), handling `WorkflowNotFoundError` gracefully (`409 Conflict` if the workflow already reached a terminal state!), and transitions the batch & job cleanly to `CANCELLED` while leaving already-issued credentials intact (`Law #5`).
    - `retryJob(ctx, jobId)`:
      - `BATCH_ISSUANCE` (`PARTIAL_FAILURE | FAILED`): reads failed items from `errorsStorageKey` (falling back to `errorsJson`), stages a clean retry subset in `StorageService`, and dispatches a linked retry job (`attemptCount + 1`) with **`skipQuotaReservation: true`** (since Cloud billing quota was already reserved upfront for all net-new rows on initial batch creation, preventing double-charging!).
      - `CREDENTIAL_RENDER | CREDENTIAL_RERENDER` (`FAILED`): dispatches `TemporalClientService.startReRenderCredentialWorkflow(input, { workflowIdSuffix: "retry-" + retryJobId })` (avoiding `WorkflowExecutionAlreadyStartedError` collision on the same credential revision!).
      - `WEBHOOK_DELIVERY` (`FAILED`): delegates to `WebhooksService.replayDelivery(...)`.
      - Returns `409 Conflict` if the job is `QUEUED | RUNNING` or non-retryable (`SUCCEEDED` / `DATA_EXPORT`).
    - `exportFailedRowsCsv(ctx, jobId)`: returns `404 Not Found` for unknown/cross-tenant/wrong-mode job IDs and `400 Bad Request` when the job is not a `BATCH_ISSUANCE` or has `0` failed rows; loads full failed rows from `errorsStorageKey` (or `errorsJson`) and returns `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="job-<id>-errors.csv"`, passing every cell through `escapeCsvCell` (`libraries/server/src/domains/rosters/csv-escape.util.ts`).

### 4.3 Temporal Workflows, Schedule Registration & Maintenance Cleanup (`apps/orchestrator`, `libraries/server`, `apps/commands`, `Law #7`)

1. **Temporal Contracts & Wiring:**
   - Add `ISSUE_BATCH_WORKFLOW_V4`, `MAINTENANCE_CLEANUP_WORKFLOW_V1`, `CANCEL_BATCH_SIGNAL = "cancelBatch"`, `IssueBatchWorkflowV4Input`, `MaintenanceCleanupWorkflowInput`, and `MaintenanceCleanupWorkflowResult` to `libraries/server/src/temporal/temporal.contracts.ts`.
   - Extend `TemporalClientService`: add `startIssueBatchWorkflowV4`, `signalCancelBatchWorkflow`, `cancelWorkflow`, `executeMaintenanceCleanup`, `ensureMaintenanceCleanupSchedule`, and optional `workflowIdSuffix` on `startReRenderCredentialWorkflow`.
   - Extend `MainQueueActivities` (`apps/orchestrator/src/activities/main-queue.activities.ts`) and `TemporalWorkerService` activity map: add `markBatchCancelledV1` and `runMaintenanceCleanupV1`.
   - Export `issueBatchWorkflowV4` and `maintenanceCleanupWorkflowV1` in `apps/orchestrator/src/workflows/index.ts`.
2. **`issueBatchWorkflowV4` (`apps/orchestrator/src/workflows/issue-batch.v4.ts`):**
   - Strictly additive versioned workflow leaving `issueBatchWorkflowV1`, `V2`, and `V3` 100% immutable!
   - Registers `defineSignal("cancelBatch")` via `setHandler(cancelBatchSignal, () => { cancelled = true; })`.
   - Checks `if (cancelled)` before each slice, inside the chunk loop, AND immediately before `continueAsNew` so a cancel signal arriving during the final chunk is never dropped across `continueAsNew`; invokes `mainActivities.markBatchCancelledV1({ batchId, processedCount, failedCount, errors })` and exits cleanly.
3. **`maintenanceCleanupWorkflowV1` & Temporal Schedule (`apps/orchestrator/src/workflows/maintenance-cleanup.v1.ts`):**
   - Invokes `MainQueueActivities.runMaintenanceCleanupV1(input)` → `MaintenanceCleanupService` (`libraries/server/src/domains/maintenance/maintenance-cleanup.service.ts`), executing bounded batched deletes (`batchSize`, default `500`, supporting `dryRun: boolean`) across:
     - `RefreshToken` where `expiresAt < now - 7d` or `revokedAt < now - 7d`
     - `PasswordResetToken` where `expiresAt < now - 1d` or `usedAt < now - 1d`
     - `IdempotencyRecord` where `expiresAt < now`
     - `LearnerMagicLinkToken` where `expiresAt < now - 1d` or `usedAt < now - 1d`
     - `McpOAuthAuthorizationCode` where `expiresAt < now - 1d` or `usedAt < now - 1d`
     - `RosterPreflight` where `status = "STAGED"` and `expiresAt < now` — deletes associated `rawStorageKey` and `overflowPreviewsStorageKey` from `StorageService` (best-effort idempotent `delete`), marks `status = "EXPIRED"`, and purges `EXPIRED` rows older than `30d`.
     - `WebhookDelivery`: strips `responseBodyPreview` and compacts `payloadJson` on terminal deliveries older than `RETENTION_WEBHOOK_DAYS` (default `90`).
     - `AsyncJob`: deletes terminal `AsyncJob` records (and cascaded `AsyncJobEvent`s) older than `RETENTION_JOBS_DAYS` (default `90`).
   - **Idempotent Schedule Registration:** `TemporalWorkerService` calls `temporalClient.ensureMaintenanceCleanupSchedule()` on startup whenever `MAINTENANCE_CLEANUP_ENABLED !== "false"` (using Temporal Schedule ID `"credify-maintenance-cleanup-v1"`, cron `MAINTENANCE_CLEANUP_CRON ?? "0 3 * * *"` UTC, `overlapPolicy: SKIP`, ignoring `ScheduleAlreadyRunning` / updating spec idempotently).
   - **Strict Data Safety Invariant:** NEVER deletes or modifies `IssuedCredential`, `StatusList`, `OrganizationKey`, `CredentialTemplate`, `Organization`, `Workspace`, or `AuditLog` rows!
   - **CLI & Env Config:**
     - Add `"maintenance:cleanup": "pnpm run build && node dist/cli.js maintenance:cleanup"` to `apps/commands/package.json` and update `apps/commands/src/cli.ts` to parse multi-flag `argv.slice(3)` (supporting `--dry-run`, `--batch-size <n>`).
     - Validate `RETENTION_WEBHOOK_DAYS` (int `>= 7`, `<= 3650`), `RETENTION_JOBS_DAYS` (int `>= 7`, `<= 3650`), `MAINTENANCE_CLEANUP_ENABLED` (`"true" | "false"`), and `MAINTENANCE_CLEANUP_CRON` (valid 5-field cron) in `ConfigurationChecker`; document placeholders in `.env.example` and pass through in `turbo.json` `test:e2e.passThroughEnv`.

### 4.4 Backend HTTP, SSE, OpenAPI, MIT SDK & MCP Endpoints (`apps/backend`, `sdks/sdk`)

1. **Dashboard Routes (`apps/backend/src/api/jobs/jobs.controller.ts` — Thin Controller, Law #4):**
   - Guards: `@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)`.
   - `GET /api/jobs` — paginated list (`page`, `limit`, `type?`, `status?`, `isTest?`, `search?`), requires `workspace:jobs:read` (includes org-scoped `workspaceId: null` `DATA_EXPORT` rows **only** when caller is org `OWNER` or `ADMIN` with `org:privacy:manage`!).
   - `GET /api/jobs/stream` — authenticated SSE stream (`Content-Type: text/event-stream`, `Cache-Control: no-cache, no-transform`, `X-Accel-Buffering: no`) requiring `workspace:jobs:read`, invoked via browser `fetch(..., { credentials: "include", headers: { "x-credify-org", "x-credify-workspace", Accept: "text/event-stream" } })` (preserving standard `OrgContextGuard`/`WorkspaceContextGuard` and HttpOnly cookies with zero query-string secrets!), emitting `job.updated` and 25s `heartbeat` events scoped strictly to `req.workspaceContext.workspaceId` and tearing down immediately on `req.on("close")` or `SIGTERM`. Add `Last-Event-ID` to `CREDENTIALED_CORS_ALLOWED_HEADERS` in `apps/backend/src/app.bootstrap.ts`.
   - `GET /api/jobs/:id` — full `AsyncJobDetailDto` including ordered `events[]`, requires `workspace:jobs:read`.
   - `POST /api/jobs/:id/retry` — requires `workspace:jobs:manage`.
   - `POST /api/jobs/:id/cancel` — requires `workspace:jobs:manage`.
   - `GET /api/jobs/:id/errors.csv` — requires `workspace:jobs:read`.
2. **Versioned B2B Public API (`apps/backend/src/api/v1/v1-jobs.controller.ts`):**
   - Class decorators: **`@UseGuards(CombinedAuthGuard, ScopesGuard)`** + **`@UseInterceptors(CredifyVersionInterceptor)`** (matching `V1BatchesController` so both `cred_live_*`/`cred_test_*` API keys and JWT callers work seamlessly!).
   - `GET /api/v1/jobs` (`@RequireScopes("jobs:read")`) — strictly scoped to `req.workspaceContext.workspaceId` (never returns `workspaceId: null` admin DSAR jobs).
   - `GET /api/v1/jobs/:id` (`@RequireScopes("jobs:read")`)
   - `POST /api/v1/jobs/:id/retry` (`@RequireScopes("jobs:manage")`, `@UseGuards(IdempotencyGuard)`, `@UseInterceptors(IdempotencyInterceptor)` for `Idempotency-Key` support)
   - `POST /api/v1/jobs/:id/cancel` (`@RequireScopes("jobs:manage")`)
   - `GET /api/v1/jobs/:id/errors.csv` (`@RequireScopes("jobs:read")`)
   - Register `V1JobsController` + mock `AsyncJobsService` in `apps/backend/src/openapi/export-openapi.ts`, add `V1_DTO_SCHEMA_OVERRIDES` & `V1_OPERATION_ENRICHMENTS` for `V1JobsController_*` + `"CANCELLED"` in `BATCH_STATUSES` inside `apps/backend/src/openapi/v1-openapi.builder.ts`, regenerate `specs/openapi/v1.openapi.json` + `sdks/sdk/src/generated/v1-openapi.ts`, and expose typed `client.jobs.{list,get,retry,cancel,downloadErrorsCsv}` in MIT-licensed `@credify/sdk` (`sdks/sdk`).
3. **MCP Server Tools (`libraries/server/src/domains/mcp/mcp-server.service.ts`):**
   - Add 4 workspace- & mode-scoped MCP tools:
     - `list_jobs` (`requiredAnyScopes: ["jobs:read"]`, `readOnlyHint: true`)
     - `get_job_status` (`requiredAnyScopes: ["jobs:read"]`, `readOnlyHint: true`)
     - `retry_job` (`requiredAnyScopes: ["jobs:manage"]`, `destructiveHint: false`)
     - `cancel_job` (`requiredAnyScopes: ["jobs:manage"]`, `destructiveHint: true`)
4. **Proxy Unbuffered SSE (`var/docker/Caddyfile` & `var/docker/nginx.conf`):**
   - Add unbuffered flush rules for `/api/jobs/stream` (matching `/api/mcp*`) so self-hosters get immediate SSE delivery too.

### 4.5 Frontend `/jobs` Activity Center (`libraries/react-shared` & `apps/frontend`)

- **SWR & Streaming Hooks (`libraries/react-shared/src/hooks/jobs.hooks.ts`):**
  - `useAsyncJobs(params)` (`GET /api/jobs`), `useAsyncJobDetail(jobId)` (`GET /api/jobs/:id`), mutations `retryAsyncJob` / `cancelAsyncJob`, and `useAsyncJobsStream` using authenticated `fetch` + `ReadableStream` SSE parsing (passing `x-credify-org`, `x-credify-workspace`, `credentials: "include"`, reusing `api-client.ts` single-flight `401` refresh logic, with automatic SWR polling fallback on stream errors).
- **Dashboard Page (`apps/frontend/src/app/(dashboard)/jobs/page.tsx`) & Nav (`dashboard-shell.tsx`):**
  - Add `"Jobs"` nav entry to `NAV_ITEMS` in `apps/frontend/src/components/dashboard-shell.tsx` (updating `dashboard-parity.spec.tsx`).
  - Built 100% with owned `libraries/react-shared` primitives (`DataTable`, `Badge`, `Button`, `Select`, `Input`, `Dialog`, `EmptyState`, `useToast` — zero third-party UI kits per `Law #10`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Strict Tenant, Org-Admin & Mode Isolation:** Workspace job queries strictly enforce `{ organizationId, workspaceId }` (and for API keys / MCP tokens, strictly enforce `isTest === (mode === "TEST")` so `TEST` keys/tokens never view, retry, or cancel `LIVE` jobs). Org-scoped `workspaceId: null` (`DATA_EXPORT`) jobs are strictly filtered to `OWNER`/`ADMIN` JWT callers with `org:privacy:manage` and never exposed to `MEMBER`, `VIEWER`, workspace API keys, or MCP tokens. Cross-tenant/wrong-mode IDs always return `404`.
- **Dual-License MIT Boundary (`Law #2`):** `@credify/sdk` (`sdks/sdk`) consumes only generated `sdks/sdk/src/generated/v1-openapi.ts` types and HTTP fetch — zero imports from `apps/*` or `libraries/*`.
- **SSE Connection Hygiene & Auth:** `/api/jobs/stream` authenticates via standard `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` headers + HttpOnly cookie (never raw tokens in query strings), caps concurrent SSE streams per user/workspace, and releases subscriptions on `req.on("close")`.
- **CSV Formula Injection Prevention:** `GET /api/jobs/:id/errors.csv` passes every cell through `escapeCsvCell`.
- **Zero-Fork Self-Host Parity (`Law #3`):** `/jobs`, `/api/v1/jobs`, MCP job tools, and `maintenance:cleanup` operate identically regardless of `BILLING_ENABLED`.

---

## 6. Acceptance Criteria

- `AC-1`: Prisma migration `f022_async_jobs_ledger_and_batch_cancelled` adds `AsyncJob` (nullable `workspaceId` for admin-only `DATA_EXPORT`), `AsyncJobEvent`, `IssuanceBatch.errorsStorageKey`, and `BatchStatus.CANCELLED`; `scripts/repo-check.mjs` enforces explicit `select` projections on `asyncJob` and `asyncJobEvent`; `seed.ts` idempotently seeds `workspace:jobs:read` and `workspace:jobs:manage`.
- `AC-2`: Issuing a single credential, running a batch (`issueBatchWorkflowV4`), re-rendering (`CredentialArtifactService.renderAndBakeAndStore`), sending recipient email (`B2bCredentialsService.sendCredentialEmail`), delivering a webhook, or triggering an LMS issuance automatically creates/updates `AsyncJob` & `AsyncJobEvent` timelines without modifying deployed `v1`–`v3` Temporal workflows (`Law #7`).
- `AC-3`: `POST /api/jobs/:id/cancel` and `POST /api/v1/jobs/:id/cancel` signal `issueBatchWorkflowV4` to stop remaining chunks cleanly (handling `WorkflowNotFoundError` as `409 Conflict`), mark batch & job `CANCELLED`, and preserve already-issued credentials (`Law #5`).
- `AC-4`: `POST /api/jobs/:id/retry` and `POST /api/v1/jobs/:id/retry` (with `Idempotency-Key` support) retry failed batch rows (`skipQuotaReservation: true`, loading full errors from `errorsStorageKey`), failed renders (`workflowIdSuffix` preventing workflow ID collision), or failed webhook deliveries (returning `409` on active/non-retryable jobs); `GET /api/jobs/:id/errors.csv` returns `404` on unknown/cross-tenant IDs, `400` on non-batch/zero-error jobs, and formula-safe CSV (`text/csv; charset=utf-8`) otherwise.
- `AC-5`: `GET /api/jobs/stream` streams tenant-scoped SSE updates (`X-Accel-Buffering: no`, dedicated Redis subscriber / memory fallback) authenticated via `fetch` + `x-credify-org`/`x-credify-workspace` headers; cross-tenant, `TEST`→`LIVE`, and non-admin access to `workspaceId: null` `DATA_EXPORT` jobs are rejected (`404`/`403`).
- `AC-6`: `V1JobsController` (`CombinedAuthGuard`, `ScopesGuard`, `CredifyVersionInterceptor`) works with both API keys and JWTs, passes `openapi:export -- --check`, exposes typed `client.jobs.*` in MIT `@credify/sdk` (`Law #2`), and MCP tools `list_jobs`, `get_job_status`, `retry_job`, `cancel_job` enforce `jobs:read`/`jobs:manage` and `TEST`/`LIVE` mode binding.
- `AC-7`: `/jobs` UI renders purely with `libraries/react-shared` primitives (`Law #10`), streams live updates via `useAsyncJobsStream` (`fetch` SSE + SWR fallback), filters by type/status/mode, displays step timelines, and executes Retry/Cancel/Error CSV actions.
- `AC-8`: `maintenanceCleanupWorkflowV1`, idempotent Temporal Schedule registration (`credify-maintenance-cleanup-v1`), `ConfigurationChecker` retention/cron validation (`RETENTION_WEBHOOK_DAYS >= 7`, `RETENTION_JOBS_DAYS >= 7`, `MAINTENANCE_CLEANUP_ENABLED`, `MAINTENANCE_CLEANUP_CRON`), and `pnpm --filter @credify/commands run maintenance:cleanup [--dry-run]` purge expired tokens, idempotency rows, expired `RosterPreflight` rows + staged storage objects, and aged webhook/job rows while preserving 100% of `IssuedCredential`, `StatusList`, and `OrganizationKey` rows.

---

## 7. Verification Plan

```bash
# Schema, unit & contract tests
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/backend test
pnpm --filter @credify/commands test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test

# Full static, constitutional (incl. AsyncJob Prisma select, MIT boundary & Temporal determinism), OpenAPI drift & build gate
pnpm run verify
pnpm --filter @credify/backend run openapi:export -- --check

# Live-stack E2E tests (PG 18.7 + Redis 8 + Temporal)
# Includes apps/backend/test/e2e/f022-async-jobs-and-hygiene.e2e.spec.ts covering:
# - AsyncJob creation & step events across batch (V4), render, email, webhook & LMS flows
# - Cooperative batch cancellation & partial-failure retry (no quota double-charge, >100 errorsStorageKey, formula-safe CSV)
# - Authenticated fetch SSE /api/jobs/stream receipt, cross-tenant isolation & admin-only DATA_EXPORT scoping
# - /api/v1/jobs (API key + JWT + Idempotency-Key) & MCP list_jobs/get_job_status/retry_job/cancel_job
# - maintenanceCleanupWorkflowV1, Temporal schedule registration & maintenance:cleanup --dry-run / live purge
pnpm run test:e2e

# Live browser E2E verifying /jobs dashboard rendering, SSE live progress, filtering, timeline drawer & actions
pnpm run test:e2e:browser
```
