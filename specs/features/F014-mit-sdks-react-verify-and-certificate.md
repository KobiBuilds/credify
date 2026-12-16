---
id: F014
title: "MIT Public Ecosystem: @credify/sdk (+ CertifierCompatClient shim), @credify/react-verify, @credify/react-certificate"
milestone: M3
wedge: W3
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F007, F008, F011]
---

# F014 — MIT Public Ecosystem: `@credify/sdk` (+ `CertifierCompatClient` shim), `@credify/react-verify`, `@credify/react-certificate`

> **Implementation Sequencing Note:** `F014` builds on `verified` specs `F007` (`TemplateOverlayElement` deterministic 144-DPI Satori schema & `{{snake_case}}` merge bindings), `F008` (`/api/v1/*` B2B API, `X-Credify-Signature` webhooks, & `specs/openapi/v1.openapi.json`), and `F011` (`GET /api/public/portal/credentials/:id` & public verifier endpoints). All upstream dependencies are already `verified`. `F014` spans `AGPL-3.0` (thin `/api/v1/templates` CRUD + explicit OpenAPI 3.1 response/query schemas + cookie-free public embed CORS in `apps/backend` & `libraries/*`) and `MIT` (`sdks/{sdk,react-verify,react-certificate}`), strictly upholding the mechanical dual-license boundary (`CONSTITUTION.md` Law #2).

## 1. Objective & Market Link

Deliver Credify's permissive **MIT Developer & Embeddable Ecosystem (`Wedge #3`, `ADR-001`, `ADR-008`)** so commercial SaaS teams, bootcamps, and employers can integrate credential issuance, template-as-code authoring, and 1-line verification widgets without copyleft friction or bundle bloat:

- **OpenAPI-Synced `@credify/sdk` + `CertifierCompatClient` + `X-Credify-Signature` Webhook Verifier:** Provide a zero-runtime-dependency TypeScript/ESM+CJS client (`@credify/sdk`) whose request and response types are mechanically generated from enriched OpenAPI 3.1 schemas in `specs/openapi/v1.openapi.json` (`openapi-typescript` — zero AGPL imports!), complete with automatic `Idempotency-Key` generation, `429` exponential backoff with `Retry-After`, async `batches.waitForCompletion()`, universal WebCrypto HMAC `verifyWebhookSignature()` (`X-Credify-Signature`), and a drop-in **`CertifierCompatClient`** shim (`credentials.create`, `credentials.createAndIssue`, `credentials.retrieve`, `credentials.list`, `credentials.revoke`, `designs.list`, `designs.retrieve`) so teams migrating from Certifier.io switch base clients in minutes.
- **Complete B2B `/api/v1/templates` CRUD & Preview Surface:** Extend `V1TemplatesController` (`F008` currently exposes only `GET /api/v1/templates`) with `GET /api/v1/templates/:id`, `POST /api/v1/templates`, `PATCH /api/v1/templates/:id`, `DELETE /api/v1/templates/:id`, and `POST /api/v1/templates/:id/preview` gated by `"templates:read"` / `"templates:manage"` scopes so `@credify/sdk`, `@credify/react-certificate`, and `@credify/cli` (`F015`) can manage templates programmatically using `cred_live_*` / `cred_test_*` API keys.
- **Ultra-Light `<CredentialVerifier />` (`@credify/react-verify`, `<15 KB` minified+gzip):** Ship an embeddable, accessible React 18/19 verification card & proof-inspector widget that resolves live credential status (`VALID`, `REVOKED`, `EXPIRED`, `INVALID_SIGNATURE`, `UNTRUSTED_ISSUER`) via Credify's public `/api/public/portal/credentials/:id` and `/api/verify` endpoints — **plus** a zero-dependency browser WebCrypto (`crypto.subtle.verify("Ed25519", ...)`) detached signature helper — avoiding 300 KB+ `jsonld`/`rdf-canonize` client bundle bloat (`sdks/AGENTS.md` Rule #4).
- **Declarative JSX Template Authoring (`@credify/react-certificate`):** Let developers author 144-DPI certificate/badge layouts in React JSX (`<Certificate>`, `<TextField>`, `<AutoShrinkText>`, `<QrCodeSlot>`, `<ImageLayer>`) that both render an interactive HTML/CSS preview in React **and** deterministically compile via `compileCertificateTemplate()` into Credify's exact Satori `CredentialTemplate` payload (`widthPx`, `heightPx`, `format`, `{{snake_case}}` `elements: TemplateOverlayElement[]`) ready to push via `CredifyClient.templates.create/update`.

---

## 2. Explicit Non-Goals

- Importing any file or package from `apps/*`, `libraries/server`, `@credify/helpers`, or `@credify/react-shared` inside `sdks/*` (strictly forbidden by `CONSTITUTION.md` Law #2 and `eslint.config.mjs`).
- Bundling `satori`, `@resvg/resvg-js`, `pdf-lib`, `jsonld`, or `rdf-canonize` inside `@credify/react-verify` or `@credify/react-certificate` (server-side rendering and RDF dataset canonicalization remain in `@credify/server`).
- `@credify/cli` commands (`credify template preview/push` and `credify migrate` are specified in `F015`, which consumes `@credify/sdk` and `@credify/react-certificate`).
- Python, Go, or Ruby SDKs (deferred post-Milestone 3; `specs/openapi/v1.openapi.json` enables external OpenAPI generation).

---

## 3. Data Model & Migrations

- **Prisma Schema Changes:** `None` (`CredentialTemplate` and `ApiKey.scopes: String[]` in `libraries/server/src/database/prisma/schema.prisma` already store scope strings and template overlay JSON without requiring a SQL migration).
- **Explicit `select` Projections (`CONSTITUTION.md` Law #4):** Unchanged; `ApiKeyRepository` and `CredentialTemplateRepository` continue using explicit projections.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 AGPL Backend Extensions: `/api/v1/templates`, OpenAPI 3.1 Response Schemas & Public Embed CORS (`libraries/*` & `apps/backend`)

1. **API Key Scope Extension (`libraries/helpers/src/contracts/b2b.contracts.ts` & `libraries/server/src/domains/b2b/api-keys.service.ts`)**
   - Add `"templates:manage"` to `ApiKeyScope` and `ALL_API_KEY_SCOPES` (coordinated with `F013`'s unified scope list), mapped in `API_KEY_SCOPE_TO_PERMISSION` to `"workspace:templates:manage"`.
2. **`CreateTemplateDto`, `UpdateTemplateDto` & Body Parser Extensions (`libraries/server` & `apps/backend/src/app.bootstrap.ts`)**
   - Extend `CreateTemplateDto` and `UpdateTemplateDto` (`libraries/server/src/dtos/templates/`) and `TemplatesService.createTemplate` / `updateTemplate` (`libraries/server/src/domains/templates/templates.service.ts`) to accept optional org-scoped `backgroundStorageKey?: string` alongside existing `backgroundSvg?: string` and `backgroundPngBase64?: string`. When `backgroundStorageKey` is provided, validate via `canonicalizeStorageKey` that it starts strictly with `public/templates/${organizationId}/` and exists in `StorageService` (`400`/`403` on cross-org or invalid prefix!).
   - Mount route-scoped `express.json({ limit: "8mb", verify: captureRawBody })` on `/api/v1/templates` and `/api/templates` ahead of the default `100kb` JSON parser in `apps/backend/src/app.bootstrap.ts` so `5 MB` `backgroundSvg` / `backgroundPngBase64` template uploads succeed cleanly.
3. **`V1TemplatesController` (`apps/backend/src/api/v1/v1-templates.controller.ts`)**
   - Guards: `@UseGuards(CombinedAuthGuard, ScopesGuard)` + `@UseInterceptors(CredifyVersionInterceptor)`.
   - `GET /api/v1/templates` — `@RequireScopes("templates:read")` → `200 { items: CredentialTemplateDto[] }` (existing).
   - `GET /api/v1/templates/:id` — `@RequireScopes("templates:read")` → `TemplatesService.getTemplate(orgId, workspaceId, id)` → `200 CredentialTemplateDto` (`404` if not in workspace or soft-deleted).
   - `POST /api/v1/templates` — `@HttpCode(201)`, `@UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard, PlanGateGuard)`, `@UseInterceptors(IdempotencyInterceptor)`, `@RequireScopes("templates:manage")`, `@RequiresPlanLimit("templates", () => 1)` → `TemplatesService.createTemplate(orgId, workspaceId, dto)` → `201 CredentialTemplateDto`.
   - `PATCH /api/v1/templates/:id` — `@RequireScopes("templates:manage")` → `TemplatesService.updateTemplate(orgId, workspaceId, id, dto)` → `200 CredentialTemplateDto`.
   - `DELETE /api/v1/templates/:id` — `@RequireScopes("templates:manage")` → `TemplatesService.deleteTemplate(orgId, workspaceId, id)` (soft-deleting template and releasing `templates` quota via `BillingService.releaseTemplatesQuota`) → `200 { deleted: true }`.
   - `POST /api/v1/templates/:id/preview` — `@HttpCode(200)`, `@RequireScopes("templates:read")` → body `PreviewTemplateDto` (`{ sampleData?: Record<string, unknown>, format?: "png" | "svg" | "pdf", isTest?: boolean }`) → calls `const result = await this.templatesService.previewTemplate(orgId, workspaceId, id, dto)` and returns **`result.json`** (`TemplatePreviewResponseDto`, never serializing `result.rawBuffer` into JSON!).
4. **Complete OpenAPI 3.1 Request, Query & Response Schemas (`apps/backend/src/openapi/v1-openapi.builder.ts` & `specs/openapi/v1.openapi.json`)**
   - Enrich `v1-openapi.builder.ts` (`V1_DTO_SCHEMA_OVERRIDES` + explicit `content["application/json"].schema` response definitions and query parameter schemas across `/api/v1/*`) covering `CreateTemplateDto`, `UpdateTemplateDto`, `PreviewTemplateDto`, `CredentialTemplateDto`, `TemplatePreviewResponseDto`, `IssuedCredentialDto`, `PaginatedCredentialsDto`, `DryRunCredentialResponseDto`, `EnqueueBatchResponseDto`, `IssuanceBatchDto`, `PaginatedBatchesDto`, `RosterPreflightDto`, `PaginatedRosterRowsDto`, `DispatchRosterResponseDto`, `WebhookEndpointDto`, `CreateWebhookEndpointResponseDto`, `WebhookDeliveryDto`, and `PaginatedWebhookDeliveriesDto`, plus query params (`page`, `limit`, `status`, `q`, `severity`, `search`), and regenerate `specs/openapi/v1.openapi.json` via `pnpm --filter @credify/backend run openapi:export` so `openapi-typescript` generates concrete response and query types across every v1 operation!
5. **Path-Dispatched Cookie-Free CORS for Third-Party `<CredentialVerifier />` Embeds (`apps/backend/src/app.bootstrap.ts`)**
   - In `app.bootstrap.ts`'s path-dispatched CORS wrapper (shared cleanly with `F013`), route `/api/public/portal/credentials/:id`, `/api/public/credentials/:id`, `/api/verify`, and `/api/verify/file` exclusively through the cookie-free CORS handler (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, OPTIONS`, `Access-Control-Allow-Headers: Content-Type, Accept`, **`Access-Control-Allow-Credentials` strictly omitted**, `OPTIONS` returning `204` directly) and **skip** `app.enableCors({ credentials: true })`, enabling third-party websites (`https://employer.example`) to embed `<CredentialVerifier />` without preflight rejections or credentialed CORS leaks!

### 4.2 `@credify/sdk` (`sdks/sdk` — MIT)

- **Package & Build Contract (`sdks/sdk/package.json`, `tsup.config.ts`):**
  - `"license": "MIT"`, local `LICENSE` file, **zero runtime `"dependencies"`**, dual ESM (`dist/index.js`) + CJS (`dist/index.cjs`) + `.d.ts` (`dist/index.d.ts`).
  - Dev script `"openapi:types": "openapi-typescript ../../specs/openapi/v1.openapi.json -o src/generated/v1-openapi.ts"` (committed to `sdks/sdk/src/generated/v1-openapi.ts` and verified in `sdks/sdk` unit tests against `specs/openapi/v1.openapi.json` so schema drift fails `pnpm run verify`).
- **`CredifyClient` Surface (`sdks/sdk/src/client.ts`):**
  - `new CredifyClient({ apiKey, baseUrl, apiVersion = "2026-11-01", timeoutMs = 30_000, maxRetries = 2, fetch?: typeof globalThis.fetch })` (`baseUrl` is required — e.g., `"https://your-credify.example.com/api/v1"` — with zero hardcoded SaaS host defaults)
  - Automatically omits `"Content-Type": "application/json"` when request `body` is `FormData` (e.g. multipart CSV/XLSX upload on `rosters.preflight`) so the runtime attaches the multipart boundary cleanly.
  - Resource namespaces:
    - `client.credentials.issue(input, { idempotencyKey?, dryRun?: false })` → `Promise<IssuedCredential>` (auto-generates `Idempotency-Key: cred_idem_<uuid>` when omitted so safe network retries on `429`/`503`/timeout never double-issue)
    - `client.credentials.dryRun(input)` → `Promise<DryRunCredentialResponse>` (`POST /credentials?dry_run=true`)
    - `client.credentials.issueBatch(input, { idempotencyKey? })` → `Promise<EnqueueBatchResponse>`
    - `client.credentials.list(query?)`, `client.credentials.get(id)`, `client.credentials.update(id, patch)`, `client.credentials.revoke(id, { reason, idempotencyKey? })`
    - `client.batches.list(query?)`, `client.batches.get(id)`, `client.batches.waitForCompletion(id, { pollIntervalMs = 1000, timeoutMs = 120_000, onProgress? })`
    - `client.templates.list()`, `client.templates.get(id)`, `client.templates.create(input, { idempotencyKey? })`, `client.templates.update(id, patch)`, `client.templates.delete(id)`, `client.templates.preview(id, input?)`
    - `client.rosters.preflight(input)` (JSON `{ csvText, ... }` or `FormData`), `client.rosters.getPreflight(id, query?)`, `client.rosters.updateMapping(id, input)`, `client.rosters.patchRow(id, rowIndex, patch)` (`0`-based `rowIndex` matching `PATCH /api/v1/rosters/:id/rows/:rowIndex`), `client.rosters.dispatch(id, options?)`
    - `client.webhooks.listEndpoints()`, `client.webhooks.createEndpoint(input)`, `client.webhooks.updateEndpoint(id, patch)`, `client.webhooks.deleteEndpoint(id)`, `client.webhooks.listDeliveries(endpointId, query?)`, `client.webhooks.replayDelivery(deliveryId)`
    - `client.verify.json(credentialJson)` — posts **`{ credential: credentialJson }`** (`VerifyCredentialDto` envelope) to `${baseUrl.replace(/\/v1\/?$/, "")}/verify` (subpath-safe when reverse-proxied under a path prefix).
  - Structured error hierarchy: `CredifyError`, `CredifyApiError` (`status`, `code`, `message`, `retryAfterSeconds`), `CredifySignatureVerificationError`, `CredifyTimeoutError`.
- **Webhook HMAC Verifier (`sdks/sdk/src/webhooks.ts`):**
  - `export const WEBHOOK_SIGNATURE_HEADER = "x-credify-signature" as const;`
  - `verifyWebhookSignature({ payload: string | Uint8Array, signatureHeader?: string, headers?: Headers | Record<string, string | string[] | undefined>, secret: string, toleranceSeconds?: number }): Promise<VerifiedWebhookHeader>`
  - Extracts **`X-Credify-Signature: t=<unixSeconds>,v1=<hexHmacSha256>`** (matching `WebhooksService.deliverAttempt` in `F008`!), enforces replay window (`default 300s`), computes HMAC-SHA256 over `${timestamp}.${rawBody}` via universal WebCrypto (`globalThis.crypto.subtle`), performs constant-time byte comparison, and throws `CredifySignatureVerificationError` on mismatch or stale timestamp.
- **`CertifierCompatClient` Drop-In Shim (`sdks/sdk/src/compat/certifier.ts`):**
  - `new CertifierCompatClient({ apiKey, baseUrl, defaultTemplateId? })` wrapping `CredifyClient`:
    - Resolves `templateId` via `input.templateId ?? input.designId ?? input.groupId ?? options.defaultTemplateId`.
    - `credentials.create({ recipient: { name, email }, templateId?, designId?, groupId?, expiryDate?, customAttributes? })` → maps onto `CredifyClient.credentials.issue({ ..., sendRecipientEmail: false })`.
    - `credentials.createAndIssue({ ... })` → maps onto `CredifyClient.credentials.issue({ ..., sendRecipientEmail: true })`.
    - `credentials.retrieve(id)`, `credentials.list({ limit, page, q? })`, `credentials.revoke(id, reason = "Revoked via CertifierCompatClient")`.
    - `designs.list()`, `designs.retrieve(id)` → maps onto `CredifyClient.templates.list()` / `get(id)`.

### 4.3 `@credify/react-verify` (`sdks/react-verify` — MIT)

- **Package & Peer Dependencies (`sdks/react-verify/package.json`):** `"license": "MIT"`, `peerDependencies: { "react": "^18.0.0 || ^19.0.0" }` (remove unused `react-dom` peer dependency and remove `--passWithNoTests` from `"test": "vitest run"`), zero runtime UI-kit dependencies, dual ESM + CJS + `.d.ts` via `tsup`, `"use client"` banner compatibility.
- **Public Components & Hooks (`sdks/react-verify/src/index.tsx`):**
  - `export interface CredentialVerifierProps`:
    - `credentialId?: string` — fetches `GET ${apiBaseUrl}/public/portal/credentials/${encodeURIComponent(credentialId)}`
    - `credentialJson?: Record<string, unknown>` — posts **`{ credential: credentialJson }`** to `POST ${apiBaseUrl}/verify`
    - `apiBaseUrl?: string` (default `"/api"`, normalized without trailing slash)
    - `didWebDomain?: string` — optional expected issuer domain/authority (normalizes optional `https?://` scheme + lowercase host + percent-encoded `:port` via `encodeURIComponent(authority)` so `localhost:4000` matches `did:web:localhost%3A4000`, and requires exact `did:web:${encodedAuthority}` or `did:web:${encodedAuthority}:orgs:${slug}` segment match — preventing `acme.edu.evil.com` from matching `acme.edu` and overriding mismatched credentials to `UNTRUSTED_ISSUER`, `valid: false`!)
    - `theme?: "light" | "dark" | "auto"` (default `"dark"`)
    - `compact?: boolean` (default `false`)
    - `showProofDetails?: boolean` (default `true`)
    - `onVerified?: (result: VerifierState) => void`
  - `useCredentialVerification({ credentialId, credentialJson, apiBaseUrl, didWebDomain })` hook using `AbortController` cleanup and deterministic state machine (`idle | loading | verified | error`).
  - Renders accessible semantic HTML (`role="region"`, `aria-live="polite"`) with scoped CSS-variable/inline styles: status pill (`VALID`, `REVOKED` with `revocationReason` & `revokedAt` per Law #5, `EXPIRED`, `INVALID_SIGNATURE`, `UNTRUSTED_ISSUER`), achievement title, recipient name, issuer name + resolved logo + `did:web` URI, dates, expandable `checks[]`, and sanitized `portalUrl` link.
  - Exports `verifyEd25519JwkSignatureWebCrypto({ messageBytes, signatureBytes, publicKeyJwk })` using `globalThis.crypto.subtle`.

### 4.4 `@credify/react-certificate` (`sdks/react-certificate` — MIT)

- **Package & Peer Dependencies (`sdks/react-certificate/package.json`):** `"license": "MIT"`, `peerDependencies: { "react": "^18.0.0 || ^19.0.0" }`, `"test": "vitest run"` (without `--passWithNoTests`), zero heavy runtime dependencies, dual ESM + CJS + `.d.ts`.
- **144-DPI Preset Dimensions & Declarative Primitives (`sdks/react-certificate/src/index.tsx`):**
  - Default dimensions match `F007`'s 144-DPI `CredentialRenderService` presets (`1684 × 1191` for `CERTIFICATE_A4_LANDSCAPE` = ISO A4 `842pt × 595pt`, `1584 × 1224` for `CERTIFICATE_LETTER_LANDSCAPE` = `792pt × 612pt`, `1024 × 1024` for `BADGE_SQUARE`):
  - `<Certificate name description? format="CERTIFICATE_A4_LANDSCAPE" width? height? backgroundSvg? backgroundPngBase64? backgroundStorageKey? defaultAchievementName defaultAchievementDescription defaultCriteriaNarrative? sampleData?>`
  - `<TextField id binding? text? x y width height fontFamily="NotoSans" fontSize={32} fontWeight={600} color="#0f172a" align="center" direction="auto" maxLines={1} />` (maps `minFontSize = fontSize`, `maxFontSize = fontSize`)
  - `<AutoShrinkText id binding? text? x y width height fontFamily="NotoSans" minFontSize={16} maxFontSize={48} fontWeight={700} color="#0f172a" align="center" direction="auto" maxLines={2} />`
  - `<QrCodeSlot id x y size={140} foregroundColor="#0f172a" backgroundColor="#ffffff" />`
  - `<ImageLayer id storageKey previewSrc? x y width height objectFit="contain" />`
- **Mustache Binding Normalizer & Compiler (`compileCertificateTemplate(element: ReactElement): CompiledCertificateTemplate`):**
  - Walks the React element tree without `react-dom/server`, emitting **exact `CredentialRenderService.resolveTemplateBinding` mustache syntax**:
    - `{{recipient_name}}`, `{{achievement_name}}`, `{{achievement_description}}`, `{{issuer_name}}`, `{{issued_at}}`, `{{credential_id}}`, and `{{custom.<key>}}` (normalizing dot-notation shorthands `"recipient.name"` → `"{{recipient_name}}"`, `"achievement.name"` → `"{{achievement_name}}"`, `"achievement.description"` → `"{{achievement_description}}"`, `"issuer.name"` → `"{{issuer_name}}"`, `"credential.issuedAt"` → `"{{issued_at}}"`, `"credential.id"` → `"{{credential_id}}"`, `"custom.foo"` → `"{{custom.foo}}"`, while preserving static literal text passed via `text="..."`).
  - Enforces exact `TemplatesService.validateElements` bounds (`256 <= widthPx, heightPx <= 4096`, `1..50` elements, `0 <= x < widthPx`, `0 <= y < heightPx`, `8 <= minFontSize <= maxFontSize <= 400`, `24 <= qr.size <= 2048`, `#RRGGBB` hex colors, unique element `id`s, `storageKey` starting with `"public/templates/"`), and emits `CreateTemplateInput` compatible directly with `CredifyClient.templates.create()`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Strict Dual-License Mechanical Enforcement (`CONSTITUTION.md` Law #2):** `eslint.config.mjs` blocks every `@credify/*` AGPL import inside `sdks/**`, and `scripts/repo-check.mjs` verifies `"license": "MIT"` + `LICENSE` in all `sdks/*` packages.
- **Href, Local-Storage Relative Asset & XSS Hardening in `<CredentialVerifier />`:** `<CredentialVerifier />` resolves relative `/api/storage/public/...` `issuer.logoUrl` paths (returned when `STORAGE_PROVIDER=local` in `PublicPortalService`) against `new URL(apiBaseUrl).origin`, and validates all `portalUrl`, `logoUrl`, and `achievementImageUrl` URLs via `new URL(...)` allowing only `https:` (or `http://localhost` / `http://127.0.0.1` in local dev) — neutralizing `javascript:`, `vbscript:`, and `data:text/html` payloads.
- **Cross-Org `backgroundStorageKey` Traversal Prevention:** `TemplatesService` validates `backgroundStorageKey` via `canonicalizeStorageKey` and enforces prefix `public/templates/${organizationId}/` so a workspace API key can never reference another organization's uploaded template assets.
- **Strict `didWebDomain` Segment & Port Pinning:** `didWebDomain="acme.edu"` matches `did:web:acme.edu` and `did:web:acme.edu:orgs:eng`, while rejecting `did:web:acme.edu.attacker.com` (`UNTRUSTED_ISSUER`).
- **Constant-Time `X-Credify-Signature` Verification:** `verifyWebhookSignature` compares HMAC digests in constant time and enforces `toleranceSeconds` (`300s`).
- **Bundle Size Gate:** Unit tests assert compiled `dist/index.js` sizes of `@credify/sdk`, `@credify/react-verify`, and `@credify/react-certificate` each stay `< 40 KB` unminified (`< 15 KB` gzipped).

---

## 6. Acceptance Criteria

- `AC-1`: `GET /api/v1/templates/:id`, `POST /api/v1/templates` (`8mb` JSON limit, supporting `backgroundSvg`, `backgroundPngBase64`, and org-scoped `backgroundStorageKey`), `PATCH /api/v1/templates/:id`, `DELETE /api/v1/templates/:id` (releasing `templates` quota), and `POST /api/v1/templates/:id/preview` (returning `result.json`) enforce `CombinedAuthGuard` + `ScopesGuard` (`templates:read` / `templates:manage`), workspace isolation, `Idempotency-Key` replay, and `PlanGateGuard` (bypassed when `BILLING_ENABLED !== "true"`), and `specs/openapi/v1.openapi.json` includes full OpenAPI 3.1 request, query, and response schemas across `/api/v1/*`.
- `AC-2`: `@credify/sdk` builds dual ESM + CJS + `.d.ts` with zero runtime dependencies, passes an automated OpenAPI contract parity test against `specs/openapi/v1.openapi.json`, handles both JSON and `FormData` (`rosters.preflight`) plus `0`-based `rosters.patchRow(id, rowIndex, patch)` and `{ credential }` on `verify.json`, retries `429`/`503` honoring `Retry-After`, and `verifyWebhookSignature` validates real `X-Credify-Signature` headers while rejecting tampered bodies or stale timestamps (`> 300s`).
- `AC-3`: `CertifierCompatClient` (`credentials.create`, `credentials.createAndIssue`, `credentials.retrieve`, `credentials.list`, `credentials.revoke`, `designs.list`, `designs.retrieve`) executes end-to-end against a live Credify `/api/v1` server using Certifier-shaped payloads.
- `AC-4`: `<CredentialVerifier />` (`@credify/react-verify`) renders `VALID`, `REVOKED` (with `revocationReason` per Law #5), `EXPIRED`, and `UNTRUSTED_ISSUER` (enforcing exact host/port + `:orgs:` boundary on `didWebDomain`) accurately, resolves `/api/storage/public/...` relative logos safely while blocking `javascript:` URLs, works cross-origin via cookie-free public CORS headers (`Access-Control-Allow-Origin: *`, no `Access-Control-Allow-Credentials`), and compiles to `< 15 KB` gzipped with zero `jsonld` dependency.
- `AC-5`: `compileCertificateTemplate()` (`@credify/react-certificate`) defaults to `F007` 144-DPI presets (`1684×1191` A4 landscape) and compiles JSX `<Certificate>` trees into valid `{{snake_case}}` `CredentialTemplate` payloads (`{{recipient_name}}`, `{{achievement_name}}`, `{{issued_at}}`, `{{credential_id}}`, `{{custom.*}}`) that push cleanly via `CredifyClient.templates.create()` and interpolate actual recipient/achievement text onto rendered PDF/PNG/SVG credentials with zero literal `"recipient.name"` artifacts.
- `AC-6`: `pnpm run repo:check` and `pnpm run lint` confirm zero AGPL imports across `sdks/**`, valid `MIT` license metadata in every SDK package, and zero `--passWithNoTests` flags in `sdks/{sdk,react-verify,react-certificate}`.

---

## 7. Verification Plan

```bash
pnpm --filter @credify/backend build
pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-verify test
pnpm --filter @credify/react-certificate test
pnpm run verify
pnpm run test:e2e
```

- **Unit Suites:** `@credify/sdk` (`CredifyClient` resource methods, `FormData` header handling, `0`-based `patchRow`, subpath-safe `verify.json({ credential })` wrapper, automatic idempotency keys, `429` `Retry-After` backoff, `batches.waitForCompletion`, `CertifierCompatClient` `create`/`createAndIssue`, `verifyWebhookSignature` against `X-Credify-Signature` vectors, OpenAPI schema parity check, gzipped bundle size `< 15 KB`), `@credify/react-verify` (JSDOM tests for `VALID`/`REVOKED`/`EXPIRED`/`UNTRUSTED_ISSUER`, `didWebDomain` port + boundary pinning, `/api/storage/public/...` resolution, `javascript:` blocking, WebCrypto Ed25519 helper), and `@credify/react-certificate` (`compileCertificateTemplate` 144-DPI defaults, `{{snake_case}}` binding normalization, `TemplatesService` bounds validation, and React preview rendering).
- **Live E2E Suite (`apps/backend/test/e2e/f014-mit-sdks.e2e.spec.ts` via `pnpm run test:e2e`):** Placed under `@credify/backend` (adding `@credify/sdk`, `@credify/react-verify`, and `@credify/react-certificate` as `workspace:*` `devDependencies` on `@credify/backend` so `sdks/**` never imports `AppModule` in violation of `eslint.config.mjs`!). Boots real NestJS `AppModule` + PostgreSQL 18.7 + Redis 8 + Temporal worker → compiles a JSX template via `compileCertificateTemplate()` → creates & previews it via `CredifyClient.templates.create()` & `templates.preview()` (`cred_live_*` key with `templates:manage`) → issues a live credential via `CertifierCompatClient.credentials.createAndIssue()` and verifies recipient name was interpolated into rendered SVG (`!svg.includes("recipient.name")`) → verifies cross-origin `OPTIONS`/`GET` on `/api/public/portal/credentials/:id` & `POST /api/verify` (`Origin: https://employer.example`, `Access-Control-Allow-Origin: *`, no `Access-Control-Allow-Credentials`) → revokes via `CredifyClient.credentials.revoke()` → verifies `REVOKED` state + `verifyWebhookSignature()` against a real `X-Credify-Signature` webhook delivery → deletes template via `CredifyClient.templates.delete()`.
