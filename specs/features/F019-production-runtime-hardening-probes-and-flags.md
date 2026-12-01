---
id: F019
title: Production Runtime Hardening, Health/Readiness Probes, Graceful Shutdown, Security Headers, Public Rate Limiting & Runtime Feature Flags
milestone: M4
wedge: Core / Cloud
license_zone: AGPL-3.0
status: in-progress
depends_on: [F018]
---

# F019 — Production Runtime Hardening, Health/Readiness Probes, Graceful Shutdown, Security Headers, Public Rate Limiting & Runtime Feature Flags

## 1. Objective & Market Link

Prepare Credify's core runtime apps (`apps/backend`, `apps/orchestrator`, `apps/frontend`, and `apps/commands`) for zero-downtime production deployments across both Credify Cloud (`ADR-009` Smart-Hybrid GCE Docker Compose → Stage 3 GKE Autopilot) and self-hosted deployments (`CONSTITUTION.md` Law #3):

- **Hardened Multi-Stage Non-Root Dockerfiles + `@credify/commands` Ops Image:** Upgrade `apps/{backend,orchestrator,frontend}/Dockerfile` from single-stage root builds to multi-stage `node:24-bookworm-slim` non-root (`USER node`) images with `curl`-free Node `fetch` `HEALTHCHECK` instructions (properly packaging Next.js `output: "standalone"` + `.next/static` + `HOSTNAME="0.0.0.0"` in `apps/frontend`), and add `apps/commands/Dockerfile` for atomic pre-deploy `config:check`, `prisma migrate deploy`, `seed.js`, `billing:sync-meters`, and `flags:*` runs.
- **Liveness vs. Readiness Probes & Graceful Shutdown:** Separate process liveness (`/api/health/live`, `/health/live`) from real dependency readiness (`/api/health/ready`, `/health/ready`) covering PostgreSQL (via `SystemMetaRepository.ping()` — zero raw SQL per Law #4), Redis, Temporal gRPC, Encryption, and Storage; bypass host classification in `apps/frontend/src/proxy.ts` for `/api/health`; enable `app.enableShutdownHooks()`, `SIGTERM` drain, and `server.closeIdleConnections()` in `apps/backend`.
- **Defense-in-Depth HTTP Security & Complete Public Rate Limiting:** Enforce strict HTTP security headers (disabling `x-powered-by`, setting `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`, and `X-Frame-Options` while explicitly preserving LTI 1.3 iframe launch/login/deep-link and `/c/:id?embed=1` routes), add `X-RateLimit-Limit` / `X-RateLimit-Remaining` headers and `RATE_LIMIT_MULTIPLIER` to `AuthRateLimitGuard`, and cover the remaining unprotected public endpoints (`GET /api/public/credentials/:id`, `DidController`, `StatusListsController`, `LtiWellKnownController`, `StorageController`) without loosening any existing limits.
- **Runtime Feature Flags & Maintenance Mode:** Provide safe, live operational kill-switches (`maintenance_mode`, `batch_ingestion_enabled`, `public_registration_enabled`, `mcp_transport_enabled`, `lms_auto_issuance_enabled`, `wallet_passes_enabled`) backed by the existing `SystemMeta` table + 5s cache and manageable via `@credify/commands`, while keeping public credential verification read-available during maintenance (`CONSTITUTION.md` Law #5) and upholding Webhook No-Throw Discipline (`Law #8`).

---

## 2. Explicit Non-Goals

- Adding OpenTelemetry, Prometheus `/metrics`, or Sentry SDK instrumentation (owned by `F021`).
- Adding GCP Cloud KMS or GCS providers (owned by `F020`).
- Adding a web UI admin super-panel for toggling global system flags (Stage 1 operator control is via `apps/commands` CLI + environment variable overrides).
- Bundling `temporal-sql-tool` or running `var/docker/init-temporal-db.sh` inside `apps/commands/Dockerfile` (Temporal schema initialization remains on the dedicated `temporalio/admin-tools` one-shot container per `ADR-005` and `docker-compose.cloud.yml`).
- Modifying `var/docker/Dockerfile.allinone` behavior in ways that break `F018` Coolify/Railway/Portainer templates.
- Introducing any third-party UI libraries (`CONSTITUTION.md` Law #10).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

- Runtime feature flags reuse the existing `SystemMeta` model (`libraries/server/src/database/prisma/schema.prisma`, `@@map("system_meta")`, `key String @id`, `value String`, `updatedAt DateTime @updatedAt`) using namespaced keys `flag:<RuntimeFlagKey>` (e.g., `flag:maintenance_mode`).
- `SystemMeta` stores no secrets or PII. `SystemMetaRepository` uses explicit `select: { key: true, value: true, updatedAt: true }` projections on all returning queries (`Law #4`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`libraries/helpers/src/contracts/runtime.contracts.ts`)

Export zero-dependency AGPL contract types consumed by `@credify/server`, `@credify/backend`, `@credify/commands`, and `@credify/react-shared`:

```ts
export type HealthComponentStatus = "ok" | "degraded" | "error" | "skipped";

export interface DependencyHealthCheck {
  status: HealthComponentStatus;
  latencyMs: number;
  detail?: string;
}

export interface ReadinessResponse {
  status: "ok" | "degraded";
  service: "credify-backend" | "credify-orchestrator";
  version: string;
  timestamp: string;
  draining: boolean;
  checks: {
    database?: DependencyHealthCheck;
    redis?: DependencyHealthCheck;
    temporal?: DependencyHealthCheck;
    encryption?: DependencyHealthCheck;
    storage?: DependencyHealthCheck;
  };
}

export const RUNTIME_FLAG_KEYS = [
  "maintenance_mode",
  "batch_ingestion_enabled",
  "public_registration_enabled",
  "mcp_transport_enabled",
  "lms_auto_issuance_enabled",
  "wallet_passes_enabled",
] as const;

export type RuntimeFlagKey = (typeof RUNTIME_FLAG_KEYS)[number];
export type RuntimeFlagsSnapshot = Record<RuntimeFlagKey, boolean>;
```

### 4.2 Health & Readiness Services, Probes and Graceful Shutdown

1. **Repository, Provider & Infra Health Methods (`libraries/server`):**
   - `SystemMetaRepository` (`libraries/server/src/database/repositories/system-meta.repository.ts`): add `ping(): Promise<void>` executing `await this.prisma.systemMeta.findFirst({ select: { key: true } })` (pure Prisma 7 typed query — zero raw SQL per `Law #4`).
   - `EncryptionService` (`libraries/server/src/providers/encryption/encryption.service.ts`): expose public `async verifyHealth(): Promise<void>` delegating to `this.providerManager.getActiveProvider().verifyHealth()` (reused by both `onModuleInit()` and `HealthProbeService`).
   - `StorageProvider` (`libraries/server/src/providers/storage/storage-provider.interface.ts`): add `verifyHealth(): Promise<void>`:
     - `LocalStorageProvider.verifyHealth()`: validates the configured upload root without mutating the filesystem on GET probes — verifies via `fs.lstat` that the directory exists and is a non-symlink directory, and checks `fs.access(root, R_OK | W_OK)` (creating the root directory only during `onModuleInit()` / `upload()`).
     - `S3StorageProvider.verifyHealth()`: validates `S3_BUCKET`/`S3_REGION`/credentials and executes `HeadBucketCommand({ Bucket })` via the S3 client (honoring `setTestingOverrides` in tests).
     - Expose `StorageService.verifyHealth()`.
   - `RateLimiterService` (`libraries/server/src/domains/auth/rate-limiter.service.ts`):
     - Replace the 10-attempt terminal `retryStrategy` cutoff with a capped exponential backoff (`Math.min(times * 500, 15_000)`) so Redis reconnects cleanly after transient restarts.
     - Add `checkHealth(): Promise<{ status: HealthComponentStatus; mode: "redis" | "memory"; detail?: string }>`: when `REDIS_URL` is configured and Redis is not intentionally disabled in tests (`NODE_ENV === "test" && !FORCE_REDIS_IN_TESTS`), verifies `redis.status === "ready"` and runs `redis.ping()` with a bounded `1_500ms` timeout (returning `"error"` with sanitized detail if disconnected or timed out); when intentionally running in test memory mode, returns `{ status: "ok", mode: "memory" }`.
   - `HealthProbeService` (`libraries/server/src/domains/health/health-probe.service.ts`):
     - Implements `BeforeApplicationShutdown`; flips `draining = true` when shutdown starts (`isDraining(): boolean`, `markDraining(): void` for tests).
     - `checkBackendReadiness()`: executes `database` (`systemMetaRepository.ping()`), `redis` (`rateLimiter.checkHealth()`), `temporal` (`temporalClient.checkHealth()`), `encryption` (`encryptionService.verifyHealth()`), and `storage` (`storageService.verifyHealth()`) concurrently via `Promise.allSettled` with a `2_500ms` per-check timeout guard.
     - Sanitizes all failure details (never exposing connection strings, credentials, hostnames with passwords, or stack traces).

2. **Backend Endpoints (`apps/backend/src/health.controller.ts` — Thin Controller, Law #4):**
   - Injects `HealthProbeService` (and update `apps/backend/src/health.controller.spec.ts` accordingly).
   - `GET /api/health` — preserved backwards-compatible liveness endpoint (`200 OK` `{ status: "ok", service: "credify-backend", version, timestamp }`).
   - `GET /api/health/live` — returns `200 OK` when `!draining`, or `503 Service Unavailable` (`status: "draining"`) once `SIGTERM` drain begins.
   - `GET /api/health/ready` — delegates to `HealthProbeService.checkBackendReadiness()`; returns `200 OK` when `!draining` and every check reports `"ok"`, else `503 Service Unavailable`.

3. **Orchestrator Endpoints (`apps/orchestrator/src/health.controller.ts`):**
   - Preserve `GET /health` unchanged.
   - Add `GET /health/live`: returns `200 OK` for `TemporalWorkerService` snapshot states `"ok" | "starting" | "degraded"`, and `503 Service Unavailable` when `"stopping"`.
   - Add `GET /health/ready`: returns `200 OK` strictly when snapshot state is `"ok"`, and `503 Service Unavailable` for `"starting" | "degraded" | "stopping"`.

4. **Frontend Health Route & Proxy Bypass (`apps/frontend`):**
   - Add `apps/frontend/src/app/api/health/route.ts` serving `GET /api/health` → `200 OK` JSON `{ status: "ok", service: "credify-frontend", timestamp }` with `Cache-Control: no-store`.
   - **Critical `proxy.ts` Bypass:** Update `apps/frontend/src/proxy.ts` to immediately return `NextResponse.next()` when `request.nextUrl.pathname === "/api/health"` (before `isPlatformHost()` / custom-domain rewriting), ensuring `http://127.0.0.1:3000/api/health` and private pod IP probes succeed with `200 OK` even when `NODE_ENV=production` and `ALLOW_HTTP_DID_WEB=false`. Add explicit unit coverage in `apps/frontend/src/proxy.spec.ts`.

5. **Graceful Shutdown & Idle Keep-Alive Drain (`apps/backend/src/main.ts`):**
   - Enable `app.enableShutdownHooks()`.
   - On `SIGTERM`/`SIGINT` (`beforeApplicationShutdown`), flip `HealthProbeService` to `draining = true`, wait `SHUTDOWN_GRACE_MS` (default `5000` in `production`, `0` in `test`), call `server.closeIdleConnections()` (so the existing `keepAliveTimeout = 905_000` from Caddy/Cloudflare does not stall container termination), and let NestJS close HTTP + `PrismaService` + `RateLimiterService` + `TemporalClientService` cleanly.

### 4.3 Security Headers & Complete Public Rate Limiting

1. **Backend Express Hardening (`apps/backend/src/app.bootstrap.ts`):**
   - Disable `x-powered-by` on the Express instance (`expressInstance.disable("x-powered-by")`).
   - Register security-headers middleware on every response:
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: strict-origin-when-cross-origin`
     - `Permissions-Policy: camera=(), microphone=(), geolocation=()`
     - `X-Frame-Options: DENY` — **exempting `/api/lti/*`** (`/api/lti/login`, `/api/lti/registrations/:registrationId/login`, `/api/lti/launch`, `/api/lti/deep-link`) so LTI 1.3 LMS iframe flows (`F016`) continue working seamlessly!
     - `Strict-Transport-Security: max-age=31536000; includeSubDomains` when `req.secure`, `x-forwarded-proto === "https"`, or (`NODE_ENV === "production"` and `API_BASE_URL` uses `https://`).
   - Add `X-RateLimit-Limit, X-RateLimit-Remaining, Retry-After` to both `COOKIE_FREE_CORS_EXPOSED_HEADERS` and `CREDENTIALED_CORS_EXPOSED_HEADERS`, preserving all existing CORS rules unchanged.

2. **Frontend Next.js Headers (`apps/frontend/next.config.ts`):**
   - Set `poweredByHeader: false` and configure `headers()`:
     - Global rule (`source: "/:path*"`): `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
     - Framing protection (`X-Frame-Options: DENY`) applied via Next.js `path-to-regexp` named-parameter syntax (`source: "/:path((?!lti/deep-link(?:/|$)|c(?:/|$)|api/health(?:/|$)|_next(?:/|$)).*)"` plus root `"/"`), **explicitly keeping `/lti/deep-link` AND `/c/:id*` (which supports `/c/[id]?embed=1` for LTI 1.3 learner launches) exempt from `X-Frame-Options: DENY`**.

3. **Generalized Rate Limiting (`apps/backend/src/common/guards/auth-rate-limit.guard.ts`):**
   - Keep `AuthRateLimitGuard` and `@AuthRateLimit` exported (and export alias `@RateLimit`) for 100% backwards compatibility.
   - Preserve **all existing** `@AuthRateLimit` limits/buckets already configured on `VerifyController` (`POST /api/verify` `60/60s`, `POST /api/verify/file` `30/60s`), `PublicPortalController` (`300/60s`), `PublicCredentialsController` (`/preview`, `/og-image`, `/download` `120/60s`), `PublicAnalyticsController`, `McpOAuthController`, `LearnerBackpackController` (`POST /api/learner/auth/magic-link` `5/60s`), `PublicWalletController`, `LtiController`, and `LmsWebhooksController` — never loosening any existing limit!
   - Enhance `AuthRateLimitGuard` to:
     - Scale configured limits by optional `RATE_LIMIT_MULTIPLIER` (`effectiveLimit = Math.max(1, Math.floor(options.limit * multiplier))`, default `1`).
     - Emit `X-RateLimit-Limit: <effectiveLimit>` and `X-RateLimit-Remaining: <remaining>` on both allowed and `429` responses (alongside `Retry-After` on `429`).
   - Add `@UseGuards(AuthRateLimitGuard)` + explicit buckets to the **remaining unprotected public read endpoints**:
     - `GET /api/public/credentials/:id` (`PublicCredentialsController`, bucket `"public:credential-json"`, `180/60s`)
     - `GET /.well-known/did.json` & `GET /orgs/:slug/did.json` (`DidController`, bucket `"public:did"`, `300/60s`)
     - `GET /orgs/:slug/status-lists/:listId` (`StatusListsController`, bucket `"public:status-list"`, `300/60s`)
     - `GET /.well-known/lti-jwks.json` (`LtiWellKnownController`, bucket `"public:lti-jwks"`, `300/60s`)
     - `GET /api/storage/*key` (`StorageController`, bucket `"public:storage"`, `180/60s`)

### 4.4 Runtime Feature Flags & Maintenance Mode

1. **Repository & Service (`libraries/server`):**
   - `SystemMetaRepository` (`libraries/server/src/database/repositories/system-meta.repository.ts`): typed `findByKeys`, `upsertFlag`, `deleteFlag`, and `ping` with explicit `select`.
   - `RuntimeFlagsService` (`libraries/server/src/domains/runtime/runtime-flags.service.ts`):
     - Resolution precedence:
       1. Explicit env override: `CREDIFY_MAINTENANCE_MODE` (for `maintenance_mode`) or `CREDIFY_FLAG_${key.toUpperCase()}` (e.g., `CREDIFY_FLAG_BATCH_INGESTION_ENABLED="false"`).
       2. `SystemMeta` DB record (`flag:<key>`), cached in-memory for `5_000ms`.
       3. Safe default (`maintenance_mode: false`, all feature toggles: `true`).
     - Precedence with `DISABLE_REGISTRATION`: `DISABLE_REGISTRATION="true"` **always** keeps existing `F002` `403 Forbidden` behavior (including invite-token & first-user bootstrap allowances) in `AuthService.register()`, `AuthService.completeOAuthCallback()`, and `AuthService.getProvidersInfo()`. Separately, when `DISABLE_REGISTRATION !== "true"` and `public_registration_enabled === false`, self-registration in `AuthService.register()` (without `inviteToken` when users exist) and non-JIT OAuth self-signup in `completeOAuthCallback()` return `503 Service Unavailable` `{ statusCode: 503, code: "FEATURE_DISABLED", flag: "public_registration_enabled" }`, and `getProvidersInfo()` reflects `registrationEnabled: false`.
     - Methods: `getSnapshot()`, `isEnabled(flag)`, `setFlag(flag, value)`, `invalidateCache()`.
2. **Maintenance Mode & Feature Kill-Switch Enforcement (`apps/backend` & `libraries/server`):**
   - Register `MaintenanceModeGuard` via `APP_GUARD` in `AppModule` (avoiding controller-decorator injection that could disturb `V1OpenApiExportModule` in `apps/backend/src/openapi/export-openapi.ts`):
     - When `maintenance_mode === true`, blocks mutating HTTP methods (`POST`, `PUT`, `PATCH`, `DELETE`) with `503 Service Unavailable` `{ statusCode: 503, code: "MAINTENANCE_MODE", message: "Credify is temporarily in maintenance mode. Public credential verification remains available.", retryAfterSeconds: 60 }` and `Retry-After: 60`.
     - **Always exempts:** all `GET`/`HEAD`/`OPTIONS` routes, `POST /api/verify`, `POST /api/verify/file`, `/api/health*`, and `/api/system/flags`.
     - **Webhook No-Throw Alignment (`Law #8`):** For `POST /api/webhooks/stripe` and `POST /api/lms/webhooks/*`, returns a structured `503` `{ received: false, status: "maintenance_mode", retryable: true }` cleanly without throwing unhandled exceptions so Stripe/LMS providers automatically retry after maintenance ends.
   - Enforce feature kill-switches inside domain services / guards cleanly (returning `503` `{ statusCode: 503, code: "FEATURE_DISABLED", flag }` — and ensuring `V1OpenApiExportModule` continues exporting `v1.openapi.json` without new broken DI dependencies!):
     - `batch_ingestion_enabled` → `V1CredentialsController.issueBatch` (`POST /api/v1/credentials/batch`) and `V1RostersController` (`POST /api/v1/rosters/preflight` & `POST /api/v1/rosters/:id/dispatch`), keeping read-only `V1BatchesController` (`GET /api/v1/batches*`) and roster reads **always available**!
     - `public_registration_enabled` → `AuthService.register` / `completeOAuthCallback` / `getProvidersInfo`.
     - `mcp_transport_enabled` → `McpTransportController` (`/api/mcp*`, keeping `/api/mcp/grants` dashboard inspection/revocation available).
     - `lms_auto_issuance_enabled` → `LtiController` login/launch/deep-link routes & `LmsWebhooksController` (returning structured no-throw `503` per `Law #8`), while keeping public `GET /api/lti/registrations/:registrationId/jwks.json` and `GET /.well-known/lti-jwks.json` **always available**!
     - `wallet_passes_enabled` → `PublicWalletController` (`GET /api/public/credentials/:id/wallet/*`), while keeping `ApplePassWebServiceController` (`/api/public/wallet/apple/v1/*`) active so already-installed Apple Wallet passes still receive revocation updates (`Law #5`).
3. **Public Flags Endpoint & Operational CLI:**
   - `GET /api/system/flags` (`apps/backend/src/api/system/system-flags.controller.ts`): public read-only JSON returning `RuntimeFlagsSnapshot` (booleans only, zero secrets, `Cache-Control: no-store`).
   - `apps/commands/src/cli.ts`: add `flags:list` and `flags:set <flagKey> <true|false>` commands (validating `flagKey` against `RUNTIME_FLAG_KEYS`).

### 4.5 Hardened Multi-Stage Non-Root Dockerfiles & CI Release Matrix

1. **Upgrade `apps/backend/Dockerfile`, `apps/orchestrator/Dockerfile`, `apps/frontend/Dockerfile` and add `apps/commands/Dockerfile`:**
   - All stages use `FROM node:24-bookworm-slim` (satisfies `ADR-002` & `scripts/repo-check.mjs`).
   - **Builder stage:** enables `pnpm@12.22.0`, runs `pnpm install --frozen-lockfile --filter <pkg>...`, runs `pnpm run db:generate` (where `@credify/server` is used), and runs `pnpm --filter <pkg>... run build`.
   - **Runner stage (`USER node`, UID 1000):**
     - `apps/backend/Dockerfile`: copies pruned workspace `node_modules` + `libraries/{helpers,server}/dist` (including `libraries/server/dist/assets/fonts` and `libraries/server/dist/providers/credentials/obv3-contexts`) + `apps/backend/dist` + creates `node`-owned `/app/uploads`; `HEALTHCHECK` uses Node built-in `fetch` (zero `curl`/`wget`): `CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||'4000')+'/api/health/live').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]`; `CMD ["node", "apps/backend/dist/main.js"]`.
     - `apps/orchestrator/Dockerfile`: copies pruned workspace `node_modules` + `libraries/{helpers,server}/dist` (incl. fonts & OBv3 contexts) + `apps/orchestrator/dist` (incl. `workflows-bundle.js`) + `node`-owned `/app/uploads`; Node `fetch` `HEALTHCHECK` targeting `/health/live`; `CMD ["node", "apps/orchestrator/dist/main.js"]`.
     - `apps/frontend/Dockerfile`: copies `.next/standalone` + `.next/static` (into `apps/frontend/.next/static`) + `public` (if present); sets `ENV HOSTNAME="0.0.0.0"`, `ENV PORT="3000"`, `USER node`; Node `fetch` `HEALTHCHECK` targeting `http://127.0.0.1:3000/api/health`; `CMD ["node", "apps/frontend/server.js"]`.
     - `apps/commands/Dockerfile`: copies workspace `node_modules` (explicitly preserving `prisma` CLI from `@credify/server` for `prisma migrate deploy`) + `libraries/{helpers,server}/dist` (incl. compiled `seed.js`) + `libraries/server/prisma.config.ts` + `libraries/server/src/database/prisma` + `apps/commands/dist`; runs as `USER node`; uses `CMD ["node", "apps/commands/dist/cli.js", "config:check"]` (without locking `ENTRYPOINT`, so pre-deploy jobs can run `prisma migrate deploy`, `node libraries/server/dist/database/prisma/seed.js`, or `node apps/commands/dist/cli.js flags:set ...` directly).
2. **Update `scripts/repo-check.mjs`, `.env.example`, `turbo.json` & `.github/workflows/release-containers.yml`:**
   - Include `apps/commands/Dockerfile` in `scripts/repo-check.mjs` Node 24 alignment check AND add a mechanical check verifying `apps/{backend,orchestrator,frontend,commands}/Dockerfile` each include a non-root `USER ` directive (`!= root` and `!= 0`).
   - Add `credify-commands` to `.github/workflows/release-containers.yml`.
   - Document `SHUTDOWN_GRACE_MS`, `RATE_LIMIT_MULTIPLIER`, `CREDIFY_MAINTENANCE_MODE`, and `CREDIFY_FLAG_*` placeholders in `.env.example`, validate them in `ConfigurationChecker`, and forward them in `turbo.json` `test:e2e.passThroughEnv`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **No Secret Leakage in Health Checks:** `/api/health/ready` reports only component status, latency in ms, and generic safe failure summaries (e.g., `"Database connectivity check failed"`), never `DATABASE_URL`, `REDIS_URL`, stack traces, or KMS keys.
- **LTI 1.3 Iframe Preservation:** Neither backend `X-Frame-Options: DENY` nor frontend `next.config.ts` headers may block `/api/lti/*`, `/lti/deep-link`, or `/c/[id]?embed=1`.
- **Maintenance Mode + Law #5 Verification Integrity:** Even during `maintenance_mode = true`, `GET /api/public/portal/credentials/:id`, `GET /.well-known/did.json`, `GET /orgs/:slug/status-lists/:id`, `POST /api/verify`, and `POST /api/verify/file` must remain fully operational.
- **OpenAPI Export Stability:** `pnpm --filter @credify/backend run openapi:export -- --check` must remain green (`V1OpenApiExportModule` requires no live DB/Redis connection).
- **Zero-Fork Self-Host Parity (`Law #3`):** Every hardening control, readiness probe, rate limit, and runtime flag works identically regardless of `BILLING_ENABLED`.

---

## 6. Acceptance Criteria

- `AC-1`: `GET /api/health/live` returns `200 OK` while running and `503 Service Unavailable` once shutdown draining starts; `GET /api/health` remains backwards-compatible (`200 OK`).
- `AC-2`: `GET /api/health/ready` executes live checks against PostgreSQL (via `SystemMetaRepository.ping()`, zero raw SQL), Redis (`RateLimiterService.checkHealth()`), Temporal (`TemporalClientService.checkHealth()`), Encryption (`EncryptionService.verifyHealth()`), and Storage (`StorageService.verifyHealth()`); returns `200 OK` when healthy and `503` with sanitized component statuses when any required check fails.
- `AC-3`: `apps/orchestrator` exposes `/health/live` (`503` on `"stopping"`, `200` otherwise) and `/health/ready` (`200` iff `"ok"`), and `apps/frontend` exposes `GET /api/health` (`200 OK`) bypassing `proxy.ts` host classification even in `NODE_ENV=production` with `Host: 127.0.0.1:3000` or pod IP headers.
- `AC-4`: `apps/backend/src/main.ts` enables `app.enableShutdownHooks()`, waits `SHUTDOWN_GRACE_MS`, closes idle keep-alive connections (`server.closeIdleConnections()`), and cleanly releases DB/Redis/Temporal handles on `SIGTERM`.
- `AC-5`: Backend responses omit `X-Powered-By` and include `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, and `X-Frame-Options: DENY` (exempting `/api/lti/*`); Next.js `next.config.ts` disables `X-Powered-By` and applies matching headers while keeping `/lti/deep-link` and `/c/:id*` iframe-embeddable.
- `AC-6`: All existing public `@AuthRateLimit` limits (`VerifyController`, `PublicPortalController`, `PublicCredentialsController`, `PublicAnalyticsController`, `McpOAuthController`, `LearnerBackpackController` `/api/learner/auth/magic-link`) are preserved without loosening; remaining public read routes (`GET /api/public/credentials/:id`, `DidController`, `StatusListsController`, `LtiWellKnownController`, `StorageController`) enforce Redis-backed rate limits; responses include `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `Retry-After` (on `429`), scaled by `RATE_LIMIT_MULTIPLIER`.
- `AC-7`: Enabling `maintenance_mode` (via `SystemMeta` / `flags:set` or `CREDIFY_MAINTENANCE_MODE=true`) returns `503` (`code: "MAINTENANCE_MODE"`) on mutating API calls (and structured no-throw `503` on Stripe/LMS webhooks per `Law #8`) while allowing `POST /api/verify`, `POST /api/verify/file`, `GET /api/public/portal/credentials/:id`, `GET /.well-known/did.json`, `GET /orgs/:slug/status-lists/:id`, `GET /api/health*`, and `GET /api/system/flags`.
- `AC-8`: Feature kill-switches block their target write/transport surfaces with `503` (`code: "FEATURE_DISABLED"`, `flag`) while keeping read-only batch status (`V1BatchesController`), LTI JWKS (`jwks.json`), MCP grant management (`/api/mcp/grants`), and Apple PassKit refresh web service active; `DISABLE_REGISTRATION=true` retains its existing `403` + invite/bootstrap behavior independently of `public_registration_enabled`.
- `AC-9`: `apps/{backend,orchestrator,frontend,commands}/Dockerfile` are multi-stage `node:24-bookworm-slim` builds running as non-root `USER node`, using Node `fetch` `HEALTHCHECK`s (on server images), properly packaging Next.js standalone + `.next/static` + `HOSTNAME=0.0.0.0` (frontend) and Prisma CLI + migrations + `seed.js` (commands), enforced by `pnpm run repo:check`, with `credify-commands` registered in `.github/workflows/release-containers.yml`.

---

## 7. Verification Plan

```bash
# Unit & configuration checks (incl. apps/frontend/src/proxy.spec.ts & health.controller.spec.ts)
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/frontend test
pnpm --filter @credify/commands test

# Full static, constitutional (incl. Dockerfile non-root check), OpenAPI check, unit & build gate
pnpm run verify
pnpm --filter @credify/backend run openapi:export -- --check

# Live-stack E2E tests (PG 18.7 + Redis 8 + Temporal)
# Includes apps/backend/test/e2e/f019-runtime-hardening.e2e.spec.ts covering:
# - /api/health/live & /api/health/ready (healthy + degraded failure injection)
# - Security headers, absence of X-Powered-By, and LTI iframe exemption
# - Public endpoint Redis rate limiting (X-RateLimit-* headers, 429 + Retry-After, RATE_LIMIT_MULTIPLIER)
# - Maintenance mode blocking mutations while preserving /api/verify & /.well-known/did.json
# - Feature flag toggles via RuntimeFlagsService & flags:list/flags:set CLI
pnpm run test:e2e

# Live browser E2E verifying frontend /api/health, security headers & existing dashboard/portal/LTI flows
pnpm run test:e2e:browser
```
