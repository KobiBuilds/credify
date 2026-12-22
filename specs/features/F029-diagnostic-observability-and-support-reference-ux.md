---
id: F029
title: Diagnostic Observability Correlation, Error Reference IDs & Configurable Support Link
milestone: M6
wedge: Core / Cloud
license_zone: AGPL-3.0
status: verified
depends_on: [F021, F022, F023]
---

# F029 — Diagnostic Observability Correlation, Error Reference IDs & Configurable Support Link

## 1. Objective & Market Link

Close the final diagnostic gap between **user-reported issues**, **application logs/traces/Sentry**, and **Temporal background workflows** for both self-hosted operators and Credify Cloud (`CONSTITUTION.md` Law #3, Zero-Fork Self-Host Parity):

- **First-Class Domain Correlation in Structured Logs & Sentry:** Enrich `RequestContextStore`, `CredifyLoggerService`, `ObservabilityExceptionFilter`, and Temporal worker activity logs with non-PII domain identifiers (`batchId`, `asyncJobId`, `workflowId`, `credentialId`, `errorCode`, `httpStatus`) so operators and automated triage pipelines can diagnose ~90% of failures directly from structured logs, OpenTelemetry traces, and Sentry without manual database fishing.
- **Deterministic Temporal Activity Context Propagation (`Law #7`):** Register an always-on activity inbound interceptor across all four Temporal workers (`main`, `render`, `email`, `webhooks`) that binds `workflowId` and allowlisted non-PII input IDs into `RequestContextStore` and emits structured failure logs + Sentry tags — with **zero** modifications to deployed workflow files or activity signatures.
- **Copyable Error Reference IDs & Configurable Support Channel (`Law #10`):** Expose `X-Request-Id` on `ApiError`, render a copyable `Ref: <id>` badge inside error toasts and `/jobs` failure details, and add optional `SUPPORT_URL` / `SUPPORT_EMAIL` SSR runtime configuration rendering a clean **Help & Support** link in `DashboardShell` when configured.

---

## 2. Explicit Non-Goals

- Adding Prisma models, columns, or SQL migrations (zero database schema changes).
- Building an in-app ticketing database, `POST /api/feedback` endpoint, or third-party chat/Sentry browser feedback widget (deferred to a future spec if needed).
- Embedding cloud-provider-specific or managed-hosting IAM/Terraform/Compose infrastructure code into this open-source core repository (all observability and support features remain vendor-neutral with full self-hosted parity per `Law #3`).
- Modifying deployed Temporal workflow business logic files (`apps/orchestrator/src/workflows/*.ts`) or changing existing activity parameter/return signatures (`Law #7`).
- Logging PII (`recipientEmail`, `recipientName`, `actorLabel`, raw CSV cells) or secrets/tokens in structured logs, spans, Sentry tags, or UI reference badges (`Law #10`).
- Adding third-party UI component libraries (`Law #10` — all UI additions use owned native primitives in `libraries/react-shared`).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.
**Encrypted Fields / Explicit `select` Projections:** Unchanged (zero new secret-bearing models or repository queries).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Configuration, Shared Helper & `ConfigurationChecker` (`libraries/helpers`)

Add two optional operator support-channel environment variables to `.env.example`, `turbo.json` (`test:e2e.passThroughEnv`), and `ConfigurationChecker` (`libraries/helpers/src/configuration/configuration.checker.ts`). Both variables are optional across all `ConfigurationServiceRole` values (`"all" | "backend" | "orchestrator"`) and validated whenever non-empty (never required on any role):

| Env Var | Default | Validation |
| :--- | :--- | :--- |
| `SUPPORT_URL` | `""` | Optional valid URL (`<= 2048` chars). Must check `hasAsciiControlChars(raw)` on the **raw untrimmed** `this.env["SUPPORT_URL"]` before trimming. Must use `https://` when `NODE_ENV === "production"`, or `https://` / `http://` in non-production environments. Rejects `javascript:`, `data:`, `vbscript:`, or embedded credentials (`parsed.username` / `parsed.password`). |
| `SUPPORT_EMAIL` | `""` | Optional valid email address (`<= 320` chars). Must check `hasAsciiControlChars(raw)` on the **raw untrimmed** `this.env["SUPPORT_EMAIL"]` before trimming. Must match strict `SAFE_MAILTO_EMAIL_REGEX` (`/^[^\s@?#,;<>'"\\/]+@[^\s@?#,;<>'"\\/]+\.[^\s@?#,;<>'"\\/]+$/`) rejecting `mailto:` query/header/delimiter injection characters (`?`, `#`, `,`, `;`, `<`, `>`, `"`, `'`, `\`, `/`). |

Add shared validation helpers and contract types in `libraries/helpers/src/contracts/runtime.contracts.ts` (re-exported from `@credify/helpers` and reused by both `ConfigurationChecker` and frontend SSR/UI so boot-time and render-time validation never diverge):

```ts
export interface ResolvedSupportLink {
  href: string;
  kind: "url" | "email";
  label: string;
}

export function validateSupportUrl(
  raw: string | null | undefined,
  options?: { allowHttp?: boolean },
): { valid: boolean; normalized?: string; error?: string };

export function validateSupportEmail(
  raw: string | null | undefined,
): { valid: boolean; normalized?: string; error?: string };

export function resolveSupportLink(input: {
  supportUrl?: string | null;
  supportEmail?: string | null;
  allowHttp?: boolean;
}): ResolvedSupportLink | null;
```

- `validateSupportUrl(raw, { allowHttp })` checks `hasAsciiControlChars(raw)` **before** `.trim()`, enforces `normalized.length <= 2048`, parses via `new URL(normalized)`, rejects embedded credentials (`username` or `password`), and allows `https:` always and `http:` only when `allowHttp === true` (default `true` for generic callers; `ConfigurationChecker` passes `allowHttp: nodeEnv !== "production"`, and SSR `apps/frontend/src/app/layout.tsx` enforces `allowHttp: process.env.NODE_ENV !== "production"`).
- `validateSupportEmail(raw)` checks `hasAsciiControlChars(raw)` **before** `.trim()`, enforces `normalized.length <= 320`, and validates against `SAFE_MAILTO_EMAIL_REGEX` (blocking all `mailto:` query/header injection characters).
- `resolveSupportLink({ supportUrl, supportEmail, allowHttp })`:
  - Returns `{ href: normalizedUrl, kind: "url", label: "Help & Support" }` when `validateSupportUrl(supportUrl, { allowHttp }).valid` is `true` and non-empty.
  - Otherwise returns `{ href: \`mailto:${normalizedEmail}\`, kind: "email", label: "Help & Support" }` when `validateSupportEmail(supportEmail).valid` is `true` and non-empty.
  - Otherwise returns `null` (renders nothing in the UI).

### 4.2 Enriched `RequestContextStore`, Structured Logger, Sentry & Exception Filter (`libraries/server` & `apps/backend`)

1. **`RequestContextData` (`libraries/server/src/observability/request-context.store.ts`):**
   - Extend `RequestContextData` with four optional non-PII diagnostic correlation fields:
     ```ts
     export interface RequestContextData {
       requestId: string;
       traceId?: string;
       spanId?: string;
       orgId?: string;
       workspaceId?: string;
       batchId?: string;
       asyncJobId?: string;
       workflowId?: string;
       credentialId?: string;
       actorType?: string;
       actorId?: string;
       actorLabel?: string;
       ipAddress?: string;
       userAgent?: string;
     }
     ```
2. **`CredifyLoggerService` (`libraries/server/src/observability/structured-logger.service.ts`):**
   - In `LOG_FORMAT=json`, emit `batchId`, `asyncJobId`, `workflowId`, and `credentialId` as top-level JSON keys whenever present on `RequestContextStore.get()`.
   - Preserve NestJS `Logger.error(message, stack, metadata)` parameter ordering (`params[0]` parsed as `stack` when string; trailing string popped as `context`; remaining items redacted into `metadataItems`).
   - After `redactSensitiveData()`, scan `metadataItems` in order for plain object entries carrying:
     - `errorCode`: first non-empty string (`<= 128` chars) → promoted to top-level JSON `errorCode` (while keeping `meta` intact).
     - `httpStatus`: first finite integer in `[100, 599]` → promoted to top-level JSON `httpStatus` (while keeping `meta` intact).
   - Never override reserved top-level keys (`severity`, `timestamp`, `service`, `message`, `logging.googleapis.com/*`).
3. **`SentryBootstrap` (`libraries/server/src/observability/sentry.bootstrap.ts`):**
   - Attach `workspaceId`, `batchId`, `asyncJobId`, `workflowId`, and `credentialId` (alongside existing `requestId`, `traceId`, `spanId`, and `orgId`) as non-PII Sentry `tags` inside **both** `scrubSentryEvent()` and `captureSentryException()` whenever present in `RequestContextStore.get()`.
   - Preserve existing secret scrubbing (`redactSensitiveData`) and `@sentry/node` v11's `enableOpenTelemetrySetup: !otelActive` (matching existing `sentry.bootstrap.ts:56` and `apps/frontend/src/instrumentation.ts:107`).
4. **`ObservabilityExceptionFilter` (`apps/backend/src/common/filters/observability-exception.filter.ts`):**
   - Preserve exact `BaseExceptionFilter` behavior (capture strictly unhandled errors and HTTP `>= 500` responses; leave 4xx handling and response serialization untouched).
   - Extract `errorCode`:
     - When `exception instanceof HttpException` and `exception.getResponse()` is an object with a non-empty string `code`, use that `code`; otherwise fall back to `exception.name` (e.g., `InternalServerErrorException`).
     - When `exception instanceof Error` (non-HTTP), use `exception.name` (e.g., `Error`, `TypeError`).
     - Otherwise omit `errorCode`.
   - Call `this.logger.error(message, stack, { httpMethod: method, httpPath: rawPath, httpStatus: status, ...(errorCode ? { errorCode } : {}) })` (explicitly preserving `(message, stack, metadata)` order so `CredifyLoggerService` extracts `stack` and promotes `errorCode`/`httpStatus`).
   - Pass `{ httpMethod: method, httpPath: rawPath, httpStatus: status, ...(errorCode ? { errorCode } : {}) }` to `captureSentryException(...)` (updating `apps/backend/src/common/filters/observability-exception.filter.spec.ts` assertions accordingly).
5. **Domain Context Patching (`libraries/server`):**
   - Call `RequestContextStore.patch(...)` with exact, available non-PII IDs at domain orchestration boundaries once resolved:
     - `B2bCredentialsService`: `batchId`, `asyncJobId`, `workflowId`, `credentialId`
     - `RosterPreflightService.dispatchPreflight`: `batchId`
     - `CredentialsService`: `credentialId`, `batchId`
     - `AsyncJobsService`: `asyncJobId`, `workflowId`
     - `WebhooksService` (`enqueueDeliveriesForEvent`, `replayDelivery`, `deliverAttempt`): `asyncJobId`, `workflowId`, plus optional `credentialId` only when `typeof payload.credentialId === "string"`

### 4.3 Deterministic Temporal Activity Context Interceptor (`apps/orchestrator`, `Law #7`)

1. **New File (`apps/orchestrator/src/interceptors/activity-context.interceptor.ts`):**
   - Implement `CredifyActivityContextInterceptor` using **`import type`** for `@temporalio/worker` (`ActivityInboundCallsInterceptor`, `ActivityExecuteInput`, `Next`) and `@temporalio/activity` (`Context as ActivityContext`) so existing `vi.mock("@temporalio/worker", ...)` unit tests in `apps/orchestrator/src/temporal-worker.service.spec.ts` remain unaffected.
   - Define a strict sanitizer `sanitizeCorrelationId(val: unknown): string | undefined`: returns `trimmed` only when `typeof val === "string"`, `trimmed.length > 0 && trimmed.length <= 128`, `!trimmed.includes("@")`, and `!hasAsciiControlChars(val)`.
   - Extract strictly allowlisted non-PII IDs from `ctx.info` and shallowly from `input.args[0]` (when `input.args[0]` is a non-null plain object):
     - `workflowId`: `sanitizeCorrelationId(ctx.info.workflowExecution?.workflowId)` (guarded with optional chaining for `@temporalio/activity@1.28.0` strict TS compatibility).
     - `requestId`: `workflowId ?? sanitizeCorrelationId(ctx.info.activityId) ?? "temporal-activity"` (guaranteed non-empty `string`).
     - `orgId`: `sanitizeCorrelationId(arg0.organizationId ?? arg0.orgId)`
     - `workspaceId`: `sanitizeCorrelationId(arg0.workspaceId)`
     - `batchId`: `sanitizeCorrelationId(arg0.batchId)`
     - `asyncJobId`: `sanitizeCorrelationId(arg0.asyncJobId ?? arg0.jobId)`
     - `credentialId`: `sanitizeCorrelationId(arg0.credentialId)`
   - **Strict PII Exclusion:** Never inspect or log `recipientEmail`, `recipientName`, `email`, `name`, `items`, `payload`, `signedPayloadJson`, or nested objects from activity arguments.
   - **Scoped Error Handling Inside `AsyncLocalStorage`:** Execute `try { return await next(input); } catch (err) { ... throw err; }` **inside** `RequestContextStore.run(context, async () => { ... })` so `RequestContextStore.get()` remains populated throughout the `catch` block:
     - Extract `errorCode`: `sanitizeCorrelationId((err as { code?: unknown })?.code) ?? (err instanceof Error ? sanitizeCorrelationId(err.name) : undefined) ?? "UNKNOWN_ERROR"`.
     - Log via NestJS `Logger("TemporalActivity").error(message, stack, { activityType, taskQueue, attempt, ...(workflowId ? { workflowId } : {}), errorCode })` (preserving `(message, stack, metadata)` argument order).
     - Call `captureSentryException(err, { activityType, taskQueue, attempt, ...(workflowId ? { workflowId } : {}), errorCode })` (which automatically inherits `orgId`, `workspaceId`, `batchId`, `asyncJobId`, `workflowId`, `credentialId` from `RequestContextStore.get()`).
     - Rethrow `err` untouched so Temporal retry/backoff semantics are 100% preserved.
2. **Worker Wiring (`apps/orchestrator/src/temporal-worker.service.ts`):**
   - Attach `CredifyActivityContextInterceptor` across **all 4 workers** (`main`, `render`, `email`, `webhooks`) unconditionally (even when `OTEL_ENABLED !== "true"`).
   - When `OTEL_ENABLED === "true"`, order the activity interceptor array as `[otelInterceptorFactory, credifyContextInterceptorFactory]` so `CredifyActivityContextInterceptor` executes **inside** the active OTel span and inherits `traceId`/`spanId`.
   - Zero changes to any `apps/orchestrator/src/workflows/*.ts` file or `bundle-workflows.mjs` (`Law #7`).

### 4.4 Frontend Error Reference IDs & Configurable Support Link (`libraries/react-shared` & `apps/frontend`)

1. **`ApiError.requestId` & Response Extraction Helper (`libraries/react-shared/src/api/api-client.ts`):**
   - Extend `ApiError` constructor and readonly fields with `readonly requestId?: string`.
   - Export helper `extractResponseRequestId(res: Response, details?: Record<string, unknown>): string | undefined` reading `res.headers.get("x-request-id")?.trim()` (falling back to `typeof details?.requestId === "string" ? details.requestId.trim() : undefined`).
   - Populate `requestId` on every `ApiError` thrown by `apiFetch()` AND pass `extractResponseRequestId(response)` into `new ApiError(...)` inside direct `fetch()` helpers (`downloadJobErrorsCsv` in `libraries/react-shared/src/hooks/jobs.hooks.ts` and `fetchAuthenticatedOrgText` in `libraries/react-shared/src/hooks/governance.hooks.ts`).
   - Rely on (and verify via unit/E2E assertions) existing CORS `X-Request-Id` exposure in `apps/backend/src/app.bootstrap.ts` (`COOKIE_FREE_CORS_EXPOSED_HEADERS` and `CREDENTIALED_CORS_EXPOSED_HEADERS`).
2. **Owned Native `ErrorReferenceBadge` Primitive & Toast Support (`libraries/react-shared`):**
   - Add `libraries/react-shared/src/components/error-reference-badge.tsx` (exported from `libraries/react-shared/src/index.ts`):
     - Props: `{ referenceId: string; label?: string; className?: string }`.
     - Renders monospace `label` (default `"Ref"`) + `referenceId` + native `<button type="button">` with Lucide `Copy` / `Check` icon and unique accessible label `aria-label={label === "Ref" ? "Copy reference ID" : \`Copy ${label}\`}` (ensuring WCAG 2.1 AA clarity and unambiguous Playwright locators when multiple badges appear in the same modal).
     - Safely guards `navigator.clipboard?.writeText` in `try/catch` and cleans up its copy-confirmation `setTimeout` via a `useEffect` unmount cleanup so auto-dismissing toasts never leak timers.
   - Extend `ToastInput` and `ToastItem` in `libraries/react-shared/src/components/toast.tsx` with optional `referenceId?: string`:
     - Normalize `const normalizedRef = input.referenceId?.trim() || undefined;` so blank/whitespace values never render an empty badge or extend toast duration.
     - When `item.referenceId` is present, render `<ErrorReferenceBadge referenceId={item.referenceId} />` below `item.description`.
     - Default `durationMs` for `variant === "error"` toasts with a non-empty `normalizedRef` increases from `4_500` to `8_000` (unless caller explicitly passes `durationMs`).
3. **Dashboard Error Toast & `/jobs` Detail Integration (`apps/frontend`):**
   - Pass `referenceId: err instanceof ApiError ? err.requestId : undefined` to error `toast(...)` calls across primary operator mutation workflows (`batch/page.tsx`, `jobs/page.tsx`, `credentials/page.tsx`, `templates/page.tsx`, `domains/page.tsx`, `webhooks/page.tsx`, `integrations/lms/page.tsx`).
   - In `apps/frontend/src/app/(dashboard)/jobs/page.tsx` job detail dialog, render `<ErrorReferenceBadge label="Job ID" referenceId={detail.id} />` and (when `detail.temporalWorkflowId` is present) `<ErrorReferenceBadge label="Workflow ID" referenceId={detail.temporalWorkflowId} />`.
4. **SSR `VariableContext` & Sidebar Support Link (`libraries/react-shared` & `apps/frontend`, `Law #10`):**
   - Add `supportUrl?: string | null` and `supportEmail?: string | null` to `CredifyRuntimeVars` in `libraries/react-shared/src/context/variable-context.tsx` (default `null` in `DEFAULT_VARS`).
   - In `apps/frontend/src/app/layout.tsx` (strictly server-side; zero `process.env.NEXT_PUBLIC_*` in client code), resolve raw env vars through `validateSupportUrl(process.env.SUPPORT_URL, { allowHttp: process.env.NODE_ENV !== "production" })` and `validateSupportEmail(process.env.SUPPORT_EMAIL)`, passing only validated normalized values (or `null`) to `<VariableContextComponent supportUrl={...} supportEmail={...}>`. This guarantees `apps/frontend` enforces identical production HTTPS-only and anti-injection rules as `ConfigurationChecker`.
   - In `apps/frontend/src/components/dashboard-shell.tsx`, import `resolveSupportLink` directly from `@credify/helpers` (matching `layout.tsx` and `recipient-portal-client.tsx`). When `resolveSupportLink({ supportUrl, supportEmail })` returns non-null, render an accessible **Help & Support** `<a>` link (`LifeBuoy` icon from `lucide-react`) in the sidebar footer above the user profile card (`target="_blank" rel="noopener noreferrer"` for `kind === "url"`; direct `mailto:` for `kind === "email"`). When `null`, render nothing.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero PII in Logs & Traces:** `CredifyActivityContextInterceptor` strictly allowlists 6 opaque ID keys (`organizationId`/`orgId`, `workspaceId`, `batchId`, `asyncJobId`/`jobId`, `credentialId`, `workflowId`) and rejects strings `> 128` chars, control characters, or values containing `@`.
- **Secret Redaction Preservation:** `CredifyLoggerService` continues running `redactSensitiveData()` and `redactString()` across messages, stacks, and metadata before promoting `errorCode`/`httpStatus`.
- **Safe Support URL & `mailto:` Sanitization:** Both `ConfigurationChecker` (boot-time) and `apps/frontend/src/app/layout.tsx` + `resolveSupportLink` (SSR/render-time) check `hasAsciiControlChars(raw)` before `.trim()`, enforce `https:` in `NODE_ENV=production` (never `javascript:` / `data:` / `vbscript:` or embedded credentials), and block `mailto:` header/query injection (`?`, `#`, `,`, `;`, etc.) in `SUPPORT_EMAIL`.
- **Tenant Isolation Unchanged:** `RequestContextStore` is strictly scoped per HTTP request (`AsyncLocalStorage.run`) and per Temporal activity invocation; no cross-request or cross-tenant state leaks between concurrent executions.
- **No Unhandled Clipboard Errors or Timer Leaks:** `ErrorReferenceBadge` guards `navigator.clipboard?.writeText` and clears its feedback timer on unmount.
- **Backward Compatibility & Self-Host Parity (`Law #3`):** `SUPPORT_URL` and `SUPPORT_EMAIL` default to empty (`null`), requiring zero operator action on existing self-hosted deployments.

---

## 6. Acceptance Criteria

- `AC-1`: `ConfigurationChecker` and shared `validateSupportUrl` / `validateSupportEmail` / `resolveSupportLink` accept valid `SUPPORT_URL` (`https://...`) and `SUPPORT_EMAIL`, accept empty/unset values across all `ConfigurationServiceRole` modes with zero issues, and reject invalid schemes (`javascript:alert(1)`), `http://` in `NODE_ENV=production`, embedded URL credentials, raw leading/trailing ASCII control characters (`\r`, `\n`, `\t`), and `mailto:` injection strings (`help@example.com?cc=evil@example.com`).
- `AC-2`: `CredifyLoggerService` in `LOG_FORMAT=json` emits top-level `batchId`, `asyncJobId`, `workflowId`, `credentialId` (when set in `RequestContextStore`) plus promoted `errorCode` and `httpStatus` on structured error logs (preserving `meta` and secret redaction), while omitting unset fields.
- `AC-3`: `ObservabilityExceptionFilter` captures `errorCode` and `httpStatus` on unhandled/5xx errors in both structured logs (`logger.error(msg, stack, meta)`) and `captureSentryException`, while leaving HTTP 4xx responses and response payloads unchanged; `sentry.bootstrap.ts` attaches `workspaceId`, `batchId`, `asyncJobId`, `workflowId`, and `credentialId` tags in both `scrubSentryEvent()` and `captureSentryException()` while preserving `enableOpenTelemetrySetup: !otelActive`.
- `AC-4`: `CredifyActivityContextInterceptor` is registered on all 4 Temporal workers (`main`, `render`, `email`, `webhooks`), handles optional `ctx.info.workflowExecution` safely, executes `try/catch` inside `RequestContextStore.run(...)` so `workflowId`, `orgId`, `workspaceId`, `batchId`, `asyncJobId`, and `credentialId` populate both structured logs and Sentry tags on failure, never captures `recipientEmail`/`recipientName` or strings containing `@`, and rethrows errors untouched without modifying any `apps/orchestrator/src/workflows/*.ts` file.
- `AC-5`: `apiFetch()`, `downloadJobErrorsCsv()`, and `fetchAuthenticatedOrgText()` populate `ApiError.requestId` from the HTTP `X-Request-Id` response header; `ToastProvider` trims blank `referenceId` values and renders `<ErrorReferenceBadge>` with an unmount-safe copy button (extending error duration to `8_000ms`) when non-empty; and `/jobs` job detail dialog renders distinct accessible `Copy Job ID` and `Copy Workflow ID` badges.
- `AC-6`: `apps/frontend/src/app/layout.tsx` validates `SUPPORT_URL` (enforcing `allowHttp: process.env.NODE_ENV !== "production"`) and `SUPPORT_EMAIL` strictly server-side before passing them into `VariableContext` (zero `NEXT_PUBLIC_*` in client components); `DashboardShell` renders a safe `Help & Support` link when either is configured (`SUPPORT_URL` taking precedence over `SUPPORT_EMAIL`) and renders nothing when both are unset.
- `AC-7`: `pnpm run verify` (`repo:check`, `lint`, `format:check`, `typecheck`, `test`, `build`), live `pnpm run test:e2e`, and Playwright `pnpm run test:e2e:browser` (including `/jobs` copyable badge checks) all pass cleanly.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
