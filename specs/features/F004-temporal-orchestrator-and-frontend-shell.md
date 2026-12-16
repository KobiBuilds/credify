---
id: F004
title: Dedicated Temporal Orchestrator (DI Workers, Postgres 18) & Frontend App Shell (Tailwind v4, SWR, VariableContext)
milestone: M0
wedge: Core
license_zone: AGPL-3.0
status: verified
depends_on: [F003]
---

# F004 — Dedicated `apps/orchestrator` & `apps/frontend` App Shell

## 1. Objective & Market Link

Complete Milestone 0's runtime spine by wiring Credify's durable background orchestrator (`apps/orchestrator`) and authenticated issuer web application (`apps/frontend`) end-to-end against `F001`–`F003`:

- **Dedicated Low-Footprint Temporal Orchestration (`CONSTITUTION.md` Law #7, `ADR-005`):** Isolate workflow and activity execution inside `apps/orchestrator` using NestJS 12 dependency injection, four dedicated task queues (`main`, `render`, `email`, `webhooks`), build-time workflow bundling (eliminating startup Webpack RAM spikes on single-VPS self-hosts), and PostgreSQL 18.7 persistence/visibility (`var/docker/init-temporal-db.sh`, zero Elasticsearch). Keep `@credify/server` and `apps/backend` free of native `@temporalio/worker` binaries by exposing a lightweight `@temporalio/client`-only `TemporalClientModule` + `TemporalClientService`.
- **Owned Native UI Kit & SSR Runtime Config (`CONSTITUTION.md` Law #10, `ADR-006`):** Expand `@credify/react-shared` with semantic Tailwind CSS v4 light/dark theme tokens, native HTML `<dialog>` / accessible form/table primitives (`Button`, `Input`, `Select`, `Dialog`, `Toast`, `Badge`, `DataTable`, `EmptyState`), a single-flight `401`-refreshing `apiFetch` client, and strict 1-endpoint-per-hook `SWR` wrappers—reading runtime environment configuration exclusively via SSR `VariableContext` (`useVariables()`) so pre-built Docker images run on any self-hosted domain without rebuilds.
- **Zero-Gate Tenancy, RBAC & Billing UX (`CONSTITUTION.md` Law #3, `F002`, `F003`):** Deliver full end-to-end UI flows for authentication (local, Google, GitHub, Generic OIDC SSO, password reset, invite inspection/acceptance, `DISABLE_REGISTRATION` lockdown), 0-org onboarding, multi-org/workspace switching and settings, team/RBAC management (including copyable one-time `inviteUrl`s for SMTP-free self-hosters), and Cloud vs. Self-Hosted billing parity (`"Self-Hosted · Unlimited"` with live usage counters and zero paywall CTAs when `!billingEnabled`), while presenting honest milestone-badged empty states for upcoming `M1`/`M2` surfaces.

---

## 2. Explicit Non-Goals

- Cryptographic credential signing, `did:web` key management (`OrganizationKey`), and `OpenBadgesV3Provider` (`F005`).
- W3C Bitstring Status List revocation and public verification endpoints (`F006`).
- Deterministic `satori` + `@resvg/resvg-js` + `pdf-lib` credential rendering activities, template CRUD, and the browser SVG field overlay editor (`F007`).
- Scoped B2B API keys (`cred_live_`/`cred_test_`), `Idempotency-Key` issuance workflows, and outbound customer webhook delivery activities (`F008`).
- Custom CNAME tenant host-routing middleware, Caddy/Cloudflare `DomainProvider` provisioning, and per-organization SMTP/SESv2 DKIM setup wizards (`F009`).
- Fuzzy CSV/XLSX roster preflight and Batch Studio UI (`F010`).
- Public white-label earner portal (`/c/[id]`) and learner backpack (`/p/[username]`) (`F011`–`F012`).
- MIT SDK packages (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate` in `F014`–`F015`).
- Elasticsearch or OpenSearch clusters for Temporal visibility (`ADR-005` uses PostgreSQL 18 SQL visibility exclusively).
- Any third-party React UI component/widget library (`@mui/*`, `@mantine/*`, `@chakra-ui/*`, `@radix-ui/*`, `@headlessui/*`, `antd`, or copy-pasted Radix wrappers).
- Unauthenticated or public HTTP endpoints capable of triggering Temporal workflows.

---

## 3. Data Model & Migrations

### 3.1 Application Prisma Schema (`libraries/server/src/database/prisma/schema.prisma`)

- **None.** `F004` introduces zero application tables, columns, or Prisma migrations, operating directly against the verified `F002` and `F003` models (`Role`, `User`, `OAuthIdentity`, `RefreshToken`, `PasswordResetToken`, `Organization`, `OrgMember`, `Workspace`, `WorkspaceMember`, `OrgInvite`, `BillingWebhookEvent`).

### 3.2 Temporal PostgreSQL 18 Persistence (`var/docker/init-temporal-db.sh`)

- Temporal server state and SQL visibility use two dedicated databases (`temporal` and `temporal_visibility`) hosted on the **same PostgreSQL 18.7 instance** (`ADR-005`), idempotently initialized and migrated via `temporal-sql-tool` (`SQL_PLUGIN=postgres12`) in `var/docker/init-temporal-db.sh` before `temporalio/auto-setup:1.28.1` starts (`SKIP_SCHEMA_SETUP="true"`).
- Application Prisma migrations never touch the `temporal` or `temporal_visibility` databases, and E2E reset helpers truncate only `credify_test` public schema tables (`_prisma_migrations` preserved).

### 3.3 Encrypted Fields & Explicit `select` Projection Invariants (`CONSTITUTION.md` Law #4)

- No new secret-bearing columns are added.
- All frontend-consumed endpoints continue enforcing `F002` and `F003` repository projections (`USER_PUBLIC_SELECT`, `ORGANIZATION_PUBLIC_SELECT`, `ORG_INVITE_PUBLIC_SELECT`, `BillingService.getBillingSummary()`), guaranteeing `passwordHash`, `tokenHash`, `stripeCustomerId`, and `stripeSubscriptionId` are never serialized to clients.
- `apps/orchestrator`'s DI smoke activity verifies PostgreSQL connectivity via `RoleRepository.listSystemRoles()` (using Prisma 7 `where: { isSystem: true }` and `select: ROLE_PUBLIC_SELECT`, zero raw SQL and zero reads against secret-bearing models).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Variables & `ConfigurationChecker` Updates (`@credify/helpers`)

Document optional worker concurrency/rate-limit variables in `.env.example` (with safe defaults) and extend `ConfigurationChecker` in `libraries/helpers/src/configuration/configuration.checker.ts`:

- **Existing `.env.example` Temporal variables (now validated):**
  - `TEMPORAL_ADDRESS` (optional string, defaults to `"localhost:7233"`): Must match gRPC `<host>:<port>` format (`port` integer `1`–`65535`, supporting IPv4, hostname, or bracketed IPv6 `[::1]:7233`). Explicitly report an `error` if prefixed with `http://` or `https://` with an actionable message (`"TEMPORAL_ADDRESS must be a gRPC host:port without http:// or https://"`).
  - `TEMPORAL_NAMESPACE` (optional string, defaults to `"default"`): If set, must be non-empty and match `/^[a-zA-Z0-9._-]{1,128}$/`.
  - `TEMPORAL_TLS` (optional `"true" | "false"`, defaults to `"false"`): Validated against `VALID_BOOLEAN_STRINGS`.
  - `TEMPORAL_API_KEY` (optional string, defaults to `""`): When non-empty, **require** `TEMPORAL_TLS === "true"` (`severity: "error"`) so Temporal Cloud / API key bearer credentials can never be transmitted over plaintext gRPC. Also reject known placeholder literals.
- **New optional worker queue tuning variables (added to `.env.example` & validated when set):**
  - `TEMPORAL_MAIN_MAX_CONCURRENT="20"` — positive integer (`1`–`1000`).
  - `TEMPORAL_RENDER_MAX_CONCURRENT="4"` — positive integer (`1`–`128`, CPU-bounded).
  - `TEMPORAL_EMAIL_MAX_CONCURRENT="10"` — positive integer (`1`–`500`).
  - `TEMPORAL_EMAIL_RPS="10"` — positive finite number (`> 0` and `<= 1000`, `maxTaskQueueActivitiesPerSecond`).
  - `TEMPORAL_WEBHOOKS_MAX_CONCURRENT="20"` — positive integer (`1`–`1000`).
- Update `turbo.json` `test:e2e.passThroughEnv` to include `TEMPORAL_TLS`, `TEMPORAL_API_KEY`, `TEMPORAL_MAIN_MAX_CONCURRENT`, `TEMPORAL_RENDER_MAX_CONCURRENT`, `TEMPORAL_EMAIL_MAX_CONCURRENT`, `TEMPORAL_EMAIL_RPS`, and `TEMPORAL_WEBHOOKS_MAX_CONCURRENT`.

### 4.2 Temporal Client & Shared Contracts (`libraries/server/src/temporal/`)

Keep `@credify/server` lightweight by depending only on `@temporalio/client` (never `@temporalio/worker` or `@temporalio/core-bridge`, keeping `apps/backend` and `apps/commands` lean):

```ts
export const TEMPORAL_TASK_QUEUES = {
  MAIN: "main",
  RENDER: "render",
  EMAIL: "email",
  WEBHOOKS: "webhooks",
} as const;

export type TemporalTaskQueue = (typeof TEMPORAL_TASK_QUEUES)[keyof typeof TEMPORAL_TASK_QUEUES];

export const SYSTEM_PING_WORKFLOW_V1 = "systemPingWorkflowV1" as const;

export interface SystemPingInput {
  correlationId?: string;
}

export interface QueueProbeReport {
  queue: TemporalTaskQueue;
  ok: true;
  workerPid: number;
  checkedAtIso: string;
  systemRoleCount?: number; // populated on "main" via DI-injected RoleRepository.listSystemRoles()
  storageProvider?: string; // populated on "render" via DI-injected StorageProviderManager
  emailProvider?: string; // populated on "email" via DI-injected EmailProviderManager
  billingEnabled?: boolean; // populated on "webhooks" via DI-injected BillingService
}

export interface SystemPingResult {
  workflowVersion: "v1";
  correlationId: string;
  queues: Record<TemporalTaskQueue, QueueProbeReport>;
}
```

- **`RoleRepository.listSystemRoles()` (`libraries/server/src/database/repositories/role.repository.ts`):**
  - Add `async listSystemRoles(): Promise<RoleRecord[]>` querying `this.prisma.role.findMany({ where: { isSystem: true }, select: ROLE_PUBLIC_SELECT, orderBy: { key: "asc" } })` so `MainQueueActivities` uses an explicit, projection-safe repository method.
- **`TemporalClientService` (`@Injectable()`, `implements OnModuleDestroy`):**
  - **Lazy Single-Flight Connection:** Does **not** dial `TEMPORAL_ADDRESS` during `onModuleInit()`—allowing `apps/backend` and unit/HTTP E2E suites to boot cleanly even before Temporal is invoked. Connects on the first call to `getClient()` using a cached in-flight `Promise<Client>` (clearing the cached promise if connection establishment fails so subsequent calls retry cleanly) and closes the underlying `Connection` in `onModuleDestroy()`.
  - Supports `TEMPORAL_ADDRESS` (`default: "localhost:7233"`), `TEMPORAL_NAMESPACE` (`default: "default"`), `TEMPORAL_TLS === "true"` (`tls: true`), and non-empty `TEMPORAL_API_KEY` (`apiKey` + `metadata: { "temporal-namespace": namespace }`).
  - **Zero-Binary Payload Guard (`CONSTITUTION.md` Law #7):** `startWorkflow()` and `executeWorkflow()` recursively inspect raw unserialized property values before `toJSON()` conversion (rejecting any `ArrayBuffer` or `ArrayBuffer.isView(...)` such as `Buffer` or `Uint8Array`, since `Buffer.prototype.toJSON()` would otherwise mask buffers inside a naive `JSON.stringify` replacer `value` argument) and reject serialized UTF-8 JSON exceeding `65,536` bytes (`64 KB`) with `BadRequestException` before dispatching to Temporal.
  - **`executeSystemPing(input?: SystemPingInput): Promise<SystemPingResult>`:** Starts and awaits `SYSTEM_PING_WORKFLOW_V1` on `TEMPORAL_TASK_QUEUES.MAIN` with deterministic `workflowId = "system-ping:" + (input?.correlationId ?? randomUUID())` and `workflowExecutionTimeout: "30s"`.
  - **`checkHealth(): Promise<{ connected: boolean; address: string; namespace: string }>`:** Performs a bounded (`3s`) connectivity check via `connection.workflowService.getSystemInfo({})` without crashing callers on failure.
- **`TemporalClientModule`:** Standalone NestJS `@Module({ providers: [TemporalClientService], exports: [TemporalClientService] })` registered and re-exported by `ServerModule` (and exported from `libraries/server/src/index.ts`) so `apps/backend` and `apps/commands` inject `TemporalClientService` with **zero worker threads**.

### 4.3 Operational CLI Smoke Command (`apps/commands`)

- Update `apps/commands/package.json`:
  - Add `@nestjs/common`, `@nestjs/core`, `reflect-metadata`, and `rxjs` to `dependencies` (required under `pnpm 12` isolated linking to bootstrap a NestJS application context).
  - Add `"temporal:ping": "pnpm run build && node dist/cli.js temporal:ping"` to `apps/commands/package.json` (matching `"config:check"`) and `"temporal:ping": "pnpm --filter @credify/commands run temporal:ping"` in root `package.json`.
- Extend `apps/commands/src/cli.ts` with `temporal:ping`:
  - Bootstraps a lightweight client-only NestJS application context (`NestFactory.createApplicationContext(TemporalClientModule, { logger: ["error", "warn"] })`—avoiding unnecessary `PrismaService`, `RolesService`, and `EncryptionService.onModuleInit()` startup side effects in the CLI), invokes `TemporalClientService.executeSystemPing()`, prints structured JSON verification of all 4 queues (`main`, `render`, `email`, `webhooks`), closes the context cleanly, and exits `0` (`1` on timeout/error).
  - Keeps `systemPingWorkflowV1` strictly internal/operator-only without exposing public HTTP workflow-trigger routes on `apps/backend`.

### 4.4 Dedicated Worker Service (`apps/orchestrator`)

- **Dependencies, TSConfig, Vitest & Build Pipeline (`apps/orchestrator/`):**
  - Add `@nestjs/config`, `@temporalio/worker`, `@temporalio/workflow`, `@temporalio/activity`, and `@temporalio/common` to `dependencies`, and `@nestjs/testing` to `devDependencies`.
  - Update `apps/orchestrator/tsconfig.json` by **removing** `"rootDir": "src"` (keeping `"outDir": "dist"` and `include: ["src/**/*.ts", "test/**/*.ts"]` so `tsc --noEmit` typechecks `test/**` without `TS6059`) and configure `apps/orchestrator/tsconfig.build.json` with `compilerOptions: { "rootDir": "src" }`, `include: ["src/**/*.ts"]`, `exclude: ["src/**/*.spec.ts", "src/**/*.test.ts"]` matching `apps/backend` and `ADR-007`.
  - Add `apps/orchestrator/vitest.config.ts` (`environment: "node"`, `include: ["src/**/*.spec.ts"]` so zero-infra `pnpm run test` never executes live Temporal E2E specs) and `apps/orchestrator/vitest.e2e.config.ts` (`environment: "node"`, `include: ["test/e2e/**/*.e2e.spec.ts"]`, `fileParallelism: false`, `testTimeout: 30_000`, `hookTimeout: 30_000`).
  - Add `"test:e2e": "pnpm run build && vitest run --config vitest.e2e.config.ts"` to `apps/orchestrator/package.json` so `dist/workflows-bundle.js` is always compiled before live E2E runs (`turbo run test:e2e` only triggers upstream `^build`).
  - **Build-Time Workflow Bundling (`apps/orchestrator/scripts/bundle-workflows.mjs`):** `pnpm --filter @credify/orchestrator run build` runs `tsc -p tsconfig.build.json && node scripts/bundle-workflows.mjs`, calling `@temporalio/worker`'s `bundleWorkflowCode` on `src/workflows/index.ts` and writing `dist/workflows-bundle.js`. At runtime, `TemporalWorkerService` loads `{ workflowBundle: { codePath } }` when `dist/workflows-bundle.js` is present (`NODE_ENV === "production"` or built artifact exists) and falls back to `workflowsPath` in unbuilt dev watch loops.
- **Deterministic Versioned Workflow (`apps/orchestrator/src/workflows/system-ping.v1.ts`):**
  - Exported from `src/workflows/index.ts` as `systemPingWorkflowV1`.
  - Uses `@temporalio/workflow` (`proxyActivities`, `uuid4`) and `import type` only—zero Node I/O, zero `@credify/server` runtime imports.
  - Configures four `proxyActivities` clients (one per task queue: `main`, `render`, `email`, `webhooks`, `startToCloseTimeout: "10s"`, retry `{ maximumAttempts: 3, initialInterval: "500ms", backoffCoefficient: 2 }`) and executes all four probes in parallel (`Promise.all`), returning `SystemPingResult`.
- **NestJS DI Activity Classes (`apps/orchestrator/src/activities/`):**
  - Standard `@Injectable()` providers registered in `apps/orchestrator/src/app.module.ts` (importing `ConfigModule.forRoot({ isGlobal: true })` + `ServerModule`; **zero** `new PrismaClient()` or manual `new ConfigService()`). Because `ServerModule` runs `EncryptionService.onModuleInit()`, `apps/orchestrator/test/e2e/` test bootstrap ensures a valid ephemeral 64-hex `ENCRYPTION_LOCAL_KEY` is set when absent (matching `createLiveBackendApp` in `apps/backend/test/e2e/helpers/e2e-app.ts`):
    1. `MainQueueActivities` (`queue: "main"`): Injects `RoleRepository` from `@credify/server`, calls `listSystemRoles()` via Prisma 7, and returns `{ queue: "main", ok: true, workerPid, checkedAtIso, systemRoleCount }`.
    2. `RenderQueueActivities` (`queue: "render"`): Injects `StorageProviderManager` from `@credify/server` and returns `{ queue: "render", ok: true, workerPid, checkedAtIso, storageProvider }` (ready to host `F007` zero-binary `satori`/`resvg`/`pdf-lib` activities).
    3. `EmailQueueActivities` (`queue: "email"`): Injects `EmailProviderManager` from `@credify/server` and returns `{ queue: "email", ok: true, workerPid, checkedAtIso, emailProvider }`.
    4. `WebhookQueueActivities` (`queue: "webhooks"`): Injects `BillingService` from `@credify/server` and returns `{ queue: "webhooks", ok: true, workerPid, checkedAtIso, billingEnabled }` (ready to host `F008` outbound webhook delivery activities).
  - Activity methods are bound with `.bind(instance)` when registering each queue's `activities` object on `Worker.create(...)` so `this` preserves NestJS DI context.
- **Multi-Queue `TemporalWorkerService` & `GET /health` (`PORT=4100`):**
  - Establishes **1 shared `NativeConnection`** to `TEMPORAL_ADDRESS` (supporting `TEMPORAL_TLS` and `TEMPORAL_API_KEY`) with bounded exponential startup retry (up to 10 attempts, `500ms` → `5s`, aborting immediately on `onModuleDestroy`) so container orchestration tolerates `temporalio/auto-setup` namespace initialization.
  - Creates and runs **4 `Worker` instances** concurrently over that shared `NativeConnection`:
    1. `main`: `workflowBundle` / `workflowsPath` + `MainQueueActivities`, `maxConcurrentWorkflowTaskExecutions: 20`, `maxConcurrentActivityTaskExecutions: TEMPORAL_MAIN_MAX_CONCURRENT` (`20`).
    2. `render`: **activity-only** (`RenderQueueActivities`, no workflow polling), `maxConcurrentActivityTaskExecutions: TEMPORAL_RENDER_MAX_CONCURRENT` (`4`).
    3. `email`: **activity-only** (`EmailQueueActivities`, no workflow polling), `maxConcurrentActivityTaskExecutions: TEMPORAL_EMAIL_MAX_CONCURRENT` (`10`), `maxTaskQueueActivitiesPerSecond: TEMPORAL_EMAIL_RPS` (`10`).
    4. `webhooks`: **activity-only** (`WebhookQueueActivities`, no workflow polling), `maxConcurrentActivityTaskExecutions: TEMPORAL_WEBHOOKS_MAX_CONCURRENT` (`20`).
  - Graceful shutdown (`onModuleDestroy` + `app.enableShutdownHooks()` in `src/main.ts`): Calls `worker.shutdown()` across all 4 workers, awaits `worker.run()` completion, and closes `NativeConnection`.
  - **`GET /health` (`apps/orchestrator/src/health.controller.ts`):**
    - Returns **`200 OK`** when `NativeConnection` is active and all 4 workers report state `"RUNNING"`:
      ```json
      {
        "status": "ok",
        "service": "credify-orchestrator",
        "version": "0.1.0",
        "timestamp": "2026-11-25T16:00:00.000Z",
        "temporal": {
          "connected": true,
          "namespace": "default",
          "queues": {
            "main": "RUNNING",
            "render": "RUNNING",
            "email": "RUNNING",
            "webhooks": "RUNNING"
          }
        }
      }
      ```
    - Returns **`503 Service Unavailable`** (`status: "starting" | "degraded" | "stopping"`) if any worker is not yet `"RUNNING"`, failed, or draining.

### 4.5 Owned UI Kit, Theme System, HTTP Client & SWR Hooks (`libraries/react-shared`)

Add `swr` (`^2.5.1`) to `libraries/react-shared/package.json` `peerDependencies` (and `devDependencies`, alongside `jsdom` for Vitest DOM unit tests in `libraries/react-shared/vitest.config.ts` with `environment: "jsdom"`) so `@credify/react-shared` and `@credify/frontend` share a single `SWRConfig` cache instance, with zero third-party UI component libraries (`ADR-006`). All relative imports inside `libraries/react-shared/src/**` use explicit `.js` extensions (`NodeNext`).

1. **Synchronous `VariableContextComponent` Hydration Fix (`src/context/variable-context.tsx`):**
   - Update `VariableContextComponent` so `if (typeof window !== "undefined") { window.__CREDIFY_VARS__ = vars; }` runs synchronously during client render (in addition to `useEffect` sync), guaranteeing `loadVars()` returns the SSR-injected runtime variables (`apiBaseUrl`, `billingEnabled`, etc.) *before* any child component's initial mount `useEffect` fires (preventing child mount effects from falling back to `DEFAULT_VARS.apiBaseUrl` `"http://localhost:4000/api"` on self-hosted/custom domains).

2. **Theme System (`src/context/theme-context.tsx`):**
   - `export type ThemePreference = "light" | "dark" | "system";`
   - `export type ResolvedTheme = "light" | "dark";`
   - Storage key: `"credify:theme"` (`default: "system"`).
   - `THEME_INIT_SCRIPT`: Compact, self-contained synchronous inline script injected in `<head>` of `apps/frontend/src/app/layout.tsx` that reads `localStorage.getItem("credify:theme")` and `window.matchMedia("(prefers-color-scheme: dark)")` before first paint and sets `document.documentElement.dataset.theme = resolved` (`"light" | "dark"`) + `document.documentElement.style.colorScheme = resolved` to eliminate FOUC.
   - `ThemeProvider` & `useTheme()`: Exposes `{ preference, resolvedTheme, setPreference }` and subscribes to `matchMedia` changes when `preference === "system"`.

3. **Typed `apiFetch` & Single-Flight Silent Refresh (`src/api/api-client.ts`):**
   - `export const CREDIFY_API_VERSION = "2026-11-01";`
   - `export class ApiError extends Error { statusCode: number; code?: string; details?: Record<string, unknown>; }`
   - `export interface ApiFetchOptions extends Omit<RequestInit, "body"> { body?: unknown; orgId?: string | null; workspaceId?: string | null; skipAuthRefresh?: boolean; baseUrl?: string; }`
   - Resolves `baseUrl = options.baseUrl ?? loadVars().apiBaseUrl`, sets `credentials: "include"`, `Credify-Version: CREDIFY_API_VERSION`, `x-credify-org` (when `orgId` provided), `x-credify-workspace` (when `workspaceId` provided), and `Content-Type: "application/json"` when `body !== undefined`.
   - **Single-Flight `401` Refresh Mutex:** On `401 Unauthorized` (when `!options.skipAuthRefresh` and path is not `/auth/login`, `/auth/register`, `/auth/refresh`, `/auth/logout`, `/auth/forgot-password`, or `/auth/reset-password`), shares a single module-level in-flight `POST /auth/refresh` promise (using the resolved `baseUrl`) across concurrent callers. If refresh succeeds (`200`), retries the original request once (`skipAuthRefresh: true`, preserving `baseUrl`); if refresh fails, rejects with `ApiError(401, ...)` so the session guard transitions cleanly to `/login`.

4. **Strict 1-Endpoint-Per-Hook SWR Wrappers (`src/hooks/*.ts`, `CONSTITUTION.md` Law #10):**
   Every hook calls `useSWR` directly at its top level using `useVariables().apiBaseUrl` and composite cache keys (`null` when required tenant IDs or `enabled` flags are falsy) — never returning nested hook factories:
   - `useAuthProviders()` → `GET /auth/providers`
   - `useAuthMe(enabled = true)` → `GET /auth/me`
   - `useOrganizations(enabled = true)` → `GET /orgs`
   - `useCurrentOrganization(orgId)` → `GET /orgs/current` (key: `orgId ? ["/orgs/current", orgId] : null`)
   - `useOrgMembers(orgId, enabled = true)` → `GET /orgs/current/members` (key: `orgId && enabled ? ["/orgs/current/members", orgId] : null` — disabled for `VIEWER`, who lacks `org:members:read`)
   - `useOrgInvites(orgId, enabled = true)` → `GET /orgs/current/invites` (key: `orgId && enabled ? ["/orgs/current/invites", orgId] : null`)
   - `useWorkspaces(orgId)` → `GET /workspaces` (key: `orgId ? ["/workspaces", orgId] : null`)
   - `useCurrentWorkspace(orgId, workspaceId)` → `GET /workspaces/current` (key: `orgId && workspaceId ? ["/workspaces/current", orgId, workspaceId] : null`)
   - `useWorkspaceMembers(orgId, workspaceId)` → `GET /workspaces/current/members` (key: `orgId && workspaceId ? ["/workspaces/current", orgId, workspaceId] : null`)
   - `useOrgBilling(orgId, enabled = true)` → `GET /orgs/current/billing` (key: `orgId && enabled ? ["/orgs/current/billing", orgId] : null`)
   - Typed imperative mutation helpers (`src/api/mutations.ts`) for `login`, `register`, `logout`, `forgotPassword`, `resetPassword`, `inspectInvite`, `acceptInvite`, `createOrganization`, `updateOrganization`, `deleteOrganization`, `updateOrgMemberRole`, `removeOrgMember`, `createOrgInvite`, `revokeOrgInvite`, `createWorkspace`, `updateWorkspace`, `deleteWorkspace`, `addWorkspaceMember`, `removeWorkspaceMember`, `createBillingCheckout`, and `createBillingPortal`.

5. **Owned Native UI Primitives (`src/components/*.tsx`):**
   All components style exclusively via semantic Tailwind v4 tokens (`bg-surface`, `text-fg`, `border-border`, `text-muted`, etc.) so both light and dark themes have WCAG AA contrast:
   - `Button` (refactored from hardcoded dark classes to semantic theme tokens; variants `primary | secondary | ghost | danger`, sizes `sm | md | lg`, `loading?: boolean`).
   - `Input` (`label`, `hint`, `error`, `id` auto-linked via `useId()`, `aria-invalid`, `aria-describedby`).
   - `Select` (native `<select>` + `ChevronDown` icon, `label`, `hint`, `error`, typed `options`).
   - `Dialog` (built on native HTML `<dialog>` via `showModal()` / `close()`, backdrop click dismissal, native `cancel` / `Escape` sync, `title`, `description`, `footer`).
   - `Toast` (`ToastProvider` + `useToast()` queue with `success | error | info` variants, auto-dismiss timer, dismiss button, and `role="status"` / `aria-live="polite"` region).
   - `Badge` (variants `neutral | brand | success | warning | danger | milestone`).
   - `DataTable<T>` (typed column definitions, `rowKey`, loading skeleton rows, `emptyState` slot, semantic `<table>`/`<thead>`/`<tbody>` markup with horizontal overflow wrapper).
   - `EmptyState` (`icon`, `title`, `description`, optional `milestoneBadge`, optional `action` slot).

### 4.6 Frontend App Shell & Route Contracts (`apps/frontend`)

- **Root Layout & Semantic Theme Tokens (`src/app/layout.tsx` & `src/app/globals.css`):**
  - `layout.tsx` remains `export const dynamic = "force-dynamic"`, injects `<script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />` in `<head>` (`<html lang="en" suppressHydrationWarning>`), and wraps `{children}` in `<VariableContextComponent ...>` → `<ThemeProvider>` → `<ToastProvider>`.
  - `globals.css` defines `:root` (light theme) and `[data-theme="dark"]` (dark theme) CSS variables mapped via Tailwind CSS v4 `@theme` (`--color-bg`, `--color-surface`, `--color-surface-elevated`, `--color-border`, `--color-fg`, `--color-muted`, `--color-brand`, `--color-brand-hover`, `--color-danger`, `--color-success`, `--color-warning`).

- **Multi-Tenant Session & Context State (`src/context/tenant-context.tsx`):**
  - Persists selected `orgId` (`"credify:activeOrgId"`) and per-org `workspaceId` (`"credify:activeWorkspaceId:<orgId>"`) in `localStorage`.
  - Validates persisted IDs against `useAuthMe().data.organizations`:
    - Unauthenticated (`401` after refresh attempt) → redirects to `/login?returnTo=<encodedCurrentPath>`.
    - Authenticated with `organizations.length === 0` → redirects to `/onboarding`.
    - Authenticated with `organizations.length >= 1` → resolves valid `activeOrg` (falling back to `organizations[0]`) and valid `activeWorkspace` within `activeOrg.workspaces` (falling back to `isDefault` workspace or `workspaces[0]`). Switching `activeOrg` or `activeWorkspace` automatically updates all tenant-scoped SWR tuple keys without stale cross-tenant flashes.

- **Route Map (`apps/frontend/src/app/`):**

| Route Group / Path        | Access Rule                                    | Backend Integration & UX Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| :------------------------ | :--------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `(auth)/login`            | Public (redirects to `/` if already signed in) | Email/password login (`POST /api/auth/login`), dynamic OAuth/OIDC buttons filtering `useAuthProviders()` to `kind === "oauth"` (zero hardcoded provider `if` branches). When `?inviteToken=...` is present, OAuth buttons pass `${apiBaseUrl}/auth/oauth/${id}?inviteToken=${token}&returnTo=/` (so `AuthService.completeOAuthCallback` validates and accepts the invite atomically on the server, including under `DISABLE_REGISTRATION=true`, and lands on `/`), while local password login (`POST /api/auth/login`) sets `returnTo=/invites/accept?token=...` so existing accounts complete `POST /api/orgs/invites/accept` post-login. Links to `/forgot-password` and `/register` (honoring `registrationEnabled` + `?inviteToken=`). |
| `(auth)/register`         | Public                                         | Local signup (`POST /api/auth/register`). When `?inviteToken=...` is present, pre-fills/locks `invitedEmail` via `POST /api/orgs/invites/inspect`, submits `inviteToken` in `RegisterDto` (which atomically accepts the invite and returns `organizationId`), sets `activeOrgId = result.organizationId`, and routes directly to `/` (avoiding a `410 Gone` double-accept on `/invites/accept`). Shows clear lockdown guidance when `registrationEnabled === false` without an invite.                                                                                                                                                                                                                                              |
| `(auth)/forgot-password`  | Public                                         | Calls `POST /api/auth/forgot-password` and displays anti-enumeration confirmation banner.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `(auth)/reset-password`   | Public                                         | Reads `?token=...`, validates new password (`8–128` chars), calls `POST /api/auth/reset-password`, and links to `/login`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `(auth)/invites/accept`   | Public / Auth                                  | Reads `?token=...` and inspects via `POST /api/orgs/invites/inspect` (body-only). If unauthenticated, offers 1-click Login (`/login?inviteToken=...`), Register (`/register?inviteToken=...`), and OAuth (`${apiBaseUrl}/auth/oauth/${id}?inviteToken=${token}&returnTo=/`). If authenticated, calls `POST /api/orgs/invites/accept` once (surfacing clear account-mismatch UI with Switch Account action on `403` and clean expired/consumed state on `404`/`410`).                                                                                                                                                                                                                                                        |
| `(onboarding)/onboarding` | Authenticated                                  | First-org creation form (`name`, auto-slugged editable `slug` matching `/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/`) calling `POST /api/orgs`, setting `activeOrgId`, and routing to `/`. Handles `403` under `DISABLE_REGISTRATION=true` cleanly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `(dashboard)/`            | Authenticated + Active Org                     | Dashboard Overview: active Organization & Workspace summary cards, quick-actions (`Invite Team`, `Manage Workspaces`, `Explore M1 Roadmap`), and live runtime mode status.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `(dashboard)/templates`   | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 1 · F007` explaining deterministic `satori`/SVG overlay templates (zero fake mock rows).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `(dashboard)/credentials` | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 1 · F005–F008` explaining Open Badges 3.0 `did:web` credentials & W3C Bitstring revocation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `(dashboard)/batch`       | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 2 · F010` explaining fuzzy CSV/XLSX roster preflight & Batch Studio.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `(dashboard)/domains`     | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 2 · F009` explaining zero-tax CNAME white-labeling & custom DKIM email.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `(dashboard)/webhooks`    | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 1 · F008` explaining signed outbound B2B webhooks & replay logs.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `(dashboard)/api-keys`    | Authenticated + Active Org                     | Honest `EmptyState` badged `Milestone 1 · F008` explaining scoped `cred_live_` / `cred_test_` API keys.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `(dashboard)/team`        | Authenticated + Active Org                     | Live Org Members `DataTable` (`useOrgMembers(orgId, activeOrg.role !== "VIEWER")`; renders a read-restricted `EmptyState` notice for `VIEWER`, who lacks `org:members:read` in `F002`), role selector (`PATCH` for `OWNER`/`ADMIN`), remove action (`DELETE`), Pending Invites `DataTable` (`useOrgInvites` for `OWNER`/`ADMIN`), "Invite Member" `<Dialog>` (`POST /api/orgs/current/invites`, displaying copyable one-time `inviteUrl` for SMTP-free self-hosters), and Workspace Members management (`useWorkspaceMembers`, viewable by all workspace roles including `VIEWER`, with `POST`/`DELETE` gated to workspace `OWNER`/`ADMIN`).                                                                                |
| `(dashboard)/billing`     | Authenticated + `OWNER \| ADMIN`               | Sidebar link hidden for `MEMBER`/`VIEWER` (who lack `org:billing:read`; direct navigation shows role-restricted `EmptyState`). For `OWNER`/`ADMIN`: when `!billingEnabled` (`selfHosted`), displays `"Self-Hosted · Unlimited"` parity banner + live usage counters (`credentials`, `workspaces`, `members`, `templates`) with **zero** upgrade/paywall CTAs; when `billingEnabled`, displays current `planTier`, quota progress bars (`effectiveLimit` incl. `extraCredits`), tier upgrade cards (`STARTER`, `GROWTH`, `SCALE` → `POST /api/orgs/current/billing/checkout`), and `Manage Subscription` (`POST /api/orgs/current/billing/portal` when `hasBillingCustomer`).                                                        |
| `(dashboard)/settings`    | Authenticated + Active Org                     | Organization profile form (`PATCH /api/orgs/current` for `OWNER`/`ADMIN`), active Workspace settings (`PATCH` / `DELETE /api/workspaces/current` blocking last-workspace delete), `OWNER`-only soft-delete organization `<Dialog>` (`DELETE /api/orgs/current`), and SSR `VariableContext` runtime diagnostics card.                                                                                                                                                                                                                                                                                                                                                                                                        |

- **Dashboard Shell Chrome (`(dashboard)/layout.tsx`):**
  - Persistent desktop sidebar + responsive mobile `<Dialog>` navigation drawer.
  - **Organization & Workspace Switchers:** Dropdown/select controls backed by `useAuthMe()` plus `<Dialog>` flows for `+ New Organization` (`POST /api/orgs`) and `+ New Workspace` (`POST /api/workspaces`, surfacing `402 PLAN_LIMIT_EXCEEDED` cleanly if Cloud `FREE` cap is hit).
  - **Theme Toggle:** Cycles/selects `light`, `dark`, and `system` via `useTheme()`.
  - **User Session Footer:** Displays `user.name`, `user.email`, active role `Badge`, and `Sign out` (`POST /api/auth/logout` + clears SWR cache + navigates to `/login`).

- **Frontend Unit, Playwright Browser E2E & CI Pipeline Contracts (`apps/frontend` & `.github/workflows/ci.yml`):**
  - **`apps/frontend/vitest.config.ts`:** Sets `environment: "jsdom"` and `include: ["src/**/*.spec.{ts,tsx}"]` so `pnpm run test` / `pnpm run verify` runs component/logic unit specs cleanly and never executes Playwright `test/e2e/**` files.
  - **Dependencies & Scripts (`apps/frontend/package.json` & root `package.json`):** Add `jsdom`, `@playwright/test`, `pg`, and `@types/pg` to `apps/frontend` `devDependencies`; add `"test:e2e:browser": "playwright test"` in `apps/frontend/package.json` and `"test:e2e:browser": "pnpm --filter @credify/frontend run test:e2e:browser"` in root `package.json`.
  - **`apps/frontend/tsconfig.json`:** Extend `include` with `"test/**/*.ts"` and `"playwright.config.ts"`.
  - **`apps/frontend/playwright.config.ts`:** Runs headless Chromium (`workers: 1` against shared `credify_test` DB) targeting `FRONTEND_URL` (`http://localhost:3000`) with `webServer` entries starting `@credify/backend` (`PORT=4000`) and `@credify/frontend` (`PORT=3000`, `reuseExistingServer: !process.env.CI`).
  - **`.github/workflows/ci.yml` Live-Stack & Browser E2E Jobs:**
    1. **`integration-and-obv3`:** Because GitHub Actions `services:` start in parallel without `depends_on`, run ordered Docker steps after PostgreSQL 18.7 (`credify_test`) is healthy—first running `temporalio/admin-tools:1.28.1-tctl-1.18.4-cli-1.4.1` (`--network host`, `PGHOST=127.0.0.1`, `PGUSER=credify`, `PGPASSWORD=credify_ci_password`) executing `var/docker/init-temporal-db.sh`, then starting `temporalio/auto-setup:1.28.1` (`--network host`, `SKIP_SCHEMA_SETUP="true"`, `POSTGRES_SEEDS=127.0.0.1`) and polling readiness on `127.0.0.1:7233`, building `@credify/commands` and `@credify/orchestrator` (`dist/workflows-bundle.js`), and executing `pnpm run config:check`, `pnpm run temporal:ping`, and `pnpm run test:e2e`.
    2. **`frontend-e2e`:** Dedicated job (`needs: verify`) with `postgres:18.7-alpine` (`credify_test`) + `redis:8-alpine` services and ephemeral `ENCRYPTION_LOCAL_KEY`, running `pnpm run db:generate`, `pnpm run db:migrate:deploy`, `pnpm run db:seed`, building `@credify/backend` and `@credify/frontend`, installing Chromium (`pnpm --filter @credify/frontend exec playwright install --with-deps chromium`), and running `pnpm run test:e2e:browser`.

### 4.7 Mechanical ESLint Guardrails (`eslint.config.mjs`)

Extend root `eslint.config.mjs` (installing `eslint-plugin-react-hooks` as root `devDependency`) so architectural laws are enforced mechanically during `pnpm run lint`:

1. **Temporal Workflow Sandbox Determinism (`apps/orchestrator/src/workflows/**/*.ts`):**
   - `no-restricted-imports` erroring on `@credify/server`, `@credify/server/*`, `@prisma/client`, `node:*`, `fs`, `path`, `crypto`, `http`, `https`, `net`, `tls`, `child_process`, `os`, `stream`, `zlib`.
2. **Frontend & Shared UI Isolation:**
   - Enable `eslint-plugin-react-hooks` (`react-hooks/rules-of-hooks: "error"`, `react-hooks/exhaustive-deps: "warn"`) scoped to `apps/frontend/src/**/*.{ts,tsx}` and `libraries/react-shared/src/**/*.{ts,tsx}` (excluding `apps/frontend/test/e2e/**` so Playwright fixture `use` callbacks never trigger React 19 `use()` false positives).
   - `no-restricted-imports` across `apps/frontend/**/*.{ts,tsx}` and `libraries/react-shared/**/*.{ts,tsx}` erroring on `@credify/server`, `@credify/backend`, `@credify/orchestrator`, `@credify/commands`, and banned third-party UI kits (`@mui/*`, `@mantine/*`, `@chakra-ui/*`, `@radix-ui/*`, `@headlessui/*`, `antd`, `primereact*`).
3. **Zero-Chromium Runtime Guardrail (`CONSTITUTION.md` Law #6):**
   - `no-restricted-imports` across `apps/*/src/**/*.{ts,tsx}` and `libraries/*/src/**/*.{ts,tsx}` erroring on `@playwright/*`, `playwright`, `playwright-core`, `puppeteer`, and `puppeteer-core` so browser automation can never leak into runtime application or library code.
4. **Runtime `VariableContext` Enforcement (`libraries/react-shared/src/**/*.{ts,tsx}` and `apps/frontend/src/**/*.{ts,tsx}` excluding `apps/frontend/src/app/layout.tsx`):**
   - `no-restricted-syntax` erroring on `MemberExpression` reading `process.env.NEXT_PUBLIC_*` (and any `process.env` access inside `libraries/react-shared/src/**`).

---

## 5. Security, Multi-Tenancy & Edge Cases

### 5.1 Worker Isolation & Zero-Binary Temporal Payloads

- `apps/backend` imports `ServerModule` (`TemporalClientModule` only) and **never** imports `@temporalio/worker` or starts a worker polling loop, guaranteeing HTTP pods cannot be starved by background CPU/I/O tasks.
- `TemporalClientService` rejects binary buffers and oversized (`> 64 KB`) workflow inputs up front, enforcing `CONSTITUTION.md` Law #7 from the first workflow onward.
- When `TEMPORAL_API_KEY` is configured, `ConfigurationChecker` requires `TEMPORAL_TLS="true"`, preventing accidental transmission of Temporal Cloud credentials over unencrypted gRPC.

### 5.2 XSS-Safe Token Custody, Single-Flight Refresh & Open-Redirect Safety

- Access and refresh tokens remain strictly in `F002`'s `httpOnly` `SameSite=Lax` cookies—`apps/frontend` and `@credify/react-shared` **never** store JWTs or refresh tokens in `localStorage` or `sessionStorage`.
- Concurrent `401` responses from parallel SWR hooks coalesce onto one `POST /api/auth/refresh` request so `F002`'s refresh-token reuse detector (`familyId` revocation on replay) is never falsely triggered by simultaneous browser requests!
- Frontend `returnTo` handling validates paths start with a single `/` (not `//` or `\` and no protocol scheme) before redirecting post-login, mirroring `F002`'s server-side open-redirect guard.
- Invite tokens on `/invites/accept?token=...` are inspected and accepted exclusively via `POST` JSON bodies (`POST /api/orgs/invites/inspect`, `POST /api/orgs/invites/accept`) and never echoed into external links or analytics.

### 5.3 Multi-Tenant Context Switching & Role-Gated Surfaces

- Switching organizations or workspaces immediately updates the tuple keys of every SWR hook (`["/orgs/current/members", orgId]`, `["/workspaces/current", orgId, workspaceId]`), preventing cross-tenant data bleed between cached views.
- When a tenant-scoped request (`x-credify-org` / `x-credify-workspace`) returns `403 Forbidden`, the dashboard revalidates `useAuthMe()` once (deduped) and **only** switches `activeOrgId` / `activeWorkspaceId` to a remaining membership (or redirects to `/onboarding` if none remain) when the active organization or workspace is no longer present in the refreshed `me.organizations` list—ensuring legitimate role/permission `403`s (`OrgRolesGuard`, `WorkspaceRolesGuard`, `DISABLE_REGISTRATION`) never trigger false tenant resets or revalidation loops.
- `MEMBER` and `VIEWER` roles do not see the `Billing` nav item (`F003` restricts `org:billing:read` to `OWNER`/`ADMIN`), `VIEWER` does not fetch `GET /orgs/current/members` on `/team` (`F002` restricts `org:members:read` to `OWNER`/`ADMIN`/`MEMBER`, while `VIEWER` still views assigned Workspace Members), and mutating controls on `/team` and `/settings` disable/hide cleanly according to the caller's effective role (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).

### 5.4 Live-Stack E2E & Browser E2E Safety (`ADR-007`)

- Both `apps/orchestrator/test/e2e/` and `apps/frontend/test/e2e/` enforce `assertSafeE2eDatabaseUrl()` (`*_test` database name or `CREDIFY_E2E_ALLOW_RESET="true"`) before resetting database state (`apps/frontend/test/e2e/` uses `pg` in `devDependencies` for test-only table truncation without importing `@credify/server`).
- Per `CONSTITUTION.md` Law #6 and `ADR-007` §4, `@playwright/test` is installed strictly as a `devDependency` in `apps/frontend` for browser E2E testing (`pnpm run test:e2e:browser`) and is mechanically blocked from any runtime `src/**` application or library code via ESLint.

---

## 6. Acceptance Criteria

- `AC-1`: `apps/orchestrator` initializes against Temporal backed by PostgreSQL 18.7 (`var/docker/init-temporal-db.sh`, zero Elasticsearch), connects 1 shared `NativeConnection` across 4 task-queue workers (`main` with build-time `workflowBundle` + `workflowsPath` fallback, and activity-only `render`, `email` with `maxTaskQueueActivitiesPerSecond`, and `webhooks`), serves `200 OK` on `GET /health` once all 4 queues are `"RUNNING"` (`503` otherwise), and completes `systemPingWorkflowV1` across all 4 queues using NestJS DI-injected `@credify/server` services (`RoleRepository.listSystemRoles()`, `StorageProviderManager`, `EmailProviderManager`, `BillingService`) with zero `new PrismaClient()` calls and zero raw SQL.
- `AC-2`: `libraries/server` exposes `TemporalClientModule` and `TemporalClientService` using `@temporalio/client` only (zero `@temporalio/worker` dependency in `@credify/server` or `apps/backend`), connects lazily on first workflow call, rejects raw binary (`ArrayBuffer` / `ArrayBufferView` prior to `toJSON()`) and `> 64 KB` workflow inputs (`400`), and allows `apps/backend` and `pnpm run temporal:ping` (`apps/commands` bootstrapping `TemporalClientModule` directly) to execute `systemPingWorkflowV1` without running any worker pool in the HTTP API or CLI process.
- `AC-3`: `ConfigurationChecker` validates `TEMPORAL_ADDRESS` (`host:port`, rejecting `http://`/`https://`), `TEMPORAL_NAMESPACE`, `TEMPORAL_TLS`, enforces `TEMPORAL_TLS="true"` whenever `TEMPORAL_API_KEY` is set, and validates positive bounds on `TEMPORAL_*_MAX_CONCURRENT` and `TEMPORAL_EMAIL_RPS`.
- `AC-4`: `@credify/react-shared` synchronously populates `window.__CREDIFY_VARS__` in `VariableContextComponent` before child mount effects (verified via unit test against a non-localhost `apiBaseUrl`), ships semantic light/dark `ThemeProvider` (`THEME_INIT_SCRIPT` zero-FOUC `<head>` initializer defaulting to `"system"`), single-flight `401`-refreshing `apiFetch` (preserving `baseUrl` and preventing false refresh-token replay revocations across concurrent requests), strict 1-endpoint-per-hook SWR hooks (`rules-of-hooks` compliant), and owned native UI primitives (`Button`, `Input`, `Select`, `Dialog` on `<dialog>`, `Toast`, `Badge`, `DataTable`, `EmptyState`) with zero third-party UI widget libraries.
- `AC-5`: `apps/frontend` delivers working end-to-end flows for `/login` (local + dynamic `kind === "oauth"` provider buttons), `/register`, `/forgot-password`, `/reset-password`, `/invites/accept` (preserving `inviteToken` across Login, Register, and OAuth without `403` under `DISABLE_REGISTRATION=true` or `410` double-acceptance), `/onboarding` (`0`-org bootstrap), `(dashboard)` Org & Workspace switchers + creation modals, `/team` (gating `useOrgMembers` for `VIEWER` while showing Workspace Members, plus roles and pending invites with copyable one-time `inviteUrl`), `/settings`, and `/billing` (displaying `"Self-Hosted · Unlimited"` + live usage with zero paywall CTAs when `!billingEnabled`, Cloud Checkout/Portal when `billingEnabled`, and hiding `Billing` from `MEMBER`/`VIEWER`), while rendering honest milestone-badged `EmptyState` views for `/templates`, `/credentials`, `/batch`, `/domains`, `/webhooks`, and `/api-keys`.
- `AC-6`: Root `eslint.config.mjs` mechanically blocks Node/server imports inside `apps/orchestrator/src/workflows/**`, blocks `@credify/server` and third-party UI kits in `apps/frontend` and `libraries/react-shared`, blocks `@playwright/*` and `puppeteer*` in runtime `src/**` files, enforces `react-hooks/rules-of-hooks` across `src/**/*.{ts,tsx}`, and blocks `process.env.NEXT_PUBLIC_*` in client code (all runtime config read via `useVariables()`).
- `AC-7`: `pnpm run verify` (lint, typecheck including `test/**` without `TS6059`, isolated unit tests across all workspaces, Next.js standalone build + orchestrator `dist/workflows-bundle.js` build), live-stack `pnpm run test:e2e` (including `apps/orchestrator/test/e2e/` and `pnpm run temporal:ping` against PostgreSQL 18.7 + Redis 8 + Temporal initialized via `init-temporal-db.sh` in `.github/workflows/ci.yml`), and Playwright browser E2E `pnpm run test:e2e:browser` (`apps/frontend/test/e2e/` + dedicated CI `frontend-e2e` job covering register → onboarding → dashboard org/workspace switch → team invite → self-host billing → theme toggle → logout) pass with zero errors.

---

## 7. Verification Plan

```bash
# 1. Fast zero-infra monorepo gate (lint + typecheck + unit tests + workflow bundle & Next.js build)
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm run verify

# 2. Live-stack Node E2E gate (PostgreSQL 18.7 credify_test + Redis 8 + Temporal via init-temporal-db.sh)
docker compose up -d postgres redis temporal-db-init temporal
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run temporal:ping
pnpm run test:e2e

# 3. Live-stack Playwright browser E2E gate (PostgreSQL 18.7 credify_test + Redis 8 + Backend + Next.js Frontend)
pnpm run test:e2e:browser
```
