---
id: F041
title: Day-1 UX Polish — Resend Claim Email, Issued Detail Drawer, Design Studio Fixes, Funnel/Billing Honesty & Brand Kit IA
milestone: M10
wedge: W2 / Cloud
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F007, F009, F010, F011, F030, F034, F037, F038, F039, F040]
---

# F041 — Day-1 UX Polish: Resend Claim Email, Issued Detail Drawer, Design Studio Fixes, Funnel/Billing Honesty & Brand Kit IA

## 1. Objective & Market Link

Eliminate verified broken features, conversion leaks, and commercial-clarity gaps ahead of public `v1.0.0` Cloud launch while keeping all UI strictly native (`libraries/react-shared`, `CONSTITUTION.md` Law #10) and avoiding post-launch feature creep (`ADR-011`):

1. **Resend Claim Email & Issued Ledger Essentials:** Add `POST /api/credentials/:id/resend-email` and `POST /api/v1/credentials/:id/resend-email`, enable retrying failed `RECIPIENT_EMAIL` async jobs via `F040`'s detached `sendCredentialEmailWorkflowV1`, add an **Issued Detail Drawer** on `/issued` exposing delivery/claim timestamps, `Resend Email`, `Re-render`, and full `Patch` (`recipientEmail`, `expiresAt`, `recipientName`, `achievementName`), fix Claim Email Preview copy mismatch, support `{{recipient_name}}` / `{{achievement_name}}` / `{{issuer_name}}` / `{{public_code}}` in `emailIntroText`, and add a Sample CSV download on `/batch`.
2. **Design Studio Critical Fixes:** Replace the broken hardcoded `seal.png` Image layer with a real quota-accounted overlay asset uploader (`POST /api/designs/assets` + `/api/v1/designs/assets`), render uploaded image thumbnails live on the canvas, allow non-destructive draft previews in `POST /api/designs/:id/preview` without overwriting the live DB design, strip both self-closing and paired placeholder `<rect id="qr|logo|field:...">` elements in `SvgTemplateImporter`, bundle SIL OFL-1.1 Serif (`NotoSerif`) and Script (`DancingScript`) fonts in `FontRegistryService`, expose `fontWeight` + color picker in the inspector, and add `{{expires_at}}`, `{{valid_from}}`, and `{{public_code}}` bindings across `CredentialRenderData` and all callers.
3. **Funnel, Billing Honesty & Viral Portal Polish:** Render OAuth/Social sign-up buttons on `/register` (closing the `/try → /register` drop-off), let `quickIssueSelf` reuse an existing Badge design if no Certificate exists, display `plan.entitlements` + key quotas on `/billing` cards while omitting misleading per-org `sso` from Cloud UI cards (keeping backend `CloudEntitlementKey` schema backwards-compatible), link `402` toasts to `/billing`, wire LinkedIn Feed / X / Email share + luminance-safe button contrast + grouped mobile actions + rich-clipboard badge copy on `/c/[id]`, and remove developer jargon from `/backpack`.
4. **Sidebar IA & Brand Kit Consolidation:** Reorganize `DashboardShell` into clear top-level sections (*Issuance*, *Organization*, *Developers*) preserving `LMS (LTI 1.3)` and `adminOnly` gates instead of collapsing Brand, Domains, Team, and Billing under "Advanced Settings", and unify the split Brand Kit currently duplicated across `/settings` and `/domains`.

---

## 2. Explicit Non-Goals

- Adding Prisma schema changes or new migrations (zero schema changes required).
- Building full Undo/Redo canvas history, snap-to-grid guides, layer drag-reordering, custom user font uploads, or multi-page PDF transcripts (post-launch V1.2).
- Automated lifecycle email crons (unclaimed reminders, expiry warnings), rich HTML block email studio, or PDF email attachments (post-launch V1.1).
- Bulk multi-select actions on `/issued`, public issuer catalog pages, portal/email i18n, per-org SAML/OIDC SSO, SCIM 2.0, admin MFA, custom RBAC role builder, or Pathways (post-launch V1.1–V2.0).

---

## 3. Data Model & Migrations

None. Reuses existing `DesignTemplate`, `IssuedCredential`, `Organization`, `AsyncJob`, `StorageObjectStat`, and `EmailSuppression` models with explicit Prisma `select` projections (`CONSTITUTION.md` Law #4).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Resend Claim Email & Job Retry
- **`POST /api/credentials/:id/resend-email`** (Dashboard, `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `@RequireWorkspacePermissions("workspace:credentials:write")`, `OrgRateLimitGuard`, `ParseEntityIdPipe("crd")`) and **`POST /api/v1/credentials/:id/resend-email`** (B2B v1, `CombinedAuthGuard`, `ScopesGuard`, `@RequireScopes("credentials:write")`, `IdempotencyGuard`, `IdempotencyInterceptor`, `CredifyVersionInterceptor`, `OrgRateLimitGuard`, `ParseEntityIdPipe("crd")`):
  - Rejects `REVOKED`, `SUSPENDED`, `NOT_YET_VALID` (`validFrom > now`), `EXPIRED`, `isTest === true`, or `erasedAt != null` credentials with `409 Conflict` (`CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL`).
  - Checks `EmailVerificationGateService` for session-authenticated human callers (API-key / MCP callers follow existing B2B org email verification rules), and checks `EmailSuppressionRepository.isSuppressed` synchronously — rejecting suppressed recipient addresses with `409 Conflict` (`EMAIL_SUPPRESSED`) rather than silently queuing a doomed job.
  - Creates a `RECIPIENT_EMAIL` `AsyncJob` (or reuses an existing job on retry), dispatches `TemporalClientService.startSendCredentialEmailWorkflow({ organizationId, workspaceId, credentialId, forceResend: true, existingJobId: job.id })` (reusing `F040`'s detached workflow so zero circular DI exists between `AsyncJobsService` and `B2bCredentialsService`), records an `AuditLog` entry (`credential.email_resent`), and returns `202 Accepted` (`{ credentialId, jobId, status: "QUEUED" }`).
- **`B2bCredentialsService.sendCredentialEmail` (`forceResend` & `existingJobId`):**
  - Accept optional `{ forceResend?: boolean; existingJobId?: string | null }`: when `forceResend === true`, allow sending even if the credential was initially issued with `sendRecipientEmail: false` (still refusing `isTest`, `REVOKED`, `SUSPENDED`, `NOT_YET_VALID`, `EXPIRED`, `erasedAt != null`, or suppressed addresses); when `existingJobId` is provided, update that existing `AsyncJob` instead of creating a duplicate row.
- **Async Jobs Retry (`libraries/server/src/domains/jobs/async-jobs.service.ts` & `apps/frontend/src/app/(dashboard)/jobs/page.tsx`):**
  - Support retrying failed `RECIPIENT_EMAIL` jobs in `AsyncJobsService.retryJob` by re-queuing `TemporalClientService.startSendCredentialEmailWorkflow({ ..., forceResend: true, existingJobId: job.id })` (zero circular DI) and include `"RECIPIENT_EMAIL"` in `isRetryableJob` on `/jobs`.
- **Email Copy & Interpolation (`libraries/server/src/domains/b2b/b2b-credentials.service.ts`):**
  - Interpolate `{{recipient_name}}`, `{{achievement_name}}`, `{{issuer_name}}`, and `{{public_code}}` in `emailIntroText` for **both** the HTML `customIntroBlock` (HTML-escaped) and the plain-text `introTextLine` (raw text).
  - Align `apps/frontend/src/app/(dashboard)/credentials/[id]/page.tsx` Claim Email Preview copy identically with the actual HTML sent by `B2bCredentialsService.sendCredentialEmail`, and apply WCAG luminance-safe CTA text color (`getContrastingTextColor(brandPrimaryColor)`) on the CTA button.
- **OpenAPI & SDK:** Document `POST /api/v1/credentials/:id/resend-email` and `POST /api/v1/designs/assets` in `v1-openapi.builder.ts` and expose `credentials.resendEmail(id, options?)` + `designs.uploadAsset(input)` in `@credify/sdk`.

### 4.2 Design Studio Asset Upload, Non-Destructive Preview, SVG Cleanup & Fonts
- **Overlay Image / Signature Asset Upload:**
  - `POST /api/designs/assets` (Dashboard, `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `@RequireWorkspacePermissions("workspace:designs:manage")`, `OrgRateLimitGuard`, covered by existing `/api/designs` `jsonDesign` body parser in `app.bootstrap.ts`) and `POST /api/v1/designs/assets` (`CombinedAuthGuard`, `ScopesGuard`, `@RequireScopes("designs:manage")`, `OrgRateLimitGuard`, covered by existing `/api/v1/designs` `jsonDesign` body parser):
    - Accepts `UploadDesignAssetDto { fileName?: string, mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml", dataBase64: string }`.
    - Validates decoded size (`<= 3 MiB`), verifies binary magic bytes for PNG/JPEG/WebP, or sanitizes SVG via `SvgTemplateImporter` / safe SVG sanitizer (rejecting `<script>`, `on*` event handlers, `javascript:`, and external `<image href>` SSRF).
    - Uploads under `public/designs/${organizationId}/assets/${uuid}.${ext}` via `OrgStorageAccountingService.uploadForOrg` (category `"design_bg"`, enforcing storage quota atomically).
    - Returns `201 Created { storageKey, contentType, sizeBytes, url }` where `url` resolves through `GET /api/public/designs/assets/:orgId/:fileName`.
  - **`GET /api/public/designs/assets/:orgId/:fileName`** (`apps/backend/src/api/designs/public-designs.controller.ts`):
    - Guarded by `AuthRateLimitGuard` (`180 / 60s`), validates `:orgId` via `ParseEntityIdPipe("org")` and `:fileName` strictly against `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|jpeg|webp|svg)$/i` (rejecting path traversal with `404`).
    - Reads bytes via `StorageService.get("public/designs/${orgId}/assets/${fileName}")` (`CONSTITUTION.md` Law #9).
    - Registered in `isCookieFreePublicCorsPath` (`app.bootstrap.ts`) and emits `Cache-Control: public, max-age=31536000, immutable`, `Content-Security-Policy: default-src 'none'; img-src 'self' data:; sandbox`, `X-Content-Type-Options: nosniff`, and `Cross-Origin-Resource-Policy: cross-origin`.
- **Non-Destructive Draft Preview (`POST /api/designs/:id/preview`):**
  - Add strictly `class-validator`-decorated optional `draft?: PreviewDesignDraftDto` (`name?`, `widthPx?`, `heightPx?`, `transparentBg?`, `starterKey?`, `tintMode?`, `accentColorHex?`, `elements?`) to `PreviewDesignDto` (compatible with `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`).
  - Inside `DesignsService.previewDesign`, validate `draft.elements` through `validateDesignElements(draft.elements, organizationId)` (blocking cross-tenant `storageKey` injection), `normalizeTintSettings`, and `starterKey` kind checks, then render using the merged in-memory draft without mutating the persisted `DesignTemplate` row.
- **SVG Placeholder Stripping (`libraries/server/src/rendering/svg-template-importer.ts`):**
  - Strip BOTH self-closing `<rect .../>` and paired `<rect ...>...</rect>` matched placeholders (`id="qr"`, `id="logo"`, `id="field:..."`) from `cleanedSvg`.
- **Bundled SIL OFL-1.1 Fonts & Template Bindings:**
  - Bundle `NotoSerif-Regular.ttf`, `NotoSerif-Bold.ttf`, `DancingScript-Regular.otf`, and `DancingScript-Bold.otf` under `libraries/server/src/assets/fonts/` (with SIL OFL-1.1 attribution in `OFL.txt`, verified copied by `copy-assets.mjs` into `dist/assets/fonts`), and register `"NotoSerif"` and `"DancingScript"` in `DesignFontFamily` (`designs.contracts.ts`) and `FontRegistryService`.
  - Add optional `expiresAt?: string | null`, `validFrom?: string | null`, and `publicCode?: string | null` to `CredentialRenderData` (`credential-render.service.ts`), populate them across all 5 callers (`CredentialArtifactService`, `DesignsService.previewDesign`, `RosterPreflightService`, `B2bCredentialsService.dryRunCredential`, `PlaygroundService`), and resolve `{{expires_at}}`, `{{valid_from}}`, and `{{public_code}}` in `resolveTemplateBinding` (`YYYY-MM-DD` UTC for dates, `""` when null).
  - In `designs/[id]/page.tsx`: expose quick-insert chips for `{{expires_at}}`, `{{valid_from}}`, `{{public_code}}`, expose `fontWeight` (`400` / `700`) and `<input type="color">` paired with hex input, add an Image/Signature file upload button (rendering uploaded assets live via `<img src="...">` on the interactive canvas when the `storageKey` maps to `/api/public/designs/assets/...`), and call `previewDesign` with `draft` without auto-saving.

### 4.3 Funnel, Billing, Portal, React-Shared & IA Surfaces (`apps/frontend`, `libraries/react-shared`, `libraries/helpers`)
- **`@credify/helpers`:** Add `getContrastingTextColor(hexColor?: string | null): "#0f172a" | "#ffffff"` using WCAG 2.1 relative luminance.
- **`@credify/react-shared`:**
  - Add `reRenderCredential`, `resendCredentialEmail`, and `uploadDesignAsset` helpers to `libraries/react-shared/src/api/mutations.ts`.
  - Add optional `action?: { label: string; href: string }` to `ToastInput` / `ToastProvider` (sanitizing `href` to relative `/` paths only) so `402 PLAN_LIMIT_EXCEEDED` / `PLAN_ENTITLEMENT_REQUIRED` error toasts can offer a clickable `"View Billing"` link.
- **`/register` OAuth Buttons (`apps/frontend/src/app/(auth)/register/page.tsx`):** Render configured Google/GitHub/OIDC sign-up buttons using `useAuthProviders()` (mirroring `/login` and preserving `?from=try` / `?returnTo=...`).
- **`WorkspaceActivationService.quickIssueSelf`:** If the workspace already has a `BADGE` design (e.g., created from `/try`) and no `CERTIFICATE` design, reuse that `BADGE` design instead of spawning an unrelated `"Starter Certificate"`.
- **`/billing` Plan Cards & Entitlements (`apps/frontend/src/app/(dashboard)/billing/page.tsx`):**
  - Display `plan.entitlements` (`Remove Credify Branding`, `Custom Email / SMTP / SES`, `Apple & Google Wallets`, `LMS / LTI 1.3`, `MCP / AI Agents`) and key plan limits (`Team Members`, `Workspaces`, `Designs`, `Custom Domains`, `Storage`) on plan comparison cards.
  - Keep `"sso"` in backend `CloudEntitlementKey` / `DEFAULT_CLOUD_ENTITLEMENTS` for backward compatibility, while omitting `"sso"` from Cloud `/billing` plan comparison cards until per-org SSO ships.
  - Filter `visiblePrimaryMetrics` so un-capped (`limit === null`) secondary issuance axes do not clutter the card grid when another issuance axis is capped.
- **Recipient Portal `/c/[id]` (`apps/frontend/src/components/recipient-portal-client.tsx`) & `/backpack`:**
  - Add **Share to LinkedIn Feed**, **Share on X**, and **Share via Email** buttons wired to `recordPublicAnalyticsEvent` using existing `AnalyticsShareChannel` (`"linkedin"`, `"x"`, `"email"`).
  - Organize portal actions into a primary CTA row + compact Download/Share groups on mobile (`390×844`) with zero horizontal overflow.
  - Apply `getContrastingTextColor(brandPrimaryColor)` on primary branded buttons in `(portal)/c/[id]/page.tsx` and claim emails.
  - Add visual badge preview and rich HTML clipboard copy (`ClipboardItem` with `text/html` + `text/plain` fallback) in the Embed dialog.
  - Replace developer jargon (`POST /ims/ob/v3p0/credentials`, `hmacKey`, raw RFC 6901 pointer paths) in `apps/frontend/src/app/(public)/backpack/page.tsx` with plain learner-friendly labels.
- **Dashboard Sidebar IA & Unified Brand Kit (`dashboard-shell.tsx`, `/settings`, `/domains`):**
  - Reorganize sidebar navigation into three clear top-level sections (preserving `adminOnly: true` on `Billing` and `Audit Logs`, and keeping `/integrations/lms` accessible):
    - **Issuance:** `Overview` (`/`), `Credentials` (`/credentials`), `Designs` (`/designs`), `Batch Studio` (`/batch`), `Issued` (`/issued`), `Analytics` (`/analytics`)
    - **Organization:** `Brand & Settings` (`/settings`), `Domains & Email` (`/domains`), `Team` (`/team`), `Billing` (`/billing`, `adminOnly`), `Integrations` (`/integrations`), `LMS (LTI 1.3)` (`/integrations/lms`)
    - **Developers:** `API Keys` (`/api-keys`), `Webhooks` (`/webhooks`), `Jobs` (`/jobs`), `Audit Logs` (`/audit-logs`, `adminOnly`)
  - Update existing Playwright E2E selectors (`app-shell.e2e.spec.ts`, `milestone1.e2e.spec.ts`, `milestone2.e2e.spec.ts`, `milestone8-f037.e2e.spec.ts`) to match the reorganized sidebar sections cleanly.
  - Consolidate all Brand Kit settings (Org Name, Slug, Logo Upload/URL, Favicon URL, Brand Primary Color, Issuer Website, Portal Support Email, Portal Footer Text, LinkedIn Organization ID, Hide Credify Branding) onto `/settings` (`#brand`), and replace the duplicate Brand form on `/domains` with a concise pointer link to `/settings#brand`.
- **Issued Ledger & Batch Polish (`/issued`, `/batch`):**
  - Clicking a row on `/issued` opens a native `<Dialog>` detail drawer showing `publicCode`, `effectiveStatus`, `validFrom`, `expiresAt`, `firstViewedAt`, `claimedAt`, `revision`, `externalId`, and actions: `Resend Claim Email`, `Re-render Artifacts`, `Edit Details` (full patch: `recipientName`, `recipientEmail`, `achievementName`, `expiresAt`), `Suspend`/`Reinstate`, and `Revoke`. Add `"NOT_YET_VALID"` to the status filter dropdown.
  - Add a **Download Sample CSV** button on Step 1 of `/batch`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Overlay Asset Upload Security:** Validates decoded size (`<= 3 MiB`), verifies raster magic bytes, sanitizes SVG (zero `<script>`, `on*`, `javascript:`, or external URI references), stores under tenant-scoped `public/designs/${orgId}/assets/...`, charges `OrgStorageAccountingService`, and serves via `StorageService.get(...)` with `Content-Security-Policy: default-src 'none'; img-src 'self' data:; sandbox`, `X-Content-Type-Options: nosniff`, and `Cross-Origin-Resource-Policy: cross-origin`.
- **Draft Preview Tenant Isolation:** `PreviewDesignDto.draft.elements` MUST run `validateDesignElements(elements, organizationId)` to prevent referencing another tenant's `storageKey`.
- **Resend Email Abuse Protection:** Enforces `OrgRateLimitGuard`, `EmailVerificationGateService`, `EmailSuppression`, and `EmailVelocityRampService`, and never resends for `isTest`, `REVOKED`, `SUSPENDED`, `NOT_YET_VALID`, `EXPIRED`, or erased credentials.
- **Native UI & SSR Env Discipline (`CONSTITUTION.md` Law #10):** Zero third-party UI kits; zero `process.env.NEXT_PUBLIC_*` in client components; all new modals/drawers use owned `@credify/react-shared` primitives and pass `axe-core` WCAG 2.1 AA in both Light and Dark themes.
- **Self-Hosted Parity (`CONSTITUTION.md` Law #3):** All Design Studio fonts/uploads, Resend Email, Issued Detail Drawer, and Portal share controls work identically when `BILLING_ENABLED !== "true"`.

---

## 6. Acceptance Criteria

- **AC-1 (Resend Email & Issued Drawer):** `POST /api/credentials/:id/resend-email` and `POST /api/v1/credentials/:id/resend-email` enqueue claim emails via `sendCredentialEmailWorkflowV1` (passing `forceResend: true` & `existingJobId`) for eligible live `ACTIVE` credentials, reject `isTest`/`REVOKED`/`SUSPENDED`/`NOT_YET_VALID`/`EXPIRED`/erased/suppressed credentials with `409`, enable retrying failed `RECIPIENT_EMAIL` jobs without circular DI, and `/issued` provides a Detail Drawer with `Resend Email`, `Re-render`, full `Patch` (`recipientEmail`/`expiresAt`), and `NOT_YET_VALID` filter.
- **AC-2 (Design Studio Asset Upload, Non-Destructive Preview, SVG Strip & Fonts):** `POST /api/designs/assets` and `POST /api/v1/designs/assets` upload PNG/JPEG/WebP/sanitized SVG (enforcing storage quota and magic bytes/sanitization), serve via `GET /api/public/designs/assets/:orgId/:fileName` (`CORP: cross-origin`, `nosniff`, `sandbox` CSP), and render live on canvas + Satori; `POST /api/designs/:id/preview` with validated `draft` renders without modifying the DB row; `SvgTemplateImporter` strips both self-closing and paired `<rect id="qr|logo|field:...">`; `NotoSerif` and `DancingScript` bundle cleanly into `dist/assets/fonts` and render in Satori; `{{expires_at}}`, `{{valid_from}}`, and `{{public_code}}` resolve across all render callers.
- **AC-3 (Funnel, Billing & Portal Viral Loop):** `/register` displays configured OAuth provider buttons; `quickIssueSelf` reuses an existing Badge design when no Certificate exists; `/billing` displays plan entitlements and key quotas while omitting misleading per-org `sso` from Cloud UI cards (retaining backend `CloudEntitlementKey` compatibility); `402` toasts link to `/billing`; `/c/[id]` renders LinkedIn Feed, X, and Email share buttons wired to analytics, enforces WCAG contrast on custom `brandPrimaryColor`, and provides visual Embed preview + rich clipboard copy; `/backpack` omits raw API/RFC 6901/HMAC developer jargon.
- **AC-4 (Sidebar IA & Unified Brand Kit):** `DashboardShell` renders *Issuance*, *Organization* (including `LMS (LTI 1.3)`), and *Developers* sections preserving `adminOnly` gates; Brand Kit lives canonically on `/settings#brand` without duplicate forms on `/domains`; `/batch` offers a Download Sample CSV button; Claim Email Preview matches actual sent email HTML copy with `emailIntroText` variable interpolation in both HTML and text parts.
- **AC-5 (WCAG 2.1 AA, Responsive, SDK & Mechanical Gates):** `pnpm run verify`, `pnpm --filter @credify/sdk test`, `pnpm run test:e2e`, and `ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser` pass with zero console/CSP errors and zero `axe-core` critical/serious violations across Desktop (`1440×900`) and Mobile (`390×844`) in Light and Dark themes.

---

## 7. Verification Plan

```bash
pnpm --filter @credify/backend run openapi:export
pnpm run verify
pnpm --filter @credify/sdk test
pnpm run test:e2e
ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser
```
