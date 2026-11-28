---
id: F008
title: Idempotent B2B API (Credify-Version, Idempotency-Key, ?dry_run=true, Scoped Keys, Batch Quota Guard) & Replayable Webhooks
milestone: M1
wedge: W2 / W3
license_zone: AGPL-3.0
status: in-progress
depends_on: [F004, F006, F007]
---

# F008 — Idempotent B2B API (`Credify-Version`, `Idempotency-Key`, `?dry_run=true`, Scoped Keys, Batch Quota Guard) & Replayable Webhooks

## 1. Objective & Market Link

Deliver Credify's developer-first B2B issuance API, durable Temporal execution pipeline, and replayable webhook platform (`Wedge #2` & `Wedge #3`, `ADR-005`, `ADR-008`):

- **Stripe-Grade B2B REST API (`/api/v1/*`):** Support scoped workspace API keys (`cred_live_*` / `cred_test_*`), version pinning (`Credify-Version: 2026-11-01` stored on the key and overridable per request), 24-hour payload-fingerprinted `Idempotency-Key` deduplication, stateless `?dry_run=true` preflight validation (`<AutoShrinkText>` warnings + ephemeral preview), and a committed OpenAPI v3.1 schema (`specs/openapi/v1.openapi.json` via `@nestjs/swagger`) for downstream `F014` MIT `@credify/sdk` codegen.
- **Hybrid Sync + Temporal Issuance & Batch Quota Guard:** Single `POST /api/v1/credentials` synchronously reserves quota (`LIVE` only), allocates a `StatusList` index, and signs OBv3 (`201`), dispatching rendering (`render` queue), recipient email (`email` queue), and signed webhooks (`webhooks` queue) to `issueCredentialWorkflowV1`. Batch `POST /api/v1/credentials/batch` atomically reserves full batch quota upfront (`402 PLAN_LIMIT_EXCEEDED` before any rows are created), persists normalized batch items to `StorageService` (keeping Temporal payloads `< 64 KB`), and returns `202 Accepted` backed by `issueBatchWorkflowV1` child workflows.
- **Zero-Risk Sandbox Mode (`cred_test_*`):** Keys prefixed `cred_test_` persist real `isTest: true` sandbox credentials with full rendering (`TEST MODE` watermark) and test webhook delivery while consuming **zero** Cloud billing quota (`periodCredentialsIssued`) and **suppressing** external recipient emails.
- **SSRF-Safe Signed Outbound Webhooks & 1-Click Replay:** Encrypt webhook signing secrets (`cred_whs_*`) via `EncryptionService`, deliver `X-Credify-Signature` (`t=<unix>,v1=<hmacSha256>`) over `deliverWebhookWorkflowV1` (`main` workflow + `webhooks` activity queue, exponential backoff, `SsrfSafeHttpClient` blocking private IPs unless `ALLOW_PRIVATE_WEBHOOK_TARGETS="true"`), persist every `WebhookDelivery` attempt, and provide 1-click API/UI replay.

---

## 2. Explicit Non-Goals

- Fuzzy CSV/XLSX roster preflight (`POST /v1/rosters/preflight` with `chrono-node` & Levenshtein header mapping) and Batch Studio UI (`F010`).
- White-label custom CNAME domain provisioning and per-org custom SMTP / SESv2 DKIM (`F009`) — `F008` dispatches recipient credential emails through `F003`'s `EmailService` with `F009` extending sender resolution later.
- Public white-label recipient portal `/c/[id]` and 1-click LinkedIn share (`F011`).
- MCP server transport (`F013`) and MIT `@credify/sdk` / `@credify/cli` packages (`F014`–`F015`) — `F008` publishes the OpenAPI v3.1 JSON artifact that `F014` consumes.

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f008_b2b_api_batches_keys_and_webhooks`).

### 3.1 Prisma Enums & Models

1. **`ApiKeyMode` Enum** (`@@map("api_key_mode")`)
   - Values: `LIVE`, `TEST`

2. **`BatchStatus` Enum** (`@@map("batch_status")`)
   - Values: `QUEUED`, `PROCESSING`, `COMPLETED`, `PARTIAL_FAILURE`, `FAILED`

3. **`WebhookDeliveryStatus` Enum** (`@@map("webhook_delivery_status")`)
   - Values: `PENDING`, `SUCCEEDED`, `FAILED`

4. **`IssuanceBatch`** (`@@map("issuance_batches")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `templateId String? @map("template_id")` (FK → `CredentialTemplate.id`, `onDelete: SetNull`)
   - `status BatchStatus @default(QUEUED)`
   - `isTest Boolean @default(false) @map("is_test")`
   - `totalCount Int @map("total_count")`
   - `processedCount Int @default(0) @map("processed_count")`
   - `failedCount Int @default(0) @map("failed_count")`
   - `itemsStorageKey String @map("items_storage_key")` — key in `StorageService` (`batches/<orgId>/<batchId>/items.json`) keeping Temporal workflow payloads strictly `< 64 KB`
   - `temporalWorkflowId String? @map("temporal_workflow_id")`
   - `errorsJson Json? @map("errors_json")` — bounded summary of failed item indices/reasons
   - `createdByUserId String? @map("created_by_user_id")` (FK → `User.id`, `onDelete: SetNull`)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(...)`, `workspace Workspace @relation(...)`, `template CredentialTemplate? @relation(...)`, `createdBy User? @relation(...)`, `credentials IssuedCredential[]`
   - Indexes: `@@index([organizationId, workspaceId, createdAt])`

5. **`IssuedCredential` Extensions (`F006` model)**
   - Add columns:
     - `templateId String? @map("template_id")` (FK → `CredentialTemplate.id`, `onDelete: SetNull`)
     - `batchId String? @map("batch_id")` (FK → `IssuanceBatch.id`, `onDelete: SetNull`)
     - `isTest Boolean @default(false) @map("is_test")`
     - `sendRecipientEmail Boolean @default(true) @map("send_recipient_email")`
     - `temporalWorkflowId String? @map("temporal_workflow_id")`
   - Add relations: `template CredentialTemplate? @relation(...)`, `batch IssuanceBatch? @relation(...)` (plus inverse `credentials IssuedCredential[]` on `CredentialTemplate`).
   - Add indexes: `@@index([batchId])`, `@@index([workspaceId, isTest, deletedAt])`.

6. **`ApiKey`** (`@@map("api_keys")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `name String`
   - `mode ApiKeyMode @default(LIVE)`
   - `keyPrefix String @map("key_prefix")` — e.g. `"cred_live_ab12"` / `"cred_test_cd34"` (non-secret display prefix)
   - `keyHash String @unique @map("key_hash")` — SHA-256 hex digest of full raw API key
   - `scopes String[]` — e.g. `["credentials:read", "credentials:write", "credentials:revoke", "templates:read", "webhooks:read", "webhooks:manage"]`
   - `apiVersion String @default("2026-11-01") @map("api_version")`
   - `createdByUserId String? @map("created_by_user_id")` (FK → `User.id`, `onDelete: SetNull`)
   - `lastUsedAt DateTime? @map("last_used_at")`
   - `expiresAt DateTime? @map("expires_at")`
   - `revokedAt DateTime? @map("revoked_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes: `@@index([organizationId, workspaceId, revokedAt])`
   - **Explicit `select` Projection (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`):** `API_KEY_PUBLIC_SELECT` selects `{ id, organizationId, workspaceId, name, mode, keyPrefix, scopes, apiVersion, lastUsedAt, expiresAt, revokedAt, createdAt, updatedAt }` and **strictly omits** `keyHash`. Raw secret key is returned **once** at creation time (`201`).

7. **`WebhookEndpoint`** (`@@map("webhook_endpoints")`)
   - `id String @id @default(uuid())` (pre-generated via `randomUUID()` before insert so `AAD` binds the exact `id`)
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `url String`
   - `description String?`
   - `events String[]` — subscribed event types (`"credential.issued" | "credential.rendered" | "credential.updated" | "credential.revoked" | "batch.completed"`)
   - `encryptedSecret String @map("encrypted_secret")` — `cred_whs_<32hex>` encrypted via `EncryptionService.encrypt(secret, "org:" + organizationId + ":webhook:" + id)` (same `AAD` reused on secret rotation)
   - `isActive Boolean @default(true) @map("is_active")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes: `@@index([organizationId, workspaceId, isActive, deletedAt])`
   - **Explicit `select` Projection (`scripts/repo-check.mjs`):** `WEBHOOK_ENDPOINT_PUBLIC_SELECT` **strictly omits** `encryptedSecret`. Raw signing secret is returned **once** at endpoint creation (`201`) or explicit secret rotation (`POST .../rotate-secret`).

8. **`WebhookDelivery`** (`@@map("webhook_deliveries")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `webhookEndpointId String @map("webhook_endpoint_id")` (FK → `WebhookEndpoint.id`, `onDelete: Cascade`)
   - `eventId String @map("event_id")` — stable event UUID preserved across retries/replays
   - `eventType String @map("event_type")`
   - `isTest Boolean @default(false) @map("is_test")`
   - `payloadJson Json @map("payload_json")`
   - `status WebhookDeliveryStatus @default(PENDING)`
   - `attemptCount Int @default(0) @map("attempt_count")`
   - `httpStatus Int? @map("http_status")`
   - `responseBodyPreview String? @map("response_body_preview")` — truncated `<= 1024` chars
   - `errorMessage String? @map("error_message")` — truncated `<= 1024` chars
   - `replayedFromDeliveryId String? @map("replayed_from_delivery_id")`
   - `nextAttemptAt DateTime? @map("next_attempt_at")`
   - `deliveredAt DateTime? @map("delivered_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes: `@@index([webhookEndpointId, createdAt])`, `@@index([workspaceId, status, createdAt])`

9. **`IdempotencyRecord`** (`@@map("idempotency_records")`)
   - `id String @id @default(uuid())`
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `method String`
   - `path String`
   - `idempotencyKey String @map("idempotency_key")`
   - `requestHash String @map("request_hash")` — SHA-256 of canonicalized request JSON
   - `statusCode Int? @map("status_code")` — `null` while in-flight
   - `responseJson Json? @map("response_json")`
   - `expiresAt DateTime @map("expires_at")` (`now() + 24h`)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Constraints & indexes:
     - `@@unique([workspaceId, method, path, idempotencyKey])`
     - `@@index([expiresAt])`
   - **Inverse Relations Added to Existing Models:**
     - `Organization`: `issuanceBatches IssuanceBatch[]`, `apiKeys ApiKey[]`, `webhookEndpoints WebhookEndpoint[]`, `webhookDeliveries WebhookDelivery[]`
     - `Workspace`: `issuanceBatches IssuanceBatch[]`, `apiKeys ApiKey[]`, `webhookEndpoints WebhookEndpoint[]`, `webhookDeliveries WebhookDelivery[]`, `idempotencyRecords IdempotencyRecord[]`
     - `User`: `issuanceBatches IssuanceBatch[]`, `createdApiKeys ApiKey[]`
     - `CredentialTemplate`: `issuanceBatches IssuanceBatch[]`, `issuedCredentials IssuedCredential[]`

### 3.2 System RBAC Permission Extensions

Extend `Permission` and `SYSTEM_ROLES` in `libraries/server/src/domains/rbac/rbac.constants.ts`:
- `workspace:api-keys:read` (`OWNER`, `ADMIN`, `MEMBER`) & `workspace:api-keys:manage` (`OWNER`, `ADMIN`)
- `workspace:webhooks:read` (`OWNER`, `ADMIN`, `MEMBER`) & `workspace:webhooks:manage` (`OWNER`, `ADMIN`)

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Variables & `ConfigurationChecker` (`@credify/helpers`)

- Add `ALLOW_PRIVATE_WEBHOOK_TARGETS` (optional `"true" | "false"`, defaults to `"false"`) to `.env.example`, `turbo.json` (`test:e2e.passThroughEnv`), and `ConfigurationChecker` (`VALID_BOOLEAN_STRINGS`). When `"false"`, outbound webhook registration and delivery reject private/loopback/link-local IPs via `SsrfSafeHttpClient({ allowPrivateIp: false })`; `"true"` passes `allowPrivateIp: true` on webhook calls only (never affecting `F006` `VerifierService`).

### 4.2 Shared Contracts & OpenAPI v3.1 Generation (`@credify/helpers` & `apps/backend`)

- Move `CREDIFY_API_VERSION = "2026-11-01"` into `@credify/helpers` (re-exported by `@credify/react-shared`) alongside `SUPPORTED_CREDIFY_API_VERSIONS = ["2026-11-01"]`, `ApiKeyScope`, `ApiKeyDto`, `CreateApiKeyResponseDto`, `WebhookEndpointDto`, `WebhookDeliveryDto`, `IssuanceBatchDto`, and `DryRunCredentialResponseDto`.
- Install `@nestjs/swagger` (`MIT`) in `apps/backend` (`ADR-008` Section 3): annotate `/api/v1/*` controllers & DTOs (`@ApiTags`, `@ApiBearerAuth`, `@ApiHeader({ name: "Credify-Version" })`, `@ApiOperation`), expose `GET /api/v1/openapi.json` (OpenAPI 3.1 document filtered strictly to `/api/v1/*` routes), and add `pnpm --filter @credify/backend run openapi:export` + `--check` writing `specs/openapi/v1.openapi.json` so `F014`'s MIT `@credify/sdk` stays mechanically synchronized without importing AGPL packages.

### 4.3 `CombinedAuthGuard`, Scopes, `PlanGateGuard`, `Credify-Version` & Idempotency (`apps/backend`)

- **Guard Execution Order & Idempotency Lifecycle:**
  NestJS executes Guards before Interceptors. To guarantee idempotent retries replay `201`/`202` even if quota has since reached its cap—and never leak `statusCode: null` in-flight locks on `400` validation errors—wire `/api/v1/*` mutations in this exact order:
  1. **`CombinedAuthGuard`:** Authenticates `Authorization: Bearer cred_live_...` / `cred_test_...` (SHA-256 lookup against active, unrevoked, unexpired `ApiKey` rows; resolves `orgContext` + `workspaceContext` with `permissions` mapped from `apiKey.scopes`, sets `req.apiKeyMode = "LIVE" | "TEST"`, and updates `lastUsedAt`) **or** falls back to `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` (`x-credify-org`, `x-credify-workspace`, `req.authKind = "jwt"`).
  2. **`ScopesGuard` (`@RequireScopes(...scopes)`):** Maps API key scopes strictly to workspace permissions:
     - `credentials:read` ↔ `workspace:credentials:read`
     - `credentials:write` ↔ `workspace:credentials:write`
     - `credentials:revoke` ↔ `workspace:credentials:revoke`
     - `templates:read` ↔ `workspace:templates:read`
     - `webhooks:read` ↔ `workspace:webhooks:read`
     - `webhooks:manage` ↔ `workspace:webhooks:manage`
     When authenticated via API key, enforces `apiKey.scopes` includes all required scopes (`403`); when authenticated via JWT, checks `workspaceContext.permissions` against the mapped `Permission` keys (`403`).
  3. **`IdempotencyGuard` (Read-Only Pre-Quota Lookup & Replay Short-Circuit):** Runs *before* `PlanGateGuard` on `POST /api/v1/credentials`, `POST /api/v1/credentials/batch`, and `POST /api/v1/credentials/:id/revoke` when `Idempotency-Key` (1–128 URL-safe chars) is present and `dry_run !== "true"`. Computes `requestHash` (SHA-256 of canonical JSON body) and performs a **read-only** lookup across Redis + non-expired `IdempotencyRecord` rows (deleting any expired row cleanly):
     - If completed record matches `requestHash`: immediately writes stored `statusCode`, sets `Idempotency-Replayed: true`, sends stored `responseJson`, and short-circuits (`false`) before `PlanGateGuard` or controller runs.
     - If completed record exists with *different* `requestHash`: throws `409 Conflict` (`IDEMPOTENCY_KEY_REUSED_WITH_DIFFERENT_PAYLOAD`).
     - If in-flight record (`statusCode === null`) exists: throws `409 Conflict` (`IDEMPOTENCY_IN_PROGRESS`).
     - Otherwise attaches `{ idempotencyKey, requestHash }` to `req` without inserting a `statusCode: null` row yet (so a subsequent `402` from `PlanGateGuard` never orphans an in-flight lock).
  4. **`PlanGateGuard` (`skipWhen` & Safe `countSelector`):** Extend `PlanLimitMetadata` (`apps/backend/src/common/decorators/plan-limit.decorator.ts`) and `PlanGateGuard` (`apps/backend/src/common/guards/plan-gate.guard.ts`) with optional `skipWhen?: (req: AuthenticatedRequest) => boolean`.
     - Single `POST /api/v1/credentials` skips quota when `req.query.dry_run === "true"`, `req.apiKeyMode === "TEST"`, or (`req.authKind === "jwt"` && `req.body?.isTest === true`).
     - Batch `POST /api/v1/credentials/batch` skips quota when `req.apiKeyMode === "TEST"` or (`req.authKind === "jwt"` && `req.body?.isTest === true`), and `countSelector` safely returns `Array.isArray(req.body?.items) && req.body.items.length >= 1 ? req.body.items.length : 1` so malformed empty arrays pass to `ValidationPipe` (`400`) instead of crashing inside `PlanGateGuard`.
  5. **`IdempotencyInterceptor` (In-Flight Lock Acquisition, Commit & Error Rollback):** Runs *after* `PlanGateGuard` passes. Inserts the in-flight `IdempotencyRecord` (`statusCode: null`, `expiresAt: now + 24h`) mapping any concurrent `P2002` unique-constraint race to `409 Conflict` (`IDEMPOTENCY_IN_PROGRESS`), then executes the handler. On success, updates `(statusCode, responseJson)` on `IdempotencyRecord` (and caches in Redis). On any thrown error (`400` DTO validation, `402`, `409`, `500`), deletes the in-flight (`statusCode: null`) `IdempotencyRecord` inside `catchError` so subsequent retries never get wedged on `IDEMPOTENCY_IN_PROGRESS`.
- **`CredifyVersionInterceptor` & CORS (`configureBackendApp`):**
  - Reads `Credify-Version` request header (if present, validates against `SUPPORTED_CREDIFY_API_VERSIONS` → `400` on unknown version; if omitted, resolves `apiKey.apiVersion ?? CREDIFY_API_VERSION`). Always echoes `Credify-Version` on responses.
  - Update `configureBackendApp` CORS `allowedHeaders` (`main.ts` & `e2e-app.ts`) to include `"Idempotency-Key"` and `exposedHeaders: ["Credify-Version", "Idempotency-Replayed"]`.

### 4.4 Temporal Workflows & Activities (`apps/orchestrator`)

Per `CONSTITUTION.md` Law #7, `F008` introduces **new** versioned workflow files under `apps/orchestrator/src/workflows/` and exports all four from `apps/orchestrator/src/workflows/index.ts` (never mutating `system-ping.v1.ts`). Because `TemporalWorkerService` runs workflow pollers exclusively on `mainWorker` (`main`) while `renderWorker`, `emailWorker`, and `webhooksWorker` are activity-only (`ADR-005`), **all four workflows run on `TEMPORAL_TASK_QUEUES.MAIN`** and proxy activities onto their dedicated queues:

1. **`issueCredentialWorkflowV1` (`workflows/issue-credential.v1.ts`, queue `main`):**
   - Input: `{ organizationId, workspaceId, credentialId, revision, templateId?, isTest, sendRecipientEmail }` (zero binary payloads).
   - Step 1: Calls `RenderQueueActivities.renderAndBakeCredentialV1` on `render` queue (using specified `templateId` or built-in default layout when omitted).
   - Step 2: If `sendRecipientEmail && !isTest`, calls `EmailQueueActivities.sendCredentialEmailV1` on rate-limited `email` queue.
   - Step 3: Calls `WebhookQueueActivities.enqueueWebhookDeliveriesV1` (`webhooks` queue) and starts child `deliverWebhookWorkflowV1` executions for `"credential.issued"`.
2. **`reRenderCredentialWorkflowV1` (`workflows/re-render-credential.v1.ts`, queue `main`):**
   - Triggered via `CredentialAssetLifecyclePort.onCredentialPatched` (`F006`) when `PATCH` increments `revision`: re-runs `renderAndBakeCredentialV1` (`render` queue) and triggers `"credential.updated"` webhook delivery.
   - `CredentialAssetLifecyclePort.onCredentialRevoked` triggers `"credential.revoked"` webhook delivery (`deliverWebhookWorkflowV1`).
3. **`issueBatchWorkflowV1` (`workflows/issue-batch.v1.ts`, queue `main`):**
   - Input: `{ organizationId, workspaceId, batchId, templateId?, isTest, itemsStorageKey }` (`< 1 KB` — batch items stored at `batches/<orgId>/<batchId>/items.json` in `StorageService`, strictly respecting `MAX_TEMPORAL_PAYLOAD_BYTES` `65,536`).
   - Calls `MainQueueActivities.markBatchProcessingV1` and `MainQueueActivities.loadBatchSliceV1(itemsStorageKey, offset, limit)` in chunks, signs each item via `MainQueueActivities.signSingleBatchItemV1` + `executeChild(issueCredentialWorkflowV1, ...)`, updates `processedCount`/`failedCount`, finalizes batch status (`COMPLETED | PARTIAL_FAILURE | FAILED`), and triggers `"batch.completed"` webhook.
4. **`deliverWebhookWorkflowV1` (`workflows/deliver-webhook.v1.ts`, workflow queue `main`, activity queue `webhooks`):**
   - Calls `WebhookQueueActivities.deliverWebhookAttemptV1` on `TEMPORAL_TASK_QUEUES.WEBHOOKS` with retry policy (up to `5` attempts, exponential backoff `2s` → `5m`), signing `${timestamp}.${rawJson}` with decrypted `WebhookEndpoint.encryptedSecret` (`X-Credify-Signature: t=<unix>,v1=<hex>`, `X-Credify-Event`, `X-Credify-Delivery`), validating destination via `SsrfSafeHttpClient.fetchJson(..., { allowPrivateIp: ALLOW_PRIVATE_WEBHOOK_TARGETS === "true" })`, and updating `WebhookDelivery` under strict no-throw discipline (`CONSTITUTION.md` Law #8).

### 4.5 Backend HTTP Endpoints (`apps/backend`)

**Public B2B API (`/api/v1/*`):**

| Method | Path | Auth / Scopes | Behavior & Status |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/openapi.json` | Public | `200` OpenAPI 3.1 JSON spec for `/api/v1/*`. |
| `GET` | `/api/v1/credentials` | `CombinedAuthGuard` + `credentials:read` | `200 PaginatedCredentialsDto` (`page >= 1`, `limit` `1..100` default `20`, sorted `createdAt DESC`). Filtered strictly to `isTest: true` for `cred_test_*` keys and `isTest: false` for `cred_live_*` keys; JWT callers may pass `?isTest=true\|false`. |
| `POST` | `/api/v1/credentials` | `CombinedAuthGuard` + `credentials:write` + `IdempotencyGuard` + `@RequiresPlanLimit("credentials", ...)` (`skipWhen` dry_run or test) | Validates `isTest` against `apiKeyMode` (`400` if `cred_test_*` sends `isTest: false` or `cred_live_*` sends `isTest: true`). If `?dry_run=true`: validates DTO, validates optional `templateId`, checks `<AutoShrinkText>` warnings, produces ephemeral preview OBv3 envelope without DB writes, StatusList mutations, Temporal runs, or quota consumption → `200 DryRunCredentialResponseDto`. Otherwise: synchronously allocates StatusList index + signs OBv3, persists `IssuedCredential`, starts `issueCredentialWorkflowV1` → `201 IssuedCredentialDto`. |
| `POST` | `/api/v1/credentials/batch` | `CombinedAuthGuard` + `credentials:write` + `IdempotencyGuard` + `@RequiresPlanLimit("credentials", ...)` (`skipWhen` test) | Rejects `?dry_run=true` with `400 Bad Request`. DTO enforces `@ArrayMinSize(1) @ArrayMaxSize(500)` on `items`. Atomically reserves `items.length` quota upfront for non-test batches (`402 PLAN_LIMIT_EXCEEDED` before creating rows), writes items JSON to `StorageService`, creates `IssuanceBatch`, dispatches `issueBatchWorkflowV1` → `202 { batchId, status: "QUEUED", totalCount, isTest }`. |
| `GET` | `/api/v1/batches/:id` | `CombinedAuthGuard` + `credentials:read` | `200 IssuanceBatchDto` (`totalCount`, `processedCount`, `failedCount`, `status`, `errorsJson`). |
| `GET` | `/api/v1/credentials/:id` | `CombinedAuthGuard` + `credentials:read` | `200 IssuedCredentialDto` (respecting `isTest` isolation for `cred_test_*` / `cred_live_*` keys). |
| `PATCH` | `/api/v1/credentials/:id` | `CombinedAuthGuard` + `credentials:write` | `200 IssuedCredentialDto` — delegates to `F006` `CredentialsService.patchCredential` (triggering `reRenderCredentialWorkflowV1`). |
| `POST` | `/api/v1/credentials/:id/revoke` | `CombinedAuthGuard` + `credentials:revoke` + `IdempotencyGuard` | `200 IssuedCredentialDto` — delegates to `F006` `CredentialsService.revokeCredential` (triggering `"credential.revoked"` webhook). |
| `GET` | `/api/v1/templates` | `CombinedAuthGuard` + `templates:read` | `200` lists active workspace templates. |
| `GET` | `/api/v1/webhooks` | `CombinedAuthGuard` + `webhooks:read` | `200` lists workspace `WebhookEndpoint`s (`WEBHOOK_ENDPOINT_PUBLIC_SELECT`). |
| `POST` | `/api/v1/webhooks` | `CombinedAuthGuard` + `webhooks:manage` | `201 { endpoint, secret }` — validates HTTPS URL (`SsrfSafeHttpClient` unless `ALLOW_PRIVATE_WEBHOOK_TARGETS="true"`), encrypts `cred_whs_*` secret with `randomUUID()` `AAD`. |
| `PATCH` | `/api/v1/webhooks/:id` | `CombinedAuthGuard` + `webhooks:manage` | `200 WebhookEndpointDto` — updates `url` (re-running `SsrfSafeHttpClient` URL validation), `events`, `description`, or `isActive`. |
| `DELETE` | `/api/v1/webhooks/:id` | `CombinedAuthGuard` + `webhooks:manage` | `200 { deleted: true }` soft-deletes webhook endpoint. |
| `GET` | `/api/v1/webhooks/:id/deliveries` | `CombinedAuthGuard` + `webhooks:read` | `200` paginated `WebhookDeliveryDto[]` for endpoint `:id`. |
| `POST` | `/api/v1/webhooks/deliveries/:deliveryId/replay` | `CombinedAuthGuard` + `webhooks:manage` | `202` clones original `eventId` / `eventType` / `payloadJson` into a new `WebhookDelivery` (`replayedFromDeliveryId`) and triggers `deliverWebhookWorkflowV1`. |

**Dashboard Management Routes (`/api/api-keys*`, `/api/webhooks*`):**
- `GET /api/api-keys`, `POST /api/api-keys` (returns raw `cred_live_*` / `cred_test_*` once), `DELETE /api/api-keys/:id` (`revokedAt = now()`) guarded by `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:api-keys:*")`.
- `GET /api/webhooks`, `POST /api/webhooks`, `PATCH /api/webhooks/:id` (with `SsrfSafeHttpClient` URL validation), `POST /api/webhooks/:id/rotate-secret` (reusing `org:<orgId>:webhook:<id>` `AAD`), `DELETE /api/webhooks/:id`, `GET /api/webhooks/:id/deliveries`, `POST /api/webhooks/deliveries/:deliveryId/replay` guarded by `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:webhooks:*")`.

### 4.6 Frontend UI Surface (`libraries/react-shared` & `apps/frontend`)

- **`libraries/react-shared`:** Add `useApiKeys`, `useWebhookEndpoints`, `useWebhookDeliveries`, `useBatchStatus` SWR hooks (composite keys including `apiBaseUrl` + `{ shouldRetryOnError: false }`) + typed mutations (`createApiKey`, `revokeApiKey`, `createWebhookEndpoint`, `updateWebhookEndpoint`, `deleteWebhookEndpoint`, `rotateWebhookSecret`, `replayWebhookDelivery`, `issueV1Credential`).
- **`apps/frontend`:**
  - **`(dashboard)/api-keys/page.tsx`:** Replace M1 empty state with live `DataTable` of scoped API keys (`keyPrefix`, `mode` `LIVE`/`TEST` `Badge`, `scopes`, `apiVersion`, `lastUsedAt`), `+ Create API Key` `<Dialog>` (select `LIVE` or `TEST`, scopes checkboxes, one-time copyable key banner), and `Revoke` `<Dialog>`.
  - **`(dashboard)/webhooks/page.tsx`:** Replace M1 empty state with `WebhookEndpoint` `DataTable`, `+ Add Endpoint` `<Dialog>` (URL, event checkboxes, one-time copyable `cred_whs_*` secret banner), secret rotation, and `WebhookDelivery` log `DataTable` with status `Badge`, HTTP status, response preview, and 1-click **Replay** button.
  - **`(dashboard)/credentials/page.tsx`:** Add `TEST` mode `Badge` + `isTest` filter (`All | Live | Sandbox Test`) and `+ Issue Credential` `<Dialog>` (selecting template, recipient name/email, achievement overrides, optional `isTest` sandbox toggle, and `Dry Run` preflight button).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **API Key Hashing & Scope Isolation:** Raw `cred_live_*`/`cred_test_*` tokens are hashed with SHA-256 and never stored in plaintext (`API_KEY_PUBLIC_SELECT` omits `keyHash`). A `cred_test_*` key can never read, patch, or revoke `isTest: false` production credentials (`403` / `404`), and `cred_live_*` keys cannot read `isTest: true` sandbox credentials.
- **Batch Quota Atomicity (`F003`):** `POST /api/v1/credentials/batch` reserves the entire `items.length` quota via `BillingService.reserveCredentialsQuota(tx, orgId, items.length)` *before* writing `items.json`, inserting `IssuanceBatch`, or starting `issueBatchWorkflowV1`, returning `402 PLAN_LIMIT_EXCEEDED` if `currentUsage + items.length > effectiveLimit`.
- **Idempotency Race & Cleanup Safety:** `IdempotencyGuard` performs a read-only pre-quota replay check before `PlanGateGuard` (never inserting `statusCode: null` before `PlanGateGuard` so a `402` cannot orphan an in-flight lock), while `IdempotencyInterceptor` acquires the `statusCode: null` lock post-guard (`P2002` → `409`) and deletes it in `catchError` on any `400`/`402`/`500` failure.
- **Webhook SSRF & No-Throw Delivery (`CONSTITUTION.md` Law #8):** Both endpoint creation/update (`POST`/`PATCH`) and delivery time re-validate target IPs against `SsrfSafeHttpClient` (`allowPrivateIp: ALLOW_PRIVATE_WEBHOOK_TARGETS === "true"`). Failed deliveries record `status = "FAILED"`, truncated `errorMessage`, and never crash the worker or caller.
- **Temporal Payload Guard (`CONSTITUTION.md` Law #7):** Batch items live in `StorageService` (`itemsStorageKey`), keeping all Temporal workflow payloads well under `65,536` bytes and free of binary buffers.

---

## 6. Acceptance Criteria

- `AC-1`: `CombinedAuthGuard` authenticates workspace-scoped `cred_live_*` and `cred_test_*` Bearer tokens with granular `@RequireScopes`, pins `Credify-Version: 2026-11-01` (rejecting unsupported versions with `400`), and passes `pnpm run repo:check` (`API_KEY_PUBLIC_SELECT` omits `keyHash` and `WEBHOOK_ENDPOINT_PUBLIC_SELECT` omits `encryptedSecret`).
- `AC-2`: `POST /api/v1/credentials` with `Idempotency-Key` returns `201` on first call, replays identical `201` response with `Idempotency-Replayed: true` on duplicate call (even if org quota has since reached its cap) without issuing a second credential or deducting extra quota, cleans up in-flight locks on `400` validation errors, and returns `409 Conflict` when reused with a different request payload.
- `AC-3`: `POST /api/v1/credentials?dry_run=true` validates inputs and `<AutoShrinkText>` layout warnings and returns an ephemeral preview without writing DB rows, allocating a `StatusList` index, starting Temporal workflows, or consuming Cloud quota.
- `AC-4`: `POST /api/v1/credentials` persists `IssuedCredential` (`201`) and drives `issueCredentialWorkflowV1` across `main`, `render` (storing baked PDF/PNG/SVG/OG in `StorageService`), `email`, and `webhooks` queues in `apps/orchestrator`.
- `AC-5`: `cred_test_*` keys (and JWT `+ Issue Credential` with `isTest: true`) issue `isTest: true` sandbox credentials with `"TEST MODE"` rendered watermarks and test webhook events while consuming `0` Cloud `periodCredentialsIssued` quota and suppressing external recipient emails.
- `AC-6`: On `BILLING_ENABLED="true"` (`FREE` limit `250`), `POST /api/v1/credentials/batch` with `300` items fails atomically with `402 PLAN_LIMIT_EXCEEDED` before creating rows; valid batches (`1`–`500` items) persist `items.json` to `StorageService` (staying `< 64 KB` in Temporal), return `202`, and complete asynchronously via `issueBatchWorkflowV1`.
- `AC-7`: `WebhookEndpoint` encrypts `cred_whs_*` secrets with `EncryptionService` (`org:<orgId>:webhook:<id>` `AAD`), validates URLs on `POST` and `PATCH`, signs outbound deliveries with `X-Credify-Signature`, blocks private/loopback targets when `ALLOW_PRIVATE_WEBHOOK_TARGETS="false"`, logs failed attempts without throwing, and supports `POST /api/v1/webhooks/deliveries/:id/replay` preserving `eventId`.
- `AC-8`: `GET /api/v1/openapi.json` serves a valid OpenAPI 3.1 schema for `/api/v1/*`, matching committed `specs/openapi/v1.openapi.json` (`openapi:export --check` passes).
- `AC-9`: `(dashboard)/api-keys`, `(dashboard)/webhooks` (including delivery logs and 1-click Replay), and `(dashboard)/credentials` (`+ Issue Credential` `<Dialog>` + `TEST` filter/badge) work end-to-end with RBAC gating.
- `AC-10`: Prisma migration `f008_b2b_api_batches_keys_and_webhooks`, `pnpm run verify`, `pnpm run config:check`, `pnpm run temporal:ping`, live-stack `pnpm run test:e2e`, and Playwright `pnpm run test:e2e:browser` pass with zero errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/backend run openapi:export -- --check
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run temporal:ping
pnpm run test:e2e
pnpm run test:e2e:browser
```
