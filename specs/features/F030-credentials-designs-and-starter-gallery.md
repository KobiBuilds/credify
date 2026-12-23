---
id: F030
title: Credentials + Designs Separation, Dual-Artifact Rendering, Curated Starter Gallery & Comfort-First UX
milestone: M7
wedge: W2 / W3
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F007, F008, F010, F011, F012, F013, F014, F015, F016, F017, F022, F023, F024, F025, F027, F028]
---

# F030 — Credentials + Designs Separation, Dual-Artifact Rendering, Curated Starter Gallery & Comfort-First UX

## 1. Objective & Market Link

Close the primary authoring, visual polish, and paired-deliverable gap against Certifier, Accredible, Sertifier, and Credly (`Wedge #2` & `Wedge #3`, [`ADR-009`](../adrs/ADR-009-credentials-and-designs-architecture.md), `CONSTITUTION.md` Laws #1–#10):

- **Clean `Credentials + Designs` Domain Split (`ADR-009`):** Replace the monolithic `CredentialTemplate` model with reusable visual **`DesignTemplate`** layouts (`kind: CERTIFICATE | BADGE`) and semantic OB 3.0 **`Achievement`** definitions (presented as **Credentials** in the issuer dashboard). One Achievement links a Certificate Design, a Badge Design, or **both**, enabling paired **Certificate + Badge** delivery under a single `IssuedCredential`, single verification URL (`/c/[id]`), single email, single revocation bit, and single billing quota unit—while preserving headless ad-hoc issuance via API/MCP.
- **Curated Built-in Starter Gallery with Auto-Tinting & Org Logo (`Law #6`):** Ship 8 original, AGPL-3.0-compatible, studio-crafted, text-free starter designs (4 Certificates including Portrait Diploma + 4 transparent-background RGBA Digital Badges) under `libraries/server/src/assets/starters/`, dynamically recolored to `org.brandPrimaryColor` (or custom accent color) via a deterministic pure-Node selective hue-targeted PNG tinter (`StarterAssetService`) with `type: "logo"` (`{{issuer_logo}}`) dynamic org logo placement and zero headless browsers.
- **True Dual-Artifact Rendering, OB 3.0 `achievement.image` & Format-Aware Portal:**
  - Render only configured deliverables (`certificate.pdf`/`png`/`svg` for Certificates; true transparent OB 3.0-baked `badge.png`/`svg` for Badges; fallback default Certificate when headless issuance omits both designs).
  - Automatically expose a public achievement badge emblem endpoint (`GET /api/public/achievements/:id/image`) and persist/inject its canonical URL into `IssuedCredential.achievementImageUrl` and OB 3.0 `achievement.image`.
  - Upgrade `/c/[id]` with a `Certificate | Digital Badge` preview toggle, format-accurate download buttons (never showing `"PDF Certificate"` on badge-only credentials), and 1-click **Copy Email Signature / HTML Embed**; upgrade `/p/[username]`, OpenGraph `1200×630` cards, claim emails, and Apple/Google Wallet passes to showcase badge emblems cleanly.
- **Comfort-First Issuer UX (`ADR-006`, `Law #10`):** Declutter the Design Studio into purpose-built Certificate Studio & Badge Studio (checkerboard transparency canvas + `64px`/`160px`/`512px` multi-size legibility preview strip), move OB 3.0 metadata onto the Credential Hub (`/credentials/[id]`), and support inline starter picking / SVG+PNG upload inside the New Credential flow so users never hit dead ends.

---

## 2. Explicit Non-Goals

- Backward-compatible HTTP shim endpoints or legacy Prisma models for `CredentialTemplate` / `/api/templates` / `/api/v1/templates` (pre-launch dev environment with zero external tenants; clean breaking replacement per `ADR-009`).
- Heavy third-party canvas editors (Polotno, Fabric.js, Konva, Canva clones — `ADR-003` & `ADR-006`).
- Separate WYSIWYG email template builder or Apple/Google Wallet pass visual editor (F030 provides lightweight per-achievement `emailSubjectTemplate` / `emailIntroText` overrides and automatically uses the badge emblem in emails and wallet passes).
- Additional visual design kinds beyond `CERTIFICATE` and `BADGE` (e.g., `CARD`, `TRANSCRIPT` / CLR v2 — `DesignKind` enum remains cleanly extensible later).
- Mutating deployed Temporal workflow files (`issue-credential.v1.ts`, `re-render-credential.v1.ts`, `issue-batch.v1.ts`–`v4.ts`) or existing activity parameter/return types in place (`CONSTITUTION.md` Law #7 — all F030 workflows are newly versioned, while legacy activity implementations delegate cleanly to the new internals).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f030_credentials_designs_and_starters`).

> **Pre-Launch Breaking Migration Note:** Dropping `template_id`, `pdf_key`, `png_key`, and `svg_key` is a coordinated pre-launch breaking migration. Any operator maintaining external read-only SQL views depending on those dropped columns must drop and recreate those views around `prisma migrate deploy`.

### 3.1 New & Updated Enums

1. **`DesignKind`** (`@@map("design_kind")`): `CERTIFICATE`, `BADGE`
2. **`DesignPreset`** (`@@map("design_preset")`): `A4_LANDSCAPE`, `A4_PORTRAIT`, `LETTER_LANDSCAPE`, `LETTER_PORTRAIT`, `BADGE_SQUARE`, `CUSTOM`
3. **`DesignTintMode`** (`@@map("design_tint_mode")`): `ORG_BRAND`, `CUSTOM`, `ORIGINAL`
4. **Remove `TemplateFormat` enum** (replaced by orthogonal `DesignKind` + `DesignPreset`).

### 3.2 New Models (Replacing `CredentialTemplate`)

1. **`DesignTemplate`** (`@@map("design_templates")`):
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `name String`
   - `description String?`
   - `kind DesignKind @default(CERTIFICATE)`
   - `preset DesignPreset @default(A4_LANDSCAPE)`
   - `widthPx Int @map("width_px")` (validated `256`–`4096`)
   - `heightPx Int @map("height_px")` (validated `256`–`4096`)
   - `transparentBg Boolean @default(false) @map("transparent_bg")`
   - `starterKey String? @map("starter_key")` (must match a registered starter ID when non-null; mutually exclusive with `backgroundStorageKey`)
   - `tintMode DesignTintMode @default(ORG_BRAND) @map("tint_mode")`
   - `accentColorHex String? @map("accent_color_hex")` (`#RRGGBB`, required when `tintMode === CUSTOM`, else cleared to `null`)
   - `backgroundStorageKey String? @map("background_storage_key")` (versioned key `public/designs/<orgId>/<designId>/bg-<shortHash>.<svg|png>` so immutable cache headers never serve stale overwrites; old key deleted best-effort after DB commit)
   - `backgroundContentType String? @map("background_content_type")` (`"image/svg+xml" | "image/png"`)
   - `elementsJson Json @map("elements_json")` (0–50 validated `DesignOverlayElement` entries: `text | qr | image | logo`)
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes:
     - `@@index([organizationId, workspaceId, deletedAt, createdAt])`
     - `@@index([organizationId, workspaceId, kind, deletedAt])`
   - **Soft-Delete Semantics:** Soft-deleting a `DesignTemplate` is allowed even if referenced by existing `Achievement`s or `IssuedCredential`s: the `Achievement` DTO renders deleted design links gracefully as `null` (clearing the display link) while historical `IssuedCredential` re-renders (`PATCH`) and public OB 3.0 emblem endpoints continue resolving soft-deleted designs belonging to the same organization so issued artifacts never break.

2. **`Achievement`** (`@@map("achievements")`):
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `name String`
   - `description String`
   - `criteriaNarrative String? @map("criteria_narrative")`
   - `certificateDesignId String? @map("certificate_design_id")` (FK → `DesignTemplate.id`, `onDelete: SetNull`; service enforces `kind === CERTIFICATE` + same `(organizationId, workspaceId)` + `deletedAt: null`)
   - `badgeDesignId String? @map("badge_design_id")` (FK → `DesignTemplate.id`, `onDelete: SetNull`; service enforces `kind === BADGE` + same `(organizationId, workspaceId)` + `deletedAt: null`)
   - `achievementType String? @map("achievement_type")`
   - `achievementMetadataJson Json? @map("achievement_metadata_json")`
   - `attachedEndorsementsJson Json? @map("attached_endorsements_json")`
   - `defaultCryptosuite String @default("eddsa-rdfc-2022") @map("default_cryptosuite")`
   - `defaultMandatoryPointersJson Json? @map("default_mandatory_pointers_json")`
   - `defaultExpiresInDays Int? @map("default_expires_in_days")` (nullable integer `1`–`36500`)
   - `emailSubjectTemplate String? @map("email_subject_template")` (max 200 chars)
   - `emailIntroText String? @map("email_intro_text")` (max 1000 chars)
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes:
     - `@@index([organizationId, workspaceId, deletedAt, createdAt])`
     - `@@index([organizationId, workspaceId, achievementType])`
     - `@@index([certificateDesignId])`
     - `@@index([badgeDesignId])`
   - **Soft-Delete Semantics:** Reject `DELETE /api/achievements/:id` (and `/api/v1/achievements/:id`) with `409 Conflict` (`ACHIEVEMENT_IN_USE_BY_LMS_RULE`) if any active (`deletedAt: null`) `LmsCourseRule` references it; otherwise soft-delete cleanly (`deletedAt = now()`). Existing issued credentials remain verifiable, and public `/api/public/achievements/:id` + `/api/public/achievements/:id/image` continue serving the soft-deleted Achievement while at least one active issued credential references it.

### 3.3 Updated Existing Models

1. **`IssuedCredential` (`issued_credentials`):**
   - Replace `templateId` + `template` relation with:
     - `achievementId String? @map("achievement_id")` (FK → `Achievement.id`, `onDelete: SetNull`)
     - `certificateDesignId String? @map("certificate_design_id")` (FK → `DesignTemplate.id`, `onDelete: SetNull`)
     - `badgeDesignId String? @map("badge_design_id")` (FK → `DesignTemplate.id`, `onDelete: SetNull`)
   - Replace `pdfKey` / `pngKey` / `svgKey` with explicit deliverable keys (retaining `ogImageKey`):
     - `certificatePdfKey String? @map("certificate_pdf_key")`
     - `certificatePngKey String? @map("certificate_png_key")`
     - `certificateSvgKey String? @map("certificate_svg_key")`
     - `badgePngKey String? @map("badge_png_key")`
     - `badgeSvgKey String? @map("badge_svg_key")`
     - `ogImageKey String? @map("og_image_key")`
   - Indexes: `@@index([achievementId, deletedAt])`, `@@index([certificateDesignId])`, `@@index([badgeDesignId])`.
   - **Security (`Law #4`):** `IssuedCredentialRepository` MUST continue using explicit `select` projections on every query (`ISSUED_CREDENTIAL_ISSUER_SELECT`, `ISSUED_CREDENTIAL_PUBLIC_SELECT`, `ISSUED_CREDENTIAL_CLAIM_EMAIL_SELECT`), never exposing `recipientEmail` or `identitySalt` on public projections.
2. **`IssuanceBatch` (`issuance_batches`):**
   - Replace `templateId` with `achievementId String? @map("achievement_id")` (FK → `Achievement.id`, `onDelete: SetNull`), plus optional `certificateDesignId String? @map("certificate_design_id")` and `badgeDesignId String? @map("badge_design_id")` (FKs → `DesignTemplate.id`, `onDelete: SetNull`) for headless ad-hoc batches.
3. **`RosterPreflight` (`roster_preflights`):**
   - Replace `templateId` with `achievementId String? @map("achievement_id")` (FK → `Achievement.id`, `onDelete: SetNull`).
4. **`CredentialAnalyticsDaily` (`credential_analytics_daily`):**
   - Replace `templateId` with `achievementId String? @map("achievement_id")` (FK → `Achievement.id`, `onDelete: SetNull`); update index to `@@index([workspaceId, achievementId, date])`.
5. **`LmsCourseRule` (`lms_course_rules`):**
   - Replace `templateId` with `achievementId String @map("achievement_id")` (FK → `Achievement.id`, `onDelete: Restrict`).
6. **`Organization` & `Workspace`:**
   - Add `logoStorageKey String? @map("logo_storage_key")` to `Organization` (tracks uploaded org logo object key `public/orgs/<orgId>/logo-<shortHash>.<png|svg>` for provider-agnostic local/S3/GCS delivery via `StorageService.get()`, Law #9). Update `OrganizationRepository` explicit `select` projections (`ORGANIZATION_PORTAL_SELECT`, etc.) cleanly while preserving secret/billing field isolation.
   - Replace `templates CredentialTemplate[]` inverse relation with `designs DesignTemplate[]` and `achievements Achievement[]`.
   - Retain `Organization.activeTemplatesCount` (`@map("active_templates_count")`) and the `"templates"` key in `PlanLimitsMap` strictly so billing plan catalogs remain unchanged; `DesignsService` reserves/releases this quota atomically inside Prisma transactions on `DesignTemplate` create/delete (bypassed when `!billingEnabled`, Law #3).
   - No new secret-bearing columns are added; all existing secret models keep explicit `select` projections (`repo:check`).

### 3.4 RBAC, API Scopes, Audit Actions & Reserved Usernames

- Replace `workspace:templates:read` / `workspace:templates:manage` with:
  - `workspace:designs:read`, `workspace:designs:manage`
  - `workspace:achievements:read`, `workspace:achievements:manage`
  - Granted to `OWNER`, `ADMIN`, `MEMBER` (read + manage) and `VIEWER` (read only) in `rbac.constants.ts` and `seed.ts`.
- Replace API key / MCP OAuth scopes `templates:read` / `templates:manage` with:
  - `designs:read`, `designs:manage`, `achievements:read`, `achievements:manage`.
- Add dot-delimited lowercase `AUDIT_ACTIONS` entries in `@credify/helpers`:
  - `DESIGN_CREATED: "design.created"`
  - `DESIGN_UPDATED: "design.updated"`
  - `DESIGN_DELETED: "design.deleted"`
  - `ACHIEVEMENT_CREATED: "achievement.created"`
  - `ACHIEVEMENT_UPDATED: "achievement.updated"`
  - `ACHIEVEMENT_DELETED: "achievement.deleted"`
- Add `"designs"` and `"issued"` to `RESERVED_LEARNER_USERNAMES` in `libraries/helpers/src/contracts/analytics-backpack.contracts.ts`.
- Add `"embed_badge"` to `AnalyticsShareChannel` (`"linkedin" | "copy_link" | "embed_badge" | "apple_wallet" | "google_wallet" | "other"`; mapped into `sharesOtherCount` in `CredentialAnalyticsDaily`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared AGPL Contracts (`@credify/helpers`)

Replace `libraries/helpers/src/contracts/templates.contracts.ts` with `designs.contracts.ts` and `achievements.contracts.ts` (re-exported from `@credify/helpers`):

- **Core Types:**
  - `DesignKindValue = "CERTIFICATE" | "BADGE"`
  - `DesignPresetValue = "A4_LANDSCAPE" | "A4_PORTRAIT" | "LETTER_LANDSCAPE" | "LETTER_PORTRAIT" | "BADGE_SQUARE" | "CUSTOM"`
  - `DesignTintModeValue = "ORG_BRAND" | "CUSTOM" | "ORIGINAL"`
  - `DesignStarterKey = "cert_classic_academic" | "cert_modern_minimal" | "cert_executive_dark" | "cert_portrait_diploma" | "badge_tech_hex" | "badge_academic_seal" | "badge_crest_shield" | "badge_ribbon_medallion"`
  - `DesignOverlayElement = DesignTextElement | DesignQrElement | DesignImageElement | DesignLogoElement`:
    - `DesignTextElement`: `{ id, type: "text", binding, x, y, width, height, fontFamily, minFontSize, maxFontSize, fontWeight, color, align, direction?, maxLines? }`
    - `DesignQrElement`: `{ id, type: "qr", x, y, size, foregroundColor?, backgroundColor? }`
    - `DesignImageElement`: `{ id, type: "image", storageKey, x, y, width, height, objectFit?: "contain" | "cover" }` (`storageKey` strictly prefixed `public/designs/<orgId>/`)
    - `DesignLogoElement`: `{ id, type: "logo", x, y, width, height, objectFit?: "contain" | "cover" }`
- **`DesignStarterCatalogItemDto`:**
  - `{ key: DesignStarterKey; name: string; description: string; kind: DesignKindValue; preset: DesignPresetValue; widthPx: number; heightPx: number; transparentBg: boolean; defaultAccentColorHex: string; supportsBrandTint: boolean; defaultElements: DesignOverlayElement[] }`
- **`DesignTemplateDto`:**
  - `{ id: string; organizationId: string; workspaceId: string; name: string; description: string | null; kind: DesignKindValue; preset: DesignPresetValue; widthPx: number; heightPx: number; transparentBg: boolean; starterKey: DesignStarterKey | null; tintMode: DesignTintModeValue; accentColorHex: string | null; backgroundStorageKey: string | null; backgroundContentType: string | null; backgroundUrl: string | null; elements: DesignOverlayElement[]; createdAt: string; updatedAt: string }`
- **`DesignSummaryDto`:**
  - `{ id: string; name: string; kind: DesignKindValue; preset: DesignPresetValue; widthPx: number; heightPx: number; starterKey: DesignStarterKey | null; tintMode: DesignTintModeValue; accentColorHex: string | null; backgroundUrl: string | null }`
- **`DesignPreviewResponseDto`:**
  - `{ contentType: string; dataUrlOrSvg: string; warnings: RenderWarningDto[] }`
- **`AchievementDto`:**
  - `{ id: string; organizationId: string; workspaceId: string; name: string; description: string; criteriaNarrative: string | null; certificateDesignId: string | null; badgeDesignId: string | null; certificateDesign: DesignSummaryDto | null; badgeDesign: DesignSummaryDto | null; achievementType: string | null; achievementMetadata: AchievementMetadataDto | null; attachedEndorsements: AttachedEndorsementRecord[]; defaultCryptosuite: CredentialCryptosuiteKey; defaultMandatoryPointers: string[] | null; defaultExpiresInDays: number | null; emailSubjectTemplate: string | null; emailIntroText: string | null; publicAchievementUrl: string; canonicalAchievementId: string; publicBadgeImageUrl: string | null; issuedCount?: number; createdAt: string; updatedAt: string }`
- **Updated Credential, Portal & Backpack DTOs:**
  - `IssuedCredentialDto` & `PublicCredentialResponseDto`: replace `templateId`, `pdfKey`, `pngKey`, `svgKey` with `achievementId: string | null`, `certificateDesignId: string | null`, `badgeDesignId: string | null`, `certificatePdfKey: string | null`, `certificatePngKey: string | null`, `certificateSvgKey: string | null`, `badgePngKey: string | null`, `badgeSvgKey: string | null`, `ogImageKey: string | null`.
  - `PublicPortalCredentialDto`: retains top-level `previewImageUrl` (alias of primary preview URL: `certificatePreviewUrl ?? badgePreviewUrl`, `null` when revoked), adds `deliverables: { hasCertificate: boolean; hasBadge: boolean; defaultView: "certificate" | "badge"; certificatePreviewUrl: string | null; badgePreviewUrl: string | null; badgeEmbedHtml: string | null }`, and updates `downloads` to `{ enabled: boolean; certificatePdfUrl: string | null; certificatePngUrl: string | null; certificateSvgUrl: string | null; badgePngUrl: string | null; badgeSvgUrl: string | null; jsonLdUrl: string }`.
  - `PublicLearnerCredentialCardDto` & `LearnerBackpackCredentialDto` (`analytics-backpack.contracts.ts`): keep `previewImageUrl` (`certificatePreviewUrl ?? badgePreviewUrl`), add `hasCertificate: boolean`, `hasBadge: boolean`, `certificatePreviewUrl: string | null`, `badgePreviewUrl: string | null`, `primaryAspect: "landscape" | "portrait" | "square"`.
- **Updated Downstream Contracts:**
  - `IssuanceBatchDto`: `achievementId: string | null`, `certificateDesignId: string | null`, `badgeDesignId: string | null`.
  - `DryRunCredentialResponseDto`: `achievementId: string | null`, `certificateDesignId: string | null`, `badgeDesignId: string | null`, `warnings: RenderWarningDto[]`, `previewSvgDataUrl?: string`, `badgePreviewSvgDataUrl?: string`.
  - `RosterPreflightDto`: `achievementId: string | null` (overflow checks & row previews target the Achievement's `certificateDesign` when present, else its `badgeDesign`, else default certificate).
  - `LmsCourseRuleDto` & `LtiDeepLinkSessionDto`: `achievementId` + `achievements: Array<{ id, name, achievementType, hasCertificate, hasBadge }>`.
  - `AnalyticsDateRangeQueryDto` & `WorkspaceAnalyticsOverviewDto`: `achievementId` filter & `byAchievement` / `topAchievements` attribution.

### 4.2 Starter Gallery, Selective Brand Tinter, Rendering & Provider-Agnostic Org Logos (`libraries/server`)

1. **Bundled Starter Assets (`libraries/server/src/assets/starters/`):**
   - 8 original, AGPL-3.0-compatible PNG assets generated for Credify, encoded strictly as **8-bit RGB (`colorType=2`)** for Certificates and **8-bit RGBA (`colorType=6`)** for Badges, capped at `<= 500 KB` each (`<= 4 MB` total):
     - Certificates: `cert_classic_academic.png` (`1684×1191`), `cert_modern_minimal.png` (`1684×1191`), `cert_executive_dark.png` (`1684×1191`), `cert_portrait_diploma.png` (`1191×1684`).
     - Badges (border-flood-fill alpha-keyed transparent exterior with opaque interior): `badge_tech_hex.png`, `badge_academic_seal.png`, `badge_crest_shield.png`, `badge_ribbon_medallion.png` (all `1024×1024`).
   - Update `libraries/server/scripts/copy-assets.mjs` to copy `src/assets/starters` → `dist/assets/starters`, resolved via `fileURLToPath(new URL("../assets/starters", import.meta.url))` (never `process.cwd()`).
   - Unit tests MUST decode and tint all 8 bundled PNG files at test time to enforce color-type and integrity invariants mechanically.
2. **`StarterAssetService` (`libraries/server/src/rendering/starter-asset.service.ts`):**
   - Pure-Node deterministic PNG decoder/recolorer/encoder built directly on Node `zlib` (`inflateSync` / `deflateSync`) + IEEE CRC32 (supporting 8-bit RGB colorType `2` & RGBA colorType `6` and all 5 PNG scanline filters: None, Sub, Up, Average, Paeth; zero native binary dependencies, zero Chromium, Law #6).
   - Selective hue-band HSL pixel tinter: shifts only the starter's primary brand hue range (indigo/navy/teal above minimum saturation) toward `targetHex`, preserving pure paper white/ivory, metallic silver/platinum rims, satin champagne gold trims, and full alpha transparency.
   - Bounded LRU/FIFO cache (max 64 entries) keyed by `${starterKey}:${effectiveHex ?? "ORIGINAL"}`.
3. **Provider-Agnostic Org Logo Storage & Binary SSRF-Safe Fetch (`Law #9`):**
   - `POST /api/orgs/current/branding/logo` uploads PNG/SVG (`<= 2 MB`, PNG magic-byte or `assertSafeSvgPayload` validated) to versioned storage key `public/orgs/<orgId>/logo-<shortHash>.<png|svg>`, persists `Organization.logoStorageKey`, sets `Organization.logoUrl = "/api/public/orgs/<orgId>/logo?v=<shortHash>"`, and deletes any superseded prior `logoStorageKey` best-effort after DB commit. Conversely, `OrganizationsService.updateBranding` (`PATCH /api/orgs/current/branding`) clears `logoStorageKey = null` (and deletes the prior stored object best-effort after DB commit) whenever `dto.logoUrl` is explicitly set to `null` or to a URL other than the org's `/api/public/orgs/<orgId>/logo` path.
   - `GET /api/public/orgs/:orgId/logo` streams the organization's uploaded logo directly from `StorageService.get(org.logoStorageKey)`—working identically across `LocalStorageProvider`, `S3StorageProvider`, and `GcsStorageProvider` (`Law #9`)—with custom-domain tenant isolation (`404` on cross-org custom domain), `Vary: Host, X-Credify-Portal-Host`, `Cache-Control: public, max-age=3600`, `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`, and strict SVG sandbox CSP when `image/svg+xml`.
   - `SsrfSafeHttpClient`: add binary `requestBuffer(rawUrl, options): Promise<{ status: number; headers: Record<string, string>; body: Buffer }>` reusing existing DNS pinning, private/loopback IPv4/IPv6 blocking, **all-3xx redirect blocking**, `maxBytes` (2 MB), and wall-clock timeout (3s), sending `Accept: image/png, image/jpeg, image/webp, image/svg+xml`.
   - `CredentialRenderService` renders `type: "logo"` elements by: (a) reading `org.logoStorageKey` directly from `StorageService.get()` when present (zero HTTP hop), else (b) fetching external `https://` `org.logoUrl` via `SsrfSafeHttpClient.requestBuffer()`, validating PNG/JPEG/WebP magic bytes or `assertSafeSvgPayload` (for SVG), and gracefully skipping the logo slot if unset or unreachable.
   - Mount `express.json({ limit: "8mb" })` in `apps/backend/src/app.bootstrap.ts` on `/api/designs`, `/api/v1/designs`, and `/api/orgs/current/branding/logo` (replacing `/api/templates` & `/api/v1/templates`).
4. **Dual-Artifact Rendering, OB 3.0 `achievement.image` & `defaultExpiresInDays`:**
   - `CredentialRenderService`:
     - Supports `transparentBg: boolean` (`backgroundColor: template.transparentBg ? "transparent" : "#ffffff"`).
     - Provides `renderCertificateArtifacts(...)` (SVG + PNG + PDF, baked when signedPayload provided), `renderBadgeArtifacts(...)` (transparent RGBA PNG + transparent SVG, baked when signedPayload provided, **no PDF**), and upgraded `renderOpenGraphPng(...)` (`1200×630` card compositing badge emblem or miniature certificate preview).
   - `CredentialArtifactService.renderAndBakeAndStoreV2(...)`:
     - Resolves `certificateDesignId` and `badgeDesignId` from `IssuedCredential` (tolerating soft-deleted designs belonging to the same `(organizationId, workspaceId)` so `PATCH` re-renders never fail; falling back to built-in default `CERTIFICATE` only when both `certificateDesignId` and `badgeDesignId` are `null`).
     - Writes revision-versioned non-`public/` keys: `credentials/<orgId>/<credId>/r<rev>/certificate.{pdf,png,svg}` (when Certificate configured), `badge.{png,svg}` (when Badge configured), and `og.png` (always).
   - **Auto OB 3.0 `achievement.image` Persistence:**
     - During issuance (direct, B2B single/batch, dry-run, roster dispatch, LTI), if caller did not pass explicit `achievementImageUrl`:
       - When `achievementId` is set and the Achievement has `badgeDesignId` → set `achievementImageUrl = "${baseOrigin}/api/public/achievements/${achievementId}/image"`.
       - Else when ad-hoc `badgeDesignId` is set → set `achievementImageUrl = "${baseOrigin}/api/public/designs/${badgeDesignId}/emblem.png"`.
     - Persist the resolved URL on `IssuedCredential.achievementImageUrl` so `PATCH` re-signs, GDPR erasure, and OB 3.0 `{ id, type: "Image" }` serialization stay 100% consistent (mirroring `GET /api/public/achievements/:id` and `?dry_run=true`).
   - **Uniform `defaultExpiresInDays` Rule:**
     - Across ALL issuance paths (dashboard `POST /api/credentials`, B2B `POST /api/v1/credentials` + `?dry_run=true` + batch, roster preflight/dispatch, LTI), when `achievementId` references an `Achievement` with `defaultExpiresInDays !== null`:
       - If caller omits `expiresAt` (`undefined`), auto-compute `expiresAt = new Date(effectiveIssuedAt.getTime() + defaultExpiresInDays * 86_400_000)`.
       - If caller explicitly passes `expiresAt: null`, honor non-expiring (`expiresAt = null`).
       - If caller passes an explicit ISO date string, validate and use it.
5. **Claim Email, Wallet Passes, GDPR DSAR & QA Seed:**
   - `B2bCredentialsService.sendCredentialEmail`: resolves relative `/api/public/...` `org.logoUrl` against `baseOrigin`; interpolates `Achievement.emailSubjectTemplate` (`{{achievement_name}}`, `{{issuer_name}}`, `{{recipient_name}}`, stripping `\r`/`\n` header-injection chars) and HTML-escapes `emailIntroText`; embeds inline preview image (`/api/public/credentials/:id/preview?artifact=badge` when badge exists, else `certificate`).
   - `ApplePassKitProvider` & `GoogleWalletProvider`: accept optional `badgeImageUrl` / `badgeImageBuffer` on `WalletPassRenderInput` so Apple/Google passes showcase the badge emblem when present.
   - **`PrivacyDsarService` (`Law #4`):** Update GDPR erasure (`eraseDataSubject`) to delete from `StorageService` and null out **all 6** artifact keys (`certificatePdfKey`, `certificatePngKey`, `certificateSvgKey`, `badgePngKey`, `badgeSvgKey`, `ogImageKey`) and use `cred.achievementId` for `preservedAchievementId`.
   - **`QaSeedService` (`F024`):** Update `pnpm --filter @credify/commands run qa:seed` to seed starter-backed Certificate & Badge `DesignTemplate`s, paired & badge-only `Achievement`s, and issued credentials cleanly.

### 4.3 Temporal Workflows & Activities (`apps/orchestrator`, Law #7)

All existing workflow files (`issue-credential.v1.ts`, `re-render-credential.v1.ts`, `issue-batch.v1.ts`–`v4.ts`) and existing activity signatures remain **100% immutable**:

- **Legacy Activity Delegation Shims (preserving existing external TypeScript signatures):**
  - `RenderQueueActivities.renderAndBakeCredentialV1(input)` delegates to `CredentialArtifactService.renderAndBakeAndStoreV2(...)` and returns `{ pdfKey: out.certificatePdfKey ?? "", pngKey: out.certificatePngKey ?? out.badgePngKey ?? "", svgKey: out.certificateSvgKey ?? out.badgeSvgKey ?? "", ogImageKey: out.ogImageKey, isTest: out.isTest, warnings: out.warnings }`.
  - `MainQueueActivities.signSingleBatchItemV1` / `signSingleBatchItemV2` map legacy `input.templateId` → `achievementId` when delegating to `B2bCredentialsService.signSingleBatchItem`.
- **New Versioned Activities & Workflows:**
  - `RenderQueueActivities.renderAndBakeCredentialV2(input: { organizationId: string; workspaceId: string; credentialId: string; revision: number; certificateDesignId?: string | null; badgeDesignId?: string | null; isTest?: boolean }): Promise<{ certificatePdfKey: string | null; certificatePngKey: string | null; certificateSvgKey: string | null; badgePngKey: string | null; badgeSvgKey: string | null; ogImageKey: string; isTest: boolean; warnings: RenderWarningDto[] }>`
  - `issueCredentialWorkflowV2` (`issue-credential.v2.ts`):
    - Input: `{ organizationId: string; workspaceId: string; credentialId: string; revision: number; certificateDesignId?: string | null; badgeDesignId?: string | null; isTest: boolean; sendRecipientEmail: boolean }`
    - Calls `renderAndBakeCredentialV2`, optional `sendCredentialEmailV1`, and enqueues `credential.issued` & `credential.rendered` webhooks with `{ credentialId, revision, isTest, certificatePdfKey, certificatePngKey, certificateSvgKey, badgePngKey, badgeSvgKey, ogImageKey }`.
  - `reRenderCredentialWorkflowV2` (`re-render-credential.v2.ts`):
    - Input: `{ organizationId: string; workspaceId: string; credentialId: string; revision: number }`
    - Calls `renderAndBakeCredentialV2` and enqueues `credential.updated` webhook with all 6 artifact keys.
  - `MainQueueActivities.signSingleBatchItemV3(input: { organizationId: string; workspaceId: string; batchId: string; achievementId?: string | null; certificateDesignId?: string | null; badgeDesignId?: string | null; isTest: boolean; item: StoredBatchItemV2 })` → returns `{ credentialId, revision, certificateDesignId, badgeDesignId, sendRecipientEmail, deduplicated }`.
  - `issueBatchWorkflowV5` (`issue-batch.v5.ts`):
    - Input: `{ organizationId: string; workspaceId: string; batchId: string; achievementId?: string | null; certificateDesignId?: string | null; badgeDesignId?: string | null; isTest: boolean; itemsStorageKey: string; totalCount?: number; nextOffset?: number; processedCount?: number; failedCount?: number; errors?: IssuanceBatchErrorItem[] }`
    - Uses cooperative `cancelBatch` signal (`workflowId: "issue-batch-v5:<batchId>"`), calls `signSingleBatchItemV3`, spawns `issueCredentialWorkflowV2` child workflows, and keeps `batch.completed` webhook intact.
- **Lifecycle & AsyncJobs Wiring:**
  - `TemporalClientService`: add `startIssueCredentialWorkflowV2`, `startReRenderCredentialWorkflowV2`, `startIssueBatchWorkflowV5` and route all new issuance/batch/re-render calls to V2/V5.
  - `TemporalCredentialAssetLifecycleAdapter.onCredentialPatched`: calls `startReRenderCredentialWorkflowV2`.
  - `AsyncJobsService.cancelJob`: treat both `issue-batch-v4:` AND `issue-batch-v5:` prefixes as cooperative `cancelBatch`-signal workflows; update `retryFailedBatchJob` to dispatch `startIssueBatchWorkflowV5` and `retryFailedRenderJob` to dispatch `startReRenderCredentialWorkflowV2`.

### 4.4 Backend HTTP Endpoints & DTO Validation Rules (`apps/backend`)

All controllers remain thin HTTP/auth adapters (`ADR-008`, Law #4).

#### Key DTO Validation Rules
- **`CreateDesignDto`:** `name` (1–160), `description?` (<= 1000), `kind` (`CERTIFICATE | BADGE`, default `CERTIFICATE`), `preset?` (default `BADGE_SQUARE` when `kind === BADGE`, else `A4_LANDSCAPE`), `widthPx?`/`heightPx?` (`256`–`4096`), `transparentBg?` (default `true` for `BADGE`, `false` for `CERTIFICATE`), `starterKey?`, `tintMode?` (`ORG_BRAND | CUSTOM | ORIGINAL`, default `ORG_BRAND`), `accentColorHex?` (`#RRGGBB`, required if `tintMode === CUSTOM`), `backgroundSvg?`, `backgroundPngBase64?`, `backgroundStorageKey?`, `elements?` (`0`–`50` items; `type: "image"` requires `public/designs/<orgId>/` prefix). **Mutual exclusivity:** at most one of `starterKey`, `backgroundSvg`, `backgroundPngBase64`, `backgroundStorageKey` may be provided.
- **`UpdateDesignDto`:** all fields optional except **`kind` is immutable** (omitted from DTO, rejected by `forbidNonWhitelisted: true`); setting `starterKey` clears `backgroundStorageKey`/`backgroundContentType` and vice versa; uploading SVG/PNG never changes `kind`; `elements` accepts `0`–`50` items.
- **`PreviewDesignDto`:** `{ sampleData?: { recipientName?, achievementName?, achievementDescription?, issuerName?, customFields? }, format?: "png" | "svg" | "pdf", isTest?: boolean }` (reject `format: "pdf"` with `400 Bad Request` on `BADGE` designs).
- **`CreateAchievementDto` / `UpdateAchievementDto`:** `name` (1–200), `description` (1–4000), `criteriaNarrative?` (<= 4000), `certificateDesignId?` (UUID | null), `badgeDesignId?` (UUID | null), `achievementType?`, `achievementMetadata?`, `defaultCryptosuite?`, `defaultMandatoryPointers?`, `defaultExpiresInDays?` (int `1`–`36500` | null), `emailSubjectTemplate?` (<= 200 | null), `emailIntroText?` (<= 1000 | null).
- **`CreateCredentialDto` & `IssueV1CredentialDto`:** add `achievementId?` (UUID), `certificateDesignId?` (UUID), `badgeDesignId?` (UUID); `achievementName` & `achievementDescription` are optional when `achievementId` is provided (defaulting to the Achievement's name/description) and required for headless ad-hoc issuance without `achievementId`; `expiresAt?: string | null` (`null` overrides `defaultExpiresInDays`).
- **`ListCredentialsQueryDto`:** add `achievementId?: string` (UUID filter) supported by `IssuedCredentialRepository.listInWorkspace`.

#### Dashboard Endpoints (Cookie JWT + Tenant Guards)
> **NestJS Route Ordering:** `@Get("starters")` and `@Get("starters/:key/preview")` MUST be declared before `@Get(":id")` (with `ParseUUIDPipe` on `:id`) in both `DesignsController` and `V1DesignsController`.

| Method | Path | Guards / Permissions | Status & Behavior |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/designs/starters` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `WorkspaceRolesGuard` (`workspace:designs:read`) | `200 { items: DesignStarterCatalogItemDto[] }` |
| `GET` | `/api/designs/starters/:key/preview` | Same (`workspace:designs:read`) | `200 image/png` live brand-tinted starter PNG (`?tintMode=ORG_BRAND\|CUSTOM\|ORIGINAL&accentColorHex=#RRGGBB`); frontend fetches via `apiFetch` → Blob URL (sending tenant headers, revoking on unmount) |
| `GET` | `/api/designs` | Same (`workspace:designs:read`) | `200 { items: DesignTemplateDto[] }` (optional `?kind=CERTIFICATE\|BADGE`) |
| `POST` | `/api/designs` | Same + `PlanGateGuard` (`workspace:designs:manage`, `@RequiresPlanLimit("templates")`) | `201 DesignTemplateDto` |
| `GET` | `/api/designs/:id` | Same (`workspace:designs:read`, `ParseUUIDPipe`) | `200 DesignTemplateDto` (`404` if missing) |
| `PATCH` | `/api/designs/:id` | Same (`workspace:designs:manage`, `ParseUUIDPipe`) | `200 DesignTemplateDto` |
| `DELETE` | `/api/designs/:id` | Same (`workspace:designs:manage`, `ParseUUIDPipe`) | `200 { deleted: true }` (releases template quota atomically) |
| `POST` | `/api/designs/:id/preview` | Same (`workspace:designs:read`, `ParseUUIDPipe`) | `200 DesignPreviewResponseDto` (or raw bytes with `?raw=true`) |
| `GET` | `/api/achievements` | Same (`workspace:achievements:read`) | `200 { items: AchievementDto[] }` (includes `issuedCount` & linked design summaries) |
| `POST` | `/api/achievements` | Same (`workspace:achievements:manage`) | `201 AchievementDto` |
| `GET` | `/api/achievements/:id` | Same (`workspace:achievements:read`, `ParseUUIDPipe`) | `200 AchievementDto` |
| `PATCH` | `/api/achievements/:id` | Same (`workspace:achievements:manage`, `ParseUUIDPipe`) | `200 AchievementDto` |
| `DELETE` | `/api/achievements/:id` | Same (`workspace:achievements:manage`, `ParseUUIDPipe`) | `200 { deleted: true }` (`409` if referenced by active `LmsCourseRule`) |
| `POST` | `/api/achievements/:id/endorsements` | Same (`workspace:achievements:manage`) | `201 AttachEndorsementResponseDto` |
| `DELETE` | `/api/achievements/:id/endorsements/:attachmentId` | Same (`workspace:achievements:manage`) | `200 DetachEndorsementResponseDto` |
| `POST` | `/api/orgs/current/branding/logo` | `JwtAuthGuard` + `OrgContextGuard` + `OrgRolesGuard` (`org:update`) | `200 OrganizationBrandingDto` (PNG/SVG <= 2 MB stored at `public/orgs/<orgId>/logo-<shortHash>.<ext>`) |

#### Versioned B2B Public API (`/api/v1/*`, `CombinedAuthGuard` + `ScopesGuard` + `CredifyVersionInterceptor`)
- **`V1DesignsController` (`/api/v1/designs`):**
  - `GET /starters` (`designs:read`), `GET /` (`designs:read`), `GET /:id` (`designs:read`, `ParseUUIDPipe`), `POST /:id/preview` (`designs:read`)
  - `POST /` (`designs:manage`, `IdempotencyGuard` + `IdempotencyInterceptor` + `PlanGateGuard` + `@RequiresPlanLimit("templates", () => 1)`)
  - `PATCH /:id` (`designs:manage`), `DELETE /:id` (`designs:manage`)
- **`V1AchievementsController` (`/api/v1/achievements`):**
  - `GET /` (`achievements:read`), `GET /:id` (`achievements:read`, `ParseUUIDPipe`)
  - `POST /` (`achievements:manage`, `IdempotencyGuard` + `IdempotencyInterceptor`)
  - `PATCH /:id` (`achievements:manage`), `DELETE /:id` (`achievements:manage`)
  - `POST /:id/endorsements` (`achievements:manage`), `DELETE /:id/endorsements/:attachmentId` (`achievements:manage`)
- **`V1CredentialsController`, `V1BatchesController`, `V1RostersController`:** updated to `achievementId` + optional ad-hoc `certificateDesignId`/`badgeDesignId` on `credentials` and `batches`.

#### Public Unauthenticated Endpoints (Rate-Limited + Custom-Domain Isolated)
- `GET /api/public/orgs/:orgId/logo` (`AuthRateLimit` `bucket: "public:org-logo"`, `180/min`): streams org logo via `StorageService.get(org.logoStorageKey)`, custom-domain isolated (`404` on mismatch), `Vary: Host, X-Credify-Portal-Host`, `Cache-Control: public, max-age=3600`, `CORP: cross-origin`, `X-Content-Type-Options: nosniff`, SVG CSP if SVG.
- `GET /api/public/achievements/:id` (`public:achievement`): OB 3.0 JSON-LD Achievement document (serves soft-deleted Achievement if `hasAnyActiveForAchievement` is true; includes `image` when `badgeDesignId` linked).
- `GET /api/public/achievements/:id/image` (`AuthRateLimit` `bucket: "public:achievement-image"`, `180/min`): renders transparent PNG emblem for the Achievement's linked `badgeDesign` (tolerating soft-deleted Achievement/design when `hasAnyActiveForAchievement` is true; `404` if no badge design or cross-domain mismatch); `Vary: Host, X-Credify-Portal-Host`, `Cache-Control: public, max-age=300`, `CORP: cross-origin`, `X-Content-Type-Options: nosniff`.
- `GET /api/public/designs/:id/emblem.png` (`AuthRateLimit` `bucket: "public:design-emblem"`, `180/min`): renders transparent PNG emblem for a `BADGE` design **only when** custom-domain org matches AND at least one active issued credential or active achievement references the design (`404` otherwise, preventing unissued private design enumeration); same headers as above.
- `GET /api/public/credentials/:id/preview?artifact=certificate|badge` (`portal:preview`): revocation-gated (`409 CREDENTIAL_REVOKED`), `400` on invalid `artifact` value, defaults to `certificate` when `certificatePngKey` exists else `badge` (`404` if requested artifact was not generated).
- `GET /api/public/credentials/:id/download?artifact=certificate|badge&format=pdf|png|svg` (`portal:download`): revocation-gated (`409 CREDENTIAL_REVOKED`), `400` on invalid `artifact`/`format` or `artifact=badge&format=pdf`; default resolution when omitted:
  - If `artifact` omitted: chooses `certificate` when `certificatePdfKey || certificatePngKey` exists else `badge`.
  - If `format` omitted: chooses `pdf` when resolved `artifact === "certificate"`, else `png` when resolved `artifact === "badge"`.
  - Returns `404` if the requested `(artifact, format)` key is `null` (e.g., `?artifact=certificate&format=pdf` or `?format=pdf` on a badge-only credential).

### 4.5 Frontend UI Surface (`libraries/react-shared` & `apps/frontend`, Law #10)

- **`libraries/react-shared`:**
  - Replace template hooks/mutations with 1-endpoint-per-hook SWR hooks: `useDesigns`, `useDesign`, `useDesignStarters`, `useAchievements`, `useAchievement`, plus mutations (`createDesign`, `updateDesign`, `deleteDesign`, `previewDesign`, `createAchievement`, `updateAchievement`, `deleteAchievement`, `attachAchievementEndorsement`, `detachAchievementEndorsement`, `uploadOrganizationLogo`) and a clean `fetchStarterPreviewBlobUrl` helper (using `apiFetch` with tenant headers).
- **`apps/frontend`:**
  - **Sidebar (`DashboardShell`):** `Overview`, `Credentials` (`/credentials`), `Designs` (`/designs`), `Issued` (`/issued`), `Analytics`, `Batch Studio`, `Jobs`, `Domains`, `LMS (LTI 1.3)`, `Webhooks`, `API Keys`, `Team`, `Audit Logs`, `Billing`, `Settings`.
  - **`/designs`:** Tabbed Design Library (`All` | `Certificates` | `Badges` | `Starter Gallery`) with live brand-tinted starter thumbnails (fetched via Blob URLs with unmount cleanup), 1-click **"Use Starter"**, and **"+ New Design"** dialog supporting Certificate (`A4 Landscape`, `A4 Portrait`, `US Letter Landscape`, `US Letter Portrait`) and Badge (`Square 1024×1024`, transparent by default) + SVG/PNG upload preserving `kind`.
  - **`/designs/[id]`:** Purpose-built visual-only **Certificate Studio** or **Badge Studio** supporting `Text`, `QR Code`, `Org Logo`, and `Image` elements, Brand Tint control (`Org Brand` / `Custom Color` / `Original`), Badge Studio transparency checkerboard + **Multi-Size Legibility Strip (`64px` · `160px` · `512px`)**, and 1-click **"Use in New Credential"** CTA.
  - **`/credentials`:** Credential Definitions gallery (`Achievement`s) with deliverable pills (`Certificate`, `Badge`, `Certificate + Badge`), issued counts, 1-click **Issue** / **Batch Issue**, and **"+ New Credential"** dialog featuring a 3-card deliverable picker (`Certificate only` · `Badge only` · `Certificate + Badge`) with **inline** existing-design picker, starter gallery picker, or drag-and-drop SVG/PNG upload (zero dead ends).
  - **`/credentials/[id]`:** Tabbed Credential Hub (`Overview & Visuals` | `Issued` | `OB 3.0 & Skills` | `Delivery & Email`), hosting `AchievementObv3Panel`.
  - **`/issued`:** Global workspace ledger of all issued credentials (filter by status, mode, achievement, search) + Issue modal supporting Credential definition selection OR headless ad-hoc issuance with optional Certificate/Badge design.
  - **`/c/[id]` (`RecipientPortalClient`):** Adaptive deliverable viewer with `Certificate | Digital Badge` switcher when both exist, centered transparent badge presentation with zero `"PDF Certificate"` button when badge-only, and **"Copy Email Signature / HTML Embed"** dialog displaying escaped `badgeEmbedHtml` (targeting `/api/public/credentials/:id/preview?artifact=badge`, recording `embed_badge` analytics share on copy).
  - **`/p/[username]` (`PublicLearnerPortfolioPage`):** Keep `page.tsx` an async Server Component (preserving SSR `generateMetadata` & initial HTML) and extract a Client Component `PublicLearnerPortfolioGrid` child for `All | Certificates | Badges` filter tabs and adaptive aspect framing.
  - **`/settings`:** Direct Org Logo upload control (`POST /api/orgs/current/branding/logo`) alongside brand primary color picker; ensure `sanitizeExternalUrl` allows `/api/public/` wherever `org.logoUrl` is rendered.
  - **Update `/batch`, `/integrations/lms`, `/lti/deep-link`, `/analytics`, `/api-keys`, `/backpack`, and `/` Overview** to reference Credentials (`Achievement`), Designs, and updated scopes cleanly.

### 4.6 MIT Public Ecosystem (`sdks/*`, Law #2) & MCP (`F013`)

- **`@credify/react-certificate`:**
  - Remove achievement metadata props (`defaultAchievementName`, `defaultAchievementDescription`, `defaultCriteriaNarrative`) from `<Certificate>` and compiled design outputs (pure visual design!).
  - Update `ImageLayer` `storageKey` validation prefix from `public/templates/` to `public/designs/`.
  - Export `<Certificate>`, `<Badge>` (`preset = "BADGE_SQUARE"`, `transparentBg = true`, permits `0` overlay elements), `<OrgLogoSlot>` (`{ id, x, y, width, height, objectFit? }`), `compileCertificateTemplate`, `compileBadgeTemplate`, and `compileDesignTemplate`. Maintain zero imports from `apps/*` or `libraries/*`.
- **`@credify/sdk`:**
  - Regenerate `specs/openapi/v1.openapi.json` and `sdks/sdk/src/generated/v1-openapi.ts`.
  - Expose `client.designs` (`list`, `get`, `create`, `update`, `delete`, `preview`, `listStarters`), `client.achievements` (`list`, `get`, `create`, `update`, `delete`, `attachEndorsement`, `detachEndorsement`), and update `client.credentials` (`issue`, `batchIssue`, `list` with `achievementId`).
  - Update `CertifierCompatClient`: `designs` delegates to `client.designs`, `groupId` maps to `achievementId`, and `designId` maps to `certificateDesignId` when `groupId` is absent.
- **`@credify/cli`:**
  - Update `migrate` (`--achievement-id`), and update design authoring commands (`design push`, `design preview`) to use `client.designs`.
- **MCP Server (`McpServerService`):**
  - Replace template tools with `list_designs`, `get_design`, `list_achievements`, `get_achievement`; update `issue_credential`, `issue_batch`, `preflight_roster`, and `dispatch_roster` to use `achievementId` + optional ad-hoc `certificateDesignId`/`badgeDesignId` and new scopes (`designs:read`, `achievements:read`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Cross-Tenant & Cross-Kind Validation:** Linking `certificateDesignId` or `badgeDesignId` on an `Achievement` (or ad-hoc issuance/batch) strictly verifies same `(organizationId, workspaceId)`, `deletedAt: null`, and exact `DesignKind` (`CERTIFICATE` vs `BADGE`), rejecting mismatches with `400`/`404`.
- **SVG & Image Hygiene:** All uploaded SVGs (design backgrounds and org logos) pass `assertSafeSvgPayload` (zero byte mutation) before storage; PNGs validate magic bytes, dimensions (`256`–`4096` for designs; `<= 2 MB` for org logos), and versioned canonical storage keys (`public/designs/<orgId>/<designId>/bg-<shortHash>.<ext>`, `public/orgs/<orgId>/logo-<shortHash>.<ext>`).
- **SSRF Protection on External Org Logos:** Internal org logos read directly from `StorageService.get(org.logoStorageKey)` (zero HTTP hop); external `https://` `org.logoUrl` values fetch exclusively via `SsrfSafeHttpClient.requestBuffer()` (DNS pinning, private/loopback IPv4/IPv6 blocked, **all 3xx redirects rejected**, 3s timeout, 2 MB cap, magic-byte / SVG XSS validation).
- **Revocation Containment (`Law #5`):** Revoking a credential returns `409 CREDENTIAL_REVOKED` for both `certificate` and `badge` previews/downloads (and sets `badgeEmbedHtml = null` in portal responses, disabling embedded badge `<img>` tags), while `GET /api/public/credentials/:id` continues returning `200` with `status: "REVOKED"`.
- **Custom-Domain Isolation & Private Design Protection:** `GET /api/public/orgs/:orgId/logo`, `/api/public/achievements/:id/image`, `/api/public/designs/:id/emblem.png`, `/preview`, and `/download` enforce strict custom-domain organization matching (`404` on mismatch). `GET /api/public/designs/:id/emblem.png` additionally requires `kind === BADGE` and an active issued-credential or active achievement reference (`404` otherwise).
- **HTML & Header Injection Safety:** `emailSubjectTemplate` strips CR/LF chars; `emailIntroText` and `badgeEmbedHtml` attribute values are strictly HTML-escaped and URL-sanitized.
- **GDPR Erasure (`Law #4`):** `PrivacyDsarService` deletes and nulls all 6 artifact keys (`certificatePdfKey`, `certificatePngKey`, `certificateSvgKey`, `badgePngKey`, `badgeSvgKey`, `ogImageKey`) and preserves `achievementId`.

---

## 6. Acceptance Criteria

- `AC-1`: Prisma migration `f030_credentials_designs_and_starters` replaces `CredentialTemplate`/`TemplateFormat` with `DesignTemplate` and `Achievement`, adds `Organization.logoStorageKey`, and updates `IssuedCredential`, `IssuanceBatch`, `RosterPreflight`, `CredentialAnalyticsDaily`, and `LmsCourseRule`; `pnpm run db:generate`, `prisma migrate deploy`, and `pnpm run db:seed` succeed cleanly.
- `AC-2`: All 8 original AGPL-3.0-compatible starter PNGs (4 RGB Certificates including Portrait Diploma + 4 true RGBA transparent Badges, each `<= 500 KB`) are bundled under `libraries/server/src/assets/starters/`, copied to `dist/assets/starters/`, served via `GET /api/designs/starters` and `/preview`, and deterministically auto-tinted by `StarterAssetService` (verified by unit tests decoding & tinting all 8 assets with zero headless browsers).
- `AC-3`: Uploading custom SVG/PNG backgrounds to a `DesignTemplate` uses versioned keys, preserves immutable `kind`, permits `0` overlay elements and transparent canvas for `BADGE`, and renders `type: "logo"` elements cleanly using `org.logoStorageKey` (via `POST /api/orgs/current/branding/logo` + `GET /api/public/orgs/:orgId/logo`, provider-agnostic across local/S3/GCS) or SSRF-safe binary fetch (`SsrfSafeHttpClient.requestBuffer`), skipping gracefully when unset.
- `AC-4`: An `Achievement` linking both a `CERTIFICATE` design and a `BADGE` design issues a single `IssuedCredential` (1 billing quota unit, 1 OB 3.0 signature, 1 status-list bit) whose `renderAndBakeCredentialV2` generates baked `certificate.{pdf,png,svg}`, baked transparent `badge.{png,svg}`, and emblem-enriched `og.png`, while persisting & emitting OB 3.0 `achievement.image` pointing to `GET /api/public/achievements/:id/image`; all baked formats verify via `POST /api/verify/file`.
- `AC-5`: Badge-only Achievements render only baked transparent `badge.{png,svg}` + `og.png` (`certificatePdfKey: null`), `GET /api/public/credentials/:id/download?format=pdf` returns `404`, and `RecipientPortalClient` omits `"PDF Certificate"` while rendering the transparent badge and `"Copy Email Signature / HTML Embed"` (`badgeEmbedHtml` targeting `/api/public/credentials/:id/preview?artifact=badge`).
- `AC-6`: Headless ad-hoc issuance (`POST /v1/credentials` without `achievementId`) works with inline `achievementName`/`achievementDescription` and optional ad-hoc `certificateDesignId`/`badgeDesignId` (defaulting to a built-in Certificate when neither is passed), and `defaultExpiresInDays` applies uniformly across dashboard/B2B/dry-run/batch/roster/LTI paths with `expiresAt: null` override support.
- `AC-7`: Revoking a paired credential returns `409 CREDENTIAL_REVOKED` for both `artifact=certificate` and `artifact=badge` previews/downloads (disabling badge embeds) while keeping `GET /api/public/credentials/:id` (`200 REVOKED`) intact, and GDPR DSAR erasure (`PrivacyDsarService`) deletes & nulls all 6 artifact keys.
- `AC-8`: Existing Temporal workflow files (`*.v1.ts`–`*.v4.ts`) remain immutable with compiling legacy activity shims; new `issueCredentialWorkflowV2`, `reRenderCredentialWorkflowV2`, and `issueBatchWorkflowV5` (with cooperative `cancelBatch` support in `AsyncJobsService`) execute cleanly on live Temporal with zero binary payloads (`Law #7`).
- `AC-9`: Dashboard UX delivers `/designs` (tabs + live Blob-URL brand-tinted Starter Gallery), `/designs/[id]` (Certificate Studio & Badge Studio with checkerboard + `64px`/`160px`/`512px` legibility strip), `/credentials` (inline deliverable creation with zero dead ends), `/credentials/[id]` (tabbed Credential Hub), `/issued` (global ledger with achievement filter), `/settings` (Org Logo upload), adaptive `/c/[id]` (`Certificate | Digital Badge` switcher + HTML embed), and SSR-preserving adaptive `/p/[username]` (`PublicLearnerPortfolioGrid`), built strictly with owned native primitives (`ADR-006`, Law #10).
- `AC-10`: OpenAPI `specs/openapi/v1.openapi.json`, `@credify/sdk` (+ `CertifierCompatClient`), `@credify/react-certificate` (`<Certificate>`, `<Badge>`, `<OrgLogoSlot>`), `@credify/cli`, `QaSeedService`, and MCP tools pass strict MIT boundary checks (`Law #2`), `pnpm run verify`, `pnpm run config:check`, `pnpm run temporal:ping`, `pnpm --filter @credify/commands run qa:seed`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser`.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/backend run build && pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run openapi:types
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-certificate test
pnpm --filter @credify/cli test
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm --filter @credify/commands run qa:seed
pnpm run config:check
pnpm run temporal:ping
pnpm run test:e2e
pnpm run test:e2e:browser
```
