---
id: F037
title: PLG Acquisition Funnel — Clickable Portal Attribution, 60-Second Activation Dashboard, Public /try Starter Playground & /integrations No-Code Hub
milestone: M8
wedge: W2 / Cloud
license_zone: AGPL-3.0
status: verified
depends_on: [F031, F033, F034, F035, F036]
---

# F037 — PLG Acquisition Funnel: Clickable Portal Attribution, 60-Second Activation Dashboard, Public `/try` Starter Playground & `/integrations` No-Code Hub

## 1. Objective & Market Link

Turn every shared credential, first signup, and visitor into a high-conversion Product-Led Growth (PLG) loop ahead of aggressive user acquisition (`Wedge #2` / `Cloud`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), `CONSTITUTION.md` Laws #3, #6, #10):

1. **Recipient Portal (`/c/<code>`) Clickable PLG Attribution:**
   - Upgrade the static unlinked `Powered by Credify` text into a clickable `"Verified & Powered by Credify"` attribution link pointing to validated `MARKETING_URL` (injected via SSR `VariableContext`, defaulting to `${FRONTEND_URL}/register`) with cleanly composed UTM parameters (`utm_source=portal`, `utm_medium=referral`, `utm_campaign=powered_by`).
   - Add a subtle `"Issue verifiable credentials for your organization →"` card strictly on **platform-hosted** portals (`!isCustomDomain && !effectiveHideCredifyBranding && !embed`).
   - Move `/c/[id]`'s footer out of the static `(public)/layout.tsx` shell into credential-aware rendering so `effectiveHideCredifyBranding` (from `F034`) and `?embed=1` are enforced accurately on both platform-hosted and custom-domain portals.
2. **60-Second Activation Dashboard Home (`/`) & `RuntimeStatusCard` Gating:**
   - Replace the static metadata overview on `/` with live 30-day workspace KPIs (Issued, Portal Views, Claims, LinkedIn Shares), recent issued credentials, and a collapsible 4-step **First-Credential 60-Second Activation Checklist** (`1. Set brand color or logo` → `2. Pick a starter Certificate or Badge` → `3. Issue a real verified credential to yourself in 1 click` → `4. Open your portal & preview LinkedIn share`), leveraging `F036`'s self-email soft-gate.
   - Remove `<RuntimeStatusCard />` from `/` and gate the existing `<RuntimeStatusCard />` inside `(dashboard)/settings/page.tsx` strictly behind `vars.showRuntimeDiagnostics === true` (defaults to `vars.selfHosted`).
3. **Unauthenticated `/try` Interactive Starter Playground:**
   - Let prospective issuers pick any of the 8 built-in Starter Gallery designs (`F030`) with fast cached static thumbnails, customize brand accent color and sample fields, preview a deterministic zero-Chromium PNG via a concurrency-bounded, IP-rate-limited public endpoint (isolated from tenant tint caches, zero DB/storage writes), and click **"Save & Issue Free"** carrying `credify.tryDraft.v1` seamlessly through `/register` → `/onboarding` → `/designs?from=try`.
4. **`/integrations` No-Code Acquisition Hub (Zapier, Make & n8n):**
   - Provide a workspace `/integrations` hub (linked alongside `/integrations/lms` with exact-match active nav highlighting) offering downloadable, secret-free **n8n workflow JSON** and **Make blueprint JSON** templates (`Eventbrite`, `Luma`, `Stripe Checkout`, `Google Sheets`) parameterized with the workspace's API URL and selected `Achievement` ID (`ach_...`), plus a Zapier Webhooks/OpenAPI guide and dry-run payload preview.

---

## 2. Explicit Non-Goals

- Publishing marketplace apps inside Zapier's App Directory or Make's Partner Store during Milestone 8.
- Sending outbound emails or issuing signed/persisted OB 3.0 credentials from unauthenticated `/try` routes (strictly ephemeral watermarked visual previews with zero DB/storage writes).
- Adding third-party UI widget kits, chart libraries, or third-party client-side analytics trackers (`CONSTITUTION.md` Law #10).
- Showing `/try` or `/api/public/playground/*` or the platform acquisition CTA card on white-labeled custom domains (`isCustomDomain === true`).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

- Activation checklist state (`hasBranding`, `hasDesign`, `hasAchievement`, `hasIssuedCredential`, `hasViewedPortal`) is computed live from existing workspace records (`Organization`, `DesignTemplate`, `Achievement`, `IssuedCredential.firstViewedAt`, `CredentialAnalyticsDaily`).
- Optional `brandPrimaryColor` on `CreateOrganizationDto` reuses existing `Organization.brandPrimaryColor` (no migration required).
- `/try` playground previews are stateless in-memory renders (zero database rows, zero object-storage writes).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Runtime Configuration, URL Validation & SSR `VariableContext` (`@credify/helpers` + `libraries/react-shared`)

- Add `validateMarketingUrl(raw, { allowLoopbackHttp })` in `libraries/helpers/src/contracts/runtime.contracts.ts` reusing `validateSupportUrl` rules (rejecting control characters, embedded `user:pass@` credentials, and non-`https:` schemes outside local loopback dev) and wire into `ConfigurationChecker` + SSR `RootLayout`.
- Add `buildAttributionUrl(baseUrl: string, utm: { source: string; medium: string; campaign: string }): string` using `new URL(baseUrl)` + `url.searchParams.set(...)` (never string-concatenating `?`, preventing malformed double-`?` URLs).
- Env vars (both validated in `ConfigurationChecker` and documented in `.env.example`):
  - `MARKETING_URL`: optional validated URL; defaults to `${FRONTEND_URL}/register` when unset.
  - `SHOW_RUNTIME_DIAGNOSTICS`: optional boolean string (`"true" | "false"`, validated in `ConfigurationChecker`; defaults to `selfHosted` value).
- Extend `CredifyRuntimeVars` in `libraries/react-shared/src/context/variable-context.tsx` (injected strictly via SSR root `layout.tsx`, zero client `process.env.NEXT_PUBLIC_*`):
  - `marketingUrl: string`
  - `showRuntimeDiagnostics: boolean`
  - `turnstileSiteKey: string | null` (shared with `F036`)

### 4.2 Public Ephemeral Playground Endpoints (`apps/backend`)

All `/api/public/playground/*` endpoints in `PublicPlaygroundController` resolve the effective host via `this.publicPortalService.resolveEffectivePortalHost(hostHeader, forwardedPortalHost, portalSecret)` (matching `PublicPortalController`'s `@Headers(...)` signature) before calling `PublicPortalService.resolveHostContext(host)`, reject requests with `404` when `isCustomDomain === true`, and `/api/public/playground/` is explicitly excluded from `isSafeCustomDomainPublicCorsPath` in `apps/backend/src/app.bootstrap.ts`.

1. `GET /api/public/playground/starters` (`AuthRateLimit 120/min`):
   - Returns the 8 built-in starter metadata descriptors matching `DesignStarterCatalogItemDto` (`key`, `name`, `kind`, `preset`, `widthPx`, `heightPx`, `transparentBg`, `defaultAccentColorHex`, plus `thumbnailUrl: "/api/public/playground/starters/<key>/thumbnail"`).
2. `GET /api/public/playground/starters/:key/thumbnail` (`AuthRateLimit 180/min`):
   - Validates `key` against registered starters (`404` otherwise) and returns raw static PNG bytes directly from `StarterAssetService.loadRawStarterPng(key)` (zero Satori/Resvg CPU!) with headers `Content-Type: image/png`, `Cache-Control: public, max-age=86400`, `Cross-Origin-Resource-Policy: cross-origin`, `X-Content-Type-Options: nosniff`.
3. `POST /api/public/playground/preview`:
   - Rate-limited via `AuthRateLimitGuard` extended with `limitEnvVar?: string` reading `TRY_PLAYGROUND_RENDERS_PER_IP_MIN` (`F035`, default `15/min`).
   - Protected by an explicit in-process concurrency semaphore (`MAX_CONCURRENT_PLAYGROUND_RENDERS = 3`, returning `429` / `503` when saturated) so unauthenticated renders cannot starve authenticated traffic.
   - Body (`PlaygroundPreviewDto`, strict length caps):
     - `starterKey: string` (whitelisted built-in starter key)
     - `accentColorHex?: string` (`#RRGGBB`)
     - `issuerName: string` (1–80 chars)
     - `achievementName: string` (1–100 chars)
     - `achievementDescription?: string` (0–240 chars)
     - `recipientName: string` (1–80 chars)
   - Uses a dedicated bounded `playgroundTintedCache` (max 32 entries, strictly isolated from tenant `StarterAssetService.tintedCache`), caps raster output width (`maxWidthPx: 800`), and calls `CredentialRenderService.renderPreview(...)` extended with optional `watermarkText?: string` (`"SAMPLE PREVIEW"`) and safe `verificationUrl = "${frontendUrl}/try"`.
   - Returns `image/png` with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.

### 4.3 Workspace Activation Endpoints (`apps/backend` — Header-Based `/current` Pattern)

Consistent with `WorkspacesController` and `WorkspaceContextGuard` (`x-credify-workspace` header):

1. `GET /api/workspaces/current/activation-status`:
   - Guards: `@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)`, `@RequireWorkspacePermissions("workspace:read")`.
   - Response (`WorkspaceActivationStatusDto` in `@credify/helpers`):
     ```ts
     export interface WorkspaceActivationStatusDto {
       hasBranding: boolean;       // Boolean(org.logoUrl || org.brandPrimaryColor)
       hasDesign: boolean;         // active designs >= 1
       hasAchievement: boolean;    // active achievements >= 1
       hasIssuedCredential: boolean; // live or test credentials >= 1
       hasViewedPortal: boolean;   // any credential firstViewedAt != null || viewsCount > 0
       firstCredentialPublicCode: string | null;
       completedSteps: number;     // count of [hasBranding, hasDesign, hasIssuedCredential, hasViewedPortal]
       totalSteps: 4;
     }
     ```
2. `POST /api/workspaces/current/activation/quick-issue-self`:
   - Guards: `@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard, PlanGateGuard, AuthRateLimitGuard)`, `@RequireWorkspacePermissions("workspace:credentials:write")`, `@RequiresPlanLimit("credentials")`, `@AuthRateLimit({ bucket: "workspace:quick-issue-self", limit: 5, windowSeconds: 3600 })`.
   - Behavior:
     - Reuses the workspace's first active `Achievement` if one exists; otherwise idempotently creates one tinted Starter Certificate `DesignTemplate` + starter `Achievement` (falling back cleanly to headless ad-hoc issuance if `designs` or `achievements` plan quotas are already full!).
     - Issues 1 real live credential to the authenticated user's own email (`user.email`, `user.name`), respecting `F036`'s self-email soft-gate and `F035` quotas.
     - Returns `201 Created`: `{ credentialId, publicCode, portalUrl }`.

### 4.4 Shared `@credify/react-shared` Hooks & Frontend Surfaces (`apps/frontend`, Native UI Only `Law #10`)

- **New `@credify/react-shared` SWR Hooks & Mutations (`ADR-006`, `Law #10`):**
  - `useWorkspaceActivationStatus(orgId: string | null, workspaceId: string | null, enabled?: boolean)` → `GET /api/workspaces/current/activation-status` (passing `{ orgId, workspaceId }` into `apiFetch` for `x-credify-org`/`x-credify-workspace` headers and keying SWR by `["workspace-activation-status", orgId, workspaceId]`).
  - `quickIssueSelfCredential(orgId: string, workspaceId: string, apiBaseUrl?: string)` → `POST /api/workspaces/current/activation/quick-issue-self` (passing `{ orgId, workspaceId }` into `apiFetch`).
  - `usePublicPlaygroundStarters()` → `GET /api/public/playground/starters`.
  - `renderPlaygroundPreview(payload, apiBaseUrl)` → `POST /api/public/playground/preview` (returns PNG `Blob` / object URL with cleanup).
- **Recipient Portal Attribution Visibility Matrix (`PublicIssuerProfileDto.hideCredifyBranding` carries `F034`'s `effectiveHideCredifyBranding`):**

| Portal Context | Clickable `"Verified & Powered by Credify"` Footer | Platform `"Issue verifiable credentials..."` CTA Card |
| :--- | :---: | :---: |
| Platform host, `!effectiveHideCredifyBranding`, `!embed` | **Shown** (`utm_campaign=powered_by`) | **Shown** (`utm_campaign=cta_card`) |
| Custom domain, `!effectiveHideCredifyBranding`, `!embed` | **Shown** (`utm_campaign=powered_by`) | **Hidden** (always off on custom domains) |
| Any host, `effectiveHideCredifyBranding === true` | **Hidden** | **Hidden** |
| Any host, `embed === true` (`?embed=1`) | **Hidden** | **Hidden** |

  - **App Router Layout Split:** Move `/c/[id]` into a dedicated `(portal)/c/[id]` route group sharing the host-aware header helper so `CredentialPortalPage` / `RecipientPortalClient` renders the exact credential-aware footer matching the table above across both platform-hosted and custom-domain requests, while always preserving issuer-configured `issuer.portalFooterText` and `issuer.portalSupportEmail` whenever `!embed` (even when `effectiveHideCredifyBranding === true`, hiding only Credify attribution).
- **Redesigned Dashboard Home (`apps/frontend/src/app/(dashboard)/page.tsx`):**
  - Live 30-day KPI cards (Issued, Portal Views, Claims, LinkedIn Shares) using `useAnalyticsOverview`.
  - Collapsible 4-step **First-Credential 60-Second Checklist** (`Brand/Logo` → `Pick Starter Design` → `Send Myself a Verified Credential` → `Open Portal & Preview LinkedIn Share`); auto-collapses when `completedSteps === 4`; hides/disables `"Send myself a verified credential"` for `VIEWER` users lacking `workspace:credentials:write`.
  - Recent Credentials table (latest 5 issued credentials with status badge and `/c/<publicCode>` link).
  - Remove `<RuntimeStatusCard />` from `(dashboard)/page.tsx`; wrap existing `<RuntimeStatusCard />` in `(dashboard)/settings/page.tsx` strictly inside `{vars.showRuntimeDiagnostics ? <RuntimeStatusCard /> : null}`.
- **Unauthenticated Starter Playground (`apps/frontend/src/app/(public)/try/page.tsx`):**
  - Returns `notFound()` (`404`) when `hostContext.isCustomDomain === true`.
  - Split-screen responsive UI (light/dark, keyboard accessible):
    - Left: Certificate / Badge filter tabs, 8 static starter thumbnails (`/api/public/playground/starters/:key/thumbnail`), brand color picker + swatches, and starter-aware fields (all 4 fields for Certificates; adapted caption noting Badge starters render `achievementName` cleanly).
    - Right: Debounced (`400ms`) live PNG preview (`POST /api/public/playground/preview`), sample watermark indicator, and **"Save & Issue Free →"** CTA storing `credify.tryDraft.v1` (`{ starterKey, kind, accentColorHex, issuerName, achievementName, achievementDescription?, recipientName, orgApplied?: boolean }`) in `sessionStorage` and navigating to `/register?from=try` (or `/login?from=try&returnTo=%2Fdesigns%3Ffrom%3Dtry` with clear notice when `vars.disableRegistration === true`).
  - **Two-Step Draft Handoff:** `/register` forwards `from=try` across password, invite, and `"Sign in"` / OAuth links (sending users who already belong to an org straight to `/designs?from=try`, and new orgless users to `/onboarding?from=try`). `TenantProvider` preserves `?from=try` on its 0-org redirect to `/onboarding?from=try` (and `/onboarding` reads `credify.tryDraft.v1` whenever `!draft.orgApplied`), pre-fills org name & passes optional `brandPrimaryColor` through `@credify/react-shared` `createOrganization` → `CreateOrganizationDto` → `OrganizationRepository.createWithDefaultWorkspaceAndOwner`, marks `orgApplied: true`, and redirects to `/designs?from=try`, where 1-click starter creation consumes and removes `credify.tryDraft.v1`.
- **No-Code Integrations Hub (`apps/frontend/src/app/(dashboard)/integrations/page.tsx` & `DashboardShell`):**
  - Update `DashboardShell` navigation to link `/integrations` (exact-match active check `pathname === "/integrations"` so `/integrations/lms` does not double-highlight!).
  - Hub connects LTI 1.3 (`/integrations/lms`), MCP Server, B2B API/SDKs, and **No-Code Automation**:
    - Achievement picker (`ach_...`) + API endpoint preview (`${apiBaseUrl}/v1/credentials`, `Credify-Version: 2027-01-01`).
    - 4 client-generated downloadable **n8n workflow `.json`** and **Make blueprint `.json`** recipes (`Eventbrite`, `Luma`, `Stripe Checkout`, `Google Sheets`) with strict `YOUR_CREDIFY_API_KEY` placeholders (zero real keys or `cred_live_`/`cred_test_` prefixes!).
    - Copyable **Zapier Webhooks / OpenAPI** recipe + dry-run payload tester executing via signed-in dashboard session (`?dry_run=true`, disabled with permission note for `VIEWER` users lacking `workspace:credentials:write`) alongside pure client-side JSON preview (never asking users to paste API keys into the browser).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Custom-Domain Isolation:** Both `/try` (Next.js SSR) and `/api/public/playground/*` (NestJS) return `404` on custom domains, and `/api/public/playground/` is excluded from custom-domain CORS allowlists.
- **Playground CPU/Memory DoS Isolation:** Per-IP rate limit (`TRY_PLAYGROUND_RENDERS_PER_IP_MIN`), concurrency semaphore (`3`), `800px` raster cap, whitelisted `starterKey`, and isolated `playgroundTintedCache` prevent unauthenticated traffic from thrashing tenant caches or starving authenticated rendering.
- **Safe Marketing URLs:** `validateMarketingUrl` blocks `javascript:`, control chars, and embedded `user:pass@` credentials; `buildAttributionUrl` uses `URLSearchParams` cleanly.
- **Zero Secrets in Blueprints & `sessionStorage`:** Downloaded n8n/Make blueprints contain `YOUR_CREDIFY_API_KEY` only; `credify.tryDraft.v1` contains only non-sensitive preview inputs and is cleared on consumption.

---

## 6. Acceptance Criteria

- `AC-1`: Portal attribution follows the exact Section 4.4 visibility matrix: platform host (`!hideCredifyBranding && !embed`) shows both clickable UTM footer (`buildAttributionUrl`) and CTA card; custom domain (`!hideCredifyBranding && !embed`) shows clickable footer only; `effectiveHideCredifyBranding === true` OR `embed === true` hides both completely across platform and custom domains.
- `AC-2`: `/` renders live 30-day KPIs, recent credentials, and the 4-step Activation Checklist (`hasBranding`, `hasDesign`, `hasIssuedCredential`, `hasViewedPortal`); `POST /api/workspaces/current/activation/quick-issue-self` reuses/auto-creates starter config (or headless fallback) and issues a live credential to the user's own email (hidden for `VIEWER` role); `RuntimeStatusCard` is removed from `/` and gated behind `vars.showRuntimeDiagnostics === true` on `/settings`.
- `AC-3`: Unauthenticated visitors on the platform host browse `/try` using fast cached static thumbnails (`GET /api/public/playground/starters/:key/thumbnail`), render live debounced PNG previews (`POST /api/public/playground/preview`, concurrency-bounded, rate-limited via `TRY_PLAYGROUND_RENDERS_PER_IP_MIN`, isolated tint cache), and carry `credify.tryDraft.v1` through `/register` → `/onboarding` (persisting `brandPrimaryColor`) → `/designs?from=try`; both `/try` and `/api/public/playground/*` return `404` on custom domains.
- `AC-4`: `/integrations` (with exact-match `DashboardShell` active nav) lets issuers pick an Achievement (`ach_...`), download valid n8n & Make JSON blueprints containing zero real secrets, and run the dry-run Zapier payload tester without pasting API keys.
- `AC-5`: All new routes and `@credify/react-shared` SWR hooks use strictly native UI primitives, support light/dark themes and desktop (`1440×900`) + mobile (`390×844`) viewports, and pass axe-core WCAG 2.1 AA Playwright checks.

---

## 7. Verification Plan

```bash
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
