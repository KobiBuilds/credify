---
id: F044
title: Design Studio v2 — Pixel-Accurate Local WYSIWYG, Free Signature Studio, Canvas Ergonomics, Human Date Formats & 24 Categorized Starters
milestone: M13
wedge: W2 / Cloud
license_zone: AGPL-3.0 + MIT
status: approved
depends_on: [F007, F030, F037, F041, F043]
---

# F044 — Design Studio v2: Pixel-Accurate Local WYSIWYG, Free Signature Studio, Canvas Ergonomics, Human Date Formats & 24 Categorized Starters

## 1. Objective & Market Link

Close the #1 Day-1 conversion gap against commercial certificate SaaS competitors by elevating Credify's Design Studio (`/designs/[id]`) into a tactile, zero-paywall visual editor while strictly preserving deterministic zero-Chromium rendering (`CONSTITUTION.md` Law #6, `ADR-003`), owned native UI primitives (`Law #10`, `ADR-006`), zero external CDNs, and **zero Prisma schema migrations**:

1. **Pixel-Accurate Local WYSIWYG Typography (`+2` Classic OFL Fonts):** Bundle static SIL OFL-1.1 `Cinzel` (display serif) and `GreatVibes` (calligraphic script) alongside the 6 existing server fonts, mirror the 5 Latin/certificate OFL font families locally under `apps/frontend/public/fonts/` with `@font-face` declarations, and render live proportionally scaled sample typography directly on the interactive studio canvas (with instant **WYSIWYG ↔ `{{Tags}}`** toggle).
2. **Free Built-In Signature Studio (Zero Feature Tax):** Deliver **Type**, **Draw**, and **Upload** signature creation inside Design Studio with zero paywalls (`Law #3`)—storing Typed signatures as editable native vector `DesignTextElement`s and Drawn signatures as pure-`<path>` sanitized SVGs uploaded via existing `POST /api/designs/assets` (avoiding `<svg><text>` font-embedding issues in `@resvg/resvg-js`).
3. **Modern Canvas Ergonomics & Non-Destructive Live Sample Preview:** Add slim accessible Focus Mode sidebar rail + wider Studio canvas (`max-w-none`), bounded Undo/Redo (`⌘Z`/`⌘⇧Z`), keyboard Arrow nudging (`1px`/`10px`), `Delete`, `⌘D` duplicate, magnetic center/edge snap guides, interactive Layers z-order reordering, full inspector controls (`maxLines`, `direction`, Org Brand color swatches, QR `foregroundColor`/`backgroundColor` pickers with live `>= 4.5:1` WCAG contrast badge), unsaved-changes dirty guard, and an **Editable Live Sample-Data Preview Modal** wired to `PreviewDesignDto.sampleData` without saving to the DB.
4. **Human-Readable UTC Date Formatting & 24 Categorized Starters:** Add optional `dateFormat` (`"iso" | "long" | "short" | "dmy"`) on `DesignTextElement` (defaulting to `"iso"` for 100% backward compatibility) and expand `StarterAssetService` from 8 to **24 categorized auto-tinted starters** across 7 categories (`course`, `certification`, `workshop`, `webinar`, `award`, `event`, `badge`) using 16 programmatic parametric SVG generators rasterized deterministically via `@resvg/resvg-js`.

---

## 2. Explicit Non-Goals

- Adding Prisma schema changes or database migrations (`DesignTemplate.starterKey` is already `String?` and `DesignTextElement.dateFormat` lives in existing `DesignTemplate.elementsJson`).
- Custom tenant font uploads (`org_font:*` upload UI/storage — deferred to `F050` alongside multi-page credentials and dynamic remote images).
- Dynamic remote image fetching (`DesignImageElement.source = "binding"` runtime rendering — deferred to `F050`).
- Multi-page credential packets (`AchievementDesignAttachment` UI — deferred to `F050`).
- Third-party canvas/editor libraries (Fabric.js, Konva, Polotno, Radix, Shadcn) or external font CDNs (`Law #10` / `ADR-003`).
- Batch Studio, Issued Detail Drawer, Analytics, `⌘K` Command Palette, or Recipient Portal updates (tracked in `F045`).

---

## 3. Data Model & Migrations

None. Reuses existing `DesignTemplate` (`starterKey String?`, `elementsJson Json`) and `StorageObjectStat` models with explicit Prisma `select` projections (`CONSTITUTION.md` Law #4). Omitting `dateFormat` on existing persisted `DesignTextElement` JSON objects resolves to `"iso"` (`YYYY-MM-DD`), guaranteeing zero drift for existing credentials, snapshots, and golden render tests.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Bundled OFL-1.1 Fonts & Local Browser `@font-face`
- **Server Bundled Fonts (`libraries/server/src/assets/fonts/` & `font-registry.service.ts`):**
  - Bundle **static (non-variable)** TTF binaries `Cinzel-Regular.ttf`, `Cinzel-Bold.ttf`, and `GreatVibes-Regular.ttf` under `libraries/server/src/assets/fonts/`, add SIL OFL-1.1 copyright/attribution entries to `libraries/server/src/assets/fonts/OFL.txt`, and verify `libraries/server/scripts/copy-assets.mjs` copies them into `dist/assets/fonts/`.
  - Extend `BuiltInDesignFontFamily` and `ALL_DESIGN_FONT_FAMILIES` in `libraries/helpers/src/contracts/designs.contracts.ts` (re-exported via `libraries/helpers/src/index.ts`, `libraries/react-shared/src/api/types.ts`, and `libraries/react-shared/src/index.ts`) to include `"Cinzel"` and `"GreatVibes"` (8 built-in families total).
  - Register `{ name: "Cinzel", fileName: "Cinzel-Regular.ttf", weight: 400 }`, `{ name: "Cinzel", fileName: "Cinzel-Bold.ttf", weight: 700 }`, and `{ name: "GreatVibes", fileName: "GreatVibes-Regular.ttf", weight: 400 }` in `FONT_SPECS` (`font-registry.service.ts`).
  - **Single-Weight Satori Safety (`resolveEffectiveFontWeight`):** Export `resolveEffectiveFontWeight(fontFamily: DesignFontFamily, requestedWeight: number): 400 | 700` in `@credify/helpers` (re-exported via `@credify/react-shared` so browser WYSIWYG and Satori match identically without faux-bold synthesis). For single-weight bundled fonts (`"GreatVibes"` and `"NotoSansCJK"`), return `400`; for all other families, clamp weights `< 600` to `400` and `>= 600` to `700`. In `CredentialRenderService`, invoke `resolveEffectiveFontWeight` on the **script-detected** `typography.fontFamily` returned by `FontRegistryService.detectTypographyForText(...)` (not the raw `element.fontFamily`, so CJK text inside `Cinzel` safely clamps to `400` and unregistered `org_font:*` falls back to `NotoSans`).
  - **OpenAPI & MIT SDK Sync:** In `apps/backend/src/openapi/v1-openapi.builder.ts`, replace **only the `enum` array inside the first `anyOf` branch** of `DESIGN_TEXT_ELEMENT_SCHEMA.properties.fontFamily` with `[...ALL_DESIGN_FONT_FAMILIES]` while preserving the second `{ type: "string", pattern: "^org_font:[a-z0-9_-]{4,64}$" }` branch (`ADR-012`); sync `"Cinzel"` and `"GreatVibes"` into standalone MIT `CertificateFontFamily` in `sdks/react-certificate/src/index.tsx` (preserving strict MIT isolation per `Law #2`).
- **Frontend Local `@font-face` (`apps/frontend/public/fonts/` & `apps/frontend/src/app/globals.css`):**
  - Place the 5 Latin/certificate OFL font families (`NotoSans-{Regular,Bold}.ttf`, `NotoSerif-{Regular,Bold}.ttf`, `DancingScript-{Regular,Bold}.otf`, `Cinzel-{Regular,Bold}.ttf`, `GreatVibes-Regular.ttf`, plus `OFL.txt`) in `apps/frontend/public/fonts/` (served strictly from `'self'` — zero external CDNs).
  - Declare `@font-face` rules for `CredifyNotoSans`, `CredifyNotoSerif`, `CredifyDancingScript`, `CredifyCinzel`, and `CredifyGreatVibes` in `apps/frontend/src/app/globals.css` with `font-display: swap`, using `format("opentype")` for `DancingScript-{Regular,Bold}.otf` and `format("truetype")` for `.ttf` files. (The 3 non-Latin script fonts — `NotoSansGeorgian`, `NotoSansArabic`, `NotoSansCJK` — continue rendering via OS script fallbacks in the browser Typography tab & canvas while Satori uses the bundled server fonts.)
  - Add `Cache-Control: public, max-age=31536000, immutable` for `/fonts/:path*` in `apps/frontend/next.config.ts`.

### 4.2 Human-Readable UTC Date Formatting & Shared Text-Fitting Helpers (`@credify/helpers`)
- **Pure Shared Helpers (`libraries/helpers` — zero framework imports, consumed by both `@credify/server` and `apps/frontend` per `ARCHITECTURE.md` §2):**
  - Export `export type DesignDateFormat = "iso" | "long" | "short" | "dmy"` and `export const ALL_DESIGN_DATE_FORMATS = ["iso", "long", "short", "dmy"] as const` in `libraries/helpers/src/contracts/designs.contracts.ts`, re-exported from `libraries/helpers/src/index.ts`, `libraries/react-shared/src/api/types.ts`, and `libraries/react-shared/src/index.ts`.
  - Add optional `dateFormat?: DesignDateFormat` to `DesignTextElement`.
  - Export pure deterministic `formatRenderDate(value: Date | string | null | undefined, format: DesignDateFormat = "iso"): string` in `libraries/helpers/src/utils/design-render.util.ts` (re-exported via `@credify/helpers` and `@credify/react-shared`) using UTC calendar getters (`getUTCFullYear`, `getUTCMonth`, `getUTCDate`) and fixed English month name arrays (zero OS ICU or host-timezone variance):
    - `"iso"` (default when omitted; zero-padded month & day): `2026-01-05`
    - `"long"` (unpadded day): `January 5, 2026`
    - `"short"` (unpadded day): `Jan 5, 2026`
    - `"dmy"` (unpadded day): `5 Jan 2026`
  - Also export pure `fitDesignTextToBox(text, element, isWideScript)` (matching `CredentialRenderService.fitTextToBox`) from `libraries/helpers/src/utils/design-render.util.ts` so both `CredentialRenderService` and the `apps/frontend` WYSIWYG canvas share a single deterministic auto-shrink implementation without importing `@credify/server`. Keep `fitTextToBox` exported from `credential-render.service.ts` and `libraries/server/src/index.ts` (delegating to `fitDesignTextToBox`) for full backward compatibility.
- **Server Validation, Rendering & Batch Preflight Parity:**
  - In `DesignsService.validateDesignElements`, validate that when `el.dateFormat !== undefined`, it is in `ALL_DESIGN_DATE_FORMATS` — otherwise throw `new BadRequestException({ code: "INVALID_DESIGN_DATE_FORMAT", message: ... })`.
  - Update `resolveTemplateBinding(binding: string, data: CredentialRenderData, dateFormat: DesignDateFormat = "iso")` in `libraries/server/src/rendering/credential-render.service.ts` to delegate to `@credify/helpers`'s `formatRenderDate` for `{{issued_at}}`, `{{valid_from}}`, and `{{expires_at}}`.
  - Forward `element.dateFormat` in **both** `CredentialRenderService.renderBaseSvg` **and** `CredentialRenderService.evaluateLayoutWarnings` (so `RosterPreflightService` batch overflow checks reflect expanded `"long"` date widths accurately).
- **OpenAPI & MIT `@credify/react-certificate` Parity:**
  - Document optional `dateFormat` (`enum: [...ALL_DESIGN_DATE_FORMATS]`) on `DesignTextElement` in `apps/backend/src/openapi/v1-openapi.builder.ts`.
  - In MIT `sdks/react-certificate/src/index.tsx` (strictly standalone, zero `@credify/helpers` or `@credify/server` imports per `Law #2`): export `DesignDateFormat` and `ALL_DESIGN_DATE_FORMATS`, add `dateFormat?: DesignDateFormat` to `CompiledTextElement`, `TextFieldProps`, and `AutoShrinkTextProps`, validate and emit `dateFormat` inside `collectElements()`, and add both camelCase and snake_case aliases (`credential.validFrom`, `credential.valid_from`, `valid_from` → `valid_from`; `credential.expiresAt`, `credential.expires_at`, `expires_at` → `expires_at`; `credential.publicCode`, `credential.public_code`, `public_code` → `public_code`) to `DOT_TO_SNAKE_BINDINGS`.

### 4.3 24 Categorized Auto-Tinted Starters (`StarterAssetService`, OpenAPI & `/try` Playground)
- **Category Contract & Re-Exports:**
  - Export `export type DesignStarterCategory = "course" | "certification" | "workshop" | "webinar" | "award" | "event" | "badge"` and `ALL_DESIGN_STARTER_CATEGORIES` in `libraries/helpers/src/contracts/designs.contracts.ts` (re-exported via `libraries/helpers/src/index.ts`, `libraries/react-shared/src/api/types.ts`, and `libraries/react-shared/src/index.ts`).
  - Add `category: DesignStarterCategory` to `DesignStarterCatalogItemDto`.
  - Update `V1_DTO_SCHEMA_OVERRIDES.DesignStarterCatalogItemDto` in `apps/backend/src/openapi/v1-openapi.builder.ts` to declare `category: { type: "string", enum: [...ALL_DESIGN_STARTER_CATEGORIES] }` and include `"category"` in `required`. Category filtering is performed client-side over the bounded 24-item catalog (no new query parameter on `GET /api/(v1/)?designs/starters`, keeping existing caches and contracts stable).
- **Discriminated `StarterDefinition` Architecture (Zero Runtime Crash on `loadRawStarterPng` or `structuredClone`):**
  - Refactor `StarterDefinition` in `libraries/server/src/rendering/starter-asset.service.ts` into a strict discriminated union:
    - `source: "png"` (`fileName: string`, `tintRule: StarterTintRule`) for the 8 legacy PNG starters.
    - `source: "svg"` (`renderSvg: (accentHex: string) => string`) for the 16 new programmatic SVG starters.
  - Add a dedicated `toCatalogItem(def: StarterDefinition): DesignStarterCatalogItemDto` mapper used by both `listCatalog()` and `getStarterDefinition()` that explicitly omits `source`, `fileName`, `tintRule`, and `renderSvg` before `structuredClone` (preventing `DataCloneError` on function properties and preventing `source` leakage onto DTOs).
  - Inside `StarterAssetService.loadRawStarterPng(key)`:
    - For `source: "png"`: read `fileName` from `startersDir` into `rawCache` (unchanged byte-identical behavior).
    - For `source: "svg"`: invoke `def.renderSvg(def.defaultAccentColorHex)` and rasterize deterministically via `@resvg/resvg-js` (`new Resvg(svg, { fitTo: { mode: "width", value: def.widthPx } }).render().asPng()`) into `rawCache` — ensuring `tintMode: "ORIGINAL"` (or orgs with no `brandPrimaryColor`) and any raw loader work identically for all 24 starters!
  - Inside `StarterAssetService.getStarterPngBuffer(key, options)`:
    - For `source: "svg"` with an `effectiveHex`: rasterize `def.renderSvg(effectiveHex)` directly via `Resvg` into `tintedCache` (raised to `MAX_TINT_CACHE_ENTRIES = 192` to avoid 3-org thrashing across 24 starters) or `playgroundTintedCache` (max 32) — skipping pixel recoloring completely.
    - Note PNG colorType: the 8 legacy PNG starters remain untouched (`colorType: 2` for legacy certs, `colorType: 6` for legacy badges), while the 16 programmatic SVG starters emit 8-bit RGBA (`colorType: 6`) via `Resvg` (with opaque corners on certificates and transparent corners `alpha === 0` + opaque center `alpha > 200` on badges).
  - **Bounded Thumbnail Rasterization & Lazy Loading:**
    - Add `StarterAssetService.getStarterThumbnailPngBuffer(key, options?)` (rasterizing `source: "svg"` starters at bounded `480px` width into a dedicated `thumbnailCache`, max 64 entries) used by `PlaygroundService.getStarterThumbnail(key)` and optionally when `GET /api/designs/starters/:key/preview?thumb=true` is requested by `<StarterPreviewImage>`.
    - Update `<StarterPreviewImage>` (`apps/frontend/src/components/starter-preview-image.tsx`) to use `IntersectionObserver` lazy loading + `?thumb=true` for gallery cards so opening `/designs` → Starter Gallery never triggers 24 simultaneous full-resolution (`1684px`) rasterizations.
  - **Defense-in-Depth SVG Generator Safety & Tint Test Invariant:** Every `renderSvg(accentHex)` validates `accentHex` against `BRAND_HEX_COLOR_REGEX` (falling back to `def.defaultAccentColorHex`), emits rich pure vector geometry only (zero `<text>`, zero external URIs, zero `<script>`/`on*`), uses a `defaultAccentColorHex` distinct from `#dc2626` (so `starter-asset.service.spec.ts` tint-difference assertions pass cleanly), and is unit-tested against `assertSafeSvgPayload(..., { blockExternalUris: true })`.
- **Exact 24-Starter Catalog (8 Legacy PNGs + 16 New Programmatic SVGs):**
  - **Legacy PNG Starters (8 — unchanged PNG bytes & tint rules, explicit `category` added):**
    - Certificates (4): `cert_classic_academic` (`certification`), `cert_modern_minimal` (`course`), `cert_executive_dark` (`award`), `cert_portrait_diploma` (`certification`).
    - Badges (4, `transparentBg: true`, `1024×1024`): `badge_tech_hex` (`badge`), `badge_academic_seal` (`badge`), `badge_crest_shield` (`badge`), `badge_ribbon_medallion` (`badge`).
  - **New Programmatic SVG Starters (16):**
    - Certificates (12): `cert_course_swiss_grid` (`course`, `A4_LANDSCAPE`), `cert_course_ribbon_header` (`course`, `LETTER_LANDSCAPE`), `cert_certification_guilloche` (`certification`, `A4_LANDSCAPE`), `cert_certification_letter_formal` (`certification`, `LETTER_LANDSCAPE`), `cert_certification_obsidian_gold` (`certification`, `A4_LANDSCAPE`), `cert_workshop_geometric_band` (`workshop`, `A4_LANDSCAPE`), `cert_workshop_studio_clean` (`workshop`, `LETTER_LANDSCAPE`), `cert_webinar_gradient_frame` (`webinar`, `A4_LANDSCAPE`), `cert_webinar_spotlight_dark` (`webinar`, `A4_LANDSCAPE`), `cert_award_laurel_crest` (`award`, `A4_PORTRAIT`), `cert_event_summit_modern` (`event`, `A4_LANDSCAPE`), `cert_event_conference_portrait` (`event`, `A4_PORTRAIT`).
    - Badges (4, `transparentBg: true`, `BADGE_SQUARE` `1024×1024`, category `"badge"`): `badge_course_laurel`, `badge_workshop_diamond`, `badge_award_starburst`, `badge_event_octagon`.
  - Sync all 24 keys into `ALL_DESIGN_STARTER_KEYS` in `@credify/helpers` and MIT `@credify/react-certificate` (and sync automatically into `specs/openapi/v1.openapi.json` and `sdks/sdk/src/generated/v1-openapi.ts` via `openapi:export` + `openapi:types`).
  - Update the 4 existing tests hardcoding `8` starters (`starter-asset.service.spec.ts` [also accounting for vector PNG byte floor / RGBA `colorType: 6`], `f037-playground-activation.spec.ts`, `templates-baking.e2e.spec.ts`, `f037-plg-playground-and-activation.e2e.spec.ts`) and update hardcoded `"8 curated ..."` UI copy to `"24"` across `/try`, `/designs`, and `/`.

### 4.4 Preview DTO Validation, Free Signature Studio & Design Studio v2 Frontend (`apps/frontend`, `libraries/server`)
- **Preview DTO Backward-Compatible Validation (`libraries/server/src/dtos/designs/preview-design.dto.ts` & `designs.service.ts`):**
  - Keep `@IsOptional() @IsObject()` on `PreviewDesignDto.sampleData` (preserving OpenAPI `additionalProperties: true` backward compatibility under global `ValidationPipe({ forbidNonWhitelisted: true })`) and extend its TypeScript shape with optional `issuedAt?: string`.
  - Inside `DesignsService.previewDesign`, validate `sampleData.issuedAt`, `sampleData.validFrom`, and `sampleData.expiresAt`: omit/blank strings (`""` / whitespace) fall back cleanly to defaults (`now` / `defaultExpiresAt`), while non-empty non-string values or invalid calendar dates (including rollovers such as `"2026-02-30"`) throw `400 BadRequestException`.
  - On the frontend, omit blank optional fields from `sampleData` before calling `POST /api/designs/:id/preview`.
- **DashboardShell Focus Mode (`apps/frontend/src/components/dashboard-shell.tsx`):**
  - On `/designs/[id]`, enable desktop Focus Mode by default: render the desktop sidebar as a **slim accessible icon rail (`w-14`, tightened `px-2 py-4` padding, hiding Org/Workspace `<Select>` pickers while collapsed)** keeping all `nav[aria-label="Main navigation"]` links mounted with accessible `aria-label` / `sr-only` labels; add a `data-testid="sidebar-focus-toggle"` button to expand/collapse; automatically exit collapsed mode when navigating off `/designs/[id]`; and widen `<main>` (`max-w-none`) on `/designs/[id]` so the 3-pane Studio utilizes the reclaimed horizontal space.
- **Design Studio v2 Layout, State Hydration & Interactive Ergonomics (`apps/frontend/src/app/(dashboard)/designs/[id]/page.tsx`):**
  - **Responsive Stacking & Preserved Landmarks:** 3-pane desktop layout (Left Tool Rail + Interactive Canvas + Right Property Inspector) stacking cleanly at `390×844` mobile with zero horizontal overflow (`visual-a11y.e2e.spec.ts`). Preserve `data-testid="badge-legibility-strip"` (64px / 160px / 512px) below the Badge Studio canvas (`milestone1.e2e.spec.ts:69`), and keep Design Settings (`Design name`, `Description`, `Brand Tint`, custom background upload) reachable in the studio header/inspector even when an overlay element is selected (`milestone10-f041.e2e.spec.ts:93`).
  - **Safe Hydration & Normalized Dirty Guard:** Hydrate local studio state only when `design.id` or `design.updatedAt` changes (when `!isDirty` or immediately post-save) so SWR window-focus revalidation never wipes unsaved edits or Undo/Redo history. Compute `isDirty` by comparing normalized persisted fields (`accentColorHex` normalized as `tintMode === "CUSTOM" ? accentColorHex.trim().toUpperCase() : null`) against last saved server state so untouched designs never falsely trigger `beforeunload`.
  - **Proportionally Scaled WYSIWYG ↔ `{{Tags}}` Canvas:** Measure rendered canvas width via `ResizeObserver` on `canvasRef` (`canvasScale = renderedCanvasWidth / design.widthPx`) and multiply `fitDesignTextToBox(...)` logical pixel sizes by `canvasScale` (with `resolveEffectiveFontWeight` + local `@font-face` `Credify*` families + `formatRenderDate`) so WYSIWYG typography renders at exact proportional scale across desktop and mobile without oversized clipping; toggling to `{{Tags}}` displays wireframe bounding boxes and raw merge tags.
  - **Left Studio Tool Rail (5 Tabs; `Elements` active by default):**
    1. *Elements & Bindings (Default):* Preserve exact button labels `"Text"` (`Add Text` / Heading / Body), `"QR Code"`, `"Org Logo"`, Image/Seal upload (`data-testid="upload-image-layer-input"` → `POST /api/designs/assets`), and quick-insert binding chips preserving exact accessible labels including `"Public Code"` (`{{recipient_name}}`, `{{achievement_name}}`, `{{achievement_description}}`, `{{issuer_name}}`, `{{issued_at}}`, `{{valid_from}}`, `{{expires_at}}`, `{{public_code}}`, `{{credential_id}}`, `{{custom.credits}}`).
    2. *Starters:* Strictly scoped to **`starter.kind === design.kind`** (`DesignTemplate.kind` is immutable after creation — Certificate Studio shows `All` + the 6 certificate categories; Badge Studio shows the 8 badge starters). Clicking a starter performs a single undoable swap updating local `starterKey`, `preset`, `widthPx`, `heightPx`, and `transparentBg`, clamping overlay element coordinates/sizes within the new canvas bounds (with an optional `"Reset layout to starter defaults"` action), and forwards `widthPx`/`heightPx` in `PreviewDesignDto.draft` and `preset`/`widthPx`/`heightPx` in `UpdateDesignDto`.
    3. *Signatures (Free — Law #3):*
       - **Type tab:** Enter signer name, preview in `GreatVibes`, `DancingScript`, and `NotoSerif` + ink color picker, and insert as an editable native vector `DesignTextElement` (zero storage cost, zero `<svg><text>` `resvg` font-missing risk).
       - **Draw tab:** Owned native HTML `<canvas>` freehand signature pad (`touch-action: none`, handling both multi-point drags and single-point dot taps cleanly; `Clear`, ink color picker, disabled Insert button when zero strokes drawn) serializing captured strokes into a strict pure-`<path>` SVG using presentation attributes ONLY:
         `<svg xmlns="http://www.w3.org/2000/svg" width="W" height="H" viewBox="0 0 W H"><path d="..." fill="none" stroke="#RRGGBB" stroke-width="..." stroke-linecap="round" stroke-linejoin="round" /></svg>`
         (zero `style="..."`, zero `<style>`, zero `<text>`, zero external URIs), uploaded via existing `POST /api/designs/assets` (`image/svg+xml`) and inserted as a `DesignImageElement`.
       - **Upload tab:** Upload transparent PNG/JPEG/WebP/sanitized SVG signature via existing `POST /api/designs/assets`.
    4. *Layers:* Ordered stack (topmost rendered layer first) with click-to-select, **Move Up / Move Down** (reordering `elements[]` deterministically to control Satori render z-order), client-side **Lock / Unlock** (strictly in-memory editor state — never persisted in `elementsJson` and never flipping `isDirty`), **Duplicate**, and **Delete**.
    5. *Typography:* Visual specimen list of all 8 bundled OFL fonts (5 Latin/certificate fonts rendered via local `@font-face`, 3 non-Latin scripts rendered via system script fallbacks).
  - **Canvas Shortcuts & Undo/Redo Invariants:**
    - Bounded **Undo / Redo** stack (`max 50` snapshots): push **at most 1 snapshot per completed pointer drag/resize** (on drag start/commit, never per `pointermove` pixel).
    - Shortcuts: `⌘Z`/`Ctrl+Z` (Undo), `⌘⇧Z`/`Ctrl+Shift+Z` (Redo), `Arrow` nudge (`1px`; `Shift+Arrow` `10px`), `Delete`/`Backspace` (delete unlocked layer), `⌘D`/`Ctrl+D` (duplicate). **Suppress all canvas shortcuts** whenever focus is inside `<input>`, `<textarea>`, `<select>`, or whenever any `<dialog open>` modal is active!
    - **Magnetic Center & Edge Snap Guides:** Toggleable (`Snap: ON` default); snaps dragged layer center/edges within `±8px` of canvas center-X / center-Y and renders crisp alignment guide lines.
    - **Floating Quick-Action Bar:** `Center H`, `Bring Forward`, `Send Backward`, `Duplicate`, `Lock/Unlock`, `Delete`.
  - **Complete Contextual Inspector:**
    - *Text:* Binding input, Font Family (all 8 built-ins), Weight `<Select>` (`"400"` / `"700"`, normalizing legacy `500` → `400` and `600` → `700`, with informational clamping hint when `GreatVibes` or `NotoSansCJK` is active), `minFontSize`, `maxFontSize`, `maxLines` (`1`–`6`), `align`, `direction` (`auto`/`ltr`/`rtl`), **`dateFormat`** `<Select>` (shown whenever binding references `issued_at`/`valid_from`/`expires_at`), `<input type="color">` + hex input + **Org Brand Color Swatches**.
    - *QR:* `foregroundColor` & `backgroundColor` color pickers + live WCAG contrast ratio badge using `@credify/helpers` `computeContrastRatio` (`>= 4.5:1` PASS vs. `< 4.5:1` FAIL warning matching `F043` `QR_LOW_CONTRAST`).
    - *Image:* Replace image upload button, `objectFit`, and expandable `<details>` *Advanced (Storage Key)* disclosure.
  - **Editable Live Sample-Data Preview Modal (`data-testid="render-design-preview-button"` → `<Dialog>` with `data-testid="design-preview-output"`):**
    - Calls `POST /api/designs/:id/preview` with `{ format, draft, sampleData }` (zero DB mutation!).
    - Format tabs: `PNG` / `SVG` / `PDF` for `CERTIFICATE` designs; **`PNG` / `SVG` only** when `design.kind === "BADGE"` (matching `designs.service.ts` `400` rejection of badge PDFs).
    - Editable inputs for `recipientName`, `achievementName`, `achievementDescription`, `issuerName`, `issuedAt`, `publicCode`, `validFrom`, `expiresAt`, a 1-click **"Stress-Test Long Name"** button, overflow warning badges, and **"Reset Defaults"**.
    - Update `apps/frontend/test/e2e/milestone1.e2e.spec.ts` (closing the Preview `<Dialog>` before clicking sidebar navigation links) and `milestone10-f041.e2e.spec.ts` (closing the Preview `<Dialog>` / handling dirty reload cleanly).
- **Designs Library (`/designs`) & Public Playground (`/try`):**
  - On `/designs` Starter Gallery tab: replace the legacy 3-button `starterFilter` with clean `All` + 7 category pills (`Course`, `Certification`, `Workshop`, `Webinar`, `Award`, `Event`, `Badge`), eliminating impossible filter combinations (`Certificates` + `Badge`).
  - On `/try` (`apps/frontend/src/components/try-playground-client.tsx`): preserve `try-tab-certificate`, `try-tab-badge`, `try-badge-fields-note`, and `try-starter-cert_classic_academic` (`milestone8-f037.e2e.spec.ts:25-33`), render certificate category filter pills beneath the `Certificates` tab inside a bounded scrollable starter grid (`max-h-72 overflow-y-auto`), and update `"8 curated"` copy to `"24"`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Drawn SVG Sanitization & Quota Enforcement:** Drawn signature SVGs uploaded via `POST /api/designs/assets` pass through `UploadDesignAssetDto` size validation (`<= 3 MiB`), `assertSafeSvgPayload(..., { blockExternalUris: true })` (`libraries/server/src/providers/storage/storage-validation.util.ts`, blocking `<script>`, `on*`, `javascript:`, `<foreignObject>`, and external URIs), tenant-scoped path `public/designs/${orgId}/assets/${uuid}.svg`, and `OrgStorageAccountingService` atomic quota accounting. Served via `GET /api/public/designs/assets/:orgId/:fileName` with `Content-Security-Policy: default-src 'none'; img-src 'self' data:; sandbox` (presentation attributes only on drawn `<path>`s ensure full CSP compliance).
- **No External Font CDNs:** All browser `@font-face` files are served locally from `/fonts/*` (`'self'`), preserving strict CSP and full air-gapped self-host compatibility (`Law #3` & `Law #10`).
- **Deterministic UTC Date Formatting:** `formatRenderDate` never depends on host timezone or OS ICU data, ensuring identical outputs across macOS dev, Linux Docker containers, CI, and Playwright visual snapshots.
- **Snapshot & Golden Render Preservation:** Existing 8 PNG starters and existing designs omitting `dateFormat` render byte-for-byte identically to pre-`F044`.
- **Native UI & Accessibility (`Law #10`):** Zero third-party UI kits; slim Focus Mode icon rail preserves `nav[aria-label="Main navigation"]` landmarks; mobile `390×844` stacks cleanly with zero horizontal overflow; passes `axe-core` WCAG 2.1 AA in Light and Dark themes.

---

## 6. Acceptance Criteria

- `AC-1` **(Fonts, Weight Clamping & Local `@font-face`):** Static `Cinzel` (`400`/`700`) and `GreatVibes` (`400`) TTFs bundle into `libraries/server/dist/assets/fonts/` with SIL OFL-1.1 attribution in `OFL.txt`; `resolveEffectiveFontWeight` runs on script-detected `typography.fontFamily` (clamping `GreatVibes` and `NotoSansCJK` to `400` in both Satori and browser WYSIWYG); `"Cinzel"` & `"GreatVibes"` sync into `@credify/react-certificate` & OpenAPI `3.1.0` first `anyOf` branch (preserving `org_font:*` pattern branch) / `@credify/sdk`; Playwright confirms `/fonts/*` loads with `200` + `Cache-Control: public, max-age=31536000, immutable` and zero external font CDN requests.
- `AC-2` **(Human Date Formats & Preflight Parity):** `@credify/helpers` exports `DesignDateFormat`, `ALL_DESIGN_DATE_FORMATS`, `formatRenderDate` (unpadded single-digit days for `long`/`short`/`dmy`, zero-padded `iso`), and `fitDesignTextToBox` (with `fitTextToBox` re-exported from `@credify/server`); `validateDesignElements` rejects invalid `dateFormat` with `400 INVALID_DESIGN_DATE_FORMAT`; `CredentialRenderService` honors `element.dateFormat` in both `renderBaseSvg` and `evaluateLayoutWarnings` (defaulting to `"iso"` when omitted); MIT `@credify/react-certificate` exposes `dateFormat` on `<TextField>`/`<AutoShrinkText>`, validates/emits it in `collectElements()`, and supports both camelCase and snake_case date/publicCode bindings.
- `AC-3` **(24 Categorized Starters, `toCatalogItem`, `loadRawStarterPng` & `/try` Playground):** `GET /api/designs/starters`, `GET /api/v1/designs/starters`, and `GET /api/public/playground/starters` return 24 clean `DesignStarterCatalogItemDto` items (via `toCatalogItem` omitting `source`/`renderSvg`, matching OpenAPI `3.1.0`); `loadRawStarterPng`, `getStarterPngBuffer` (`ORIGINAL`/`ORG_BRAND`/`CUSTOM`), `getStarterThumbnailPngBuffer` (`480px` bounded), and `GET /api/public/playground/starters/:key/thumbnail` succeed for all 16 programmatic SVG starters (unit-tested against `assertSafeSvgPayload`, zero `<text`, distinct non-`#dc2626` default accent, valid `defaultElements`, and transparent corners + opaque center on all 4 new badges) while preserving all 8 legacy PNG starters; `/designs` uses lazy `<StarterPreviewImage>` + category pills and `/try` preserves existing tabs/testids with certificate category pills.
- `AC-4` **(Free Signature Studio):** Typed signatures insert an editable vector `DesignTextElement` in `GreatVibes`/`DancingScript`/`NotoSerif`; Drawn signatures (`touch-action: none`, dot-tap safe) serialize presentation-attribute-only pure-`<path>` SVG uploaded through `POST /api/designs/assets` (button disabled when empty) and render cleanly in both canvas and server Satori PNG/PDF preview; works identically in self-hosted and Cloud modes (`Law #3`).
- `AC-5` **(Canvas Ergonomics, Scaling, Focus Mode, Dirty Guard & Live Sample Preview):** `/designs/[id]` uses slim accessible Focus Mode (`w-14`, `max-w-none`, auto-exiting on navigation off studio), preserves `badge-legibility-strip` and Design Settings accessibility, scales WYSIWYG typography proportionally via `ResizeObserver`, supports WYSIWYG ↔ `{{Tags}}` toggle, 1-snapshot-per-drag Undo/Redo (`⌘Z`/`⌘⇧Z`), keyboard nudging (suppressed in inputs & open `<dialog>`s), Center snap guides, Layers z-order reordering, kind-scoped starter swapping (clamping bounds on preset change), `maxLines`/`direction`/`dateFormat` & QR WCAG contrast pickers (`>= 4.5:1`), client-only Lock/Unlock, SWR-safe normalized dirty guard, and the non-destructive Editable Live Sample Preview modal (hiding `PDF` for Badges, validating `issuedAt`/`validFrom`/`expiresAt` strictly, and zero DB mutation).
- `AC-6` **(Mechanical, OpenAPI, SDK & E2E Gates):** All commands in §7 pass with zero OpenAPI drift, zero console errors, zero horizontal overflow at `390×844`, and zero `axe-core` critical/serious violations across Light and Dark themes.

---

## 7. Verification Plan

```bash
pnpm --filter @credify/helpers run build
pnpm --filter @credify/server run build
pnpm --filter @credify/backend run build
pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run openapi:types
pnpm --filter @credify/backend run openapi:export -- --check
pnpm run verify
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-certificate test
pnpm run test:e2e
ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser
```
