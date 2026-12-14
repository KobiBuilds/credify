---
id: F007
title: Deterministic Zero-Chromium Renderer (satori + @resvg/resvg-js + pdf-lib), Figma/SVG Import + Lightweight Browser Field Overlay, & Baking
milestone: M1
wedge: W2 / W3
license_zone: AGPL-3.0
status: verified
depends_on: [F004, F005, F006]
---

# F007 — Deterministic Zero-Chromium Renderer, Figma/SVG Import + Field Overlay, & OBv3 Baking

> **Superseded in part by [`F025 §4.2`](./F025-obv3-core-conformance-baking-and-validator-gate.md):** PNG baking now uses the normative OB 3.0 `iTXt` keyword `"openbadgecredential"` (with legacy `"openbadges"` read fallback) and SVG baking emits direct `<openbadges:credential><![CDATA[...]]></openbadges:credential>` under `xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0"` (with legacy XML-escaped read fallback).

## 1. Objective & Market Link

Eliminate the graduation-burst PDF timeouts, international name-clipping bugs, and clunky WYSIWYG editors prevalent in Certifier, Accredible, and Sertifier (`Wedge #2` & `Wedge #3`, `CONSTITUTION.md` Law #6, `ADR-003`):

- **Zero-Chromium Deterministic Rendering (`CONSTITUTION.md` Law #6, `ADR-003`):** Render PDF, PNG, SVG, and OpenGraph (`1200×630`) credential artifacts deterministically in `<30ms` per credential using `satori` + `@resvg/resvg-js` + `pdf-lib` + `qrcode`, bundled with offline SIL OFL Noto Sans OpenType fonts (`Latin/Cyrillic`, `Georgian`, `Arabic` RTL shaping, and `CJK` subset) and `<AutoShrinkText>` binary-search bounding-box fitting.
- **Figma/SVG Import + Lightweight Browser Field Overlay (`ADR-003`):** Support zero-auth Figma SVG export uploads (auto-extracting `{{merge_tag}}` `<text>` placeholders and `id="field:*"` bounding boxes) and PNG background uploads alongside built-in layout presets (`A4 Landscape`, `US Letter Landscape`, `1024×1024 Badge`), paired with a lightweight pointer-event browser field-overlay editor in `(dashboard)/templates/[id]` (avoiding heavy proprietary Canva clones).
- **3-Format OBv3 Cryptographic Baking & Extraction (`obv3-conformance`):** Embed signed OBv3 JSON-LD into PNG (`iTXt` chunk keyword `openbadges`), SVG (`<openbadges:credential>` element escaped so `StorageService`'s strict zero-mutation SVG guard passes cleanly), and PDF (`pdf-lib` embedded `openbadges-credential.json` attachment + document metadata), and wire `CredentialBakingService` into `/api/verify/file` and `/verify` drag-and-drop inspection.
- **Zero-Binary Temporal Execution & Revision-Safe Non-Public Assets (`CONSTITUTION.md` Law #7):** Render inside `apps/orchestrator` (`render` queue) writing downloadable credential files directly to non-`public/` keys in `StorageService` (`credentials/<orgId>/<credId>/r<revision>/...`) so (1) CDN/browser caches never serve stale assets after live `PATCH` edits (`F006`) and (2) `REVOKED` credentials cannot bypass `GET /api/public/credentials/:id/download`'s `409 Conflict` gate via raw `/api/storage/public/*` URLs.

---

## 2. Explicit Non-Goals

- Headless Chromium / Puppeteer / Playwright in production rendering code (`CONSTITUTION.md` Law #6; Playwright is used solely for `test:e2e:browser` CI tests).
- Figma REST API OAuth/Personal-Access-Token live frame sync (users export SVG/PNG from Figma and upload directly; zero external Figma credentials required).
- Scoped B2B API keys (`cred_live_`/`cred_test_`), `POST /api/v1/credentials` auto-triggering `issueCredentialWorkflowV1`, and webhook delivery (`F008`) — `F007` delivers `CredentialTemplate` CRUD, SVG/PNG import, synchronous preview rendering, `RenderQueueActivities.renderAndBakeCredentialV1`, baking/extraction, and `/api/verify/file`.
- Public earner portal `/c/[id]` & dynamic host-aware SSR OpenGraph routing (`F011`).
- Apple Wallet `.pkpass` and Google Wallet JWT passes (`F017`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f007_credential_templates`).

### 3.1 Prisma Enums & Models

1. **`TemplateFormat` Enum** (`@@map("template_format")`)
   - Values: `CERTIFICATE_A4_LANDSCAPE`, `CERTIFICATE_LETTER_LANDSCAPE`, `BADGE_SQUARE`, `CUSTOM_SVG`, `CUSTOM_PNG`

2. **`CredentialTemplate`** (`@@map("credential_templates")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `name String`
   - `description String?`
   - `format TemplateFormat @default(CERTIFICATE_A4_LANDSCAPE)`
   - `widthPx Int @map("width_px")` (e.g., `1684` for A4 landscape @ 144 DPI, `1584` Letter, `1024` square badge; validated `256`–`4096`)
   - `heightPx Int @map("height_px")` (e.g., `1191` for A4 landscape, `1224` Letter, `1024` square badge; validated `256`–`4096`)
   - `backgroundStorageKey String? @map("background_storage_key")` — key in `StorageService` (`public/templates/<orgId>/<templateId>/bg.<svg|png>`)
   - `backgroundContentType String? @map("background_content_type")` (`"image/svg+xml" | "image/png"`)
   - `elementsJson Json @map("elements_json")` — validated array of `TemplateOverlayElement` (`text | qr | image`), coordinates in canvas pixels
   - `defaultAchievementName String @map("default_achievement_name")`
   - `defaultAchievementDescription String @map("default_achievement_description")`
   - `defaultCriteriaNarrative String? @map("default_criteria_narrative")`
   - `defaultBadgeImageKey String? @map("default_badge_image_key")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
     - `workspace Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)`
   - Indexes:
     - `@@index([organizationId, workspaceId, deletedAt, createdAt])`
   - **Inverse Relations Added to Existing Models:**
     - `Organization`: `templates CredentialTemplate[]`
     - `Workspace`: `templates CredentialTemplate[]`

### 3.2 Atomic Quota Integration (`F003` `BillingService`)

- Creating a `CredentialTemplate` calls `BillingService.reserveTemplatesQuota(tx, organizationId, 1)` inside the Prisma transaction (`FREE` cap: `5` active templates; paid tiers & Self-Hosted: unlimited).
- Add `BillingService.releaseTemplatesQuota(tx, organizationId, count = 1)` (`libraries/server/src/domains/billing/billing.service.ts`): soft-deleting a `CredentialTemplate` (`deletedAt = now()`) atomically decrements `Organization.activeTemplatesCount` (clamped at `0` via `Math.max(0, activeTemplatesCount - count)`) inside the same transaction so deleted templates free quota cleanly.

### 3.3 System RBAC Permission Extensions

Extend `Permission` and `SYSTEM_ROLES` in `libraries/server/src/domains/rbac/rbac.constants.ts`:
- `workspace:templates:read`: granted to `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`.
- `workspace:templates:manage`: granted to `OWNER`, `ADMIN`, `MEMBER` (not `VIEWER`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Variables, `ConfigurationChecker` & Dependencies

- **Environment Variables:** Add `FONTS_DIRECTORY` (optional string) to `.env.example`, `turbo.json` (`test:e2e.passThroughEnv`), and `ConfigurationChecker` (if set, validate non-empty path without null bytes). When unset, `FontRegistryService` resolves bundled fonts relative to module location (`fileURLToPath(new URL("../../assets/fonts", import.meta.url))`) — never a `process.cwd()`-relative path — and `libraries/server` build + Dockerfiles copy `assets/fonts/**` alongside `dist/`.
- **New Dependencies (`libraries/server/package.json`):** `satori` (`MPL-2.0` / MIT-compatible library), `@resvg/resvg-js` (`MPL-2.0` / prebuilt native N-API SVG rasterizer), `pdf-lib` (`MIT`), and `qrcode` (`MIT`, `@types/qrcode`). All compatible with `AGPL-3.0`.

### 4.2 Shared AGPL Contracts (`@credify/helpers`)

Add to `libraries/helpers/src/contracts/templates.contracts.ts`:
- `TemplateFormatValue = "CERTIFICATE_A4_LANDSCAPE" | "CERTIFICATE_LETTER_LANDSCAPE" | "BADGE_SQUARE" | "CUSTOM_SVG" | "CUSTOM_PNG"`
- `TemplateElementAlign = "left" | "center" | "right"`
- `TemplateFontFamily = "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK"`
- `TemplateTextElement`: `{ id, type: "text", binding: string (e.g. "{{recipient_name}}", "{{achievement_name}}", "{{issued_at}}", "{{credential_id}}", "{{custom.<key>}}"), x, y, width, height, fontFamily: TemplateFontFamily, minFontSize: number, maxFontSize: number, fontWeight: 400 | 500 | 600 | 700, color: string, align: TemplateElementAlign, direction?: "ltr" | "rtl" | "auto", maxLines?: number }`
- `TemplateQrElement`: `{ id, type: "qr", x, y, size: number, foregroundColor?: string, backgroundColor?: string }`
- `TemplateImageElement`: `{ id, type: "image", storageKey: string, x, y, width, height, objectFit?: "contain" | "cover" }`
- `TemplateOverlayElement = TemplateTextElement | TemplateQrElement | TemplateImageElement`
- `CredentialTemplateDto` and `RenderWarningDto` (`{ elementId, binding, reason: "TEXT_OVERFLOW" | "MIN_FONT_REACHED", fittedFontSize: number }`)

### 4.3 Rendering, Font Registry & Baking Services (`libraries/server/src/rendering/`)

1. **`FontRegistryService`:**
   - Loads bundled SIL OFL OpenType/TTF fonts from `FONTS_DIRECTORY` (or resolved module `assets/fonts` directory) once on module init and caches in memory:
     - `NotoSans-Regular.ttf` & `NotoSans-Bold.ttf` (Latin + Cyrillic)
     - `NotoSansGeorgian-Regular.ttf` & `NotoSansGeorgian-Bold.ttf` (Georgian Mkhedruli/Mtavruli)
     - `NotoSansArabic-Regular.ttf` & `NotoSansArabic-Bold.ttf` (Arabic script + RTL shaping)
     - `NotoSansCJKsc-Subset.otf` (CJK subset for Chinese/Japanese/Korean names without bloating repository size)
   - Detects script per text value (Arabic `\u0600-\u06FF`, Georgian `\u10A0-\u10FF`, CJK `\u4E00-\u9FFF`, else Latin/Cyrillic) so `satori` selects the matching font family and `direction: "rtl"` automatically when `direction === "auto"`.
2. **`<AutoShrinkText>` & `CredentialRenderService`:**
   - Binary-searches integer font sizes in `[minFontSize, maxFontSize]` using `satori` / deterministic text metrics against box `(width, height, maxLines)` to select the largest font size that fits without clipping; emits `RenderWarningDto` if `minFontSize` still overflows (`used by F008 ?dry_run=true` and `F010` batch preflight).
   - Generates SVG via `satori` (compositing uploaded background SVG/PNG or built-in preset backdrop + `<AutoShrinkText>` slots + QR SVG generated via `qrcode` + optional diagonal `"TEST MODE — DO NOT DISTRIBUTE"` watermark when `isTest === true`), converts SVG → PNG via `@resvg/resvg-js`, generates `1200×630` OpenGraph card PNG (`og.png`), and builds vector/embedded PDF via `pdf-lib` (embedding the certificate page at exact dimensions).
   - When `renderForCredential` is invoked without a `templateId` (headless issuance), renders using a clean built-in default certificate layout (`CERTIFICATE_A4_LANDSCAPE`) so every credential always gets valid baked PDF/PNG/SVG/OG artifacts.
   - Enforces zero headless browser imports (`eslint.config.mjs` blocks Playwright/Puppeteer in `src/**`).
3. **`SvgTemplateImporter` (`libraries/server/src/rendering/svg-template-importer.ts`):**
   - Receives uploaded SVG buffer, first passes it through `StorageService`'s strict SVG XSS validator (`assertSafeSvgPayload`, zero byte mutation), parses `viewBox` / `width` / `height` to normalize canvas dimensions (`256`–`4096` px), scans `<text>` nodes containing `{{...}}` tokens or elements with `id="field:<name>"` / `id="qr"` (extracting `x`, `y`, `width`, `height`, `font-size`, `fill`, `text-anchor` into initial `TemplateOverlayElement[]`), and removes placeholder `<text>` nodes from the stored background SVG so rendered text never overlaps static placeholder art.
4. **`CredentialBakingService` (`implements BakedCredentialExtractorPort`):**
   - **PNG:** Inserts/reads uncompressed `iTXt` chunk with keyword `"openbadges"` containing canonical JSON string of `signedPayloadJson` (recomputing CRC32 cleanly).
   - **SVG:** Injects/extracts `<openbadges:credential>` element inside `<metadata>` using XML entity escaping **including `=` → `&#61;`** (preventing false positives against `StorageService`'s `/\bon[a-z0-9_-]+\s*=/i` XSS rule if recipient/achievement copy contains `onfoo=bar`, while standard XML decoding restores exact JSON bytes).
   - **PDF:** Attaches `"openbadges-credential.json"` via `pdfDoc.attach(...)` and embeds JSON string in PDF attachment/metadata so extraction recovers the exact `signedPayloadJson` byte-for-byte.
   - Implements `extractFromBuffer(buffer: Buffer, contentType?: string)` for `POST /api/verify/file`.

### 4.4 Temporal Render Activity (`apps/orchestrator`)

Per `CONSTITUTION.md` Law #7:
- **Never** mutate `system-ping.v1.ts` or existing `probeRenderQueue` signature from `F004`.
- Add new `@Injectable()` method `renderAndBakeCredentialV1(input: RenderCredentialActivityInput): Promise<RenderCredentialActivityOutput>` on `RenderQueueActivities` (registered on `render` queue):
  - Input: `{ organizationId, workspaceId, credentialId, revision, templateId?, isTest }` (lightweight IDs only — zero binary buffers).
  - Loads `IssuedCredential` (`signedPayloadJson`, recipient/achievement fields) and optional `CredentialTemplate` from Prisma, renders PDF + PNG + SVG + OG PNG, bakes `signedPayloadJson` into PDF/PNG/SVG, writes directly to `StorageService`:
    - Downloadable baked artifacts stored under **non-`public/`** keys (requiring signed URLs / guarded download route):
      - `credentials/<orgId>/<credId>/r<revision>/certificate.pdf`
      - `credentials/<orgId>/<credId>/r<revision>/badge.png`
      - `credentials/<orgId>/<credId>/r<revision>/badge.svg`
    - Social OpenGraph card (`1200×630` visual card without recipient email/private data) stored at `public/credentials/<orgId>/<credId>/r<revision>/og.png` (ready for `F011` SSR `og:image`).
  - Updates `IssuedCredential` (`pdfKey`, `pngKey`, `svgKey`, `ogImageKey`) and returns `{ pdfKey, pngKey, svgKey, ogImageKey, warnings }` (zero binary buffers returned across Temporal gRPC).

### 4.5 Backend HTTP Endpoints (`apps/backend`)

All JSON template creation/update endpoints use uniform `application/json` DTOs (`ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`) with optional `backgroundSvg?: string` or `backgroundPngBase64?: string` (decoded and capped at `5 MB` raw binary/SVG bytes). `POST /api/verify/file` uses `multipart/form-data` (`FileInterceptor("file")`, `10 MB` cap).

| Method | Path | Guards / Roles | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/templates` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:read")` | `x-credify-org`, `x-credify-workspace` | `200 { items: CredentialTemplateDto[] }` filtered by `(orgId, workspaceId, deletedAt: null)`. |
| `POST` | `/api/templates` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:manage")` + `@RequiresPlanLimit("templates")` + `PlanGateGuard` | `x-credify-org`, `x-credify-workspace` | `201 CredentialTemplateDto` — creates preset (`A4` / `Letter` / `1024×1024`) or custom SVG/PNG template (`<= 5 MB`, runs `StorageService` strict SVG XSS guard + `SvgTemplateImporter`). |
| `GET` | `/api/templates/:id` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:read")` | `x-credify-org`, `x-credify-workspace` | `200 CredentialTemplateDto` (`404` if not in workspace). |
| `PATCH` | `/api/templates/:id` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:manage")` | `x-credify-org`, `x-credify-workspace` | `200 CredentialTemplateDto` — updates name, overlay `elementsJson`, default achievement fields, or replaces background SVG/PNG (`<= 5 MB`). |
| `DELETE` | `/api/templates/:id` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:manage")` | `x-credify-org`, `x-credify-workspace` | `200 { deleted: true }` — soft-deletes template (`deletedAt = now()`) and calls `BillingService.releaseTemplatesQuota(tx, orgId, 1)`. |
| `POST` | `/api/templates/:id/preview` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:templates:read")` | `x-credify-org`, `x-credify-workspace` | Body: `{ sampleData?, format?: "png" \| "svg" \| "pdf", isTest?: boolean }`. `200` returns `{ contentType, dataUrlOrSvg, warnings: RenderWarningDto[] }` (or raw `image/png` / `image/svg+xml` / `application/pdf` when `?raw=true`). |
| `POST` | `/api/verify/file` | Public + `AuthRateLimitGuard` (`30 req/min/IP`) | `multipart/form-data` (`file`) | Max `10 MB`. Extracts baked OBv3 JSON-LD from PNG/SVG/PDF via `CredentialBakingService` (`400` if unbaked/unsupported file) and executes `VerifierService.verifyJsonCredential` → `200 VerificationResultDto`. |
| `GET` | `/api/public/credentials/:id/download` | Public | — | Query: `format=pdf\|png\|svg`. Returns `409 Conflict` (`{ code: "CREDENTIAL_REVOKED", message: "Downloads are disabled for revoked credentials." }`) when `status === "REVOKED"` (while `GET /api/public/credentials/:id` JSON-LD continues returning `200`); `404` if missing/not yet rendered; streams object bytes with `Content-Disposition: attachment` + `X-Content-Type-Options: nosniff` + CSP sandbox when `ACTIVE` (no direct unsigned storage URL leak). |

### 4.6 Frontend UI Surface (`libraries/react-shared` & `apps/frontend`)

- **`libraries/react-shared`:**
  - Extend `apiFetch` (`libraries/react-shared/src/api/api-client.ts`) so `body instanceof FormData` skips `JSON.stringify` and omits `Content-Type: application/json` (allowing the browser to set the multipart boundary).
  - Add `useTemplates(orgId, workspaceId)` and `useTemplate(orgId, workspaceId, id)` SWR hooks (composite keys including `apiBaseUrl` + `{ shouldRetryOnError: false }`) plus mutations (`createTemplate`, `updateTemplate`, `deleteTemplate`, `previewTemplate`, `verifyCredentialFile`).
- **`apps/frontend`:**
  - **`(dashboard)/templates/page.tsx`:** Replace M1 empty state with live template gallery (`DataTable`/card grid), `+ New Template` `<Dialog>` supporting preset selection (`A4 Landscape`, `US Letter`, `1024×1024 Badge`) or Figma SVG / PNG file upload (`5 MB` max, read in browser as text/base64 into JSON DTO), and delete confirmation `<Dialog>`.
  - **`(dashboard)/templates/[id]/page.tsx`:** Lightweight native pointer-event field overlay studio (zero third-party UI/canvas widget kits): renders background SVG/PNG + draggable/resizable bounding boxes for `{{recipient_name}}`, `{{achievement_name}}`, `{{issued_at}}`, custom fields, and QR slot; inspector panel for font family (`NotoSans`, `Georgian`, `Arabic`, `CJK`), min/max font size, color, alignment, and RTL direction; live `Preview Render` button invoking `POST /api/templates/:id/preview` and surfacing `<AutoShrinkText>` overflow warnings.
  - **`(public)/verify/page.tsx`:** Extend `/verify` with drag-and-drop PNG/SVG/PDF file upload (`FormData` → `POST /api/verify/file`) alongside JSON-LD paste verification.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **SVG XSS Hygiene:** Uploaded SVGs pass `StorageService`'s zero-mutation `assertSafeSvgPayload` before storage or `SvgTemplateImporter` parsing, and `GET /api/storage/*` serves them with `Content-Security-Policy: default-src 'none'; ... sandbox`. Baked SVGs escape `=` as `&#61;` inside `<openbadges:credential>` so baked SVGs also pass `assertSafeSvgPayload` deterministically.
- **Upload & Render Bounds:** Template uploads reject `> 5 MB`, dimensions outside `256`–`4096` px, and invalid image magic bytes; `/api/verify/file` rejects `> 10 MB` and malformed PNG/PDF structures without crashing worker/API memory.
- **Immutable Cache Busting & Revocation Download Containment:** Including `/r<revision>/` prevents stale cached renders after `PATCH`, while storing downloadable `certificate.pdf`/`badge.png`/`badge.svg` under non-`public/` `credentials/...` keys guarantees `GET /api/storage/*` rejects unsigned requests (`403`) and `REVOKED` downloads always fail with `409 Conflict`.

---

## 6. Acceptance Criteria

- `AC-1`: `CredentialRenderService` renders PDF, PNG, SVG, and `1200×630` OG PNG using `satori` + `@resvg/resvg-js` + `pdf-lib` + `qrcode` with zero headless browser dependencies (`eslint.config.mjs` passes).
- `AC-2`: Offline bundled Noto Sans fonts resolve relative to the module (working regardless of `process.cwd()`), render Latin, Cyrillic, Georgian (`გამარჯობა`), Arabic RTL (`مرحبا بالعالم`), and CJK (`张伟`) text deterministically without network access, and `<AutoShrinkText>` shrinks long names (60+ chars) inside bounding boxes while emitting overflow warnings if `minFontSize` is reached.
- `AC-3`: `SvgTemplateImporter` rejects XSS SVGs (`<script>`, `on*`, `<foreignObject>`, `<!DOCTYPE`) with `400`, extracts `{{merge_tag}}` and `id="field:*"` placeholders from valid Figma/SVG exports, and converts them into editable `TemplateOverlayElement[]`.
- `AC-4`: `CredentialBakingService` bakes signed OBv3 JSON-LD into PNG (`iTXt` `openbadges`), SVG (`<openbadges:credential>` passing `assertSafeSvgPayload`), and PDF (`openbadges-credential.json` attachment), and `POST /api/verify/file` extracts and cryptographically verifies all three baked formats identically.
- `AC-5`: `RenderQueueActivities.renderAndBakeCredentialV1` executes via NestJS DI in `apps/orchestrator` (`render` queue), stores downloadable assets under non-`public/` `credentials/<orgId>/<credId>/r<revision>/...` keys (and `og.png` under `public/...`), returns only storage keys/warnings across Temporal (zero binary payloads), and applies the `"TEST MODE"` watermark when `isTest === true`.
- `AC-6`: Cloud `FREE` tier enforces the `5`-template cap atomically via `BillingService.reserveTemplatesQuota` (`402 PLAN_LIMIT_EXCEEDED`), soft-deleting a template decrements `activeTemplatesCount` via `releaseTemplatesQuota`, and `!billingEnabled` self-host mode bypasses all template limits.
- `AC-7`: `GET /api/public/credentials/:id/download` returns `409 Conflict` when `status === "REVOKED"` (and direct `/api/storage/*` access without signature returns `403`) while `GET /api/public/credentials/:id` returns `200` with `status: "REVOKED"`.
- `AC-8`: `(dashboard)/templates` and `(dashboard)/templates/[id]` support template creation, SVG/PNG upload, drag/resize field overlay editing, and live preview rendering; `/verify` supports drag-and-drop baked PNG/SVG/PDF verification via `FormData`.
- `AC-9`: Prisma migration `f007_credential_templates`, `pnpm run verify`, `pnpm run config:check`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` pass with zero errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/server test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/backend test
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser
```
