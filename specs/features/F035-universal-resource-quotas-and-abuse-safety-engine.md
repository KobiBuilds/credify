---
id: F035
title: Universal Resource Quota & Anti-Abuse Safety Engine (25 Org Quotas, Atomic Storage, Multi-Org Cap, Test Guard, Public Caps, Downgrades & Operator Kill-Switch)
milestone: M8
wedge: Core / Cloud
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F034]
---

# F035 — Universal Resource Quota & Anti-Abuse Safety Engine

## 1. Objective & Market Link

Close every resource-exhaustion, quota-evasion, and bad-actor abuse vector before opening Credify Cloud to aggressive user acquisition, while preserving **100% zero-paywall self-hosted parity** (`Core` / `Cloud`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), amended `CONSTITUTION.md` Law #3, Law #4, Law #5 & Law #8):

1. **Two-Layer Unified Quota & Safety Engine Across All 25 Organization Dimensions:**
   - **Layer 1 — Commercial Plan Quotas (`billing-plans.json`, enforced when `BILLING_ENABLED=true`):** Every commercial resource and scale knob is configurable per `planKey` (omitted or `null` = unlimited; 100% bypassed when self-hosted), enabling full feature parity across paid plans while scaling cleanly on volume, catalog size, seats, custom domains, storage, throughput, and audit retention.
   - **Layer 2 — Anti-Abuse Safety Ceilings:** Protects compute, storage, database, and outbound side effects (`testCredentialsMonthly`, `maxConcurrentBatches`, `rerendersPerDay`, `dsarExportsPerDay`, `signingKeys`, `stagedRosters`, `emailsPerDay`, `webhookDeliveriesPerDay`, per-file upload caps, `MAX_FREE_ORGS_PER_USER`, and unauthenticated/learner caps) with per-plan overrides in `billing-plans.json` on Cloud and generous env-overridable defaults when self-hosted.
2. **Atomic Per-Organization Storage Accounting (`storageUsedBytes`):**
   - Track exact storage footprint per organization across uploaded design backgrounds, org logos, roster files, batch payload/error manifests, rendered PDF/PNG/SVG/OG artifacts, and GDPR DSAR archives via `OrgStorageAccountingService` + `StorageObjectStat`, backed by nightly Prisma `groupBy` reconciliation in `MaintenanceCleanupService` (zero raw SQL, Law #4).
3. **Graceful Over-Quota Downgrades, Clean `402`/`429` Semantics & Observability Signals:**
   - Downgrading or canceling a paid subscription **never deletes data and never breaks verification or public portals** for already-issued credentials; only new creations/issuances exceeding the downgraded limit fail with `HTTP 402 PLAN_LIMIT_EXCEEDED`, while velocity and concurrency caps fail with `HTTP 429 RATE_LIMIT_EXCEEDED` / `SAFETY_LIMIT_EXCEEDED` + `Retry-After` + `X-RateLimit-Reset`.
   - Emit structured `WARN` JSON logs + Prometheus counter `credify_quota_rejections_total{code,metric}` on quota/safety rejections so downstream cloud monitoring can alert on abuse bursts without polluting `ERROR`/`5xx` alerts.
4. **Manual Operator Abuse Kill-Switch:**
   - Add `suspendedAt` + `suspensionReason` (plus optional `quarantinePublicPortal` on `Organization`) with `apps/commands` CLI controls enforced uniformly across auth, OAuth, API keys, MCP, LMS/LTI, direct public asset routes, and non-retryable Temporal activities.

---

## 2. Explicit Non-Goals

- Automatically deleting tenant data, revoking issued credentials, or auto-deactivating existing `CustomDomain`s upon subscription cancellation or downgrade (`CONSTITUTION.md` Law #5).
- Hardcoding commercial Cloud plan numbers in `KobiBuilds/credify` source code (all commercial values live strictly in operator-supplied `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`).
- Implementing email verification, Cloudflare Turnstile, or bounce/complaint suppression (scoped to [`F036`](./F036-trust-email-verification-turnstile-and-deliverability.md)).
- Building a web-based super-admin panel UI (operator suspension and overrides remain CLI-first in `apps/commands`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (named migration `f035_universal_quotas_storage_and_suspension`).

### 3.1 Model Additions

1. **`Organization`** (`organizations`):
   - `storageUsedBytes BigInt @default(0) @map("storage_used_bytes")` — atomic byte counter across all org-owned storage objects.
   - `periodTestCredentialsIssued Int @default(0) @map("period_test_credentials_issued")` — counter for `isTest: true` credentials and endorsements in the rolling 30-day test window.
   - `testPeriodStart DateTime? @map("test_period_start")` — start of the current uniform 30-day rolling test issuance window (used uniformly across both Free and paid orgs).
   - `suspendedAt DateTime? @map("suspended_at")` — operator abuse kill-switch timestamp.
   - `suspensionReason String? @map("suspension_reason")` — internal operator reason (NEVER returned in public/portal selects or DTOs).
   - `quarantinePublicPortal Boolean @default(false) @map("quarantine_public_portal")` — optional phishing quarantine flag; when `true`, `/c/<code>` renders a neutral `"Unavailable — Under Review"` notice AND direct public asset routes are quarantined while cryptographic JSON-LD, DID, status-list, and `/api/verify` endpoints stay `200` (`Law #5`).
   - Add index `@@index([suspendedAt])`.
2. **`User`** (`users`):
   - `suspendedAt DateTime? @map("suspended_at")`
   - `suspensionReason String? @map("suspension_reason")` (internal only — never in `USER_PUBLIC_SELECT`).
   - Add index `@@index([suspendedAt])`.
3. **`StorageObjectStat`** (`@@map("storage_object_stats")`):
   - `storageKey String @id @map("storage_key")`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `sizeBytes BigInt @map("size_bytes")`
   - `category String` (`"design_bg" | "org_logo" | "roster" | "artifact" | "dsar_export" | "batch"`)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `@@index([organizationId, category])`
   - Tracks exact size per key (deterministic decrements without object-storage `HEAD` round-trips) and enables zero-raw-SQL nightly reconciliation via `prisma.storageObjectStat.groupBy`.
4. **Explicit `select` Projections & `BigInt` Serialization Safety (`Law #4`):**
   - Include `suspendedAt` in internal auth/org context selects; strictly exclude `suspensionReason` from `USER_PUBLIC_SELECT`, `ORGANIZATION_PUBLIC_SELECT`, and `ORGANIZATION_PORTAL_SELECT`.
   - Every repository, DTO mapper, and CLI output converts `storageUsedBytes` via `Number(row.storageUsedBytes)` (`storageUsedBytes: number`, `storageUsedMb: number`) — never passing raw `BigInt` into `JSON.stringify` or Express serializers.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Complete 25-Dimension Unified Org Quota & Safety Matrix (`@credify/helpers` `PLAN_QUOTA_KEYS`)

Extends `F034`'s 7 base keys to all **25** `PLAN_QUOTA_KEYS`:

- **Layer-1 vs. Layer-2 Error Precedence Rule:** When `BILLING_ENABLED === "true"` and a dimension defines a non-null commercial plan limit in `billing-plans.json` (and/or `planOverridesJson`), breaching that commercial limit returns `HTTP 402 PLAN_LIMIT_EXCEEDED` (except per-minute throughput limits `#23`–`#24`, which always return `HTTP 429 RATE_LIMIT_EXCEEDED + Retry-After`). When the commercial limit is omitted/`null` (or when `BILLING_ENABLED !== "true"` self-hosted) and an active Layer-2 safety ceiling is breached, return `HTTP 429 SAFETY_LIMIT_EXCEEDED + Retry-After` (or `429 RATE_LIMIT_EXCEEDED` for `#23`–`#24`). For `#5 maxBatchSize`, exceeding the commercial plan limit returns `402 PLAN_LIMIT_EXCEEDED`, while exceeding the hard transport surface cap (`500` `/v1/credentials/batch`, `100` MCP direct batch, `5000` roster dispatch) returns `400`.
- **`PlanGateGuard` Test-Mode & Self-Hosted Safety Routing:** Remove the early `if (!this.billingService.isBillingEnabled()) return true;` short-circuit in `PlanGateGuard` so `assertPlanLimit` applies Layer-1 vs. Layer-2 precedence consistently (unlimited commercial quotas + active env-overridable safety ceilings when self-hosted). Strip `isTest*` checks from the 4 existing `@RequiresPlanLimit` `skipWhen` predicates (`v1-credentials.controller.ts`, `endorsements.controller.ts`, `v1-endorsements.controller.ts`) while keeping `dry_run === "true"` and `externalId` dedup skips intact so `isTest === true` / `apiKeyMode === "TEST"` routes to `testCredentialsMonthly`. Add atomic `reserveTestCredentialsQuota` across `CredentialsService`, `B2bCredentialsService`, `EndorsementsService`, `RosterPreflightService.dispatchPreflight`, and `LmsConnectorService`.

| # | Quota Key | Category | Layer | Exact Enforcement Point(s) | HTTP Error / Async Action | Self-Hosted Default |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `monthlyIssued` | Issuance | Commercial | `Credentials`, `V1Credentials`, `Endorsements`, `LMS`, `Rosters` (`isTest=false`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 2 | `annualIssued` | Issuance | Commercial | Same as `#1` | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 3 | `activeHosted` | Issuance | Commercial | Same as `#1` (counts `ACTIVE` + `SUSPENDED` + future `validFrom` per `F032`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 4 | `testCredentialsMonthly` | Issuance/Safety | Both | `PlanGateGuard` (`isTest=true` / `apiKeyMode="TEST"`, keeping `dry_run=true` skipped) + `reserveTestCredentialsQuota` across `Credentials`, `B2bCredentials`, `Endorsements`, `RosterPreflightService.dispatchPreflight`, `LmsConnectorService`; rolling 30d `testPeriodStart` | `402` (plan quota) / `429` (safety ceiling) | Unlimited (or `SAFETY_TEST_CREDENTIALS_MONTHLY`) |
| 5 | `maxBatchSize` | Compute/Safety | Both | `Math.min(effectiveMaxBatchSize, surfaceCap)` (`500` `/v1/credentials/batch`, `100` MCP direct batch, `5000` roster dispatch) | `402` (plan) / `400` (hard surface cap) | `5000` (`SAFETY_MAX_BATCH_SIZE`) |
| 6 | `maxConcurrentBatches` | Compute/Safety | Safety | `IssuanceBatch` enqueue (`QUEUED`/`PROCESSING` count per org) | `429 SAFETY_LIMIT_EXCEEDED + Retry-After` | `10` (`SAFETY_MAX_CONCURRENT_BATCHES`) |
| 7 | `rerendersPerDay` | Compute/Safety | Safety | `POST .../re-render`, `PATCH .../credentials/:id`, MCP `update_credential`, `AsyncJobsService.retryFailedRenderJob` | `429 SAFETY_LIMIT_EXCEEDED + Retry-After` | `1000` (`SAFETY_RERENDERS_PER_DAY`) |
| 8 | `dsarExportsPerDay` | Compute/Safety | Safety | `POST /orgs/current/privacy/dsar/export` | `429 SAFETY_LIMIT_EXCEEDED + Retry-After` | `20` (`SAFETY_DSAR_EXPORTS_PER_DAY`) |
| 9 | `designs` | Catalog | Commercial | `POST /designs`, `POST /v1/designs` (org-wide active `deletedAt: null`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 10 | `achievements` | Catalog | Commercial | `POST /achievements`, `POST /v1/achievements` (org-wide active `deletedAt: null`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 11 | `workspaces` | Org Scale | Commercial | `POST /workspaces` (org-wide active `deletedAt: null`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 12 | `members` | Org Scale | Commercial | `POST /orgs/current/invites` & `AuthService.applyJitOrganizationJoin` (active members + pending invites) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 13 | `customDomains` | White-Label | Commercial | `POST /orgs/current/domains` (org-wide active `deletedAt: null`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 14 | `apiKeys` | Integrations | Commercial/Safety | `POST /api-keys` (org-wide active `revokedAt: null`) | `402` (plan) / `429` (safety) | `200` (`SAFETY_MAX_API_KEYS`) |
| 15 | `webhooks` | Integrations | Commercial/Safety | `POST /webhooks`, `POST /v1/webhooks` (org-wide active `deletedAt: null`) | `402` (plan) / `429` (safety) | `100` (`SAFETY_MAX_WEBHOOKS`) |
| 16 | `lmsRegistrations` | Integrations | Commercial | `POST /lms/registrations` (org-wide active `deletedAt: null`) | `402 PLAN_LIMIT_EXCEEDED` | Unlimited |
| 17 | `lmsCourseRules` | Integrations | Commercial/Safety | `LmsConnectorService.createCourseRule` (covers both `POST /lms/rules` and LTI Deep Linking `POST /api/lti/deep-link/complete`) | `402` (plan) / `429` (safety) | `500` (`SAFETY_MAX_LMS_RULES`) |
| 18 | `signingKeys` | Crypto/Safety | Safety | `POST /orgs/current/keys/rotate` & `POST /orgs/current/keys/import` (counts non-revoked keys; **exempts emergency `POST /orgs/current/keys/:keyId/revoke` auto-replacement!**) | `429 SAFETY_LIMIT_EXCEEDED` | `20` (`SAFETY_MAX_SIGNING_KEYS`) |
| 19 | `stagedRosters` | Storage/Safety | Safety | `POST /v1/rosters/preflight` (active `STAGED` count per org) | `429 SAFETY_LIMIT_EXCEEDED` | `25` (`SAFETY_MAX_STAGED_ROSTERS`) |
| 20 | `storageMb` | Storage | Commercial/Safety | `OrgStorageAccountingService` on all uploads/DSAR exports | `402` (plan) / `429` (safety) | Unlimited (or `SAFETY_MAX_STORAGE_MB`) |
| 21 | `emailsPerDay` | Side-Effect | Safety | `EmailService.sendForOrganization`, `OrgInvitesService` (pass `organizationId` to `AuthMailerPort.sendOrgInviteEmail`), `OrgEmailService.testSmtpConfig` | Sync: `429 + Retry-After`; Async Temporal: clean non-retryable skip + `AsyncJob` event | `10000` (`SAFETY_EMAILS_PER_DAY`) |
| 22 | `webhookDeliveriesPerDay` | Side-Effect | Safety | `WebhooksService.enqueueDeliveriesForEvent` & `replayDelivery` | Sync replay: `429 + Retry-After`; Async enqueue: mark skipped + `AuditLog` (never fails credential issuance) | `50000` (`SAFETY_WEBHOOK_DELIVERIES_PER_DAY`) |
| 23 | `apiRateLimitPerMin` | Throughput | Both | `/api/v1/*` (`OrgRateLimitGuard` via Redis) | `429 RATE_LIMIT_EXCEEDED + Retry-After` | `1200` (`SAFETY_API_RATE_LIMIT_PER_MIN`) |
| 24 | `mcpRateLimitPerMin` | Throughput | Both | `/api/mcp` (`OrgRateLimitGuard` charging JSON-RPC batch weight `chargeAdditionalBatchTokens`, replacing hardcoded `180/min` IP limit with generous pre-auth IP ceiling `SAFETY_MCP_IP_RATE_LIMIT_PER_MIN=1200`) | `429 RATE_LIMIT_EXCEEDED + Retry-After` | `600` (`SAFETY_MCP_RATE_LIMIT_PER_MIN`) |
| 25 | `auditLogRetentionDays` | Governance | Commercial | `MaintenanceCleanupService` per-org sweep | *(Retention policy)* | Infinite (unless `RETENTION_AUDIT_LOG_DAYS` set) |

### 4.2 Cross-Org, Upload & Unauthenticated Safety Ceilings (`ConfigurationChecker` + `.env.example`)

All env vars below are validated in `ConfigurationChecker` with placeholder/default documentation in `.env.example`:
- **`MAX_FREE_ORGS_PER_USER`** (default `1` when `BILLING_ENABLED === "true"`; bypassed when `BILLING_ENABLED !== "true"`):
  - Inside `OrganizationsService.createOrganization`, acquire a Prisma transaction row lock on `User` (`tx.user.update({ where: { id: userId }, data: { updatedAt: new Date() }, select: { id: true } })`) to prevent concurrent-request races, count active orgs where `userId` is `OWNER` and `planKey === defaultPlanKey`, and reject with `402 PLAN_LIMIT_EXCEEDED` (`metric: "freeOrganizationsPerUser"`). Users with paid orgs can create additional paid orgs cleanly.
- **Per-File Upload Size Caps (Aligned with Express / Multer Limits):**
  - `MAX_UPLOAD_DESIGN_BYTES` (default `5 MiB`, matching `designs.service.ts:55`; Express JSON body cap on `/api/designs` & `/api/v1/designs` computed dynamically as `Math.min(16 * 1024 * 1024, Math.ceil(MAX_UPLOAD_DESIGN_BYTES * 1.5))` so Base64 payloads up to `MAX_UPLOAD_DESIGN_BYTES` never falsely hit Express `413`!).
  - `MAX_UPLOAD_LOGO_BYTES` (default `2 MiB`; Express JSON body cap on `/api/orgs/current/branding/logo` computed dynamically as `Math.min(8 * 1024 * 1024, Math.ceil(MAX_UPLOAD_LOGO_BYTES * 1.5))`).
  - `MAX_UPLOAD_ROSTER_BYTES` (default `10 MiB`; `V1RostersController` uses a dynamic Multer interceptor/factory reading `MAX_UPLOAD_ROSTER_BYTES` at runtime rather than a static module-load constant, `roster-file.parser.ts` enforces `MAX_UPLOAD_ROSTER_BYTES`, and Express JSON body cap on `/api/v1/rosters/preflight` is computed dynamically from `MAX_UPLOAD_ROSTER_BYTES`).
- **Public / Learner Safety Caps:**
  - `MAX_LEARNER_EXTERNAL_CREDENTIALS` (default `250` active rows per `LearnerProfile`): enforced in `Obv3HostApiService.upsertCredential` **strictly on new inserts** (never blocking `200 OK` updates of an existing `credentialUri`), throwing `Obv3ApiException(HttpStatus.TOO_MANY_REQUESTS, ...)` (`Obv3ApiExceptionFilter` 1EdTech `imsx_statusInfo`).
  - `MAX_OAUTH_DCR_CLIENTS_PER_IP_DAY` (default `20` per IP / 24h across `/api/oauth/register` and **`/ims/ob/v3p0/oauth/register`** — note `/ims/ob/v3p0/*` has no `/api` prefix!; returns `HTTP 429 + Retry-After` with RFC 6749 error shape `{ error: "temporarily_unavailable", error_description: "..." }`).
  - `TRY_PLAYGROUND_RENDERS_PER_IP_MIN` (default `15` per IP / min; registered & validated in `F035`, enforced on `/api/public/playground/preview` in `F037`).

### 4.3 Error Contracts, CORS Headers & Observability Signals

- **Commercial Plan Quota Error (`HTTP 402`):**
  `{ statusCode: 402, code: "PLAN_LIMIT_EXCEEDED", message, metric, planKey, currentUsage, requestedDelta, effectiveLimit, upgradeUrl: "/billing" }`.
- **Velocity / Concurrency Safety Error (`HTTP 429` + `Retry-After`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`):**
  `{ statusCode: 429, code: "RATE_LIMIT_EXCEEDED" | "SAFETY_LIMIT_EXCEEDED", message, metric, currentUsage, effectiveLimit, retryAfterSeconds }`.
- Extend `RateLimitResult` in `RateLimiterService` with `resetAtUnix: number` and add `"X-RateLimit-Reset"` to both `COOKIE_FREE_CORS_EXPOSED_HEADERS` and `CREDENTIALED_CORS_EXPOSED_HEADERS` in `app.bootstrap.ts`.
- **Observability Contract:** Whenever `PLAN_LIMIT_EXCEEDED`, `SAFETY_LIMIT_EXCEEDED`, or `RATE_LIMIT_EXCEEDED` fires, increment Prometheus counter `credify_quota_rejections_total{code,metric}` (`MetricsService`) AND emit a structured `WARN` JSON log containing `{ errorCode, metric, httpStatus, organizationId }` (never `ERROR`, preserving `http_5xx` alert purity).

### 4.4 Storage Accounting (`OrgStorageAccountingService`) & Maintenance Cron

- **`OrgStorageAccountingService`** wraps all org-scoped `StorageService.upload` and `StorageService.delete` calls (`design_bg`, `org_logo`, `roster`, `artifact`, `dsar_export`, `batch` — including `B2bCredentialsService` `batches/<orgId>/<batchId>/{items,errors}.json` and `AsyncJobsService.retryFailedBatchJob`):
  - Pre-checks `storageUsedBytes + nextSizeBytes <= effectiveStorageMb * 1024 * 1024` before user-initiated writes (`402 PLAN_LIMIT_EXCEEDED`).
  - Upserts `StorageObjectStat` and atomically updates `Organization.storageUsedBytes` (`delta = newSize - oldSize`, clamped `>= 0n`).
  - When `CredentialArtifactService` writes a new re-render revision (`r${revision}/...`), deletes the superseded `r${revision - 1}/...` keys via `OrgStorageAccountingService` after committing the new DB keys so re-renders never leak storage bytes.
  - Routes `MaintenanceCleanupService` deletions of expired `RosterPreflight` and DSAR export files through `OrgStorageAccountingService`.
- **`MaintenanceCleanupService` additions** (extending `MaintenanceCleanupResultDto` with `testCredentialsPruned`, `testArtifactsDeleted`, `storageOrgsReconciled`, `orgAuditLogsDeleted`):
  1. **30-Day `isTest: true` Credential Auto-Prune (`TEST_CREDENTIAL_RETENTION_DAYS`, default `30` when `BILLING_ENABLED=true`, `0` disabled when self-hosted unless configured):** Deletes `IssuedCredential` rows where **`isTest = true`** and `createdAt < now - retentionDays`, deleting all 6 artifact keys via `OrgStorageAccountingService` first. Explicitly updates `MaintenanceCleanupService`'s Law #5 safety docstring & unit tests to codify this strict `isTest: true`-only exception while guaranteeing `isTest: false` live credentials are NEVER touched.
  2. **Per-Organization `auditLogRetentionDays` Sweep:** When `BILLING_ENABLED === "true"`, prunes expired `AuditLog` rows per org's effective `auditLogRetentionDays` in bounded batches.
  3. **Nightly `storageUsedBytes` Reconciliation (Zero Raw SQL, `Law #4`):** Uses Prisma's typed `prisma.storageObjectStat.groupBy({ by: ["organizationId"], _sum: { sizeBytes: true } })`, updates drifted organizations, and explicitly resets `storageUsedBytes = 0n` for any org with `storageUsedBytes > 0n` absent from the grouped result.

### 4.5 Graceful Over-Quota Downgrade Behavior

- Runs across **all** downgrade paths (`handleSubscriptionDeletedTx` AND `handleSubscriptionUpsertTx` when `subStatus === "canceled" | "unpaid"` or when switching to a lower-limit paid plan):
  - NEVER deletes existing resources and NEVER deactivates active `CustomDomain`s or breaks `/c/<code>` verification.
  - Emits `AuditLog` (`billing.downgraded_over_quota`) + post-commit informational email to active `OWNER`s listing `overQuotaMetrics` (noting excess active custom domains remain online for existing learners as an informational courtesy in `v1.0.0`, while new creations above quota return `402`).
  - `GET /api/orgs/current/billing` exposes `overQuotaMetrics: string[]`.

### 4.6 Complete Operator Suspension Kill-Switch & Portal Quarantine (`apps/commands` + All Surfaces)

Register 6 new `AUDIT_ACTIONS` constants in `libraries/helpers/src/contracts/governance.contracts.ts`: `BILLING_DOWNGRADED_OVER_QUOTA`, `WEBHOOK_DELIVERY_RATE_LIMITED`, `ORG_SUSPENDED`, `ORG_UNSUSPENDED`, `USER_SUSPENDED`, `USER_UNSUSPENDED`.

- **Auth, OAuth, API, MCP & LMS/LTI Enforcement:**
  1. `JwtAuthGuard`, `CombinedAuthGuard`, `OrgContextGuard`, and `ApiKeysService.authenticateBearerToken`: reject `user.suspendedAt !== null` (`403 USER_SUSPENDED`) and `organization.suspendedAt !== null` (`403 ORGANIZATION_SUSPENDED`) — ensuring API-key auth across both `/api/v1/*` and `/api/mcp` fails immediately with `403` when an org is suspended.
  2. `McpAuthGuard` AND `McpOAuthService.authenticateAccessToken`: check both `user.suspendedAt !== null` (`403 USER_SUSPENDED`) and `organization.suspendedAt !== null` (`403 ORGANIZATION_SUSPENDED`), and explicitly rethrow `ForbiddenException` out of BOTH `McpOAuthService.authenticateAccessToken`'s `catch` block and `McpAuthGuard`'s `catch` block so `403` is NEVER swallowed and converted into `401`!
  3. `AuthService`: reject `user.suspendedAt !== null` (`403 USER_SUSPENDED`) in `login`, `refresh`, `completeOAuthCallback`, `forgotPassword`, and `resetPassword`.
  4. `McpOAuthService`: reject suspended `User` or `Organization` in `submitAuthorizeDecision`, `exchangeAuthorizationCode`, and `exchangeRefreshToken` — throwing `McpOAuthProtocolException("access_denied", ..., HttpStatus.FORBIDDEN)` on `/api/oauth/token` so `OAuthProtocolExceptionFilter` never maps suspension to `{ error: "server_error" }`.
  5. `LmsConnectorService`: check `organization.suspendedAt === null` in `handleLtiLaunch` (renders neutral status HTML) and `handleCompletionWebhook` (returns structured non-throwing failure per `Law #8`).
- **Temporal Worker Non-Retryable Halt (`apps/orchestrator`):**
  - Domain services in `libraries/server` (`sendCredentialEmail`, `enqueueDeliveriesForEvent`, `deliverAttempt`, `renderAndBakeCredential`, `signSingleBatchItem`) check `organization.suspendedAt === null` and return a clean skipped outcome or throw a framework-neutral `OrganizationSuspendedError`, which `apps/orchestrator/src/activities/*` (`sendCredentialEmailV1`, `renderAndBakeCredentialV1`, `signSingleBatchItemV1`, etc.) catches and translates into `ApplicationFailure.nonRetryable("ORGANIZATION_SUSPENDED")` so in-flight workflows halt immediately with zero retry storms.
- **Public Portal Quarantine (`organization.quarantinePublicPortal === true`):**
  - `/c/<code>` renders a neutral `"Unavailable — Under Review"` notice without issuer artwork.
  - Direct public visual/binary routes (`GET /api/public/credentials/:id/{preview,og-image,download}`, `GET /api/public/credentials/:id/wallet/{apple,google}`, `GET /api/public/orgs/:orgId/logo`, `GET /api/public/designs/:id/emblem.png`, `GET /api/public/achievements/:id/image`, AND `GET /api/storage/public/*` for `public/orgs/<orgId>/...` and `public/designs/<orgId>/...` assets in `StorageController`) return `451 CREDENTIAL_PORTAL_QUARANTINED`.
  - Cryptographic & JSON-LD audit endpoints (`GET /api/public/credentials/:id` JSON-LD, `GET /api/public/achievements/:id` JSON-LD, `/.well-known/did.json`, `/orgs/:orgId/did.json`, `/orgs/:orgId/status-lists/:listId`, `POST /api/verify`) continue returning `200` (`Law #5`).
- **CLI Commands (`apps/commands`, audit-logged `actorType: SYSTEM`):**
  - `org:suspend <orgId> --reason <text> [--quarantine-portal]`
  - `org:unsuspend <orgId>`
  - `user:suspend <usrId> --reason <text>` (immediately revokes active `RefreshToken`s, `McpOAuthToken`s, and `McpSessionService` sessions)
  - `user:unsuspend <usrId>`

### 4.7 Frontend `/billing`, MCP Error Mapping & MIT SDK Parity

- **`/billing` UI (`apps/frontend` + `libraries/react-shared`):**
  - Render primary commercial quotas (`monthlyIssued`, `annualIssued`, `activeHosted`, `designs`, `achievements`, `workspaces`, `members`, `customDomains`, `storageMb`) as clean progress bars (only non-null configured limits or active usage).
  - Group secondary operational/safety quotas (`testCredentialsMonthly`, `maxBatchSize`, `maxConcurrentBatches`, `apiKeys`, `webhooks`, `lmsRegistrations`, `lmsCourseRules`, `signingKeys`, `stagedRosters`, `emailsPerDay`, `webhookDeliveriesPerDay`, `rerendersPerDay`, `dsarExportsPerDay`, `apiRateLimitPerMin`, `mcpRateLimitPerMin`, `auditLogRetentionDays`) inside an accessible collapsible **"Technical & Safety Limits"** disclosure panel.
  - Render an `"Over Quota — Read-Only for New Items"` warning banner whenever `overQuotaMetrics.length > 0`.
- **MCP Error Mapper (`mcp-server.service.ts`):** Map `429` to `RATE_LIMIT_EXCEEDED` / `SAFETY_LIMIT_EXCEEDED` and distinguish `402 PLAN_ENTITLEMENT_REQUIRED` vs. `402 PLAN_LIMIT_EXCEEDED`.
- **MIT SDK (`sdks/sdk`, `Law #2`):**
  - Export `PlanLimitExceededError` (HTTP `402`, extends `CredifyApiError`, exposes `metric`, `currentUsage`, `effectiveLimit`, `upgradeUrl`) and `RateLimitExceededError` (HTTP `429`, extends `CredifyApiError`, exposes `metric`, `retryAfterSeconds`).
  - Update `sdks/sdk/src/client.ts`: read `parsedBody?.code` before `parsedBody?.error`, and cap automatic `429` retry strictly to `code === "RATE_LIMIT_EXCEEDED"` with `retryAfterSeconds <= 60` (throwing `RateLimitExceededError` immediately for daily `SAFETY_LIMIT_EXCEEDED` so clients never sleep for hours!).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Redis Resilience:** Uses `RateLimiterService`'s existing Redis fixed-window counter with bounded in-memory fixed-window fallback (`DEFAULT_MAX_MEMORY_BUCKETS = 10_000`) when Redis is briefly unreachable so safety caps remain enforced without unbounded memory growth.
- **Tenant Isolation:** Every Redis quota/rate key is prefixed `org:<orgId>:<metric>:<window>` (never cross-tenant); unauthenticated IP keys are strictly scoped to DCR and playground endpoints.
- **Emergency Key Revocation Safety:** `signingKeys` cap counts only non-revoked keys and explicitly exempts emergency key revocation auto-replacement so compromised signing keys can always be rotated out immediately.

---

## 6. Acceptance Criteria

- `AC-1`: All **25** org dimensions in Section 4.1 are enforced across their exact routes/services/workers; commercial violations return `402 PLAN_LIMIT_EXCEEDED` with `{ metric, planKey, currentUsage, effectiveLimit, upgradeUrl }`, velocity/concurrency violations return `429` with `Retry-After` & `X-RateLimit-Reset` (CORS-exposed), and rejections increment `credify_quota_rejections_total` + emit structured `WARN` logs.
- `AC-2`: When `BILLING_ENABLED !== "true"`, all commercial quotas resolve to unlimited (`null`) while env-overridable safety ceilings remain active at generous host-protecting defaults.
- `AC-3`: Under `BILLING_ENABLED=true` with `MAX_FREE_ORGS_PER_USER=1`, parallel `POST /api/orgs` requests are serialized by a Prisma `User` row lock and only 1 Free org succeeds (`402` on the 2nd); upgrading the first org permits creating another org.
- `AC-4`: `isTest: true` issuance is bounded by `testCredentialsMonthly` (rolling 30d `testPeriodStart`), and `MaintenanceCleanupService` prunes `isTest: true` credentials + all 6 artifact keys older than `TEST_CREDENTIAL_RETENTION_DAYS` while never touching `isTest: false` credentials.
- `AC-5`: `OrgStorageAccountingService` tracks `design_bg`, `org_logo`, `roster`, `artifact`, `dsar_export`, and `batch` objects via `StorageService.upload`/`delete`, removes superseded re-render revisions, enforces `storageMb` (`402` / `429`), and reconciles drift nightly via zero-raw-SQL Prisma `groupBy` (including resetting zero-object orgs to `0n`).
- `AC-6`: Downgrading an org via subscription deletion OR plan-tier update preserves all existing resources and keeps `/c/<code>` `200 VALID`, populates `overQuotaMetrics`, logs `billing.downgraded_over_quota`, and blocks only new creations above the downgraded cap (`402`).
- `AC-7`: `org:suspend` and `user:suspend` immediately block dashboard auth (`login`/`refresh`/OAuth/reset), `/v1` API keys, MCP (`McpAuthGuard` returning `403`, never `401`, + `/oauth/token`), LMS/LTI (no-throw), and halt in-flight Temporal activities non-retryably; `--quarantine-portal` quarantines `/c/<code>` + direct `/preview`/`/og-image`/`/download`/`/wallet/*`/`/logo`/`/designs/:id/emblem.png`/`/achievements/:id/image`/`/api/storage/public/*` (`451`) while keeping JSON-LD/DID/status-lists/`/api/verify` `200`.
- `AC-8`: `/billing` renders commercial progress bars, over-quota warnings, and collapsible `"Technical & Safety Limits"`; `@credify/sdk` throws typed `PlanLimitExceededError` (`402`) and `RateLimitExceededError` (`429`) without sleeping on daily safety caps.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/commands test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
