---
id: F018
title: All-in-One Multi-Arch Self-Host Container (Coolify/Railway/Portainer) & Cloud Metering (Active Hosted Credentials + Annual Issuance)
milestone: M3
wedge: Cloud / OSS
license_zone: AGPL-3.0
status: verified
depends_on: [F003, F009, F011, F013]
---

# F018 — All-in-One Multi-Arch Self-Host Container (Coolify/Railway/Portainer) & Cloud Metering (Active Hosted Credentials + Annual Issuance)

> **Implementation Sequencing Note:** `F018` builds on `verified` specs `F003` (`BillingService`, `StripeMeteredProvider`, `UnlimitedSelfHostProvider`, `GET /api/orgs/current/billing`), `F009` (`CaddyAskController` at `/api/domains/caddy/ask`), and `F011` (`PublicPortalService`), plus Milestone 3 spec `F013` (`/api/mcp` Streamable HTTP & SSE proxy rules). `F013` must reach `verified` before `F018` implementation begins.

## 1. Objective & Market Link

Complete Credify's **Self-Host Distribution & Optional Dual-Axis Metering Spine (`Core / OSS`, `ADR-001`, `ADR-005`)** along two complementary axes — making self-hosting effortless on a single small VPS while supporting optional, graduation-burst-safe dual-axis Stripe metering when `BILLING_ENABLED="true"`:

- **Frictionless 1-Container Self-Hosting (`var/docker/Dockerfile.allinone` + `.dockerignore` + `deploy/{coolify,railway,portainer}`):** Upgrade `Dockerfile.allinone` (`linux/amd64` + `linux/arm64` on `node:24-bookworm-slim`) to a multi-stage build with a root `.dockerignore`, a deterministic fail-fast entrypoint (`config:check` → idempotent `prisma migrate deploy` + compiled `seed.js` → `nginx` `:5000` + `pm2-runtime` orchestrating `backend:4000`, `orchestrator:4100`, and `frontend:3000`), an aggregate Docker `HEALTHCHECK`, `/orgs/*` (`did:web` & Bitstring Status List) + header-preserving unbuffered `/api/mcp` SSE proxying (`F013`), Caddy `on_demand_tls` wired in `var/docker/Caddyfile` (`F009`), and self-contained 1-click stack templates for **Coolify**, **Railway**, and **Portainer** (PostgreSQL 18.7 + Redis 8 + PG-backed Temporal, zero host bind-mounts, zero Elasticsearch).
- **Dual-Axis Cloud Metering (`Active Hosted Credentials` + `Annual Issuance`) & Stripe Billing Meter Events:** Extend `BillingService` (`assertPlanLimit`, `reserveCredentialsQuota`, `getBillingSummary` at `GET /api/orgs/current/billing`) and `StripeMeteredProvider` (`F003`) to meter **Period Issuance**, **Annual Issuance** (`annualCredentialsIssued`), and **Active Hosted Credentials** (`activeHostedCredentials` — counting strictly live `isTest: false, deletedAt: null, status: "ACTIVE"` non-expired credentials plus in-flight live batch reservations so **revoked and expired credentials are 100% free**, preserving `CONSTITUTION.md` Law #5!) alongside durable Temporal-backed Stripe Billing Meter Event reporting (`stripe.billing.meterEvents.create`) and **100% Zero-Fork Self-Host Bypass (`BILLING_ENABLED !== "true"`, `CONSTITUTION.md` Law #3)**.

---

## 2. Explicit Non-Goals

- Gating **any** product feature (custom CNAME domains, per-org SMTP/DKIM, OIDC SSO, MCP server, LTI 1.3 LMS connector, Apple/Google Wallet passes, or workspaces) behind `BILLING_ENABLED` or plan tiers (`CONSTITUTION.md` Law #3: paid Cloud tiers unlock all features and scale solely by issuance volume and active hosted credentials).
- Charging `activeHostedCredentials` quota for `REVOKED`, `EXPIRED`, `FAILED`, or `isTest: true` credentials (charging for `REVOKED` credentials would incentivize soft-deleting instead of revoking, violating `CONSTITUTION.md` Law #5).
- Bundling PostgreSQL, Redis, or Temporal *inside* `Dockerfile.allinone` (stateful infrastructure runs as separate Compose/PaaS services so upgrades of `ghcr.io/kobibuilds/credify` remain stateless and data-safe).
- Kubernetes Helm charts or Terraform multi-region cloud modules (deferred post-Milestone 3).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f018_cloud_metering_and_meter_deliveries`).

### 3.1 Prisma Schema Changes & Indexes

1. **`Organization` Extensions (`F002` / `F003` model)**
   - Add three columns for annual issuance tracking alongside existing `periodCredentialsIssued`:
     - `annualCredentialsIssued Int @default(0) @map("annual_credentials_issued")`
     - `annualPeriodStart DateTime? @map("annual_period_start")`
     - `annualPeriodEnd DateTime? @map("annual_period_end")`
   - Add inverse relation: `billingMeterDeliveries BillingMeterDelivery[]`.
   - Update `ORGANIZATION_BILLING_SELECT` in `libraries/server/src/database/repositories/organization.repository.ts` to project `annualCredentialsIssued`, `annualPeriodStart`, and `annualPeriodEnd`.

2. **`IssuedCredential` Composite Index Optimization**
   - Add composite index for index-only `activeHostedCredentials` counting per organization:
     - `@@index([organizationId, isTest, status, deletedAt, expiresAt])`

3. **`BillingMeterDelivery`** (`@@map("billing_meter_deliveries")`) — Durable Outbox for Stripe Billing Meter Events
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `meterEventName String @map("meter_event_name")` — e.g. `"credify.credentials_issued"` | `"credify.active_hosted_credentials"`
   - `idempotencyIdentifier String @unique @map("idempotency_identifier")` — deterministic Stripe meter `identifier` (`<= 100` chars: `"issue:<credentialId>"`, `"batch:<batchId>"`, or `"active:<organizationId>:<YYYY-MM-DD-HH>"`)
   - `value Int` — **non-negative** integer (`>= 0`, allowing `0` for `active_hosted_credentials` `"last"` gauge snapshots when an org revokes/expires all previously active credentials!)
   - `status BillingMeterDeliveryStatus @default(PENDING)` (`enum BillingMeterDeliveryStatus { PENDING REPORTED SKIPPED FAILED @@map("billing_meter_delivery_status") }`)
   - `attemptCount Int @default(0) @map("attempt_count")`
   - `errorMessage String? @map("error_message")` — sanitized error string (max 500 chars)
   - `eventTimestamp DateTime @default(now()) @map("event_timestamp")`
   - `reportedAt DateTime? @map("reported_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`
   - Indexes:
     - `@@index([organizationId, createdAt])`
     - `@@index([status, createdAt])`

4. **Explicit `select` Projections (`CONSTITUTION.md` Law #4)**
   - Neither `Organization` nor `BillingMeterDelivery` stores cryptographic secrets, and `OrganizationRepository` continues projecting explicit `ORGANIZATION_BILLING_SELECT` fields.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Dual-Axis Cloud Metering & Provider-Encapsulated `BillingProvider` (`libraries/server` & `libraries/helpers`)

1. **Extended Plan Limits & `BillingProvider` Interface (`libraries/server/src/providers/billing/billing-provider.interface.ts`, Law #9):**
   - Widen `PlanLimitKey` (shared via `@credify/helpers` `billing.contracts.ts`) to:
     `"credentials" | "annualCredentials" | "activeHostedCredentials" | "workspaces" | "members" | "templates"`
   - Runtime-configurable plan catalog (`StripeMeteredProvider`, `BILLING_ENABLED === "true"`): loads tier metadata (`label`, `summary`, optional `priceLabel`, and all 6 `limits` values per `FREE | STARTER | GROWTH | SCALE` slot) strictly from `BILLING_PLANS_JSON` or `BILLING_PLANS_FILE` (mutually exclusive), failing closed if absent or invalid. Exposes `getPlanCatalog(): BillingPlanCatalogItemDto[]` without leaking raw `stripePriceId`s.
   - Update `UNLIMITED_PLAN_LIMITS` (`UnlimitedSelfHostProvider`, `BILLING_ENABLED !== "true"`): every key in `PlanLimitKey` is `null` and `getPlanCatalog()` returns `[]`.
   - Encapsulate all Stripe meter configuration inside `BillingProvider` (so `BillingService` in `libraries/server/src/domains/billing/` reads **zero** `process.env.STRIPE_*` variables directly per `CONSTITUTION.md` Law #9):
     - `isMeteredOverageEnabled(): boolean` — `false` on `UnlimitedSelfHostProvider`; `process.env.STRIPE_METER_OVERAGE_ENABLED?.trim() === "true"` on `StripeMeteredProvider`.
     - `getIssuedMeterEventName(): string | null` — `null` on `UnlimitedSelfHostProvider`; `process.env.STRIPE_METER_EVENT_ISSUED?.trim() || null` on `StripeMeteredProvider`.
     - `getActiveHostedMeterEventName(): string | null` — `null` on `UnlimitedSelfHostProvider`; `process.env.STRIPE_METER_EVENT_ACTIVE_HOSTED?.trim() || null` on `StripeMeteredProvider`.
     - `reportMeterEvent(input: { stripeCustomerId: string; eventName: string; value: number; identifier: string; timestamp: Date }): Promise<void>` — no-op on `UnlimitedSelfHostProvider`; calls `stripe.billing.meterEvents.create({ event_name: input.eventName, identifier: input.identifier, timestamp: Math.floor(input.timestamp.getTime() / 1000), payload: { stripe_customer_id: input.stripeCustomerId, value: String(input.value) } })` on `StripeMeteredProvider`.

2. **Consistent Pre-Check (`assertPlanLimit`) & Serialized Reservation (`reserveCredentialsQuota`) in `BillingService`:**
   - **`countActiveHostedCredentials(organizationId, txOrPrisma = this.prisma, now = new Date())`:**
     - Counts live `IssuedCredential` rows matching `{ organizationId, isTest: false, deletedAt: null, status: "ACTIVE", OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] }`.
     - For quota enforcement (`loadReservedAndActiveHostedCredentials`), adds in-flight non-test `IssuanceBatch` remaining items (`where: { organizationId, isTest: false, status: { in: ["QUEUED", "PROCESSING"] } }`, summing `Math.max(0, totalCount - processedCount - failedCount)`) so back-to-back async batch requests cannot over-commit `activeHostedCredentials` before Temporal workers persist `IssuedCredential` rows!
   - **`getEffectiveLimit` & Annual Window Rollover Read Helper:**
     - `getEffectiveLimit` and `getBillingSummary` add `org.extraCredits` to all three credential limits (`credentials`, `annualCredentials`, `activeHostedCredentials`) when non-null.
     - `getEffectiveAnnualIssued(org, now)`: returns **`0`** whenever `org.annualPeriodEnd !== null && now >= org.annualPeriodEnd` (and `org.annualCredentialsIssued` otherwise), ensuring `GET /api/orgs/current/billing` and `assertPlanLimit` never display or enforce a stale prior-year count at the start of Year 2!
     - `loadCurrentUsage` handles all 6 `PlanLimitKey` values (`"annualCredentials"` via `getEffectiveAnnualIssued`, `"activeHostedCredentials"` via `loadReservedAndActiveHostedCredentials`).
   - **`assertPlanLimit(organizationId, metric, requestedDelta)` (invoked by `PlanGateGuard` on HTTP routes and `B2bCredentialsService.enqueuePreparedBatchV2`):**
     - Returns immediately when `!provider.isBillingEnabled()`.
     - When `metric` is `"credentials"`, evaluates **all three** credential axes (`["credentials", "annualCredentials", "activeHostedCredentials"]`); if `org.planTier !== "FREE" && Boolean(org.stripeCustomerId) && Boolean(org.stripeSubscriptionId) && provider.isMeteredOverageEnabled()`, **bypasses throwing `PlanLimitExceededException`** so paid burst overage requests pass `PlanGateGuard` cleanly into `reserveCredentialsQuota`! Otherwise (`FREE` tier or overage disabled), throws `PlanLimitExceededException` naming the exact first breached axis (`"credentials" | "annualCredentials" | "activeHostedCredentials"`).
   - **`reserveCredentialsQuota(tx, organizationId, count, meterIdempotencyKey = \`reserve:\${randomUUID()}\`)`:**
     - Returns immediately when `!provider.isBillingEnabled()` (`BILLING_ENABLED !== "true"` — zero DB locks, zero meter rows).
     - Acquires the per-organization row lock (`await this.lockActiveOrganizationTx(tx, organizationId)`) first to serialize concurrent `activeHostedCredentials` checks and `annualPeriodEnd` rollovers!
     - Rolls `annualPeriodStart = now`, `annualPeriodEnd = now + 365d`, and `annualCredentialsIssued = 0` inside `tx` if unset or `now >= org.annualPeriodEnd`.
     - Checks `credentials`, `annualCredentials`, and `activeHostedCredentials` (+ in-flight batches). If any limit is exceeded and the org is **not** eligible for paid metered overage (`org.planTier === "FREE" || !org.stripeCustomerId || !org.stripeSubscriptionId || !provider.isMeteredOverageEnabled()`), throws `PlanLimitExceededException`.
     - Atomically increments `periodCredentialsIssued` and `annualCredentialsIssued` by `count`.
     - **Single Deterministic `BillingMeterDelivery` Outbox Rule:** Whenever `Boolean(org.stripeCustomerId)` and `const issuedEventName = provider.getIssuedMeterEventName()` is non-null, inserts **exactly one** `BillingMeterDelivery` row inside `tx` with `meterEventName: issuedEventName`, `idempotencyIdentifier: meterIdempotencyKey`, and `value: count` (reporting total live issued units to Stripe's tiered/included-allowance meter; zero duplicate rows!).
     - Wire deterministic `meterIdempotencyKey` at all three live issuance call sites:
       1. `CredentialsService.issueDirectCredential` (`credentials.service.ts`) → `"issue:${credentialId}"`
       2. `B2bCredentialsService.issueBatchV1` (`b2b-credentials.service.ts`) → `"batch:${batchId}"`
       3. `B2bCredentialsService.enqueuePreparedBatchV2` (`b2b-credentials.service.ts`) → `"batch:${batchId}"`
   - **`GET /api/orgs/current/billing` (`BillingController` → `BillingService.getBillingSummary(organizationId)`):**
     - Extends `BillingSummaryResponse` (and `@credify/helpers` DTOs consumed by `useOrgBilling`) with `meteredOverageEnabled: boolean`, `annualPeriodStart: Date | null`, `annualPeriodEnd: Date | null`, `availablePlans: BillingPlanCatalogItemDto[]`, and populates `annualCredentials` and `activeHostedCredentials` (live `countActiveHostedCredentials`) in `limits` and `usage`.

3. **Durable Temporal Meter Flushing (`apps/orchestrator` & `apps/commands`, Law #7):**
   - Define typed contracts in `libraries/server/src/temporal/temporal.contracts.ts`:
     ```ts
     export interface FlushBillingMetersWorkflowInput {
       includeActiveHostedSnapshot?: boolean;
       snapshotBucketKey?: string; // e.g. "2026-11-29T10"
       batchSize?: number;
     }
     export interface FlushBillingMetersWorkflowResult {
       billingEnabled: boolean;
       reportedCount: number;
       failedCount: number;
       snapshotsQueued: number;
     }
     ```
   - Add `flushBillingMetersWorkflowV1` (`apps/orchestrator/src/workflows/flush-billing-meters.v1.ts`), register in `workflows/index.ts`, `TemporalWorkerService`, and `TemporalClientService.executeFlushBillingMeters(...)`, backed by `MainQueueActivities.flushPendingBillingMeterEventsV1` and `MainQueueActivities.snapshotActiveHostedCredentialsMeterV1` (leaving all existing `v1`/`v2`/`v3` workflows untouched per Law #7). After committing a live issuance with a new `BillingMeterDelivery`, `TemporalClientService` best-effort starts `flush-billing-meters:${minuteBucket}` (ignoring `WorkflowExecutionAlreadyStartedError`).
   - Add CLI command `billing:sync-meters` in `apps/commands/src/cli.ts` (`pnpm --filter @credify/commands run billing:sync-meters`) triggering `executeFlushBillingMeters({ includeActiveHostedSnapshot: true })` (or exiting `0` immediately with `"Billing is disabled (self-hosted mode); 0 meter events reported."` when `BILLING_ENABLED !== "true"`).

4. **`ConfigurationChecker` Extensions (`libraries/helpers/src/configuration/configuration.checker.ts`):**
   - Require either `BILLING_PLANS_JSON` or `BILLING_PLANS_FILE` (mutually exclusive) when `BILLING_ENABLED === "true"`, validating all 4 `PlanTierKey` entries, all 6 `PlanLimitKey` axes, and distinct effective Stripe price IDs (`STRIPE_PRICE_*` or per-tier `stripePriceId`).
   - Validate optional `STRIPE_METER_OVERAGE_ENABLED` (`"true" | "false"`), `STRIPE_METER_EVENT_ISSUED`, and `STRIPE_METER_EVENT_ACTIVE_HOSTED` (requiring `STRIPE_METER_EVENT_ISSUED` when `BILLING_ENABLED === "true"` and `STRIPE_METER_OVERAGE_ENABLED === "true"`).
   - Enforce URL-safe character validation (`/^[A-Za-z0-9._~-]{16,256}$/`) on `CADDY_ASK_SECRET` when configured so query-string forwarding in Caddy's `on_demand_tls { ask ... }` never breaks URL parsing.

### 4.2 Billing UI Enhancements (`libraries/react-shared` & `apps/frontend/src/app/(dashboard)/billing/page.tsx`)

- Update `useOrgBilling` (`GET /api/orgs/current/billing`) types and enhance `/billing` (`apps/frontend/src/app/(dashboard)/billing/page.tsx`) using strictly owned `libraries/react-shared` primitives:
  - When `billingEnabled === false`: renders the **Self-Hosted Unlimited Mode** banner alongside live informational counters (`Active Hosted Credentials`, `Annual Issuance`, `Templates`, `Workspaces`).
  - When `billingEnabled === true`: renders dynamic plan upgrade cards from `summary.availablePlans` (zero hardcoded tier quotas or prices in frontend source) alongside usage progress bars for **Active Hosted Credentials** (*"Revoked, expired, and test credentials never count toward your active quota"*), **Annual Issuance**, and **Current Billing Period Issuance**, plus a `"Burst Overage Protection Enabled"` badge when `meteredOverageEnabled === true`.

### 4.3 Multi-Arch All-in-One Container, `.dockerignore` & 1-Click Deployment Templates (`var/docker/`, `docker-compose.production.yml` & `deploy/`)

1. **Repository `.dockerignore` & Multi-Stage `var/docker/Dockerfile.allinone` (`node:24-bookworm-slim`)**
   - Create root `.dockerignore` excluding `.git`, `node_modules`, `**/node_modules`, `**/.next`, `**/coverage`, `.env`, `.env.*` (retaining `!.env.example`), `uploads`, `playwright-report`, and `test-results` — preventing local `.env` secrets from ever entering Docker build contexts (Law #10) and preventing host x64 `node_modules` from polluting `linux/arm64` builds!
   - Stage 1 (`FROM node:24-bookworm-slim AS builder`): installs `pnpm@12.22.0`, runs `pnpm install --frozen-lockfile`, `pnpm run db:generate`, and `pnpm run build` (which runs `copy-assets.mjs` populating `libraries/server/dist/assets/fonts` and `obv3-contexts`, Next.js build, and Temporal workflow bundle).
   - Stage 2 (`FROM node:24-bookworm-slim AS runner`):
     - Installs `nginx`, `ca-certificates`, `curl`, and global `pnpm@12.22.0` + `pm2`.
     - Creates system user/group `www` (`addgroup --system www && adduser --system --ingroup www --home /www --shell /usr/sbin/nologin www`) required by `user www;` in `var/docker/nginx.conf`, and sets writable permissions on `/uploads` (`0755`), `/var/lib/nginx`, `/var/log/nginx`, and `/run`.
     - Copies `/app` workspace `node_modules` + compiled `dist`/`.next` artifacts + `libraries/server/prisma.config.ts` + `libraries/server/src/database/prisma` (so Prisma 7 `prisma migrate deploy` has both the `prisma` CLI and `prisma.config.ts`!), aligns `var/docker/ecosystem.config.cjs` with Next.js 16 standalone/start output cleanly without warnings, copies `var/docker/entrypoint-allinone.sh` and `var/docker/healthcheck-allinone.sh` (`chmod +x`), sets `EXPOSE 5000`, `HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 CMD ["/app/var/docker/healthcheck-allinone.sh"]`, and `ENTRYPOINT ["/app/var/docker/entrypoint-allinone.sh"]`.
2. **Deterministic Startup & Healthcheck Scripts (`var/docker/entrypoint-allinone.sh` & `healthcheck-allinone.sh`)**
   - `entrypoint-allinone.sh` (`#!/bin/sh`, `set -eu`):
     1. Runs `node /app/apps/commands/dist/cli.js config:check` (fails fast before starting daemons if required env vars are missing/invalid).
     2. Unless `SKIP_DB_MIGRATE="true"`, runs `pnpm --filter @credify/server exec prisma migrate deploy` (using `libraries/server/prisma.config.ts`) followed by compiled **`node /app/libraries/server/dist/database/prisma/seed.js`** (zero `tsx` dev-runner needed at runtime!).
     3. Starts `nginx` and `exec pm2-runtime /app/var/docker/ecosystem.config.cjs`.
   - `healthcheck-allinone.sh`: verifies `curl -fsS http://127.0.0.1:4000/api/health`, `curl -fsS http://127.0.0.1:4100/health`, and `curl -fsS http://127.0.0.1:5000/api/health` all return HTTP `200`.
3. **Reverse-Proxy Routing & Production Compose Wiring (`var/docker/nginx.conf`, `var/docker/Caddyfile` & `docker-compose.production.yml`)**
   - `var/docker/nginx.conf`:
     - Add `location /orgs/ { proxy_pass http://127.0.0.1:4000/orgs/; proxy_http_version 1.1; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }` so path-based `did:web` (`/orgs/:slug/did.json`) and Bitstring Status Lists (`/orgs/:slug/status-lists/:listId`) resolve cleanly on `:5000`!
     - Add `location /ims/ob/v3p0/` forwarding to `http://127.0.0.1:4000/ims/ob/v3p0/` so OBv3 Host OAuth API routes work out of the box!
     - Add `location /api/mcp` before `location /api/` with `proxy_pass http://127.0.0.1:4000/api/mcp; proxy_http_version 1.1; proxy_set_header Connection ""; proxy_set_header Host $host; proxy_set_header X-Real-IP $remote_addr; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; proxy_buffering off; proxy_cache off; proxy_read_timeout 3600s;` (explicitly repeating all `proxy_set_header` directives so Nginx never drops `Host $host`!).
   - `var/docker/Caddyfile` & `docker-compose.production.yml`:
     - Wire global `on_demand_tls { ask http://backend:4000/api/domains/caddy/ask?secret={$CADDY_ASK_SECRET:} }` in `Caddyfile`, add `handle /ims/ob/v3p0/*` + `handle /orgs/* { reverse_proxy backend:4000 }` and unbuffered `/api/mcp*` (`flush_interval -1`) to both `{$DOMAIN_NAME:localhost}` and a catch-all `:443 { tls { on_demand } ... }` block for verified custom CNAME domains.
     - Wire `docker-compose.production.yml` as a vendor-neutral multi-container production stack defaulting to `BILLING_ENABLED: ${BILLING_ENABLED:-false}` while passing through optional `BILLING_PLANS_JSON`, `BILLING_PLANS_FILE`, `STRIPE_*`, and `CADDY_ASK_SECRET` env vars identically to `backend` and `orchestrator`.
4. **Self-Contained 1-Click Self-Host Templates (`deploy/`, Zero Host Bind-Mounts & Zero Secrets in VCS)**
   - `deploy/coolify/docker-compose.yml` & `deploy/portainer/stack.yml`: inline the idempotent `temporal-sql-tool` PostgreSQL initialization commands directly inside `temporal-db-init` `command: ["/bin/sh", "-ec", "..."]` (zero `./var/docker/init-temporal-db.sh` host file mount required when pasted into Coolify/Portainer web UIs!), use `${ENCRYPTION_LOCAL_KEY:?Generate 64-char hex key via openssl rand -hex 32}` (matching `ConfigurationChecker`'s 64-hex validation), and set `BILLING_ENABLED: "false"`.
   - `deploy/railway/railway.json` + `deploy/railway/README.md`: Railway blueprint & environment variable wiring guide (`PORT=5000`, `healthcheckPath: "/api/health"`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero-Incentive-Conflict Revocation Metering (Law #5):** Because `activeHostedCredentials` filters strictly on `status: "ACTIVE"` and `(expiresAt IS NULL OR expiresAt > now)`, revoking a credential immediately frees an active hosted slot while keeping `deletedAt = null` and serving `"REVOKED"` publicly forever.
- **Serialized Quota & In-Flight Batch Accounting:** `lockActiveOrganizationTx` inside `reserveCredentialsQuota` plus counting `QUEUED`/`PROCESSING` live batch items prevents concurrent requests from racing past `activeHostedCredentials` or `annualCredentials` caps.
- **Stripe Meter Idempotency:** Every `BillingMeterDelivery` carries a unique deterministic `idempotencyIdentifier` (`issue:<credentialId>`, `batch:<batchId>`, `active:<orgId>:<YYYY-MM-DD-HH>`) forwarded as Stripe's `identifier` parameter (`24h` Stripe deduplication + permanent DB `@unique` constraint), guaranteeing zero double-reporting across retries.
- **Zero Secrets in Build Contexts or Templates (`CONSTITUTION.md` Law #10):** `.dockerignore` excludes `.env*`, and `deploy/{coolify,railway,portainer}/*` contain zero hardcoded secrets.

---

## 6. Acceptance Criteria

- `AC-1`: When `BILLING_ENABLED !== "true"` (`UnlimitedSelfHostProvider`), `BillingService` returns `null` for all 6 `PlanLimitKey` limits (`credentials`, `annualCredentials`, `activeHostedCredentials`, `workspaces`, `members`, `templates`), bypasses `PlanGateGuard` / `assertPlanLimit` / `reserveCredentialsQuota`, and creates `0` `BillingMeterDelivery` rows (Law #3).
- `AC-2`: When `BILLING_ENABLED === "true"`, `countActiveHostedCredentials` counts strictly `isTest: false, deletedAt: null, status: "ACTIVE"` non-expired credentials (plus in-flight live batch reservations during quota checks); revoking an active credential (`status = "REVOKED"`, `deletedAt = null`) or letting `expiresAt` pass immediately decrements `usage.activeHostedCredentials` on `GET /api/orgs/current/billing` by `1` (Law #5), and an expired `annualPeriodEnd` reports `usage.annualCredentials === 0` before and on the first Year-2 issuance.
- `AC-3`: `FREE` tier organizations hard-stop with `PlanLimitExceededException` (`402`) in `PlanGateGuard` / `reserveCredentialsQuota` when exceeding `credentials`, `annualCredentials`, or `activeHostedCredentials`; paid tiers (`STARTER | GROWTH | SCALE` with active Stripe subscription) when `STRIPE_METER_OVERAGE_ENABLED="true"` pass `PlanGateGuard` (`assertPlanLimit`) and `reserveCredentialsQuota` cleanly during graduation bursts while inserting **one** `BillingMeterDelivery` row per issuance/batch that flushes idempotently via `flushBillingMetersWorkflowV1` and `billing:sync-meters` (including `value: 0` gauge snapshots when active count drops to `0`).
- `AC-4`: `/billing` renders `Active Hosted Credentials` and `Annual Issuance` usage meters + dynamic `availablePlans` cards in metered billing mode and the `Self-Hosted Unlimited Mode` view in self-host mode using strictly owned `libraries/react-shared` primitives (`ADR-006`, Law #10).
- `AC-5`: Root `.dockerignore` excludes `.env` and `node_modules`; `var/docker/Dockerfile.allinone` uses multi-stage `node:24-bookworm-slim` with `www` user, `prisma.config.ts`, compiled `seed.js`, and bundled fonts/contexts (passing `pnpm run repo:check`); `var/docker/nginx.conf` proxies `/ims/ob/v3p0/`, `/orgs/`, and `/api/mcp` (`proxy_buffering off` + explicit `Host $host` forwarding); and `var/docker/Caddyfile` + `docker-compose.production.yml` wire `CADDY_ASK_SECRET`, `/ims/ob/v3p0/*`, `/orgs/*`, `/api/mcp*`, and `orchestrator` optional billing/Stripe meter env vars.
- `AC-6`: `deploy/coolify/docker-compose.yml`, `deploy/railway/railway.json`, and `deploy/portainer/stack.yml` use self-contained Temporal DB init commands (zero host file bind-mounts), 64-hex `ENCRYPTION_LOCAL_KEY` prompts, pass YAML/JSON validation, and contain zero hardcoded secrets (`CONSTITUTION.md` Law #10).

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/commands test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
docker build -f var/docker/Dockerfile.allinone -t credify:e2e-allinone .
```

- **Unit Suites:** `BillingService` (`assertPlanLimit` + `reserveCredentialsQuota` across all 6 `PlanLimitKey`s, `activeHostedCredentials` excluding `REVOKED`/`EXPIRED`/`isTest` + including in-flight `QUEUED`/`PROCESSING` batches, `annualPeriodEnd` read/write rollover, `FREE` `402` hard-stop vs paid `STRIPE_METER_OVERAGE_ENABLED` bypass, single `BillingMeterDelivery` outbox creation, self-host `BILLING_ENABLED="false"` bypass), `StripeMeteredProvider` (`getIssuedMeterEventName`, `getActiveHostedMeterEventName`, `reportMeterEvent` including `value: 0`), `ConfigurationChecker` (`STRIPE_METER_*` + URL-safe `CADDY_ASK_SECRET`), container/template config validation (`.dockerignore`, `nginx.conf` `/ims/ob/v3p0/` + `/orgs/` + `/api/mcp` `Host` header, `Caddyfile` `on_demand_tls`, `docker-compose.production.yml` `orchestrator` env parity, `deploy/{coolify,railway,portainer}` self-contained YAML/JSON & zero secrets), and `/billing` React component tests.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + Temporal worker:
  1. Issue 3 live credentials via HTTP `POST /api/v1/credentials` under `BILLING_ENABLED="true"` → assert `usage.activeHostedCredentials === 3` and `usage.annualCredentials === 3` on `GET /api/orgs/current/billing`.
  2. Revoke 1 credential (`status = "REVOKED"`, `deletedAt === null`) and issue 1 `isTest: true` credential → assert `usage.activeHostedCredentials === 2` on `GET /api/orgs/current/billing` while the revoked credential still serves HTTP `200` `"REVOKED"` publicly.
  3. Exceed base quota via HTTP `POST /api/v1/credentials` on a `FREE` org → assert `402 PlanLimitExceededException`; exceed base quota via HTTP `POST /api/v1/credentials` on a `STARTER` org with `STRIPE_METER_OVERAGE_ENABLED="true"` → assert `201 Created` (`PlanGateGuard` passed!) and **1** `BillingMeterDelivery` row created → run `flushBillingMetersWorkflowV1` / `billing:sync-meters` against a mock Stripe client → assert `status === "REPORTED"` and zero duplicate Stripe calls on re-run.
- **Container Smoke & Playwright Browser E2E (`pnpm run test:e2e:browser`):** Build `var/docker/Dockerfile.allinone` (when Docker is available) and verify `entrypoint-allinone.sh` + `healthcheck-allinone.sh` return `200` on `:5000/api/health` and `:5000/orgs/<slug>/did.json`; run Playwright E2E on `/billing` verifying dual-axis usage meters and self-host unlimited parity.
