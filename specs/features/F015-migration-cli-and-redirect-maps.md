---
id: F015
title: 1-Click Migration CLI (@credify/cli migrate for Badgr/Canvas JSON, Certifier API/CSV, Credly CSV + Redirect Map Generator)
milestone: M3
wedge: W1
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F008, F014]
---

# F015 — 1-Click Migration CLI (`@credify/cli migrate` for Badgr/Canvas JSON, Certifier API/CSV, Credly CSV + Redirect Map Generator)

> **Implementation Sequencing Note:** `F015` builds on `verified` spec `F008` (`B2bCredentialsService`, `/api/v1/credentials`, `/api/v1/batches`) and Milestone 3 spec `F014` (`@credify/sdk`, `@credify/react-certificate`, and `POST/PATCH/DELETE/preview` on `/api/v1/templates`). `F014` must reach `verified` before `F015` implementation begins. `F015` spans `AGPL-3.0` (backward-compatible historical `issuedAt`, `externalId` lookup/deduplication, legacy `REVOKED` import on `/api/v1/credentials`, and versioned `issueBatchWorkflowV3`) and `MIT` (`sdks/cli` & `sdks/sdk`).

## 1. Objective & Market Link

Execute Credify's **Badgr / Canvas Badges Rescue & Zero-Downtime Switching Wedge (`Wedge #1`)** by giving universities, associations, and bootcamps a deterministic, resumable 1-command migration path (`npx @credify/cli migrate`) off legacy vendors without losing historical issue dates, breaking alumni LinkedIn URLs, or spamming past cohorts with duplicate emails:

- **Full Historical & Cryptographic Fidelity (`issuedAt`, `externalId`, & Decoupled `REVOKED` Import):** Extend `/api/v1/credentials` and `/api/v1/credentials/batch` with optional `issuedAt` (preserving original 2018–2026 issuance timestamps in both PostgreSQL and signed OBv3 `validFrom` via `CredentialStandardProvider.sign`), workspace-scoped `externalId` (for zero-duplicate, quota-safe resumable imports), and optional `revokedAt` + `revocationReason` so historically revoked Badgr/Certifier/Credly credentials are imported directly into `status = "REVOKED"` with their W3C Bitstring Status List bit flipped (`deletedAt = null` per `CONSTITUTION.md` Law #5, skipping `issueCredentialWorkflowV1` so zero false `credential.issued` webhooks or recipient emails are emitted).
- **Three Production Importers (`badgr`, `certifier`, `credly`) + Template-as-Code CLI:**
  - `badgr`: Imports Badgr / Instructure Canvas Badges Open Badges 2.0 `BadgeClass` + `Assertion` `.json`, `.zip`, directory, or `.csv` issuer bundles (matching salted `sha256$<hex>` recipient hashes against companion `--roster` CSV emails, and flagging unresolvable hashed-only rows during preflight).
  - `certifier`: Pulls live credentials & designs directly from the Certifier REST API (`--certifier-api-key`, configurable `--certifier-base-url`) or parses offline Certifier CSV exports.
  - `credly`: Parses Credly Organization Earner CSV + Badge Template CSV/JSON exports.
  - `credify template preview` & `credify template push`: Transpiles `.tsx`/`.jsx`/`.mjs`/`.json` templates (`sucrase` + `@credify/react-certificate`) and syncs/previews them via `@credify/sdk`.
- **Silent-by-Default Alumni Safety & Multi-Edge Redirect Map Generation:** Default `sendRecipientEmail` to `false` across all migrations unless `--send-emails` is explicitly passed, persist local checkpoint state (`.credify-migration-state.json`) **and** support stateless server-side `externalId` hydration so interrupted or state-less re-runs recover 100% of redirect mappings, and emit ready-to-deploy `301` redirect maps for **Nginx**, **Caddy**, **Cloudflare (`_redirects` + Bulk Redirects CSV)**, and **Vercel (`vercel.json`)**.

---

## 2. Explicit Non-Goals

- Preserving legacy vendor private RSA/Ed25519 signing keys that legacy SaaS vendors never export to customers (migrated credentials are freshly signed under the customer's Credify `did:web` `OrganizationKey` while preserving original `issuedAt`, achievement metadata, evidence, and `externalId` provenance).
- Importing `@credify/server`, `@credify/helpers`, or `apps/*` inside `sdks/cli` (`sdks/cli` is strictly `MIT` and communicates exclusively through `@credify/sdk` and `@credify/react-certificate` per `CONSTITUTION.md` Law #2).
- Mutating deployed Temporal workflows `issue-batch.v1.ts`, `issue-batch.v2.ts`, `issue-credential.v1.ts`, or `signSingleBatchItemV1` (`CONSTITUTION.md` Law #7 requires immutable deployed workflow/activity signatures; `F015` introduces `issue-batch.v3.ts`, `loadBatchSliceV2`, and `signSingleBatchItemV2`).
- Headless browser scraping of public Badgr/Credly HTML pages (migrations consume official JSON/ZIP/CSV exports or vendor REST APIs only).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f015_credential_external_id_and_historical_import`).

### 3.1 Prisma Schema & Partial Unique Index

1. **`IssuedCredential` Extension**
   - Add nullable external provenance identifier:
     - `externalId String? @map("external_id")` — trimmed 1–255 chars (e.g. `"badgr:urn:uuid:..."`, `"certifier:01H..."`, `"credly:9f8a..."`).
   - Add index & partial unique constraint in SQL migration:
     - `@@index([workspaceId, externalId])`
     - `CREATE UNIQUE INDEX issued_credentials_active_workspace_external_id_uidx ON issued_credentials (workspace_id, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL;`
     - Rationale: Enforces strict 1:1 idempotency per active workspace while allowing soft-deleted test imports (`deletedAt IS NOT NULL`) to be re-imported cleanly without unique constraint deadlocks.
2. **Explicit `select` Projections (`CONSTITUTION.md` Law #4)**
   - `issuedCredential` is already in `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
   - Add `externalId: true` to `ISSUED_CREDENTIAL_ISSUER_SELECT` and `IssuedCredentialDto` (`libraries/helpers/src/contracts/credentials.contracts.ts`).
   - Keep `externalId` **strictly omitted** from `ISSUED_CREDENTIAL_PUBLIC_SELECT` and `PublicCredentialResponseDto` so internal vendor migration keys are never exposed on public `/c/[id]` payloads.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 AGPL Backend & Orchestrator Extensions (`libraries/*`, `apps/backend`, `apps/orchestrator`)

1. **Historical & Idempotent Migration Fields on `/api/v1/credentials` (`IssueV1CredentialDto`, `BatchCredentialItemDto`, `CredentialsService.issueDirectCredential` & `CredentialStandardProvider.sign`)**
   - Extend `IssueV1CredentialDto`, `BatchCredentialItemDto`, `CredentialsService.issueDirectCredential`, and `V1_DTO_SCHEMA_OVERRIDES` (`apps/backend/src/openapi/v1-openapi.builder.ts` + `specs/openapi/v1.openapi.json` + `@credify/sdk` generated types):
     - `externalId?: string` — optional string (`minLength: 1`, `maxLength: 255`, trimmed; whitespace-only rejected with `400`).
     - `issuedAt?: string` — optional ISO-8601 date-time string. Validated `<= now + 5 minutes` (`400` if in the future) and `< expiresAt` when `expiresAt` is set (`400` if `expiresAt <= issuedAt`). Defaults to `now()` when omitted. Passed into `CredentialStandardProvider.sign(request)` (`libraries/server/src/providers/credentials/credential-standard-provider.interface.ts`) so the signed OBv3 JSON-LD `validFrom` matches `IssuedCredential.issuedAt` byte-for-byte!
     - `revokedAt?: string` — optional ISO-8601 date-time (`effectiveIssuedAt <= revokedAt <= now + 5 minutes`; `400` if `revokedAt < effectiveIssuedAt` or paired without `revocationReason`).
     - `revocationReason?: string` — optional string (`minLength: 1`, `maxLength: 500`; `400` if provided without `revokedAt`).
   - **Dual-Auth Scope Guardrail for Pre-Revoked Imports:** Whenever `revokedAt` / `revocationReason` is present on `POST /api/v1/credentials` or any item in `POST /api/v1/credentials/batch`, verify `"credentials:revoke"` in `req.apiKey.scopes` when `req.authKind === "api-key"` and `"workspace:credentials:revoke"` in `req.workspaceContext.permissions` when `req.authKind === "jwt"` (`403 Forbidden` if missing).
2. **`PlanGateGuard` Bypass on `externalId`, Net-New Quota Math, `P2002` Race Handling & `IdempotencyInterceptor` (`V1CredentialsController` & `B2bCredentialsService`)**
   - **`PlanGateGuard` `skipWhen` on Both Single & Batch Routes (`v1-credentials.controller.ts`):**
     - Extend `@RequiresPlanLimit` `skipWhen` on `V1CredentialsController.issue` (when `Boolean(req.body?.externalId)`) and `V1CredentialsController.issueBatch` (when `Array.isArray(req.body?.items) && req.body.items.some((item) => Boolean(item?.externalId))`) so metered billing deployments (`BILLING_ENABLED === "true"`) never rejects a resumed migration of already-existing `externalId`s with `402` before `netNewCount` is calculated! Atomic quota enforcement still runs inside the Prisma `$transaction` in `CredentialsService` / `B2bCredentialsService`.
   - **Single Issuance (`POST /api/v1/credentials`):**
     - Remove `@HttpCode(HttpStatus.CREATED)` from `V1CredentialsController.issue` in favor of explicit `res.status(201)` (new) vs `res.status(200)` (dry-run or deduplicated), and update `IdempotencyInterceptor.resolveStatusCode` (`apps/backend/src/common/interceptors/idempotency.interceptor.ts`) to prefer explicit `res.statusCode` (`200` vs `201`) so idempotent replays preserve `200 OK`!
     - When `dto.externalId` matches an active row in `(organizationId, workspaceId)`: verify `existing.isTest === resolvedIsTest` (`409 Conflict` if `isTest` mismatches) and return `existing` (`200 OK`, `X-Credify-External-Deduplicated: true`) with **zero** `reserveCredentialsQuota` call and **zero** `StatusList` allocation. Also catch concurrent Prisma `P2002` unique violations on `issued_credentials_active_workspace_external_id_uidx` and return the winning `IssuedCredentialDto` (`200 OK`, `X-Credify-External-Deduplicated: true`) instead of `500`!
     - **Deterministic Pre-Revoked Import Behavior:** When `revokedAt` & `revocationReason` are set on a net-new credential: sign via `CredentialStandardProvider.sign` (`issuedAt`), allocate its `StatusList` index, atomically flip that bit to `1` via `StatusListService`, insert `IssuedCredential` with `status: "REVOKED"`, `revokedAt`, `revocationReason`, `deletedAt: null`, `sendRecipientEmail: false`, `pdfKey: null`, `pngKey: null`, `svgKey: null`, `ogImageKey: null`, and **skip `issueCredentialWorkflowV1`** completely so zero recipient emails and zero false `credential.issued` / `credential.rendered` outbound webhooks are emitted!
   - **Batch Issuance (`POST /api/v1/credentials/batch`) & Stateless `externalId` Lookup (`GET /api/v1/credentials`):**
     - Reject duplicate `externalId`s within the same `BatchIssueCredentialsDto.items` request body (`400`).
     - Query existing active `externalId`s in `(organizationId, workspaceId)` (`409` if any existing row has mismatched `isTest`), compute `netNewCount = items.length - existingCount`, and call `billingService.reserveCredentialsQuota(tx, organizationId, netNewCount)` (expanded with optional 4th argument `"batch:" + batchId` when `F018` lands) **only when `!isTest && netNewCount > 0`** (avoiding `BadRequestException` when `netNewCount === 0`!).
     - Extend `ListCredentialsQueryDto` (`GET /api/v1/credentials`, `limit <= 100`) with optional `batchId?: UUID`, `externalId?: string`, and `hasExternalId?: "true" | "false"` filters (and expose `client.credentials.list({ page, limit, batchId, externalId, hasExternalId })` in `@credify/sdk`). Because deduplicated items retain their original `batchId` (`B1`) when re-submitted in a later batch (`B2`), `@credify/cli migrate` paginates `client.credentials.list({ hasExternalId: "true", limit: 100, page })` (hydrating all workspace `externalId → { id, portalUrl, status }` mappings upfront before issuing net-new chunks, and paginating `client.credentials.list({ batchId, limit: 100, page })` across all pages `1..Math.ceil(total / 100)` after each net-new batch completes!), guaranteeing **100% complete redirect maps even on stateless re-runs without `.credify-migration-state.json`**!
3. **Immutable Temporal Workflow Versioning (`apps/orchestrator/src/workflows/issue-batch.v3.ts`, Law #7)**
   - Leave `issue-batch.v1.ts`, `issue-batch.v2.ts`, `issue-credential.v1.ts`, `loadBatchSliceV1`, and `signSingleBatchItemV1` **100% untouched**.
   - Add `StoredBatchItemV2` (`externalId?: string`, `issuedAt?: string`, `revokedAt?: string`, `revocationReason?: string`), `MainQueueActivities.loadBatchSliceV2`, `MainQueueActivities.signSingleBatchItemV2`, and `issueBatchWorkflowV3` (`ISSUE_BATCH_WORKFLOW_V3`, exported in `apps/orchestrator/src/workflows/index.ts`, bound in `TemporalWorkerService`, and invoked from `B2bCredentialsService.issueBatchV1` via `TemporalClientService.startIssueBatchWorkflowV3`).
   - In `signSingleBatchItemV2`: if `(workspaceId, externalId)` already exists (or hits `P2002` race), return `{ credentialId: existing.id, revision: existing.revision, sendRecipientEmail: false, skipChildWorkflow: true }`; if `item.revokedAt` is set on a new item, sign, allocate, and flip the `StatusList` bit in one transaction (`status: "REVOKED"`, `deletedAt: null`) and return `{ credentialId: created.id, revision: 1, sendRecipientEmail: false, skipChildWorkflow: true }`; otherwise sign as `ACTIVE` and run `issueCredentialWorkflowV1`.

### 4.2 `@credify/cli` Commands & Architecture (`sdks/cli` — MIT)

Built with `tsup` (`#!/usr/bin/env node` ESM binary `credify`), `"license": "MIT"`, explicit `"exports"` map (`".": { "types": "./dist/index.d.ts", "import": "./dist/index.js" }`) in `sdks/cli/package.json` (`sdks/AGENTS.md` Rule #3), `"test": "vitest run"` (removing `--passWithNoTests`), and zero AGPL imports. Runtime MIT dependencies: `@credify/sdk`, `@credify/react-certificate`, `react`, `sucrase` (fast zero-native MIT JSX/TSX transpiler so `.tsx`/`.jsx` files execute cleanly on Node 24!), `fflate` (lightweight MIT ZIP extractor for Badgr `.zip` exports), and `csv-parse`.

1. **`credify template preview <input>`**
   - Accepts `.json` or `.tsx`/`.jsx`/`.ts`/`.mjs` (transpiling `.tsx`/`.jsx`/`.ts` in-memory via `sucrase` before importing the module's default `<Certificate>` export) and compiles via `compileCertificateTemplate()` (`@credify/react-certificate`).
   - When `--api-key` is supplied: if `--template-id <uuid>` is passed, calls `CredifyClient.templates.preview(templateId, { format, sampleData })`; if `--push-temp` is passed, creates a temporary template via `CredifyClient.templates.create(...)` and **always deletes it inside a `try / finally` via `CredifyClient.templates.delete(tempId)`** (`F014`) so zero orphan templates or `templates` quota remain, writing `--out <file.svg|file.png>` (`format: "svg" | "png"`).
2. **`credify template push <input>`**
   - Options: `--api-key <key>` (`CREDIFY_API_KEY`), `--base-url <url>` (`CREDIFY_BASE_URL`), `--template-id <uuid>` (`PATCH` when set, `POST` when omitted), `--json`.
3. **`credify migrate`**
   - Required flags: `--source <badgr | certifier | credly>`, `--api-key <key>` (`CREDIFY_API_KEY`; optional when `--offline-only` local preflight is used).
   - Source-specific flags:
     - `--source badgr`: `--input <assertions.json | export.zip | assertions.csv | export-dir>` + optional `--badge-classes <classes.json>` + optional `--roster <earners.csv>` (extracts `.zip` archives via `fflate`, and resolves OBv2 `recipient.identity = "sha256$<hex>"` + `recipient.salt` by checking both `sha256(email.trim().toLowerCase() + (salt ?? ""))` and `sha256(email.trim() + (salt ?? ""))` against `--roster`).
     - `--source certifier`: `--input <credentials.csv>` **or** `--from-api` with `--certifier-api-key <key>` (`CERTIFIER_API_KEY`) and optional `--certifier-base-url <url>` (default `"https://api.certifier.io/v1"`, enabling offline mock-server testing in `pnpm run test:e2e`!).
     - `--source credly`: `--input <credly-earners.csv>` + optional `--templates <credly-templates.json|csv>`.
   - Safety, Resumability & Redirect Map Flags:
     - `--dry-run`: Parses all templates and assertions, resolves hashed Badgr identities, validates timestamps (`revokedAt >= issuedAt`, non-future `issuedAt`) and emails, calls `CredifyClient.credentials.dryRun()` per distinct badge class when `--api-key` is supplied, and prints `{ totalAssertions, activeCount, revokedCount, unresolvedHashedRecipients, invalidRows }` with **zero** live writes.
     - `--send-emails`: Boolean flag (**default `false`**). Historical migrations **never** email recipients unless `--send-emails` is explicitly passed.
     - `--batch-size <1..500>` (default `200`) & `--state-file <path>` (default `.credify-migration-state.json`): Hydrates existing workspace `externalId`s via multi-page `CredifyClient.credentials.list({ hasExternalId: "true", limit: 100, page })`, submits only unmigrated chunks (or re-submits safely), waits via `batches.waitForCompletion()`, paginates `credentials.list({ batchId, limit: 100, page })`, and persists checkpoints after every chunk.
     - `--redirects-out <dir>` & `--legacy-base-url <https://badges.org.edu>` (required when legacy records contain relative IDs/slugs rather than full URLs): Emits 5 deterministic redirect files covering both `ACTIVE` and `REVOKED` credentials:
       1. `redirects.nginx.conf` — `map $request_uri $credify_redirect_target { ... }` + `301` block.
       2. `redirects.Caddyfile` — `redir <legacyPath> <portalUrl> permanent` rules.
       3. `_redirects` — Cloudflare Pages / Netlify `<legacyPath> <portalUrl> 301` lines.
       4. `vercel.json` — `{ "redirects": [{ "source": "...", "destination": "...", "permanent": true }] }` (escaping `:`, `(`, `)`, `*`, `+`, `?` `path-to-regexp` tokens in `source` paths so Badgr URNs/paths never fail Vercel schema deployment!).
       5. `redirects.csv` — Cloudflare Bulk Redirects 4-column CSV (`source_url,target_url,status_code,include_subdomains`) with CSV formula-injection neutralization (`=`, `+`, `-`, `@`, `\t`, `\r`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **No Silent Alumni Email or Webhook Storms:** `@credify/cli migrate` defaults `sendRecipientEmail: false`, and server-side pre-revoked imports (`revokedAt` set) force `sendRecipientEmail: false` and skip `issueCredentialWorkflowV1` so neither emails nor false `credential.issued` webhooks fire for historical revocations.
- **Config-Injection & Formula-Injection Sanitization in Redirect Generators:** Legacy URLs/paths containing `\r`, `\n`, `\0`, `;`, `{`, `}`, quotes, or whitespace are rejected/sanitized before emitting `redirects.nginx.conf` and `redirects.Caddyfile`; `vercel.json` escapes `path-to-regexp` metacharacters; `redirects.csv` neutralizes formula prefixes.
- **ZIP Bomb & Traversal Guard in `fflate` Badgr Extractor:** Rejects `.zip` entries containing `..` path segments or exceeding `100 MB` uncompressed size.
- **No Secrets in State Files:** `.credify-migration-state.json` never persists `CREDIFY_API_KEY` or `CERTIFIER_API_KEY` (`CONSTITUTION.md` Law #10).
- **Zero-Fork Quota Bypass & Resumable Cloud Quota Fairness:** Self-hosted deployments (`BILLING_ENABLED !== "true"`) bypass all quotas (Law #3); on metered billing deployments (`BILLING_ENABLED === "true"`), `skipWhen` on `PlanGateGuard` + `netNewCount` transaction accounting ensure re-running a migration consumes `0` extra quota for already-imported `externalId`s.

---

## 6. Acceptance Criteria

- `AC-1`: `POST /api/v1/credentials` and `POST /api/v1/credentials/batch` accept optional `issuedAt` (`<= now + 5m`), `externalId` (`1–255` chars), and `revokedAt` + `revocationReason` (`revokedAt >= issuedAt`, requiring `credentials:revoke` / `workspace:credentials:revoke`); signed OBv3 `validFrom` (`CredentialStandardProvider.sign`) matches `issuedAt`, and pre-revoked imports land immediately with `status === "REVOKED"`, flipped W3C Bitstring index, `deletedAt === null`, `sendRecipientEmail === false`, and zero `credential.issued` webhooks (Law #5).
- `AC-2`: Re-submitting an existing `(workspaceId, externalId)` returns the existing credential (`200 OK` + `X-Credify-External-Deduplicated: true` across initial and `Idempotency-Key` calls, and race-safe under concurrent `P2002` inserts) and succeeds on `POST /api/v1/credentials/batch` even when `netNewCount === 0` under `BILLING_ENABLED === "true"` with zero duplicate rows and zero extra quota; `issue-batch.v1.ts`, `issue-batch.v2.ts`, `issue-credential.v1.ts`, and `signSingleBatchItemV1` remain untouched (Law #7).
- `AC-3`: `credify migrate --source badgr` supports `.json`, `.zip`, and `.csv` inputs, resolves both lowercase and case-preserved salted `sha256$<hex>` OBv2 assertions via `--roster`, flags unmatched hashes during `--dry-run`, and imports both `ACTIVE` and `REVOKED` historical assertions with `sendRecipientEmail: false` by default.
- `AC-4`: `credify migrate --source certifier` (both CSV and `--from-api` with `--certifier-base-url`) and `credify migrate --source credly` (CSV) migrate multi-page batches (`> 100` items), persist secret-free `.credify-migration-state.json`, and produce **identical, 100% complete redirect maps on re-run both with and without `.credify-migration-state.json`**.
- `AC-5`: `--redirects-out` generates valid `redirects.nginx.conf`, `redirects.Caddyfile`, `_redirects`, `vercel.json` (escaping `:` and `path-to-regexp` metacharacters), and `redirects.csv` (formula-sanitized) while blocking directive-injection characters (`;`, `{`, `}`, `\r`, `\n`).
- `AC-6`: `credify template preview` (cleaning up `--push-temp` via `try/finally` `templates.delete`) and `credify template push` transpile `.tsx` templates on Node 24 via `sucrase` and sync them via `/api/v1/templates`, while `pnpm run repo:check` and `pnpm run lint` confirm strict `MIT` isolation and `"exports"` metadata in `sdks/cli`.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/backend build
pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run openapi:types
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/sdk build
pnpm --filter @credify/cli test
pnpm run verify
pnpm run test:e2e
```

- **Unit Suites:** `B2bCredentialsService` & `signSingleBatchItemV2` (`CredentialStandardProvider.sign` historical `issuedAt`, `revokedAt >= issuedAt` validation, dual-auth `credentials:revoke` check, pre-revoked `skipChildWorkflow: true` webhook/email suppression, `netNewCount === 0` Cloud batch bypass, `P2002` race recovery, `200` vs `201` idempotency status), `@credify/cli` (`sucrase` `.tsx` template transpilation + `--push-temp` `finally` delete cleanup, `badgr` `.zip`/`sha256$` importer, `certifier` API/CSV importer, `credly` CSV importer, multi-page `>100` credential hydration, and Nginx/Caddy/Cloudflare/`vercel.json`/CSV redirect escaping & injection defense).
- **Live E2E Suites (`apps/backend/test/e2e/f015-migration-cli.e2e.spec.ts` via `pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + Temporal worker (`issueBatchWorkflowV3`) + local mock Certifier HTTP server:
  1. Run `credify template push` and `credify template preview --push-temp` on a `.tsx` `<Certificate>` file → verify `0` leaked temporary templates remain in workspace.
  2. Run `credify migrate --source badgr --dry-run` on a `.zip` fixture containing plaintext assertions, salted `sha256$` assertions + `--roster`, and 1 revoked assertion → assert `0` DB credentials created.
  3. Run live `credify migrate --source badgr --redirects-out <dir1>` and `credify migrate --source certifier --from-api --certifier-base-url <mockUrl>` → verify historical `issuedAt` in DB & signed OBv3 `validFrom`, `0` recipient emails sent, `0` `credential.issued` webhooks emitted for the pre-revoked badge, HTTP `200` `status: "REVOKED"` (`deletedAt === null`) on `/api/public/portal/credentials/:id`, and all 5 redirect files populated.
  4. Delete `.credify-migration-state.json` and re-run the exact same `credify migrate --source badgr --redirects-out <dir2>` (including under `BILLING_ENABLED="true"` with `0` remaining quota!) → assert `202`/`200` success, `0` duplicate `IssuedCredential` rows created, and byte-identical redirect maps in `<dir2>` vs `<dir1>`!
