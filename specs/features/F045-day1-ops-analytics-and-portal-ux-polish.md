---
id: F045
title: Day-1 Ops, Analytics & Portal UX Polish — Batch Pagination Fix, EmailDelivery & Engagement Drawer, Interactive Analytics Funnel, Clone Actions, Cmd+K & Verification Story
milestone: M13
wedge: W2 / Cloud
license_zone: AGPL-3.0
status: in-progress
depends_on: [F010, F011, F012, F030, F041, F043]
---

# F045 — Day-1 Ops, Analytics & Portal UX Polish: Batch Pagination Fix, `EmailDelivery` & Engagement Drawer, Interactive Analytics Funnel, Clone Actions, `⌘K` & Verification Story

## 1. Objective & Market Link

Close all verified zero-migration operational, analytics, and recipient-trust UX gaps—lighting up `F041` and `F043` backend investments that are already persisted in PostgreSQL (`EmailDelivery`, split LinkedIn Profile/Feed/channel/`CTA_CLICK` counters, `Achievement` privacy/dedup/CTA fields, and `useCredentialAnalytics`) while fixing the Batch Step 3 pagination defect:

1. **Batch Step 3 Pagination Fix:** Render Previous / Next pagination controls, page clamping, and row-range summary on `/batch` Step 3 (`rowsQuery` currently fetches `limit: 25` without UI controls, making rows 26+ unreachable without filtering).
2. **3-Tab Shared Issued Detail Drawer (`EmailDelivery` + `useCredentialAnalytics`):** Expose `GET /api/credentials/:id/email-deliveries` (strictly workspace-scoped, omitting `recipientEmailHash` and `providerMessageId` at the Prisma projection layer), wire both it and the unused `useCredentialAnalytics` hook into a shared 3-tab Detail Drawer (*Overview & Actions* / *Email Delivery* / *Engagement*), and mount it on **both** `/issued` and `/credentials/[id]` (`Issued` tab).
3. **Interactive Analytics v2 & Email Delivery Funnel:** Add optional `emailFunnel` (Prisma `groupBy`, zero raw SQL) and `previousPeriodKpis` (Prisma `aggregate`) to `WorkspaceAnalyticsOverviewDto`, and upgrade `/analytics` with interactive native-SVG hover crosshairs/tooltips, custom `from`/`to` date inputs, period-over-period delta badges, `F043` granular share channels (non-double-counted), an Email Delivery Funnel card, and clickable Top Credentials drilldowns.
4. **Single-Issue Parity, Achievement Privacy/Dedup Controls, Clone Actions & `⌘K`:** Add `sendRecipientEmail` and `externalId` parity to dashboard `CreateCredentialDto` + `CredentialsController.create` and expose `sendRecipientEmail`, `expiresAt`, `visibility`, `customFields`, and `externalId` across single-issue modals; expose `F043` Achievement settings (`preventDuplicateRecipientEmail`, `defaultVisibility`, tri-state `searchEngineIndexing`, `enrollUrl`) on `/credentials/[id]`; add transactionally quota-enforced `POST /api/designs/:id/clone` & `POST /api/achievements/:id/clone` endpoints + UI buttons; and add an owned native `<Dialog>` **`⌘K` Command Palette** in `DashboardShell`.
5. **Recipient Portal 4-Step Verification Story & 1-Click Print (`/c/[id]`):** Layer a non-technical 4-step verification story (*Signature → Issuer & Domain → Bitstring Status List → Validity & Schema*) at the top of the Proof Drawer mapped strictly to live `verification.checks` (respecting `prefers-reduced-motion`) alongside a containment-aware **Print** button (`window.print()` + `@media print` / `print:hidden` styling).

---

## 2. Explicit Non-Goals

- Adding Prisma schema changes or database migrations (zero schema changes required).
- Touching `MIT`-licensed packages under `sdks/*` or modifying B2B `/api/v1/*` `2027-01-01` OpenAPI endpoints.
- Selectable `DataTable`, bulk multi-row operations, `/recipients` directory, or async PDF ZIP exports (deferred to `F051`).
- Un-signed `CredentialDraft` staging table, Inline Smart Table, 3-Tab Pre-Issuance Preview, or QR Claim Forms (deferred to `F048`).
- Automated lifecycle reminder crons, OTP-gated typo correction queue, or visual email block builder (deferred to `F046`).
- 23-language portal i18n/RTL, `Achievement.portalOptionsJson`, or SQL Top Promoters table (deferred to `F047`).
- Multi-brand Workspace Settings UI overrides (deferred to `F051`).

---

## 3. Data Model & Migrations

None. Reads existing `EmailDelivery`, `CredentialAnalyticsDaily`, `IssuedCredential`, `DesignTemplate`, and `Achievement` tables strictly via explicit Prisma `select` projections (`CONSTITUTION.md` Law #4). `EmailDelivery.recipientEmailHash` and `EmailDelivery.providerMessageId` are omitted at the Prisma `select` layer for dashboard read endpoints and **never** returned in any HTTP DTO.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Per-Credential Email Delivery Read Endpoint & Single-Issue Dashboard Parity (`apps/backend`, `libraries/server`, `@credify/helpers`)
- **Shared Contract (`libraries/helpers/src/contracts/credentials.contracts.ts`, re-exported via `libraries/helpers/src/index.ts`, `libraries/react-shared/src/api/types.ts`, and `libraries/react-shared/src/index.ts`):**
  - Also re-export `ALL_CREDENTIAL_VISIBILITIES` and `CredentialVisibility` from `libraries/react-shared/src/api/types.ts` and `libraries/react-shared/src/index.ts`.
  - Add:
  ```ts
  export type EmailDeliveryKindKey =
    | "INITIAL_CLAIM"
    | "RESEND"
    | "REMINDER_OPEN"
    | "REMINDER_SHARE"
    | "REMINDER_EXPIRY"
    | "REMINDER_EXPIRED"
    | "TEST";

  export type EmailDeliveryStatusKey =
    | "QUEUED"
    | "SENT"
    | "DELIVERED"
    | "OPENED"
    | "CLICKED"
    | "SOFT_BOUNCED"
    | "HARD_BOUNCED"
    | "COMPLAINED"
    | "FAILED"
    | "SUPPRESSED";

  export interface EmailDeliverySummaryDto {
    id: string;
    kind: EmailDeliveryKindKey;
    provider: string;
    status: EmailDeliveryStatusKey;
    bounceType: string | null;
    bounceReason: string | null;
    errorSummary: string | null;
    sentAt: string | null;
    deliveredAt: string | null;
    openedAt: string | null;
    clickedAt: string | null;
    bouncedAt: string | null;
    complainedAt: string | null;
    createdAt: string;
  }
  ```
- **Prisma Defense-in-Depth Projection (`libraries/server/src/database/repositories/email-delivery.repository.ts`):**
  - Add dedicated `EMAIL_DELIVERY_SUMMARY_SELECT` projecting only the 14 public fields above (explicitly omitting `recipientEmailHash`, `providerMessageId`, `organizationId`, `workspaceId`, `credentialId`) and `listSummaryByCredentialId(organizationId: string, credentialId: string, take = 100)` bounded to `take: 100`, ordered by `createdAt: "desc"`.
- **Dashboard Route (`apps/backend/src/api/credentials/credentials.controller.ts`):**
  - **`GET /api/credentials/:id/email-deliveries`**
    - Headers: `Authorization` / session cookie + tenant headers `x-credify-org`, `x-credify-workspace`.
    - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `@RequireWorkspacePermissions("workspace:credentials:read")`, `ParseEntityIdPipe("crd")`.
    - Status codes: `200 OK` (`{ items: EmailDeliverySummaryDto[] }`), `400 Bad Request` (invalid `crd_` ID or malformed tenant header), `401 Unauthorized`, `403 Forbidden`, `404 Not Found` (credential absent or belongs to another org/workspace).
    - `CredentialsService` injects `@Optional() private readonly emailDeliveryRepository?: EmailDeliveryRepository` (preserving direct constructor unit tests), verifies `(orgId, workspaceId, deletedAt: null)` ownership first (`404` otherwise), and returns `items` from `listSummaryByCredentialId(orgId, id, 100)` (or `[]` when optional repo is uninjected in unit tests).
- **Dashboard Single-Issue DTO & Quota Parity (`libraries/server/src/dtos/credentials/create-credential.dto.ts` & `apps/backend/src/api/credentials/credentials.controller.ts`):**
  - Add `@IsOptional() @IsBoolean() sendRecipientEmail?: boolean` and `@IsOptional() @IsString() @MinLength(1) @MaxLength(255) externalId?: string` to `CreateCredentialDto` (under global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })`), aligning `POST /api/credentials` with `IssueV1CredentialDto` / `B2bCredentialsService.issueCredentialV1`.
  - Add `skipWhen: (req) => hasSingleExternalId(req)` to `@RequiresPlanLimit("credentials")` on `CredentialsController.create` (matching `V1CredentialsController.issue` so idempotent `externalId` replays at quota do not falsely fail with `402`).

### 4.2 Design & Achievement Clone Endpoints
- **DTO (`libraries/server/src/dtos/common/clone-resource.dto.ts`, exported from `libraries/server/src/index.ts`):**
  - `CloneDesignDto` (`@IsOptional() @Transform(({ value }) => typeof value === "string" ? value.trim() : value) @IsString() @MinLength(1) @MaxLength(160) name?: string`) and `CloneAchievementDto` (same non-whitespace trim guard with `@MaxLength(200)` matching `CreateAchievementDto`).
- **`POST /api/designs/:id/clone` (`apps/backend/src/api/designs/designs.controller.ts`):**
  - Headers: `x-credify-org`, `x-credify-workspace`.
  - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `PlanGateGuard`, `@RequireWorkspacePermissions("workspace:designs:manage")`, `@RequiresPlanLimit("designs")`, `ParseEntityIdPipe("dsn")`.
  - Status codes: `201 Created` (`DesignTemplateDto`), `400 Bad Request`, `401 Unauthorized`, `402 Payment Required` (`PLAN_LIMIT_EXCEEDED`), `403 Forbidden`, `404 Not Found`.
  - `DesignsService.cloneDesign(orgId, workspaceId, id, dto, actor?)`: loads source within `(orgId, workspaceId, deletedAt: null)`, computes default name (`"${source.name.slice(0, 153)} (Copy)"` when `dto.name` omitted, capped `<= 160` chars), runs **`await this.billingService.reserveDesignsQuota(tx, orgId, 1)`** and `this.designRepository.create(..., tx)` **atomically inside `this.prisma.$transaction(...)`** (matching `createDesign` so `Organization.activeDesignsCount` stays exact under concurrent clones and subsequent deletions!), copies `description`, `kind`, `preset`, `widthPx`, `heightPx`, `transparentBg`, `starterKey`, `tintMode`, `accentColorHex`, `backgroundStorageKey`, `backgroundContentType`, and `elementsJson` (background sharing is retention-safe under `F043` orphan GC), and records `AUDIT_ACTIONS.DESIGN_CREATED` with `{ clonedFromId: source.id }` metadata via `auditLogService`.
- **`POST /api/achievements/:id/clone` (`apps/backend/src/api/achievements/achievements.controller.ts`):**
  - Headers: `x-credify-org`, `x-credify-workspace`.
  - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `@RequireWorkspacePermissions("workspace:achievements:manage")`, `ParseEntityIdPipe("ach")`.
  - Status codes: `201 Created` (`AchievementDto`), `400 Bad Request`, `401 Unauthorized`, `402 Payment Required`, `403 Forbidden`, `404 Not Found`.
  - `AchievementsService.cloneAchievement(orgId, workspaceId, id, dto, actor?)`: loads source within `(orgId, workspaceId, deletedAt: null)`, enforces `billingService.assertPlanLimit(orgId, "achievements", 1)`, computes default name (`"${source.name.slice(0, 193)} (Copy)"` when `dto.name` omitted, capped `<= 200` chars), verifies linked `certificateDesignId` / `badgeDesignId` are still active (`deletedAt === null`, clearing any soft-deleted design reference to `null`), creates a new `ach_` row copying `description`, active visual links, OB 3.0 columns (`criteriaNarrative`, `achievementType`, `achievementMetadataJson`), delivery/email settings (`emailSubjectTemplate`, `emailIntroText`, `defaultExpiresInDays`, `defaultStatusMode`, `defaultCryptosuite`, `defaultMandatoryPointersJson`), and `F043` fields (`defaultVisibility`, `preventDuplicateRecipientEmail`, `defaultLocale`, `searchEngineIndexing`, `isPublicCatalog`, `enrollUrl`), while **intentionally setting `attachedEndorsementsJson: Prisma.JsonNull`** (parses as `[]`; third-party cryptographic endorsements bind the original `achievement.id` URI) and **not** copying `AchievementDesignAttachment` rows, and records `AUDIT_ACTIONS.ACHIEVEMENT_CREATED` with `{ clonedFromId: source.id }` metadata via `auditLogService`.

### 4.3 Workspace Analytics Email Funnel & Period Comparison (`libraries/server`, `@credify/helpers`)
- **Shared Contracts (`libraries/helpers/src/contracts/analytics-backpack.contracts.ts`, re-exported via `@credify/helpers` and `@credify/react-shared`):**
  - Add `AnalyticsEmailFunnelDto`:
    ```ts
    export interface AnalyticsEmailFunnelDto {
      total: number;
      sent: number;
      delivered: number;
      opened: number;
      clicked: number;
      softBounced: number;
      hardBounced: number;
      complained: number;
      suppressed: number;
      failed: number;
    }
    ```
  - Add optional `emailFunnel?: AnalyticsEmailFunnelDto` and `previousPeriodKpis?: { totalIssued: number; totalClaimed: number; claimRatePct: number; totalViews: number; totalUniqueViews: number; totalDownloads: number; totalShares: number; totalVerifies: number; totalCtaClicks: number }` to `WorkspaceAnalyticsOverviewDto`.
- **Service & Repository Aggregation (`AnalyticsService`, `AnalyticsRepository`, `EmailDeliveryRepository`):**
  - `AnalyticsService` injects `@Optional() private readonly emailDeliveryRepository?: EmailDeliveryRepository` (preserving direct constructor unit specs).
  - Add `EmailDeliveryRepository.summarizeFunnelForWorkspace(organizationId, workspaceId, fromUtc, toUtcExclusive, achievementId?)` using Prisma `emailDelivery.groupBy({ by: ["status"], _count: { _all: true }, where: { organizationId, workspaceId, createdAt: { gte: fromUtc, lt: toUtcExclusive }, kind: { not: "TEST" }, credential: { is: { deletedAt: null, isTest: false, ...(achievementId ? { achievementId } : {}) } } } })` (zero raw SQL per `Law #4`).
    - `total` equals the sum of all grouped statuses (including `QUEUED`, `FAILED`, `SUPPRESSED`).
    - Monotonic cumulative counts from status ranks: `sent` = sum of `SENT | SOFT_BOUNCED | DELIVERED | OPENED | CLICKED | HARD_BOUNCED | COMPLAINED`; `delivered` = sum of `DELIVERED | OPENED | CLICKED`; `opened` = sum of `OPENED | CLICKED`; `clicked` = `CLICKED` (documenting that post-delivery `COMPLAINED` rows at rank 7 increment `sent` and `complained` cleanly under status-only `groupBy`).
  - Add `AnalyticsRepository.aggregateWorkspaceDailyTotals(organizationId, workspaceId, fromDateUtc, toDateUtc, achievementId?)` using `prisma.credentialAnalyticsDaily.aggregate({ _sum: ... })` (avoiding loading daily rows/joins) paired with `countCohortInWorkspace(..., prevFromDateUtc, new Date(fromDateUtc.getTime() - 1), achievementId)` to compute `previousPeriodKpis` for the equal-length window immediately preceding `[from, to]` (respecting `MAX_DATE_RANGE_DAYS = 365`).

### 4.4 Shared Hooks, Mutation Types & Frontend UX Surfaces (`libraries/react-shared`, `apps/frontend`)
- **`@credify/react-shared` (Exact Tenant-Parameterized Signatures):**
  - Add `useCredentialEmailDeliveries(orgId: string | null | undefined, workspaceId: string | null | undefined, credentialId: string | null | undefined, enabled = true)` SWR hook (1 hook per endpoint per `ADR-006`).
  - Add `cloneDesign(orgId: string, workspaceId: string, designId: string, input?: { name?: string }, baseUrl?: string)` and `cloneAchievement(orgId: string, workspaceId: string, achievementId: string, input?: { name?: string }, baseUrl?: string)` mutation helpers.
  - Update existing mutation input types in `libraries/react-shared/src/api/mutations.ts`:
    - `createCredential` / `issueV1Credential` / `dryRunV1Credential`: add optional `sendRecipientEmail`, `expiresAt`, `visibility`, `customFields`, `externalId`.
    - `patchCredential`: add optional `visibility`, `achievementDescription`.
    - `createAchievement` / `updateAchievement`: add optional `F043` fields (`defaultVisibility`, `preventDuplicateRecipientEmail`, `searchEngineIndexing`, `enrollUrl`, `defaultLocale`, `isPublicCatalog`).
- **Batch Step 3 Pagination Fix (`apps/frontend/src/app/(dashboard)/batch/page.tsx`):**
  - Render Previous / Next controls, page indicator (`Page X of Y`), and `"Showing A–B of C rows"` below the Step 3 `DataTable` backed by `rowsPage` (`limit: 25`) and `rowsQuery.data.total`.
  - Automatically clamp `rowsPage` (`Math.max(1, Math.min(rowsPage, totalPages))`) when inline error/warning fixes shrink `totalPages` so users never land on an empty page.
- **Shared 3-Tab Issued Detail Drawer (`apps/frontend/src/components/issued-detail-drawer.tsx`):**
  - Mount on both `/issued` and `/credentials/[id]` (`Issued` tab), preserving all existing `F041` `data-testid`s (`issued-detail-drawer`, `drawer-public-code`, `drawer-recipient-email`, `drawer-expires-at`, `drawer-resend-email-button`, `drawer-rerender-button`, `drawer-edit-button`, `save-patch-credential-button`).
  - Wrap `/issued` page content in `<Suspense>` to safely read `?credentialId=crd_...` via `useSearchParams()` in Next.js 16, and fall back to `useCredential(orgId, workspaceId, deepLinkId, Boolean(deepLinkId && !foundInCurrentPage))` (with graceful `404` toast) when deep-linking from `/analytics` to a credential not on page 1.
  - Tabs:
    1. *Overview & Actions:* Status badges, `publicCode`, `visibility`, `issuerDid`, `Resend Claim Email`, `Re-render Artifacts`, expanded Live-Patch modal (`recipientName`, `recipientEmail`, `achievementName`, `achievementDescription`, `expiresAt`, `visibility`), `Suspend`/`Reinstate`, `Revoke`.
    2. *Email Delivery:* Chronological timeline from `useCredentialEmailDeliveries(orgId, workspaceId, id, activeTab === "email")` showing status badge, provider, timestamps (`sentAt`, `deliveredAt`, `openedAt`, `clickedAt`, `bouncedAt`), bounce/error summary, and 1-click Resend.
    3. *Engagement:* Wired to `useCredentialAnalytics(orgId, workspaceId, id, undefined, activeTab === "engagement")` showing views, unique views, downloads, LinkedIn Profile vs. Feed shares, copy-link shares, verifications, `firstViewedAt`, and `claimedAt`.
- **Single-Issue Modals & Achievement Settings:**
  - Single-issue modals (`/issued`, `/credentials`, `/credentials/[id]`): expose **"Send delivery email to recipient"** (`sendRecipientEmail`, default `true`), `expiresAt` (standardized UTC `datetime-local` matching `validFrom`/Patch modal so today's date never fails `expiresAt > validFrom`), `visibility` `<Select>` (`PUBLIC` | `UNLISTED_NOINDEX` | `OWNER_OTP_ONLY`), `externalId`, and collapsible `Custom Fields` key/value pairs.
  - `/credentials/[id]` Delivery & Settings tab: expose `F043`'s `preventDuplicateRecipientEmail` checkbox, `defaultVisibility` `<Select>`, **tri-state `searchEngineIndexing` `<Select>`** (`Inherit Organization/Workspace default` [`null`] | `Allow search indexing` [`true`] | `Hide from search engines (noindex)` [`false`], never overwriting `null` on unrelated saves!), `enrollUrl` input with client-side `https://` validation feedback, and an unsaved-changes dirty indicator.
- **Interactive Analytics v2 (`apps/frontend/src/app/(dashboard)/analytics/page.tsx`):**
  - Upgrade `NativeEngagementSvgChart` (preserving `svg[role="img"]` and `<polyline>` elements for `milestone2.e2e.spec.ts:227`) with interactive pointer-hover vertical crosshair, point markers, and a live readout showing exact Views, Claims, Downloads, Shares, and `ctaClicks` for the hovered day (`ctaClicks` shown in hover readout + KPI card without altering existing 4-series polyline scale).
  - Add **Custom** date range (`from`/`to` `<input type="date">`) validated client-side (`from <= to` and span `<= 365` days before fetching), alongside `7d` / `30d` / `90d` presets.
  - Render period-over-period delta pills on KPI cards (handling zero baseline cleanly: show `"New"` when `prev === 0 && curr > 0`, `"—"` when both `0`, or signed percentage `"+X%"` / `"-X%"`).
  - Render **Granular Shares by Channel** without double-counting `other`: show `LinkedIn Profile`, `LinkedIn Feed`, `Copy Link`, `Apple & Google Wallets`, `X`, `Email`, `HTML Embed`, and residual `"Other"` computed strictly as `Math.max(0, other - (x + email + wallet + embed))`; display **`CTA Clicks`** in its own dedicated metric card outside the `totalShares` percentage denominator.
  - Render the **Email Delivery Funnel** card (`Sent → Delivered → Opened → Clicked`, plus `Soft/Hard Bounced`, `Complained`, `Suppressed` pills) and make Top Credentials rows clickable links to `/issued?credentialId=...`.
- **Global `⌘K` Command Palette & Clone Buttons:**
  - Owned native `<Dialog>` command palette (`apps/frontend/src/components/command-palette.tsx`) in `DashboardShell`:
    - Triggered by `⌘K` / `Ctrl+K` (suppressed whenever another `<dialog open>` is already active!) or a compact top-bar button (icon-only on `390×844` mobile to guarantee zero horizontal overflow).
    - Respects the exact same `isOrgAdmin` route filter as the sidebar (`/billing`, `/audit-logs` hidden from non-admins).
    - Lazy-enables `useAchievements` and `useDesigns` (`enabled = open && Boolean(orgId && workspaceId)`) so closed page loads incur zero extra API calls.
    - Full keyboard navigation (`ArrowUp`/`ArrowDown`/`Enter`/`Escape`).
  - Add **Duplicate** buttons on `/designs` and `/credentials` cards calling `cloneDesign` / `cloneAchievement` and mutating SWR caches cleanly.
- **Recipient Portal Verification Story & Containment-Safe Print (`apps/frontend/src/components/recipient-portal-client.tsx` & `public-host-shell.tsx`):**
  - At the top of the Proof Drawer (`Dialog`), render a clear **4-step verification story** driven deterministically by live `verification.checks`, `issuer.isDomainVerified`, and `credential.effectiveStatus`:
    1. *Cryptographic Signature:* `proof_signature`, `proof_presence`, `jwt_structure`
    2. *Issuer Identity & Domain Ownership:* `issuer_did`, `verification_method_status` + `issuer.isDomainVerified` (explicitly rendering a valid/neutral `"Verified DID (Self-Declared Domain)"` state when `isDomainVerified === false` and DID key verifies — never a false red error!)
    3. *W3C Bitstring Status List:* `revocation_status`, `suspension_status`
    4. *Validity Window & OB 3.0 Schema:* `validity_window`, `schema_validation`
    - Gentle sequential reveal on live re-verify, disabled automatically under `prefers-reduced-motion: reduce`.
  - Place raw per-check technical rows and JSON-LD payload inside a collapsible `<details data-testid="proof-technical-details">` below the 4-step story, and update `apps/frontend/test/e2e/milestone2.e2e.spec.ts:188` to expand `<summary>` before asserting `proof_signature` visibility.
  - Add a **Print** button calling `window.print()`, **hidden/disabled whenever `isContained === true`** (`REVOKED`, `SUSPENDED`, `NOT_YET_VALID` per `CONSTITUTION.md` Law #5), paired with `print:hidden` classes across `PublicHostShell` header/footer, action bars, PLG CTA card, and `<dialog>` modals.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Workspace Isolation & Prisma Projection Hygiene (`Law #4`):** `GET /api/credentials/:id/email-deliveries` verifies `(organizationId, workspaceId, deletedAt: null)` ownership before reading `EmailDelivery` through `EMAIL_DELIVERY_SUMMARY_SELECT` (omitting `recipientEmailHash` and `providerMessageId` at the DB query level, bounded `take: 100`).
- **Atomic Clone Quotas & Endorsement Integrity:** `POST /api/designs/:id/clone` executes `reserveDesignsQuota(tx, orgId, 1)` + `create` atomically inside `prisma.$transaction`; `POST /api/achievements/:id/clone` enforces `assertPlanLimit(orgId, "achievements", 1)`, nulls any soft-deleted linked design IDs, clears `attachedEndorsementsJson` to `Prisma.JsonNull`, and records audit entries (`Law #3` bypasses commercial quotas in self-hosted mode).
- **Zero-Raw-SQL Analytics Funnel:** `summarizeFunnelForWorkspace` uses Prisma `groupBy` excluding `kind: "TEST"` and test/deleted credentials; `aggregateWorkspaceDailyTotals` uses Prisma `aggregate` bounded by `MAX_DATE_RANGE_DAYS = 365`.
- **Containment Parity (`Law #5`):** Print is withheld whenever `isContained === true` (`REVOKED`/`SUSPENDED`/`NOT_YET_VALID`).
- **Native UI & Accessibility (`Law #10`):** Zero third-party UI or charting libraries; `⌘K` palette, 3-tab Drawer, Analytics hover controls, and Verification Story pass `axe-core` WCAG 2.1 AA in Light and Dark themes on Desktop (`1440×900`) and Mobile (`390×844`).

---

## 6. Acceptance Criteria

- `AC-1` **(Batch Step 3 Pagination):** Uploading a roster with `> 25` rows on `/batch` renders working Previous / Next pagination controls and accurate row counts in Step 3, clamps `rowsPage` when inline fixes shrink page count, and allows browsing and inline editing on pages 2+.
- `AC-2` **(Email Deliveries API & 3-Tab Shared Drawer):** `GET /api/credentials/:id/email-deliveries` returns workspace-scoped `EmailDeliverySummaryDto[]` via `EMAIL_DELIVERY_SUMMARY_SELECT` (omitting `recipientEmailHash` and `providerMessageId`, rejecting cross-workspace IDs with `404`); clicking a row on `/issued` OR `/credentials/[id]` (`Issued` tab), or deep-linking via `/issued?credentialId=...` (including off-page credentials), opens the shared 3-tab Detail Drawer displaying Overview & Actions (preserving `F041` `data-testid`s + `visibility` patch), Email Delivery timeline, and Engagement stats via `useCredentialAnalytics`.
- `AC-3` **(Interactive Analytics & Funnel):** `/analytics` displays `emailFunnel` (excluding `TEST` emails and test/deleted credentials), `previousPeriodKpis` delta badges (with clean zero-baseline handling), non-double-counted `F043` granular share channels + separate `CTA Clicks`, client-validated custom `from`/`to` date inputs, interactive native-SVG hover tooltips (preserving `svg[role="img"] polyline`), and clickable Top Credentials deep-linking into `/issued?credentialId=...`.
- `AC-4` **(Clone Endpoints, Single-Issue Parity & `⌘K`):** `POST /api/designs/:id/clone` (atomically reserving `activeDesignsCount` via `reserveDesignsQuota`) and `POST /api/achievements/:id/clone` (checking `assertPlanLimit`, clearing `attachedEndorsementsJson`, skipping soft-deleted designs, writing audit logs) enforce workspace scoping & quotas; `POST /api/credentials` accepts `sendRecipientEmail` & `externalId` (with `skipWhen` quota bypass); `/designs` and `/credentials` expose Duplicate buttons; single-issue modals expose `sendRecipientEmail`, `expiresAt`, `visibility`, `externalId`, and `customFields`; `/credentials/[id]` exposes `F043` dedup/visibility/tri-state `searchEngineIndexing`/`enrollUrl`; `⌘K` opens the lazy-fetched, role-filtered native Command Palette (suppressed over open `<dialog>`s, zero mobile overflow).
- `AC-5` **(Portal Verification Story & Containment-Safe Print):** `/c/[id]` Proof Drawer presents the 4-step verification story mapped to live `verification.checks` (including neutral/valid Self-Declared Issuer state) above collapsible technical OB 3.0 details (with updated `milestone2.e2e.spec.ts`), and renders a Print button with `print:hidden` framing that is withheld when `isContained === true`.
- `AC-6` **(Mechanical & E2E Gates):** `pnpm run verify`, `pnpm run test:e2e`, and `ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser` pass with zero console errors, zero horizontal overflow at `390×844`, and zero `axe-core` critical/serious violations across Light and Dark themes.

---

## 7. Verification Plan

```bash
pnpm run verify
pnpm run test:e2e
ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser
```
