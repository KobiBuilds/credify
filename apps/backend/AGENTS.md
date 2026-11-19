# `apps/backend` Rules

`apps/backend` is a thin NestJS 12 ESM HTTP transport layer (Dashboard API, B2B `/api/v1/*`, public verification / `.well-known`, inbound webhooks, and MCP endpoints).

## Mandatory Rules

1. **Thin Controllers:** Controllers handle HTTP routing, guards, decorators, and DTO validation, then delegate immediately to services in `@credify/server`. Never inject `PrismaService` directly into a controller.
2. **B2B API Standards:**
   - Enforce `CombinedAuthGuard` (session JWT or scoped `cred_live_`/`cred_test_` API key), `Credify-Version` header (`@SkipApiVersion()` only on `/api/health`, `/.well-known/*`, and public viewer/webhook endpoints), and `Idempotency-Key` support on mutating issuance endpoints.
   - Quota checks on batch endpoints must evaluate `currentUsage + batchSize <= effectiveLimit` (unless `BILLING_ENABLED !== "true"`).
3. **Public Verification Privacy:** Unauthenticated endpoints (`/api/v1/public/*`, `/c/*`, `/.well-known/*`) must mask recipient emails and never return internal secrets, unprojected org keys, or private admin notes.
4. **Temporal Client-Only:** `apps/backend` only starts/signals Temporal workflows; never register or run Temporal workers inside the HTTP API process.
5. **Startup Diagnostics:** `src/main.ts` must execute `ConfigurationChecker` on boot and log issues clearly.
