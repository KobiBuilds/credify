---
id: F021
title: Observability Spine — OpenTelemetry Tracing & Temporal Interceptors, Structured JSON Logging, Internal Prometheus /metrics & Optional Sentry SDK
milestone: M4
wedge: Core / Cloud
license_zone: AGPL-3.0
status: in-progress
depends_on: [F019]
---

# F021 — Observability Spine: OpenTelemetry, Structured JSON Logging, Internal Prometheus `/metrics` & Optional Sentry SDK

## 1. Objective & Market Link

Give Credify Cloud operators (`ADR-009` GCP Cloud Logging, Cloud Trace, Cloud Monitoring / Ops Agent, and Sentry) and self-hosters (`CONSTITUTION.md` Law #3 — compatible with any OTLP collector, Prometheus, Jaeger, or Grafana stack) full end-to-end production visibility across HTTP requests, Next.js SSR, PostgreSQL queries, and Temporal durable workflows:

- **Structured JSON Logging with Trace Correlation & Secret Redaction:** Emit GCP Cloud Logging-compatible structured JSON logs (`severity`, `trace`, `spanId`, `requestId`, `orgId`, `workspaceId`) with recursive secret/token redaction (covering JWTs, API keys, MCP/webhook tokens, `enc:v1:*` envelopes, Stripe keys, and PEM private keys) so sensitive data never reaches stdout or Cloud Logging (`Law #10`).
- **Pure-ESM-Safe OpenTelemetry Tracing & Temporal Context Propagation:** Initialize OTel SDK (`@opentelemetry/*`) via Pure-ESM-safe preload/dynamic bootstrap across `apps/backend`, `apps/orchestrator`, and `apps/frontend` (`src/instrumentation.ts` guarded by `NEXT_RUNTIME === "nodejs"`), plus pre-bundled Temporal workflow & activity OTel interceptors (`@temporalio/interceptors-opentelemetry`) with a deterministic no-op sink when disabled so a single HTTP issuance request traces seamlessly into Temporal workflows and activities without violating workflow determinism (`Law #7`).
- **Internal Prometheus `/metrics` Server:** Expose bounded-cardinality HTTP RED metrics, Node.js runtime metrics, and Credify domain counters/histograms (issuances, verifications, Satori/Resvg render latency & errors, email deliveries across both platform & org-custom SMTP/SES, webhooks, and Stripe meter flushes) on a separate internal metrics port (`METRICS_PORT`) never exposed on public ingress.
- **Optional Sentry SDK Wiring (`SENTRY_DSN`):** Wire `@sentry/node` (backend & orchestrator, configured with `skipOpenTelemetrySetup: true` when OTel is active to prevent global `TracerProvider` collisions) and Next.js server Sentry hooks strictly when `SENTRY_DSN` is non-empty, capturing unhandled `5xx`/worker faults via `BaseExceptionFilter` with scrubbed payloads and trace-ID correlation while remaining a 100% zero-overhead no-op when unset.

---

## 2. Explicit Non-Goals

- Building the user-facing `/jobs` Async Jobs UI or `AsyncJob` database ledger (owned by `F022`).
- Provisioning GCP Cloud Monitoring dashboards, uptime checks, or SLO Terraform alert policies inside the public `credify` repo (those live in `credify-cloud-infra` per `ADR-009`).
- Sending telemetry, analytics, or "phone-home" metrics to Credify Cloud from self-hosted instances (all telemetry exporters are 100% opt-in via user-controlled env vars and disabled by default in local/test runs).
- Logging PII (recipient emails/names) or credential private keys/tokens in spans, metric labels, or log payloads.

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Configuration & `ConfigurationChecker` (`libraries/helpers`)

Add all 14 optional observability env vars to `.env.example`, `turbo.json` (`test:e2e.passThroughEnv`), and `ConfigurationChecker`:

| Env Var | Default | Validation |
| :--- | :--- | :--- |
| `LOG_LEVEL` | `"info"` | Enum `"debug" \| "info" \| "warn" \| "error"` |
| `LOG_FORMAT` | `"json"` in `production`, `"pretty"` otherwise | Enum `"json" \| "pretty"` |
| `GCP_PROJECT_ID` | `""` | Optional GCP project ID (`/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/`) |
| `OTEL_ENABLED` | `"false"` | Enum `"true" \| "false"` |
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `""` | Required valid `http://` or `https://` URL (no trailing slash) when `OTEL_ENABLED="true"` (collector base origin; appends `/v1/traces` unless already ending in `/v1/traces`) |
| `OTEL_EXPORTER_OTLP_HEADERS` | `""` | Optional comma-separated `key=value` OTLP auth headers (no empty keys) |
| `OTEL_TRACES_SAMPLER_RATIO` | `"0.2"` (`production`) / `"1"` (`dev`) | Finite number in `[0, 1]` |
| `OTEL_SERVICE_NAME` | per-app default (`credify-backend`, `credify-orchestrator`, `credify-frontend`) | Optional non-empty string (`<= 100` chars) |
| `METRICS_ENABLED` | `"false"` | Enum `"true" \| "false"` |
| `METRICS_PORT` | `"9090"` (backend) / `"9091"` (orchestrator) | Valid integer `1`–`65535`; when `METRICS_ENABLED="true"`, must not collide with `Number(env.PORT ?? 4000)` (or `4100` when `PORT` is unset on orchestrator) |
| `METRICS_HOST` | `"127.0.0.1"` | Optional non-empty bind host (`127.0.0.1`, `0.0.0.0`, `::1`, or hostname without spaces) |
| `SENTRY_DSN` | `""` | Optional valid `https://` or `http://` DSN URL |
| `SENTRY_ENVIRONMENT` | `NODE_ENV` | Optional string (`<= 64` chars) |
| `SENTRY_TRACES_SAMPLE_RATE` | `"0"` | Optional float in `[0, 1]` (default `0` when OTel handles tracing) |

### 4.2 Structured JSON Logger & Request Context (`libraries/server/src/observability/`)

1. **Secret Redaction Utility (`redact.util.ts`):**
   - Pure function `redactSensitiveData(value: unknown)` recursively masking:
     - Object keys matching `/pass(word)?|secret|token|authorization|cookie|private.?key|api.?key|signature|set-cookie/i` → `"[REDACTED]"`.
     - String patterns matching:
       - `Bearer\s+\S+`
       - JWTs: `eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+`
       - Credify API / MCP / Webhook tokens: `cred_(live|test)_[A-Za-z0-9_-]+`, `cred_mcp_(live|test)_[A-Za-z0-9_-]+`, `cred_mcpr_[A-Za-z0-9_-]+`, `cred_whs_[A-Za-z0-9]+`
       - Encrypted envelopes: `enc:v1:[^\s"']+`
       - Stripe keys/secrets: `sk_(live|test)_[A-Za-z0-9]+`, `whsec_[A-Za-z0-9]+`
       - PEM private keys: `-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----`
2. **AsyncLocalStorage Request Context (`request-context.store.ts`):**
   - Stores `{ requestId, traceId, spanId, orgId?, workspaceId?, actorType? }` per HTTP request / Temporal activity execution.
   - Express middleware in `apps/backend/src/app.bootstrap.ts` propagates/generates `X-Request-Id` (accepting safe inbound `^[a-zA-Z0-9._-]{1,64}$` values, echoing `X-Request-Id` on every response) and binds active OTel `traceId`/`spanId` into AsyncLocalStorage.
   - Add `X-Request-Id` to both `COOKIE_FREE_CORS_ALLOWED_HEADERS`/`EXPOSED_HEADERS` and `CREDENTIALED_CORS_ALLOWED_HEADERS`/`EXPOSED_HEADERS` in `apps/backend/src/app.bootstrap.ts`.
3. **`CredifyLoggerService` (`structured-logger.service.ts`):**
   - Implements NestJS `LoggerService` (`log`, `error`, `warn`, `debug`, `verbose`), passed into `NestFactory.create`:
     - **`apps/backend/src/main.ts` MUST preserve `{ bodyParser: false, logger: createCredifyLogger("credify-backend") }`** so `req.rawBody` capture for Stripe/LMS webhook HMAC verification (`F003`, `F016`) is never lost!
   - In `LOG_FORMAT=json`: writes single-line JSON to stdout/stderr with Cloud Logging standard keys:
     - `severity` (`DEBUG | INFO | WARNING | ERROR`)
     - `timestamp` (ISO-8601 UTC)
     - `service`, `context`, `message`
     - `requestId`, `traceId`, `spanId`, `orgId`, `workspaceId` (when present)
     - `"logging.googleapis.com/trace": "projects/<GCP_PROJECT_ID>/traces/<traceId>"` (when `GCP_PROJECT_ID` and `traceId` are present)
     - `"logging.googleapis.com/spanId": "<spanId>"`

### 4.3 Pure-ESM-Safe OpenTelemetry SDK & Pre-Bundled Temporal Interceptors

1. **Node OTel Bootstrap (`libraries/server/src/observability/otel.bootstrap.ts`):**
   - Export `initObservability({ serviceName, serviceVersion })` returning `{ shutdown(): Promise<void>, spanExporter?: SpanExporter, resource?: Resource }`.
   - **Pure ESM Preload Discipline (`ADR-002`):** Because static ESM `import` declarations hoist and load `express`/`ioredis`/`pg` before `main.ts` body runs, `apps/backend/src/main.ts` and `apps/orchestrator/src/main.ts` MUST initialize observability **before** statically importing `AppModule` — via dynamic `await import("./app.module.js")` right after `initObservability()` (and exposing `observability.preload.js` for optional `node --import` usage). In addition, `configureBackendApp()` registers lightweight explicit Express HTTP span middleware using `@opentelemetry/api` so HTTP spans work deterministically under both production boots and Vitest `createLiveBackendApp()`.
   - When `OTEL_ENABLED !== "true"`: returns a zero-overhead no-op `{ shutdown: async () => {} }` without starting exporters or making network calls.
   - When `OTEL_ENABLED === "true"`: initializes `NodeSDK` with OTLP/HTTP trace exporter (`@opentelemetry/exporter-trace-otlp-http`, appending `/v1/traces` to `OTEL_EXPORTER_OTLP_ENDPOINT` unless already present), `ParentBasedSampler(TraceIdRatioBasedSampler(ratio))`, and OTel semantic resource attributes (`service.name`, `service.version`, `deployment.environment.name`).
2. **Pre-Bundled Temporal Tracing Interceptors (`apps/orchestrator` & `libraries/server`, Law #7 Compliant):**
   - **Workflow Bundle (`apps/orchestrator/scripts/bundle-workflows.mjs`):** Include `@temporalio/interceptors-opentelemetry/lib/workflow` in `bundleWorkflowCode({ workflowsPath, workflowInterceptorModules: [...] })` at build time (leaving all deployed workflow `.v1`/`.v2`/`.v3` business files 100% untouched per `Law #7`).
   - **Worker Registration (`apps/orchestrator/src/temporal-worker.service.ts`):**
     - On the `main` worker, **always** register the `sinks.exporter` sink (`callDuringReplay: false`): when `OTEL_ENABLED === "true"`, wire `makeWorkflowExporter(spanExporter, resource)`; when `OTEL_ENABLED !== "true"`, wire a deterministic no-op exporter sink (`{ exporter: { export: { fn: () => {}, callDuringReplay: false } } }`) so Temporal never throws `Workflow referenced an unregistered external sink`!
     - Across **all 4 workers** (`main`, `render`, `email`, `webhooks`), attach `OpenTelemetryActivityInboundInterceptor` and `OpenTelemetryActivityOutboundInterceptor` when `OTEL_ENABLED === "true"`.
   - **Client Propagation (`libraries/server/src/temporal/temporal-client.service.ts`):** When `OTEL_ENABLED === "true"`, pass `interceptors: { workflow: [new OpenTelemetryWorkflowClientInterceptor()] }` to `new Client({ connection, namespace, interceptors })` so workflows inherit parent HTTP trace context.
3. **Frontend Next.js Instrumentation (`apps/frontend/src/instrumentation.ts`):**
   - Export `async function register()` guarded strictly by `if (process.env.NEXT_RUNTIME === "nodejs")`.
   - Zero `@credify/server` imports (`eslint.config.mjs` Frontend Isolation rule!): initializes lightweight frontend-local OTel (`OTEL_ENABLED === "true"`) and optional server Sentry (`SENTRY_DSN`) directly.

### 4.4 Internal Prometheus Metrics (`libraries/server/src/observability/metrics.service.ts`)

1. **`MetricsService` (registered in `ServerModule`, injected with `@Optional()` into domain services so existing unit test constructors remain unbroken):**
   - Uses an isolated `prom-client` `Registry` instance (never mutates global default registry, ensuring clean parallel Vitest execution).
   - Collects default Node.js process metrics (when `METRICS_ENABLED === "true"`) plus 9 typed Credify metrics:
     - `credify_http_requests_total` (labels: `method`, `route`, `status_class`)
     - `credify_http_request_duration_seconds` (histogram, labels: `method`, `route`, `status_class`)
     - `credify_credentials_issued_total` (labels: `standard`, `mode`)
     - `credify_credential_verifications_total` (labels: `status`)
     - `credify_render_duration_seconds` (histogram, labels: `format`)
     - `credify_render_errors_total` (labels: `format`)
     - `credify_email_deliveries_total` (labels: `provider`, `status`)
     - `credify_webhook_deliveries_total` (labels: `status`)
     - `credify_billing_meter_deliveries_total` (labels: `status`)
   - **Express 5 Cardinality Guard:** HTTP route label is extracted inside `res.on("finish", ...)` (after Express 5 route matching populates `req.route`), normalizing `req.baseUrl + req.route.path` (supporting both `string` and `string[]` paths) and collapsing unmatched routes to `"/__unmatched"` — never raw UUIDs, slugs, or query strings!
   - **Complete Domain Instrumentation:**
     - Backend process (`METRICS_PORT=9090`): HTTP RED middleware, `CredentialsService`, `VerifierService`, `EmailService.send()` AND `EmailService.sendForOrganization()` (covering both platform providers and org-custom SMTP/SESv2!), `WebhooksService`, `BillingService`.
     - Orchestrator process (`METRICS_PORT=9091`): `CredentialRenderService` (duration + errors), `EmailService.send()` & `sendForOrganization()`, `WebhooksService`, `BillingService` meter flushes.
2. **Dedicated Internal Metrics HTTP Server (`startMetricsServer`):**
   - Started in `apps/backend/src/main.ts` (`METRICS_PORT ?? 9090`) and `apps/orchestrator/src/main.ts` (`METRICS_PORT ?? 9091`) ONLY when `METRICS_ENABLED === "true"`.
   - Listens on `METRICS_HOST:METRICS_PORT` (`127.0.0.1` default) serving `GET /metrics` (`Content-Type: text/plain; version=0.0.4; charset=utf-8`), completely isolated from public HTTP ports (`4000` / `4100`) and closed cleanly on `SIGTERM`.

### 4.5 Optional Sentry Error Tracking (`libraries/server/src/observability/sentry.bootstrap.ts`)

- `initSentry({ serviceName, release })`: initializes `@sentry/node` ONLY when `SENTRY_DSN` is non-empty; 100% no-op otherwise.
- **Single-TracerProvider Guard:** Passes `skipOpenTelemetrySetup: true` when `OTEL_ENABLED === "true"` so `@sentry/node` never collides with OTel `NodeSDK`'s global `TracerProvider`, while still enriching Sentry events with active OTel `traceId`, `spanId`, and `requestId` inside `beforeSend`.
- `beforeSend` recursively scrubs all sensitive headers (`authorization`, `cookie`, `x-api-key`) and payloads through `redactSensitiveData()`.
- Register `ObservabilityExceptionFilter extends BaseExceptionFilter` (`@nestjs/core`) globally in `AppModule`:
  - Captures to Sentry (when initialized) and logs via `CredifyLoggerService` strictly when `!(exception instanceof HttpException) || exception.getStatus() >= 500` — never sending client `4xx` errors (`BadRequestException`, `UnauthorizedException`, `ForbiddenException`, `NotFoundException`, `ConflictException`, `HttpException(429)`) to Sentry!
  - Delegates HTTP response serialization directly to `super.catch(exception, host)` so NestJS default error JSON (`ValidationPipe`, `PlanLimitExceededException`) and controller-scoped filters (`OAuthProtocolExceptionFilter` on `McpOAuthController`) remain 100% unchanged.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero Public Exposure of `/metrics`:** Metrics are served solely on the separate internal `METRICS_PORT`, never mounted on the public Express `/api` router (`4000`), and never routed through Caddy or Cloudflare Tunnel.
- **Zero Secret/PII Leakage:** Both `CredifyLoggerService` and Sentry's `beforeSend` scrub secrets via `redactSensitiveData()`. Metric labels never include `organizationId`, `email`, `recipientName`, `credentialId`, or raw URLs.
- **Zero Workflow Determinism Breakage (`Law #7`):** Deployed workflow `.v1`/`.v2`/`.v3` files remain unmodified; pre-bundled OTel workflow interceptors always pair with a registered `exporter` sink (real or no-op) so both `OTEL_ENABLED=true` and `OTEL_ENABLED=false` execute deterministically.
- **Webhook Raw-Body Preservation:** `NestFactory.create` in `apps/backend/src/main.ts` retains `{ bodyParser: false, logger }` so HMAC raw-body verification stays intact.
- **Graceful Degradation:** If the OTLP collector or Sentry endpoint is unreachable or slow, exporters fail silently/non-blockingly and never stall HTTP requests or Temporal activities.

---

## 6. Acceptance Criteria

- `AC-1`: With `LOG_FORMAT=json`, `CredifyLoggerService` outputs valid single-line JSON with `severity`, `timestamp`, `service`, `context`, `message`, `requestId`, and (when present) `traceId`/`spanId` and `logging.googleapis.com/trace`, while redacting passwords, JWTs, `cred_live_*`/`cred_test_*`/`cred_mcp_*`/`cred_mcpr_*`/`cred_whs_*` tokens, `enc:v1:*` envelopes, Stripe keys, and PEM private keys.
- `AC-2`: Every backend HTTP response includes an `X-Request-Id` header (preserving safe inbound `X-Request-Id` or generating a UUID), and `X-Request-Id` is allowed/exposed in backend CORS headers.
- `AC-3`: With `OTEL_ENABLED=false` (default), `initObservability()` is a zero-overhead no-op and pre-bundled Temporal workflows execute cleanly with the no-op exporter sink; with `OTEL_ENABLED=true` and a valid `OTEL_EXPORTER_OTLP_ENDPOINT`, OTel spans are created for HTTP requests (Pure-ESM-safe) and propagated across Temporal client/worker interceptors without breaking workflow determinism.
- `AC-4`: With `METRICS_ENABLED=true`, internal metrics servers (`METRICS_PORT`, default `9090` backend / `9091` orchestrator) serve Prometheus text format at `GET /metrics` exposing all 9 Credify metrics (`credify_http_requests_total`, `credify_http_request_duration_seconds`, `credify_credentials_issued_total`, `credify_credential_verifications_total`, `credify_render_duration_seconds`, `credify_render_errors_total`, `credify_email_deliveries_total` across both `send` and `sendForOrganization`, `credify_webhook_deliveries_total`, `credify_billing_meter_deliveries_total`) with Express 5 `res.on("finish")` route-template labels (no raw UUID paths) and zero `/metrics` route exposed on public port `4000`.
- `AC-5`: With `SENTRY_DSN` unset, Sentry is a complete no-op; with `SENTRY_DSN` set, `initSentry()` avoids global `TracerProvider` collision when `OTEL_ENABLED=true`, and `ObservabilityExceptionFilter` (`extends BaseExceptionFilter`) captures only unhandled / `5xx` errors with scrubbed headers/secrets and `traceId`/`requestId` tags while ignoring `4xx` responses and preserving all existing HTTP & OAuth error payloads.
- `AC-6`: `ConfigurationChecker` validates all 14 observability env vars (`LOG_LEVEL`, `LOG_FORMAT`, `GCP_PROJECT_ID`, `OTEL_ENABLED`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_TRACES_SAMPLER_RATIO`, `OTEL_SERVICE_NAME`, `METRICS_ENABLED`, `METRICS_PORT` collision check, `METRICS_HOST`, `SENTRY_DSN`, `SENTRY_ENVIRONMENT`, `SENTRY_TRACES_SAMPLE_RATE`); `apps/frontend/src/instrumentation.ts` guards Node-only setup behind `NEXT_RUNTIME === "nodejs"` with zero `@credify/server` imports.

---

## 7. Verification Plan

```bash
# Unit tests: ConfigurationChecker, redactSensitiveData, CredifyLoggerService, MetricsService, Sentry beforeSend, OTel no-op/init
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/frontend test

# Full monorepo verification gate (incl. ESLint Temporal determinism, Frontend isolation & MIT boundary checks)
pnpm run verify

# Live-stack E2E tests (PG 18.7 + Redis 8 + Temporal)
# Includes apps/backend/test/e2e/f021-observability.e2e.spec.ts & apps/orchestrator/test/e2e/ verifying:
# - X-Request-Id generation & propagation
# - Internal METRICS_PORT /metrics scrape increments after issue, verify, render & email flows (both backend & orchestrator)
# - Zero /metrics route exposed on public backend port
# - Temporal workflows execute cleanly with both OTEL_ENABLED=false (no-op sink) and OTEL_ENABLED=true
pnpm run test:e2e

# Live browser E2E verifying Next.js 16 boots and serves cleanly with src/instrumentation.ts loaded
pnpm run test:e2e:browser
```
