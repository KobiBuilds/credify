---
id: F040
title: B2B API 2027-01-01 Contract Fixes, OpenAPI 3.1, SDK/MCP Parity & Pre-Freeze Workflow/Runtime Reliability
milestone: M10
wedge: W3 / Core
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F008, F013, F014, F018, F022, F033, F035, F037, F039]
---

# F040 — B2B API `2027-01-01` Contract Fixes, OpenAPI 3.1, SDK/MCP Parity & Pre-Freeze Workflow/Runtime Reliability

## 1. Objective & Market Link

Harden every developer-facing contract (`/api/v1/*`, OpenAPI 3.1.0, `@credify/sdk`, `@credify/cli`, `@credify/react-verify`, MCP) and pre-freeze Temporal `v1` workflow + Redis/PostgreSQL runtime path for Credify's primary Day-1 ICP (API-first B2B / EdTech / Bootcamps) before `v1.0.0` launches to production (`ADR-011`):

1. **Unambiguous B2B `/api/v1/*` & OpenAPI 3.1.0 Compliance:** Split dry-run into dedicated `POST /api/v1/credentials/dry-run` (updating dashboard/react-shared callers), raise `/api/v1/credentials/batch` JSON body limit to `5mb`, fix OpenAPI 3.1.0 JSON Schema 2020-12 nullability (fixing broken non-nullable `certificateDesign`/`badgeDesign` in `@credify/sdk`), expose extensible `proofFormat`/`standardType`/`cryptosuite` + `Accept` negotiation on public credential reads, and fix SDK/v1 contract inconsistencies (`designs.listStarters?kind`, `isTest` query types, `status=NOT_YET_VALID`, `Idempotency-Key` on webhooks/endorsements, compacted webhook replay block, dual-key webhook secret rotation, and `@credify/react-verify` `SUSPENDED` banner).
2. **Working MCP `resources/read` on Prefixed IDs:** Update MCP resource URI matchers and tool/prompt descriptions from legacy 36-char UUIDs to F031 Crockford Base32 prefixed IDs (`dsn_*`, `ach_*`, `crd_*`) and add `NOT_YET_VALID` to `list_credentials`.
3. **Pre-Freeze Temporal `v1` Workflow & Schedule Hardening:** Upgrade `deliver-webhook.v1.ts` to ~22.3h exponential backoff + activity `maximumAttempts: 1` + `workflowExecutionTimeout: "36h"`, extract deferred/async email delivery into a detached `send-credential-email.v1.ts` (`ParentClosePolicy.ABANDON`) so future `validFrom` sleeps never deadlock `issue-batch.v1.ts` or exceed `issue-credential.v1.ts`'s 15-minute timeout, decouple email/velocity-ramp errors from webhook emission and batch `failedCount`, and register the missing `flushBillingMetersWorkflowV1` Temporal schedule.
4. **Stage 1 Runtime Resilience & Abuse Protection:** Fix permanent `redisReady = false` latches across all Redis-backed services, remove 10-retry reconnect caps, prevent 24h idempotency cache values from evicting daily quotas under `volatile-lru`, add stale 120s in-flight idempotency lock leases, batch 6 artifact `StorageObjectStat` updates into 1 tx, tune `pg.Pool`, fix `issueBatchV1`/`enqueuePreparedBatchV2` staging-before-quota + fail-closed refund semantics, and enforce a global cluster-wide rate cap alongside the concurrency cap on `POST /api/public/playground/preview`.

---

## 2. Explicit Non-Goals

- Adding new Prisma schema migrations (`WebhookEndpoint.previousEncryptedSecret` and `previousSecretExpiresAt` are included in `F039`'s squashed `v1.0.0` baseline).
- Rewriting `loadBatchSlice` streaming, parent-level webhook fan-out batching, `MaintenanceCleanupService` drain loops, or consolidating the `ioredis` clients into a shared `RedisModule` (deferred to post-launch Stage 1.5 scaling).
- Frontend Dashboard / Design Studio / Billing / Portal UX updates beyond updating `dryRunV1Credential` to `POST /v1/credentials/dry-run` (covered in `F041`).
- Infrastructure / Terraform / Compose / DR script changes (covered in `credify-cloud-infra` `I008`/`I009`).

---

## 3. Data Model & Migrations

None (builds directly on `F039`'s squashed `v1.0.0` baseline schema, including `WebhookEndpoint.previousEncryptedSecret` and `WebhookEndpoint.previousSecretExpiresAt`, strictly omitted from all public `select` projections per Law #4).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 B2B `/api/v1/*`, React-Shared Caller Sync & Public Content Negotiation
- **Dedicated Dry-Run Endpoint (`apps/backend/src/api/v1/v1-credentials.controller.ts`):**
  - Add `POST /api/v1/credentials/dry-run` (`CombinedAuthGuard`, `ScopesGuard`, `@RequireScopes("credentials:write")`, `OrgRateLimitGuard`, `CredifyVersionInterceptor`, enforcing `assertCanImportPreRevoked(req)` identically to `issue`, returning `200 OK` with `DryRunCredentialResponseDto`).
  - Remove `?dry_run=true` handling from `POST /api/v1/credentials` so `POST /api/v1/credentials` strictly returns `201 Created` (`IssuedCredentialDto`) for newly issued credentials and `200 OK` (`IssuedCredentialDto` + `X-Credify-External-Deduplicated: true`) for `externalId` deduplication.
  - Remove the stale `req.query["dry_run"] === "true"` check in `apps/backend/src/common/guards/idempotency.guard.ts`, update the error hint in `V1CredentialsController.issueBatch` to reference `POST /api/v1/credentials/dry-run`, and update `dryRunV1Credential` in `libraries/react-shared/src/api/mutations.ts` (and `/integrations` UI copy) to call `POST /v1/credentials/dry-run` so Dashboard "Dry Run" buttons never mint live credentials.
- **Batch Body Limit (`apps/backend/src/app.bootstrap.ts`):**
  - Mount route-scoped `express.json({ limit: "5mb", verify: captureRawBody })` on `/api/v1/credentials/batch` ahead of the global `100kb` JSON parser so 500-item batches never hit `413 PayloadTooLargeError`.
- **Public Credential `Accept` Negotiation (`apps/backend/src/api/credentials/public-credentials.controller.ts`):**
  - Parse the `Accept` request header on `GET /api/public/credentials/:id` (preserving `Vary: Accept`):
    - When `?format=envelope` is passed, return `application/json` `PublicCredentialResponseDto` as today.
    - Otherwise negotiate across `application/vc+ld+json`, `application/ld+json`, `application/json`, `*/*` (defaulting to `application/vc+ld+json; charset=utf-8` for `proofFormat === "DATA_INTEGRITY"`, and returning `406 Not Acceptable` if the caller explicitly requests an unsupported media type without `*/*`).
- **Dual-Key Webhook Secret Rotation & Idempotency (`apps/backend/src/api/v1/v1-webhooks.controller.ts`, `apps/backend/src/api/webhooks/webhooks.controller.ts`, `libraries/server/src/domains/b2b/webhooks.service.ts`):**
  - Expose `POST /api/v1/webhooks/:id/rotate-secret` (`@RequireScopes("webhooks:manage")`, `IdempotencyGuard`/`IdempotencyInterceptor`, `ParseEntityIdPipe("whk")`) accepting optional `RotateWebhookSecretDto { gracePeriodHours?: number }` (default `24`, integer range `0..168`).
  - Atomically copy current `encryptedSecret` into `previousEncryptedSecret` with `previousSecretExpiresAt = now + gracePeriodHours` (or `null` when `gracePeriodHours === 0`) and store the newly generated `cred_whs_...` secret in `encryptedSecret`. Return `200 OK { endpoint, secret, previousSecretExpiresAt }`.
  - During outbound delivery in `WebhooksService.deliverAttempt`, when `previousEncryptedSecret` exists and `previousSecretExpiresAt > now`, sign payload with BOTH secrets and emit `X-Credify-Signature: t=<ts>,v1=<newSig>,v1=<prevSig>` (verified by `@credify/sdk`'s `verifyWebhookSignature`).
  - Add `IdempotencyGuard` + `IdempotencyInterceptor` to `POST /api/v1/webhooks`, `POST /api/v1/webhooks/deliveries/:deliveryId/replay`, and `POST /api/v1/achievements/:id/endorsements`.
  - Validate `:attachmentId` with NestJS `ParseUUIDPipe` (since `EndorsementsService.verifyAndBuildAttachmentRecord` generates UUIDv4 `attachmentId` values) consistently across `V1AchievementsController.detachEndorsement`, `AchievementsController.detachEndorsement`, and `OrganizationsController.detachCurrentOrganizationEndorsement`.
  - In `WebhooksService.replayDelivery`: reject deliveries whose `payloadJson` has been compacted (`payloadJson?.compacted === true`) with `410 GoneException({ code: "WEBHOOK_PAYLOAD_COMPACTED", message: "Webhook delivery payload has expired past the 90-day retention window and cannot be replayed." })`.
- **v1 Query & Filter Parity:**
  - `V1DesignsController.listStarters`: accept optional `@Query("kind") kind?: string` (`"CERTIFICATE" | "BADGE"`, `400` on invalid value) and filter starter catalog accordingly.
  - `V1BatchesController.list`: standardize `isTest` OpenAPI query parameter schema to `type: "string", enum: ["true", "false"]` (matching `/v1/credentials`, `/v1/jobs`, `/v1/endorsements`) while keeping runtime parsing tolerant of boolean/string.
  - Add `"NOT_YET_VALID"` to `V1ListCredentialsQueryDto`, OpenAPI `/v1/credentials` `status` enum, `@credify/sdk` `ListCredentialsParams.status`, and `@credify/react-shared` `useCredentials` status typing.
  - Resolve DTO naming collision between `b2b.contracts.ts` (offset-paginated dashboard `PaginatedWebhookDeliveriesDto`) and OpenAPI (cursor-paginated `CursorPaginatedWebhookDeliveriesDto` in `v1-openapi.builder.ts`, updating `sdks/sdk/src/client.ts` & tests cleanly).

### 4.2 OpenAPI 3.1.0 & MIT SDK Updates (`sdks/*`)
- Update `apps/backend/src/openapi/v1-openapi.builder.ts` to emit **strict OpenAPI 3.1.0 / JSON Schema 2020-12** syntax:
  - Replace every OpenAPI 3.0 `nullable: true` with `type: ["<type>", "null"]` (primitives/arrays/objects) or `anyOf: [{ $ref: "..." }, { type: "null" }]` (references, fixing `certificateDesign` and `badgeDesign` nullability).
  - Document `POST /api/v1/credentials/dry-run`, `POST /api/v1/webhooks/:id/rotate-secret`, `?kind` on `/v1/designs/starters`, `status=NOT_YET_VALID`, `proofFormat`, `issuerDid`, `signedPayloadCompact`, and extensible `standardType`/`cryptosuite` string schemas (documenting known values in `description`/`examples` rather than brittle closed enums).
  - Export updated `specs/openapi/v1.openapi.json` and regenerate `sdks/sdk/src/generated/v1-openapi.ts`.
- Update `@credify/sdk` (`sdks/sdk/src/client.ts`):
  - Route `credentials.dryRun(...)` to `POST /v1/credentials/dry-run`.
  - Add `webhooks.rotateSecret(id, input?, options?)`.
  - Add optional `idempotencyKey` support to `webhooks.createEndpoint`, `webhooks.replayDelivery`, and `achievements.attachEndorsement`.
  - Allow `boolean | "true" | "false"` on `ListBatchesParams.isTest` and `"NOT_YET_VALID"` on `ListCredentialsParams.status`.
  - Update `SDK_VERSION` to `"1.0.0"` (matching upcoming `v1.0.0` release).
- Update `@credify/cli` (`sdks/cli/src/`): ensure `--dry-run` paths use `credentials.dryRun` cleanly.
- Update `@credify/react-verify` (`sdks/react-verify/src/index.tsx`): widen `proofFormat` to `string | null`, include `suspendedAt` and `suspensionReason` in verification result types, and render a dedicated `SUSPENDED` explanation banner matching `REVOKED`.

### 4.3 MCP Server Prefixed-ID Parity (`libraries/server/src/domains/mcp/mcp-server.service.ts`)
- Replace legacy 36-char UUID regexes in `resources/read` (`credify://designs/:id`, `credify://achievements/:id`, `credify://credentials/:id`) with `isPrefixedId(id, "dsn" | "ach" | "crd")` validation.
- Update MCP tool, resource template, and prompt descriptions to document prefixed IDs (`dsn_...`, `ach_...`, `crd_...`, `bat_...`, `job_...`, `end_...`) instead of "UUID".
- Add `"NOT_YET_VALID"` to the `list_credentials` MCP tool input schema; preserve existing camelCase `dryRun` support on `issue_credential` via `B2bCredentialsService.dryRunCredential`.

### 4.4 Pre-Freeze Temporal `v1` Workflows & Runtime Reliability
- **`apps/orchestrator/src/workflows/deliver-webhook.v1.ts` & `TemporalClientService.startDeliverWebhookWorkflow`:**
  - Set activity proxy `retry: { maximumAttempts: 1 }` so network timeouts never trigger unlogged duplicate HTTP POSTs.
  - Upgrade workflow retry backoff schedule to `[10s, 60s, 5m, 15m, 1h, 3h, 6h, 12h]` (~22.3h total window across 9 attempts).
  - Raise `workflowExecutionTimeout` in `TemporalClientService.startDeliverWebhookWorkflow` from `"30m"` to `"36h"`.
- **Detached `apps/orchestrator/src/workflows/send-credential-email.v1.ts` + `issue-credential.v1.ts` + `issue-batch.v1.ts`:**
  - Create `sendCredentialEmailWorkflowV1(input: SendCredentialEmailWorkflowInput)` with `{ organizationId, workspaceId, credentialId, validFromIso?: string | null, forceResend?: boolean, existingJobId?: string | null }` (registered in `workflows/index.ts` and launchable via `TemporalClientService.startSendCredentialEmailWorkflow` with no short execution timeout, e.g., `workflowExecutionTimeout: "365d"` or unset).
  - Inside `sendCredentialEmailWorkflowV1`: if `validFromIso` is in the future relative to deterministic `Date.now()` inside Temporal sandbox (`const delayMs = Date.parse(validFromIso) - Date.now()`), execute `await sleep(delayMs)` before invoking `sendCredentialEmailV1`. Inside `B2bCredentialsService.sendCredentialEmail`, expand `ISSUED_CREDENTIAL_CLAIM_EMAIL_SELECT` to include `status`, `validFrom`, `expiresAt`, and `erasedAt` and re-check eligibility upon wakeup so revoked, suspended, expired, or GDPR-erased credentials never dispatch a deferred email.
  - Add `validFromIso?: string | null` to `IssueCredentialWorkflowInput` and `signSingleBatchItemV1` return payload.
  - In `issue-credential.v1.ts`:
    1. Render artifacts (`renderCredentialArtifactsV1`) and immediately enqueue `credential.issued` + `credential.rendered` webhooks so B2B integrators are notified immediately regardless of email outcome or future `validFrom`.
    2. For immediate emails (`!validFromIso || Date.parse(validFromIso) <= Date.now()`), invoke `sendCredentialEmailV1` inside a `try/catch` (non-fatal on `EMAIL_VELOCITY_RAMP_EXCEEDED` / suppression / SMTP failure, recording the email error without failing the workflow or incrementing `batch.failedCount`).
    3. For future-dated credentials (`validFromIso` in the future) when `sendRecipientEmail !== false`, launch detached `await startChild(sendCredentialEmailWorkflowV1, { workflowId: \`send-credential-email:${credentialId}:${validFromIso}\`, parentClosePolicy: ParentClosePolicy.ABANDON, ... })` so `issue-credential.v1.ts` and `issue-batch.v1.ts` complete immediately without deadlocking or hitting the 15-minute execution timeout.
- **`apps/orchestrator/src/temporal-worker.service.ts`:**
  - Register idempotent Temporal Schedule(s) when `BILLING_ENABLED === "true"`: hourly `credify-billing-meter-flush` running `flushBillingMetersWorkflowV1({ includeActiveHostedSnapshot: false })` and daily (`00:15 UTC`) `credify-billing-active-hosted-snapshot` running `flushBillingMetersWorkflowV1({ includeActiveHostedSnapshot: true })`.
- **Redis Resilience & Quota Isolation:**
  - Remove permanent `this.redisReady = false` latches on individual command errors across ALL four Redis-backed services: `RateLimiterService`, `McpSessionService`, `EmailVelocityRampService`, and `AnalyticsService` — check `this.redis?.status === "ready"` live before commands and log degraded fallback without permanently poisoning Redis health.
  - Remove `times > 10 ? null` reconnect caps across `idempotency.service.ts`, `mcp-session.service.ts`, `analytics.service.ts`, and any other `ioredis` instances (use bounded exponential backoff `Math.min(times * 250, 5_000)` that retries indefinitely).
  - In `IdempotencyService`: shorten Redis response cache TTL to `300s` (5 minutes) and skip caching responses larger than `16 KiB` in Redis (PostgreSQL `idempotency_records` remains authoritative for 24h), preventing large signed VCs from evicting daily safety quotas/rate limits under `volatile-lru`.
  - Add a stale in-flight lock lease (`120s` based on `createdAt`) when `statusCode === null` in BOTH `IdempotencyService.lookupReadOnly` (`IdempotencyGuard`) AND `IdempotencyService.acquireInFlightLock` (`IdempotencyInterceptor`, atomically deleting stale `statusCode: null` rows on `P2002` before retrying insert) so crashed backend containers never lock keys for 24h.
- **PostgreSQL Pool, Storage Accounting & Batch Atomicity:**
  - In `libraries/server/src/database/prisma.service.ts`: configure `PrismaPg` pool explicitly (`max: Number(process.env.DB_POOL_MAX ?? 20)`, `connectionTimeoutMillis: Number(process.env.DB_POOL_TIMEOUT_MS ?? 10_000)`, `idleTimeoutMillis: 30_000`).
  - In `CredentialArtifactService.renderAndBakeAndStore` & `OrgStorageAccountingService`: add `recordBatchUploadsForOrg(organizationId, entries)` so up to 6 rendered blobs upload in parallel and commit all `StorageObjectStat` upserts + **one** aggregated `Organization.storageUsedBytes` increment in a single DB transaction (cutting org row lock contention by 6×).
  - In `BillingService`: add `refundCredentialsQuota(organizationId, batchId, count)` and `refundTestCredentialsQuota(organizationId, count)` (atomically decrementing `periodCredentialsIssued`/`annualCredentialsIssued` or `periodTestCredentialsIssued` floored at 0 under `lockActiveOrganizationTx` and voiding unsent `BillingMeterDelivery` rows for `batch:${batchId}`).
  - In `B2bCredentialsService.issueBatchV1` AND `enqueuePreparedBatchV2`: stage `items.json` in `StorageService` *before* reserving DB quota (deleting the staged object if the DB transaction fails), and if Temporal workflow start throws, mark the batch `FAILED`, delete the staged object via `OrgStorageAccountingService.deleteForOrg`, call the matching `BillingService.refund*Quota`, and fail closed (`503 ServiceUnavailableException`).
- **Playground CPU DoS Guard (`apps/backend/src/api/playground/public-playground.controller.ts` & `PlaygroundService`):**
  - Preserve the existing in-process concurrency semaphore (`TRY_PLAYGROUND_MAX_CONCURRENT`, default `3`, returning `503 PLAYGROUND_BUSY` + `Retry-After: 5`) and add a global cluster-wide Redis rate limit (`TRY_PLAYGROUND_GLOBAL_RENDERS_PER_MIN`, default `60/min`, returning `429 PLAYGROUND_GLOBAL_RATE_LIMIT` + `Retry-After`) alongside the existing per-IP limit.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **MIT License Boundary (`CONSTITUTION.md` Law #2):** Changes in `sdks/*` MUST NOT import from `apps/*` or `libraries/*`.
- **Temporal Determinism & Zero-Binary Payloads (`CONSTITUTION.md` Law #7):** `send-credential-email.v1.ts` uses Temporal `sleep(...)` and deterministic workflow `Date.now()` (never Node timers or I/O), receives `validFromIso` as string metadata, and passes zero binary buffers across workflow/activity boundaries.
- **Webhook No-Throw & Secret Hygiene (`CONSTITUTION.md` Laws #4 & #8):** `previousEncryptedSecret` is encrypted via `EncryptionService`, omitted from all DTOs/public selects, and ignored once `previousSecretExpiresAt <= now`.
- **Self-Hosted Parity (`CONSTITUTION.md` Law #3):** Billing meter flush schedules only register when `BILLING_ENABLED === "true"`; playground global cap uses generous env-overridable anti-abuse ceilings.

---

## 6. Acceptance Criteria

- **AC-1 (Dry-Run Split & 5 MB Batch Limit):** `POST /api/v1/credentials/dry-run` returns `200 DryRunCredentialResponseDto` (enforcing `assertCanImportPreRevoked`); `POST /api/v1/credentials` returns `201`/`200 IssuedCredentialDto` only; `dryRunV1Credential` in `@credify/react-shared` calls `/v1/credentials/dry-run`; `POST /api/v1/credentials/batch` accepts a 500-item JSON payload (>100 KB, <5 MB) without `413`.
- **AC-2 (Strict OpenAPI 3.1.0 & SDK Regeneration):** `specs/openapi/v1.openapi.json` contains zero OpenAPI 3.0 `nullable: true` keys; `sdks/sdk/src/generated/v1-openapi.ts` types `certificateDesign` and `badgeDesign` as `DesignSummaryDto | null`; `@credify/sdk` routes `dryRun` to `/v1/credentials/dry-run`, exposes `webhooks.rotateSecret`, and accepts `status: "NOT_YET_VALID"`; `@credify/react-verify` widens `proofFormat` and renders `SUSPENDED` status with `suspendedAt` and `suspensionReason`.
- **AC-3 (MCP Prefixed IDs & Public `Accept` Negotiation):** MCP `resources/read` resolves `credify://designs/dsn_*`, `credify://achievements/ach_*`, and `credify://credentials/crd_*` with `200`; `list_credentials` accepts `NOT_YET_VALID`; `GET /api/public/credentials/:id` negotiates `Accept` and returns `406` on unsupported media types.
- **AC-4 (Webhook Hardening & Dual-Key Rotation):** `POST /api/v1/webhooks/:id/rotate-secret` rotates the secret with a configurable grace window and emits dual `v1=` signatures verified by `@credify/sdk`; `POST /v1/webhooks`, `/replay`, and `/achievements/:id/endorsements` enforce `Idempotency-Key`; `:attachmentId` validates via `ParseUUIDPipe`; replaying a compacted delivery returns `410 WEBHOOK_PAYLOAD_COMPACTED`; `deliver-webhook.v1.ts` uses ~22.3h exponential backoff with activity `maximumAttempts: 1` and `workflowExecutionTimeout: "36h"`.
- **AC-5 (Detached `sendCredentialEmailWorkflowV1` & Email/Webhook Decoupling):** Issuing with future `validFrom` emits `credential.issued` / `credential.rendered` webhooks immediately and launches detached `sendCredentialEmailWorkflowV1` (`ParentClosePolicy.ABANDON`) so single and batch workflows finish immediately while deferring email until `validFrom` (skipping email if credential is revoked/suspended/expired/erased before unlock); email delivery or velocity-ramp failure never prevents webhooks or increments `batch.failedCount`.
- **AC-6 (Redis, Idempotency Lease, Storage Batching, Batch Refund & Playground Guard):** Command errors never permanently latch `redisReady = false` in `RateLimiterService`, `McpSessionService`, `EmailVelocityRampService`, or `AnalyticsService`; reconnect backoff never terminates after 10 attempts; stale `statusCode: null` idempotency locks expire after 120s across both `lookupReadOnly` and `acquireInFlightLock`; artifact rendering batches up to 6 `StorageObjectStat` writes into 1 tx; `issueBatchV1`/`enqueuePreparedBatchV2` stage objects before quota reservation and fail closed with quota refund on Temporal error; `flushBillingMetersWorkflowV1` schedules register when `BILLING_ENABLED=true`; `/api/public/playground/preview` enforces both concurrency (`503`) and cluster-wide global rate cap (`429`).
- **AC-7 (Mechanical & E2E Gate):** `pnpm run verify`, `pnpm run test:e2e`, and SDK unit suites pass across all workspaces.

---

## 7. Verification Plan

```bash
pnpm --filter @credify/backend run openapi:export
pnpm run verify
pnpm run test:e2e
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-verify test
pnpm --filter @credify/cli test
```
