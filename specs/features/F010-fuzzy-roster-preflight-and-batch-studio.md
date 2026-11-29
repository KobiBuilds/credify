---
id: F010
title: Fuzzy CSV/XLSX Roster Preflight (POST /v1/rosters/preflight, chrono-node, Levenshtein headers, Overflow Previews) & Batch Studio UI
milestone: M2
wedge: W2
license_zone: AGPL-3.0
status: in-progress
depends_on: [F007, F008]
---

# F010 — Fuzzy CSV/XLSX Roster Preflight (`POST /api/v1/rosters/preflight`, `chrono-node`, Levenshtein Headers, Overflow Previews) & Batch Studio UI

## 1. Objective & Market Link

Eliminate the #1 operational failure mode for training academies, universities, and L&D teams during cohort graduations — rigid spreadsheet import templates that reject messy CSV/XLSX files, mangle international dates, or silently clip long recipient names (`Wedge #2`, `ADR-003`, `ADR-005`):

- **Server-Staged Fuzzy Roster Preflight (`POST /api/v1/rosters/preflight`):** Accept real-world CSV (`,`, `;`, `\t`, UTF-8 BOM) and streaming-parsed XLSX workbooks up to **5,000 rows** (max 10 MB compressed, 50 MB uncompressed), automatically map messy headers using a synonym dictionary + normalized Levenshtein edit distance (including dynamic `{{custom.<key>}}` bindings declared on the selected `CredentialTemplate`), and normalize heterogeneous human dates (`"Nov 29, 2026"`, `"29/11/2026"`, Excel serial dates) via dual-locale `chrono-node` parsing.
- **Three-Tier Validation & Cached Zero-Chromium Overflow Previews:** Classify every row as `valid`, `warning`, or `error`. Detect duplicate recipient emails, ambiguous numeric dates, and `<AutoShrinkText>` layout overflows via `CredentialRenderService.evaluateLayoutWarnings(...)`. Precompute and persist lightweight zero-Chromium SVG/scaled-PNG overflow previews (`CredentialRenderService.renderPreview(...)`, `CONSTITUTION.md` Law #6) for the top 3 worst-case rows before a single credential is signed or emailed.
- **Interactive Mapping Overrides, Inline Row Fixes & Versioned High-Scale Temporal Dispatch (`issueBatchWorkflowV2`):** Store staged preflight rows in `StorageService` with a 24-hour DB TTL (`RosterPreflight`) so operators can adjust column mappings, switch templates, or fix individual invalid rows inline without re-uploading. On dispatch (`POST /api/v1/rosters/:id/dispatch`), support explicit `skipInvalidRows` and `deduplicateEmails` toggles, enforce atomic upfront Cloud quota reservation (`F008` Batch Quota Guard), and introduce a versioned **`issueBatchWorkflowV2`** (`apps/orchestrator/src/workflows/issue-batch.v2.ts`, keeping `issueBatchWorkflowV1` 100% immutable per `CONSTITUTION.md` Law #7) featuring bounded in-slice concurrency, per-slice DB progress updates (`recordBatchProgressV1`), and Temporal `continueAsNew` so 5,000-row cohorts never approach Temporal's 51,200 event-history limit or 1-hour timeout!
- **Batch Studio UI (`/batch`):** Replace the Milestone 2 placeholder with a 4-step native Tailwind v4 studio (`Upload & Template → Map Columns → Review, Inline Fix & Overflow Previews → Dispatch & Live Batch Progress`) plus a Recent Batches monitor powered by `libraries/react-shared` primitives and SWR hooks.

---

## 2. Explicit Non-Goals

- Modifying the deployed `issueBatchWorkflowV1` or `issueCredentialWorkflowV1` workflow files or activity parameter signatures (`F008` workflows remain strictly immutable per `CONSTITUTION.md` Law #7; `F010` adds additive `issueBatchWorkflowV2` + `recordBatchProgressV1` while continuing to register `issueBatchWorkflowV1` on the worker for any in-flight V1 executions).
- Multi-sheet XLSX workbook merging (only a single worksheet is parsed; optional `sheetName` selects a worksheet, defaulting to the first non-empty worksheet).
- Scheduled / future-dated batch issuance or recurring drip campaigns (deferred post-MVP).
- Automated LMS roster sync via LTI 1.3 (`F016`) or external Google Sheets/Airtable connectors.
- Migrating historical credentials from Badgr/Certifier/Credly (`F015`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f010_roster_preflights`).

### 3.1 Prisma Enums & Models

1. **`RosterPreflightStatus` Enum** (`@@map("roster_preflight_status")`)
   - Values: `STAGED`, `DISPATCHED`, `EXPIRED`

2. **`RosterPreflight`** (`@@map("roster_preflights")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `templateId String? @map("template_id")` (FK → `CredentialTemplate.id`, `onDelete: SetNull`)
   - `createdByUserId String? @map("created_by_user_id")` (FK → `User.id`, `onDelete: SetNull`)
   - `status RosterPreflightStatus @default(STAGED)`
   - `isTest Boolean @default(false) @map("is_test")`
   - `fileName String @map("file_name")`
   - `fileFormat String @map("file_format")` — `"csv" | "xlsx"`
   - `sheetName String? @map("sheet_name")` — selected XLSX worksheet name (`null` for CSV)
   - `availableSheetsJson Json? @map("available_sheets_json")` — `string[]` of XLSX sheet names (`null` for CSV)
   - `rawStorageKey String @map("raw_storage_key")` — non-public key in `StorageService` (`rosters/<orgId>/<preflightId>/parsed-raw.json`) storing parsed source headers & rows
   - `overflowPreviewsStorageKey String? @map("overflow_previews_storage_key")` — non-public key in `StorageService` (`rosters/<orgId>/<preflightId>/overflow-previews.json`) persisting precomputed `RosterOverflowPreviewDto[]` so `GET /api/v1/rosters/:id` never re-renders canvases on SWR revalidation
   - `headersJson Json @map("headers_json")` — `string[]` normalized disambiguated source column headers (e.g. duplicate `"Name"` headers disambiguated deterministically as `"Name"`, `"Name (2)"`)
   - `mappingJson Json @map("mapping_json")` — `RosterColumnMappingDto[]` active column-to-field mapping
   - `rowOverridesJson Json? @map("row_overrides_json")` — sparse map `{ [rowIndex: number]: Partial<RosterRowOverrideInput> }` for inline fixes in Batch Studio (`0`-based `rowIndex`)
   - `summaryJson Json @map("summary_json")` — `RosterPreflightSummaryDto`
   - `totalRows Int @map("total_rows")`
   - `validCount Int @default(0) @map("valid_count")`
   - `warningCount Int @default(0) @map("warning_count")`
   - `errorCount Int @default(0) @map("error_count")`
   - `dispatchedBatchId String? @unique @map("dispatched_batch_id")` (FK → `IssuanceBatch.id`, `onDelete: SetNull`)
   - `expiresAt DateTime @map("expires_at")` — default `now() + 24 hours`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
     - `workspace Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)`
     - `template CredentialTemplate? @relation(fields: [templateId], references: [id], onDelete: SetNull)`
     - `createdBy User? @relation(fields: [createdByUserId], references: [id], onDelete: SetNull)`
     - `dispatchedBatch IssuanceBatch? @relation(fields: [dispatchedBatchId], references: [id], onDelete: SetNull)`
   - Indexes:
     - `@@index([organizationId, workspaceId, createdAt])`
     - `@@index([expiresAt, status])`
   - **Lazy Expiry Transition:** Whenever a `STAGED` preflight with `expiresAt <= now()` is accessed, lazily transition `status = "EXPIRED"`, best-effort delete `rawStorageKey` and `overflowPreviewsStorageKey` (removing staged learner PII), and return `410 PREFLIGHT_EXPIRED`.

3. **`IssuanceBatch` Extensions (`F008` model)**
   - Add optional column:
     - `sourceFileName String? @map("source_file_name")` — original CSV/XLSX filename when created from a roster preflight (`null` for JSON API batches)
   - Add inverse relation:
     - `rosterPreflight RosterPreflight?`
   - Add index:
     - `@@index([organizationId, workspaceId, isTest, createdAt])` (supports `GET /api/v1/batches` filtered by `isTest` / API key mode)

4. **Inverse Relations on Existing Models**
   - Add `rosterPreflights RosterPreflight[]` on `Organization`, `Workspace`, `CredentialTemplate`, and `User`.
   - No secret-bearing fields are introduced by `F010`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`libraries/helpers/src/contracts/rosters.contracts.ts`)

Export pure TypeScript contracts from `@credify/helpers` (`ADR-008`):
- `ROSTER_MAX_ROWS = 5000`
- `ROSTER_MAX_FILE_BYTES = 10 * 1024 * 1024` (10 MB)
- `ROSTER_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024` (50 MB XLSX decompression cap)
- `ROSTER_MAX_COLUMNS = 100`
- `ROSTER_MAX_CELL_CHARS = 4096`
- `RosterTargetField`: `"recipientName" | "recipientEmail" | "achievementName" | "achievementDescription" | "achievementCriteriaNarrative" | "achievementImageUrl" | "expiresAt" | "sendRecipientEmail" | `customFields.${string}` | null`
- `RosterColumnMatchSource = "exact" | "synonym" | "fuzzy" | "manual" | "unmapped"`
- `RosterColumnMappingDto`: `{ columnIndex: number; sourceHeader: string; targetField: RosterTargetField; confidence: number; matchSource: RosterColumnMatchSource; sampleValues: string[] }`
- `RosterRowSeverity = "valid" | "warning" | "error"`
- `RosterRowIssueCode = "MISSING_RECIPIENT_NAME" | "INVALID_EMAIL" | "MISSING_ACHIEVEMENT_NAME" | "MISSING_ACHIEVEMENT_DESCRIPTION" | "INVALID_DATE" | "AMBIGUOUS_DATE" | "INVALID_URL" | "INVALID_BOOLEAN" | "DUPLICATE_EMAIL" | "TEXT_OVERFLOW" | "MIN_FONT_REACHED" | "VALUE_TOO_LONG"`
- `RosterRowIssueDto`: `{ code: RosterRowIssueCode; severity: "warning" | "error"; field: string; message: string; rawValue?: string }`
- `RosterNormalizedRowDto`: `{ rowIndex: number; severity: RosterRowSeverity; recipientName: string; recipientEmail: string; achievementName: string; achievementDescription: string; achievementCriteriaNarrative?: string; achievementImageUrl?: string; expiresAt?: string; rawExpiresAt?: string; sendRecipientEmail?: boolean; customFields?: Record<string, string | number | boolean>; issues: RosterRowIssueDto[]; renderWarnings: RenderWarningDto[]; hasInlineOverride: boolean }` (`rowIndex` is **0-based**, matching `StoredBatchItem.index`)
- `RosterOverflowPreviewDto`: `{ rowIndex: number; recipientName: string; achievementName: string; warnings: RenderWarningDto[]; contentType: string; previewDataUrl: string }`
- `RosterPreflightSummaryDto`: `{ totalRows: number; validCount: number; warningCount: number; errorCount: number; duplicateEmailCount: number; overflowRowCount: number }`
- `RosterPreflightDto`: `{ id, organizationId, workspaceId, templateId, status, isTest, fileName, fileFormat, sheetName: string | null, availableSheets: string[] | null, headers: string[], mappings: RosterColumnMappingDto[], summary: RosterPreflightSummaryDto, overflowPreviews: RosterOverflowPreviewDto[], dispatchedBatchId: string | null, expiresAt: string, createdAt: string, updatedAt: string }`
- `PaginatedRosterRowsDto`: `{ preflightId: string; items: RosterNormalizedRowDto[]; total: number; page: number; limit: number }`
- `DispatchRosterResponseDto`: `{ preflightId: string; batchId: string; status: "QUEUED"; totalCount: number; skippedErrorCount: number; skippedDuplicateCount: number; isTest: boolean }`
- `PaginatedBatchesDto`: `{ items: IssuanceBatchDto[]; total: number; page: number; limit: number }` (extend `IssuanceBatchDto` in `b2b.contracts.ts` with `sourceFileName?: string | null`)

### 4.2 Parsing, Fuzzy Mapping, Normalization & Lightweight Rendering (`libraries/server/src/`)

1. **`CredentialRenderService.renderPreview(...)` Addition (`libraries/server/src/rendering/credential-render.service.ts`):**
   - Add a dedicated lightweight method returning only an SVG or scaled PNG preview (zero PDF generation, zero OBv3 baking, zero 1200×630 OpenGraph PNG):
     ```ts
     async renderPreview(input: {
       organizationId: string;
       template: RenderTemplateConfig | null;
       data: CredentialRenderData;
       format?: "svg" | "png";
       maxWidthPx?: number; // default 640 for lightweight thumbnails
       isTest?: boolean;
     }): Promise<TemplatePreviewResponseDto>
     ```
   - Zero Chromium (`CONSTITUTION.md` Law #6); uses existing `satori` + `@resvg/resvg-js` font registry and `<AutoShrinkText>`.

2. **`RosterFileParser`** (`libraries/server/src/domains/rosters/roster-file.parser.ts`):
   - **CSV Parsing:** Uses `csv-parse/sync` (MIT, pure ESM), strips UTF-8 BOM, auto-detects delimiter (`,` vs `;` vs `\t`), validates UTF-8 non-binary text, and accepts standard browser/Windows CSV MIME types (`text/csv`, `application/csv`, `text/plain`, `application/vnd.ms-excel`, `application/octet-stream` when filename ends with `.csv`).
   - **Streaming Zip-Bomb-Safe XLSX Parsing:** Verifies ZIP magic bytes (`50 4B 03 04`), reads workbook via streaming `ExcelJS.stream.xlsx.WorkbookReader` (with Pure ESM default-import interop for CommonJS `exceljs`), tracks cumulative uncompressed bytes (`<= 50 MB`, aborting with `400 ROSTER_FILE_TOO_LARGE_UNCOMPRESSED` on zip bombs), aborts immediately upon seeing `ROSTER_MAX_ROWS + 1` data rows (`400 ROSTER_ROW_LIMIT_EXCEEDED`), caps columns at `100` and cell length at `4,096` chars, and rejects invalid `sheetName` or password-protected/corrupt archives with `400 Bad Request`.
   - **Header Disambiguation:** Blank headers become `"Column <N>"`; duplicate headers become `"<Header> (2)"`, `"<Header> (3)"` deterministically, and each column carries its `0`-based `columnIndex`.
   - Extracts Excel cell values safely (resolving formula `.result` primitives, converting Excel `Date` cells to ISO dates, never evaluating formulas).

3. **`RosterHeaderMapper`** (`libraries/server/src/domains/rosters/roster-header.mapper.ts`):
   - Extracts dynamic custom field keys from `CredentialTemplate.elementsJson` text elements matching F007's actual **`{{custom.<key>}}`** syntax (`resolveTemplateBinding`), registering each `<key>` as target field `customFields.<key>`.
   - Evaluates three ordered tiers on normalized headers (lowercase, trim, strip diacritics/punctuation, collapse separators):
     1. **Exact match** against canonical fields and template `custom.<key>` keys (`confidence: 1.0`).
     2. **Curated Synonym Dictionary** (`full name / student name / learner / attendee / recipient` → `recipientName`; `email / e-mail / email address / student email / mail` → `recipientEmail`; `course / course name / program / badge / certificate / credential / title` → `achievementName`; `description / course description / summary` → `achievementDescription`; `criteria / requirements` → `achievementCriteriaNarrative`; `image / badge image / image url` → `achievementImageUrl`; `expiry / expires / expiration date / valid until / valid through` → `expiresAt`; `send email / notify / email recipient` → `sendRecipientEmail`) (`confidence: 0.92`).
     3. **Levenshtein Edit Distance** against canonical + synonym + template custom field labels (similarity `1 - distance / maxLen >= 0.72` and `distance <= 3`) (`confidence: 0.72..0.90`).
   - Greedy 1-to-1 assignment by highest confidence so two columns are never auto-mapped to the same target field.

4. **`RosterDateNormalizer`** (`libraries/server/src/domains/rosters/roster-date.normalizer.ts`):
   - Deterministic 4-tier parser:
     1. Strict ISO-8601 (`YYYY-MM-DD` → normalized UTC end-of-day `YYYY-MM-DDT23:59:59.000Z`, or full ISO timestamp normalized to UTC ISO) → zero warnings.
     2. Excel `Date` object / numeric serial date → UTC ISO string, zero warnings.
     3. Explicit dual-locale `chrono-node` parsing (`chrono.en` + `chrono.en.GB`) with **full-string match verification** (rejecting partial substring matches like `"TBD 2026"` as `INVALID_DATE`):
        - If only one locale parses cleanly (e.g., `"29/11/2026"` parses only under `en.GB`, `"Nov 29, 2026"` parses identically under both), normalize to deterministic UTC ISO (`YYYY-MM-DDT23:59:59.000Z` when time is omitted) with zero ambiguity warning.
        - If both `en` and `en.GB` parse numeric slash/dash dates to **different** calendar dates (e.g., `"05/06/2026"`), resolve deterministically using `en` (`MM/DD/YYYY`) AND emit a non-blocking `AMBIGUOUS_DATE` warning containing the normalized ISO value so operators can inspect/override it in Batch Studio.
     4. Unparseable non-empty strings emit an `INVALID_DATE` hard error.

5. **Per-Field Validation Rules & `RosterPreflightService`** (`libraries/server/src/domains/rosters/roster-preflight.service.ts`):
   - Per-field limits aligned strictly with `F008` `BatchCredentialItemDto` (emitting `VALUE_TOO_LONG` hard errors on violation): `recipientName` (1..200), `recipientEmail` (valid email, ≤ 320), `achievementName` (1..200, falling back to template default), `achievementDescription` (1..4000, falling back to template default), `achievementCriteriaNarrative` (≤ 4000), `achievementImageUrl` (validated `https://` or `http://` URL, ≤ 2048, emitting `INVALID_URL` hard error on failure).
   - `sendRecipientEmail` parses case-insensitive `"true"/"yes"/"1"` → `true`, `"false"/"no"/"0"` → `false`, empty → inherit batch default, other values → `INVALID_BOOLEAN` hard error.
   - Detects duplicate normalized lowercase `recipientEmail` across rows (`DUPLICATE_EMAIL` warning recording first occurrence `rowIndex`).
   - Evaluates `<AutoShrinkText>` layout warnings via `CredentialRenderService.evaluateLayoutWarnings(...)` and precomputes up to 3 worst-case previews (prioritizing `TEXT_OVERFLOW`, then `MIN_FONT_REACHED`, then longest `recipientName`) via `CredentialRenderService.renderPreview({ format: "svg", ... })`, persisting them to `overflowPreviewsStorageKey` (regenerated only on initial preflight, `PATCH /mapping`, or when `PATCH /rows/:rowIndex` edits an overflow candidate).
   - **Safe Atomic Dispatch Sequence (`dispatchPreflight`):**
     1. Rejects non-`STAGED` (`409 PREFLIGHT_ALREADY_DISPATCHED`) or expired (`410 PREFLIGHT_EXPIRED`) preflights.
     2. Verifies linked `templateId` (if set) still has `deletedAt: null` (`404 TEMPLATE_NOT_FOUND` if template was deleted since preflight).
     3. Inherits `isTest = preflight.isTest` immutably (enforcing `apiKeyMode` lock: `cred_test_*` can only read/mutate/dispatch `isTest: true` preflights; `cred_live_*` can only read/mutate/dispatch `isTest: false` preflights).
     4. Re-evaluates normalized rows with active mappings + inline overrides; rejects with `422 ROSTER_HAS_ERRORS` if `errorCount > 0 && !dto.skipInvalidRows`; applies optional `deduplicateEmails` (keeps first valid occurrence per normalized email); rejects with `400 ROSTER_EMPTY_AFTER_FILTERS` if 0 dispatchable rows remain.
     5. Calls `B2bCredentialsService.enqueuePreparedBatchV2(...)`:
        - Fast-fail quota pre-check via `billingService.assertPlanLimit(orgId, "credentials", dispatchable.length)` when `!isTest` (zero storage writes on `402 PLAN_LIMIT_EXCEEDED`).
        - Uploads normalized `items.json` to `StorageService` (`batches/<orgId>/<batchId>/items.json`).
        - Executes atomic Prisma `$transaction`:
          1. Conditional `rosterPreflight.updateMany({ where: { id, organizationId, workspaceId, status: "STAGED", expiresAt: { gt: now } }, data: { status: "DISPATCHED" } })` — if `count === 0`, throws `409 PREFLIGHT_ALREADY_DISPATCHED` or `410 PREFLIGHT_EXPIRED` (and triggers storage cleanup).
          2. When `!isTest`: `billingService.reserveCredentialsQuota(tx, organizationId, dispatchable.length)`.
          3. Inserts `IssuanceBatch` (`sourceFileName: preflight.fileName`) and links `RosterPreflight.dispatchedBatchId = batchId`.
        - On any transaction failure (e.g., race `402` or `409`), performs best-effort `storageService.delete(itemsStorageKey)` so no orphan storage object remains.
        - Dispatches **`issueBatchWorkflowV2`** via `TemporalClientService.startIssueBatchWorkflowV2(...)` and records `temporalWorkflowId`.

### 4.3 Versioned Temporal Batch Workflow (`apps/orchestrator/src/workflows/issue-batch.v2.ts`)

Per `CONSTITUTION.md` Law #7, `issueBatchWorkflowV1` remains 100% untouched/immutable. Introduce **`issueBatchWorkflowV2`** (`taskQueue: "main"`) for high-scale rosters up to 5,000 rows:
- **Input (`IssueBatchWorkflowV2Input`):**
  ```ts
  export interface IssueBatchWorkflowV2Input {
    organizationId: string;
    workspaceId: string;
    batchId: string;
    templateId?: string | null;
    isTest: boolean;
    itemsStorageKey: string;
    totalCount?: number;
    nextOffset?: number;
    processedCount?: number;
    failedCount?: number;
    errors?: Array<{ index: number; recipientEmail?: string; reason: string }>; // capped at 100 entries (< 20 KB)
  }
  ```
- **Execution & `continueAsNew` Hygiene:**
  - On first run (`nextOffset === 0`), calls `markBatchProcessingV1({ batchId })` and seeds `totalCount` from its return value (continuation runs read `totalCount` from workflow input).
  - Reads slices (`SLICE_SIZE = 25`) via existing `loadBatchSliceV1` (breaking cleanly if an empty slice is returned), processes items inside each slice with bounded concurrency (`CONCURRENCY = 5`) calling `signSingleBatchItemV1` + `executeChild(issueCredentialWorkflowV1, ...)`, and persists live progress after every slice via new DI activity **`recordBatchProgressV1({ batchId, processedCount, failedCount })`** (`main` queue) so Batch Studio's progress bar updates continuously in real time!
  - After each slice, if `offset < totalCount` and either `workflowInfo().continueAsNewSuggested` OR `itemsProcessedInRun >= 200`, invokes Temporal **`continueAsNew<typeof issueBatchWorkflowV2>({ ...input, totalCount, nextOffset: offset, processedCount, failedCount, errors: errors.slice(0, 100) })`** — guaranteeing workflow history stays well below 5,000 events (vs Temporal's 51,200 hard limit) and total execution time handles 5,000-row cohorts cleanly!
  - On final offset (`offset >= totalCount`), calls `finalizeBatchV1` and enqueues `batch.completed` webhook deliveries exactly like V1.
- Export `issueBatchWorkflowV2` from `apps/orchestrator/src/workflows/index.ts`, register `recordBatchProgressV1` in `MainQueueActivities`, and add `startIssueBatchWorkflowV2` (with `workflowExecutionTimeout: "4h"`) on `TemporalClientService`.

### 4.4 Backend HTTP Endpoints (`apps/backend/src/api/v1/`)

All `/api/v1/rosters/*` and `/api/v1/batches` endpoints use `CombinedAuthGuard`, `ScopesGuard`, `CredifyVersionInterceptor`, and `AuthRateLimitGuard` (where rate-limited), and are wired into `apps/backend/src/openapi/export-openapi.ts` (`V1RostersController`, `AuthRateLimitGuard`, `RateLimiterService`, `RosterPreflightService`) and `v1-openapi.builder.ts` (`V1_DTO_SCHEMA_OVERRIDES` + `@ApiConsumes("multipart/form-data", "application/json")`) to regenerate `specs/openapi/v1.openapi.json`.

1. **`POST /api/v1/rosters/preflight`** — `@RequireScopes("credentials:write")`, `@UseGuards(AuthRateLimitGuard)` (`@AuthRateLimit({ bucket: "rosters:preflight", limit: 20, windowSeconds: 60 })`)
   - Accepts `multipart/form-data` (`file`: `.csv`/`.xlsx` via `FileInterceptor("file", { limits: { fileSize: 10 * 1024 * 1024 } })`; optional string form fields `templateId`, `isTest`, `sheetName`, `mappingJson`) **OR** `application/json` (`{ fileName?, csvText, templateId?, isTest?, mapping? }`). To avoid NestJS's default global `100kb` JSON body parser rejecting larger JSON payloads before route middleware runs, initialize Nest in `apps/backend/src/main.ts` and E2E test bootstrap helpers with `{ bodyParser: false }` and mount `express.json({ limit: "10mb" })` on `/api/v1/rosters/preflight` ahead of the default `100kb` `express.json` parser (preserving `req.rawBody` via Express `verify` hook for Stripe webhooks).
   - `CreateRosterPreflightDto` applies explicit `@Transform` for string booleans (`"true"` → `true`, `"false"` → `false`, rejecting invalid strings with `400`) and accepts both `mappingJson` (stringified JSON array) and `mapping` (object array) compatibly with global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`.
   - Enforces `413 Payload Too Large` on uploads/JSON bodies `> 10 MB`, `400 ROSTER_ROW_LIMIT_EXCEEDED` on `> 5,000` rows, and API key mode lock (`cred_test_*` forces `isTest: true`; `cred_live_*` rejects `isTest: true`).
   - Returns `201 RosterPreflightDto`.

2. **`GET /api/v1/rosters/:id`** — `@RequireScopes("credentials:read")`
   - Returns `200 RosterPreflightDto` (loading cached `overflowPreviews` from `overflowPreviewsStorageKey`; `404` across tenants/workspaces or API key mode mismatch; `410` if expired).

3. **`GET /api/v1/rosters/:id/rows`** — `@RequireScopes("credentials:read")`
   - Query: `?severity=all|valid|warning|error&search=<text>&page=1&limit=50` (max `limit=200`).
   - Returns `200 PaginatedRosterRowsDto` (`404` / `410` enforced).

4. **`PATCH /api/v1/rosters/:id/mapping`** — `@RequireScopes("credentials:write")`
   - Body (`UpdateRosterMappingDto`): `{ templateId?: string | null, isTest?: boolean, mappings: Array<{ columnIndex?: number; sourceHeader: string; targetField: RosterTargetField }> }`.
   - Rejects non-`STAGED` (`409`), expired (`410`), duplicate non-null `targetField` assignments (`400`), or API-key-incompatible `isTest` (`400`).
   - Re-validates rows and regenerates/persists cached `overflowPreviews` without re-uploading.
   - Returns `200 RosterPreflightDto`.

5. **`PATCH /api/v1/rosters/:id/rows/:rowIndex`** — `@RequireScopes("credentials:write")`
   - `:rowIndex` is a non-negative integer (`0 .. totalRows - 1`, `400`/`404` out of bounds).
   - Body (`PatchRosterRowDto`): `{ recipientName?, recipientEmail?, achievementName?, achievementDescription?, achievementCriteriaNarrative?: string | null, achievementImageUrl?: string | null, expiresAt?: string | null, sendRecipientEmail?: boolean | null, customFields?: Record<string, string | number | boolean> | null }` (`null` clears optional fields!).
   - Rejects non-`STAGED` (`409`) or expired (`410`). Updates `rowOverridesJson`, recalculates summary/duplicate checks (and regenerates `overflowPreviews` if row is a candidate), and returns `200 { row: RosterNormalizedRowDto, summary: RosterPreflightSummaryDto }`.

6. **`GET /api/v1/rosters/:id/rows/:rowIndex/preview`** — `@RequireScopes("credentials:read")`, `@UseGuards(AuthRateLimitGuard)` (`30 req / 60s`)
   - Query: `?format=svg|png` (default `"svg"`). Rejects invalid format (`400`), missing/deleted template (`404`), expired (`410`).
   - Calls `CredentialRenderService.renderPreview(...)` and returns `200 TemplatePreviewResponseDto`.

7. **`GET /api/v1/rosters/:id/errors.csv`** — `@RequireScopes("credentials:read")`
   - Exports warning/error rows (`Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="roster-issues-<id>.csv"`, `X-Content-Type-Options: nosniff`) with columns `rowIndex,severity,recipientName,recipientEmail,achievementName,rawExpiresAt,issueCodes,issueMessages`, neutralizing any cell matching `/^[\t\r\n ]*[=+\-@\t\r]/` by prefixing `'`. Add `"Content-Disposition"` to `exposedHeaders` in `apps/backend/src/app.bootstrap.ts`.

8. **`POST /api/v1/rosters/:id/dispatch`** — `@RequireScopes("credentials:write")`, `@UseGuards(IdempotencyGuard)`, `@UseInterceptors(IdempotencyInterceptor)`
   - Body (`DispatchRosterDto`): `{ skipInvalidRows?: boolean, deduplicateEmails?: boolean, sendRecipientEmail?: boolean }` (`isTest` is intentionally omitted — dispatch always inherits `preflight.isTest` immutably so `IdempotencyGuard` mode hashing and preflight mode can never diverge!).
   - Returns `202 DispatchRosterResponseDto`.

9. **`GET /api/v1/batches`** (extension to `V1BatchesController`) — `@RequireScopes("credentials:read")`
   - Query: `?page=1&limit=20&isTest=true|false` (enforcing `apiKeyMode` filter).
   - Returns `200 PaginatedBatchesDto` ordered by `createdAt DESC`.

### 4.5 Frontend UI & SWR Hooks (`libraries/react-shared` & `apps/frontend`)

- **SWR Hooks (`libraries/react-shared/src/hooks/rosters.hooks.ts` + existing `b2b.hooks.ts`):**
  - `useRosterPreflight(orgId, workspaceId, preflightId)` → `GET /api/v1/rosters/:id`
  - `useRosterRows(orgId, workspaceId, preflightId, params)` → `GET /api/v1/rosters/:id/rows`
  - `useBatches(orgId, workspaceId, params)` → `GET /api/v1/batches`
  - **Reuse existing `useBatchStatus` (`libraries/react-shared/src/hooks/b2b.hooks.ts`)** (extending its `refreshInterval` option to accept a function or auto-stop polling once `status` is `COMPLETED | PARTIAL_FAILURE | FAILED`) rather than duplicating a second hook for `GET /api/v1/batches/:id`.
  - Mutations & Downloads (`libraries/react-shared/src/api/mutations.ts`): `uploadRosterPreflight` (multipart `FormData`), `updateRosterMapping`, `patchRosterRow`, `fetchRosterRowPreview`, `dispatchRosterPreflight`, and dedicated `downloadRosterErrorsCsv` (raw `fetch` with `credentials: "include"`, `x-credify-org`, `x-credify-workspace`, `Credify-Version`, saving `Blob` — bypassing `apiFetch`'s `JSON.parse`).
- **Batch Studio Page (`apps/frontend/src/app/(dashboard)/batch/page.tsx`):**
  - Replaces Milestone 2 placeholder with a 4-step workflow built strictly on owned `libraries/react-shared` primitives (`Button`, `Input`, `Select`, `Badge`, `Dialog`, `DataTable`, `Toast`):
    1. **Step 1 — Upload & Template:** Drag-and-drop CSV/XLSX dropzone (up to 10 MB / 5,000 rows), template selector (`useTemplates`), Test Mode toggle (`isTest`), and "Analyze Roster" button.
    2. **Step 2 — Fuzzy Column Mapping:** Interactive mapping table showing each source column, 3 sample values, match confidence badge (`Exact`, `Synonym`, `Fuzzy`, `Unmapped`), and `<Select>` dropdown to override mappings (including template `{{custom.<key>}}` fields) with immediate re-preflight.
    3. **Step 3 — Review, Overflow Previews & Inline Fixes:** Summary KPI strip (`Valid`, `Warnings`, `Errors`, `Duplicates`, `Overflows`), worst-case **Overflow Preview Gallery** rendering precomputed SVG previews for overflowing/longest-name rows, filterable row table (`All | Errors | Warnings | Valid`), inline **Edit Row `<Dialog>`** to fix typos/clear invalid optional fields without re-uploading, on-demand row preview modal, and downloadable errors CSV (`downloadRosterErrorsCsv`).
    4. **Step 4 — Dispatch & Live Progress:** Checkboxes for `Skip invalid rows`, `Deduplicate duplicate emails`, and `Send recipient emails`, plus a `Dispatch Batch` CTA (sending an `Idempotency-Key`) transitioning to a live incremental Temporal progress bar (`processedCount / totalCount`, `failedCount`, error summary) and Recent Batches history table.
  - Note: Replacing the `/batch` placeholder requires updating the legacy Milestone 2 placeholder assertion in `apps/frontend/test/e2e/app-shell.e2e.spec.ts` alongside adding full `F010` Playwright coverage.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant, Workspace & Sandbox Isolation:** Every `RosterPreflight` and `IssuanceBatch` query filters strictly by `organizationId`, `workspaceId`, and `apiKeyMode`-derived `isTest` lock.
- **File Upload & Zip-Bomb Hardening:** Enforce `10 MB` compressed upload cap (`413`), streaming XLSX parsing with `50 MB` uncompressed decompression cap (`400`), `5,000` row cap (`400`), `100` column cap (`400`), `4,096` char cell cap, ZIP magic-byte verification for `.xlsx`, and UTF-8 text validation for `.csv`.
- **CSV Formula Injection Neutralization:** `GET /api/v1/rosters/:id/errors.csv` prefixes `'` onto any cell matching `/^[\t\r\n ]*[=+\-@\t\r]/` before RFC 4180 quoting.
- **Zero-Binary Temporal Compliance & High-Scale History Safety (`CONSTITUTION.md` Law #7):** Raw roster rows and normalized `items.json` stay in `StorageService` (only storage keys `< 1 KB` cross Temporal), `issueBatchWorkflowV1` remains immutable, and `issueBatchWorkflowV2` uses `continueAsNew` every ~200 items with `errors` capped at 100 entries.
- **Upfront Quota Atomicity & Self-Host Parity (`CONSTITUTION.md` Law #3):** Fast-fail quota pre-check precedes storage write, and final quota reservation + `STAGED → DISPATCHED` transition + `IssuanceBatch` creation execute in one Prisma `$transaction` with best-effort storage cleanup on failure. Zero quota is consumed when `BILLING_ENABLED !== "true"` or `isTest === true`.
- **Idempotent Dispatch & Double-Submit Protection:** `POST /api/v1/rosters/:id/dispatch` supports `Idempotency-Key` and enforces atomic `status = "STAGED" → "DISPATCHED"` conditional updates (`409` on concurrent double-submit without the same idempotency key).

---

## 6. Acceptance Criteria

- `AC-1`: `POST /api/v1/rosters/preflight` parses both CSV (comma, semicolon, UTF-8 BOM, Windows MIME) and streaming XLSX workbooks, auto-mapping misspelled/synonym headers (e.g. `"Studnt Nam"`, `"E-Mail Address"`, `"Course Title"`, `"Valid Until"`) and template `{{custom.<key>}}` fields via exact/synonym/Levenshtein matching with per-column confidence scores.
- `AC-2`: `RosterDateNormalizer` converts ISO-8601, natural-language (`"Nov 29, 2026"`), regional (`"29/11/2026"` via `en.GB`), and Excel date cells into deterministic UTC ISO-8601 timestamps, flagging ambiguous numeric dates (`"05/06/2026"`) as `AMBIGUOUS_DATE` warnings and rejecting partial-match garbage (`"TBD 2026"`) as `INVALID_DATE` errors.
- `AC-3`: Preflight evaluates `<AutoShrinkText>` layout warnings across rows against the selected `CredentialTemplate` and persists precomputed zero-Chromium `overflowPreviews` via `CredentialRenderService.renderPreview(...)` (cached on `GET /api/v1/rosters/:id` without re-rendering).
- `AC-4`: `PATCH /api/v1/rosters/:id/mapping` and `PATCH /api/v1/rosters/:id/rows/:rowIndex` (supporting `null` to clear optional fields) update column mappings and fix individual row errors inline without re-uploading, rejecting mutations on `DISPATCHED` (`409`) or `EXPIRED` (`410`) preflights.
- `AC-5`: `POST /api/v1/rosters/:id/dispatch` blocks with `422 ROSTER_HAS_ERRORS` when `errorCount > 0` and `skipInvalidRows` is false; succeeds with `202 Accepted` when `skipInvalidRows: true` (and/or `deduplicateEmails: true`), atomically reserving Cloud quota for the exact post-filter count (`402` if insufficient when `BILLING_ENABLED="true"`), creating an `IssuanceBatch`, and executing **`issueBatchWorkflowV2`** with live per-slice progress persistence and `continueAsNew` support while keeping `issueBatchWorkflowV1` intact.
- `AC-6`: Uploading a roster exceeding `10 MB` returns `413 Payload Too Large`; exceeding `5,000` rows or `50 MB` uncompressed XLSX returns `400 Bad Request`; exporting `GET /api/v1/rosters/:id/errors.csv` neutralizes formula-injection cells (`=SUM(A1)` and ` =SUM(A1)` → `'...`).
- `AC-7`: `GET /api/v1/batches` lists workspace batches paginated newest-first, scoped strictly by tenant/workspace and `apiKeyMode`/`isTest`.
- `AC-8`: `specs/openapi/v1.openapi.json` is regenerated to include all `/api/v1/rosters/*` and `GET /api/v1/batches` operations and passes `pnpm --filter @credify/backend run openapi:export -- --check`.
- `AC-9`: `/batch` Batch Studio UI completes the 4-step CSV/XLSX upload → fuzzy mapping override → overflow preview inspection & inline row edit → batch dispatch & live incremental progress flow in Playwright Chromium E2E tests using owned `libraries/react-shared` primitives (including updated `app-shell.e2e.spec.ts`).

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/frontend test
pnpm --filter @credify/backend run openapi:export -- --check
pnpm run verify
pnpm run temporal:ping
pnpm run test:e2e
pnpm run test:e2e:browser
```

- **Unit Suites:** `RosterFileParser` (CSV delimiters, BOM, streaming XLSX, 5,000-row cap, 50 MB zip-bomb abort, duplicate header disambiguation), `RosterHeaderMapper` (exact/synonym/Levenshtein + template `{{custom.<key>}}`), `RosterDateNormalizer` (`en` + `en.GB`, `"29/11/2026"`, `"05/06/2026"` ambiguous warning, `"TBD 2026"` error, UTC determinism), formula-injection CSV escaper, `CredentialRenderService.renderPreview`, `RosterPreflightService` (3-tier validation, inline overrides, dedup/skip policies, storage cleanup on transaction rollback), `issueBatchWorkflowV2` (`continueAsNew` + `recordBatchProgressV1` unit/workflow tests), and Batch Studio component tests.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + StorageService + Temporal worker E2E: upload multipart CSV & XLSX with messy headers, `"29/11/2026"`, duplicate email, invalid email, and a 90-char long name → verify cached overflow preview → override mapping & inline-fix row → dispatch with `Idempotency-Key` → verify `issueBatchWorkflowV2` updates intermediate progress, completes, issues credentials, and enforces upfront quota guard (`402`) under `BILLING_ENABLED="true"` while bypassing under self-host mode.
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Navigate to `/batch`, upload a fixture CSV file, verify fuzzy header mapping badges, inspect overflow preview card, fix an invalid row inline, download errors CSV, dispatch batch, and observe live progress transition to `COMPLETED` in the Recent Batches table.
