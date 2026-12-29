---
id: F043
title: Pre-Launch v1.0.0 Core Extensibility Seams — Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, Permission-First RBAC, Day-1 Telemetry & Snapshot Integrity Fixes
milestone: M12
wedge: Core / W2 / W3
license_zone: AGPL-3.0 + MIT
status: draft
depends_on: [F002, F007, F008, F009, F011, F012, F014, F030, F031, F036, F039, F040, F042]
---

# F043 — Pre-Launch `v1.0.0` Core Extensibility Seams: Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, Permission-First RBAC, Day-1 Telemetry & Snapshot Integrity Fixes

## 1. Objective & Market Link

Close the verified pre-`v1.0.0` structural seams and live defects identified in `ADR-012` before production tenants onboard to `stage` and `prod`, so post-`v1.0.0` feature waves (multi-brand workspaces, 3–10 page credentials with per-page OTP privacy, automated lifecycle reminders, custom RBAC, intake forms, public issuer catalogs, stackable pathways, and multilingual portals) ship **100% additively** with zero breaking migrations, zero `Credify-Version` churn, and zero Day-1 data loss:

1. **`P0` Live Defect Fixes:**
   - Prevent `DesignsService.updateDesign` from eagerly deleting `previousBackgroundKey` objects that are still referenced by `IssuedCredential.designSnapshotJson` (eliminating snapshot re-render failures and deferring orphan GC to `maintenanceCleanupWorkflowV1`).
   - Fix `replyTo` precedence in `EmailService.buildResolvedMessage` so per-email `input.replyTo` takes priority over org-default `SmtpConfig.replyTo`, and extend `SendEmailInput` across all mail providers with `cc` and `bcc`.
   - Sync missing `NotoSerif` and `DancingScript` entries into `CertificateFontFamily` in MIT `@credify/react-certificate`.
2. **`P1` Structural Data-Model, Multi-Tenancy, Privacy, RBAC & OpenAPI Seams:**
   - **Workspace-Optional Overrides:** Allow `Workspace` to optionally override branding, locale, search-indexing, and monthly issuance sub-cap (inheriting from `Organization` when null), allow optional `workspaceId` on `CustomDomain` and `SmtpConfig` with updated partial unique indexes, and enforce fail-closed `workspaceId` host isolation in `PublicPortalService` & `DomainsResolverAdapter` while serving parent `OrganizationKey`s under `did:web:<workspace-domain>`.
   - **Multi-Page Attachment & Fail-Closed Privacy Cache Seams:** Preserve `certificate` + `badge` primary slots, add ordered `AchievementDesignAttachment` (`ada_`) and `IssuedCredentialArtifact` (`art_`) tables with `ArtifactKind` & `CredentialVisibility` (`PUBLIC | UNLISTED_NOINDEX | OWNER_OTP_ONLY`), add `visibility` on `IssuedCredential`, add `searchEngineIndexing` on `Organization`/`Workspace`/`Achievement`, expose optional `artifacts?: IssuedCredentialArtifactDto[]` in OpenAPI `3.1.0` / `@credify/sdk`, and emit fail-closed `Cache-Control: private, no-store` (+ `noindex` meta) on all public portal/preview/OG/download endpoints whenever a credential or artifact is non-public.
   - **Permission-First RBAC Foundation:** Add nullable `organizationId` to `Role` with composite uniqueness `(COALESCE(organization_id, ''), key)` and migrate all 12 remaining hardcoded `@RequireOrgRoles` / `@RequireWorkspaceRoles` controller endpoints and `isOrgAdminRole` checks to fine-grained permissions.
   - **Day-1 Telemetry & Email Ledger:** Split `sharesLinkedinProfileCount` vs. `sharesLinkedinFeedCount` (plus granular `sharesXCount`, `sharesEmailCount`, `sharesWalletCount`, `sharesEmbedCount`, `ctaClicksCount`) on `CredentialAnalyticsDaily` and `recipient-portal-client.tsx`, and introduce `EmailDelivery` (`emd_`) correlated to Resend/SES delivery, open, click, and bounce webhooks via `providerMessageId`.
   - **Renderer & OpenAPI Extensibility:** Relax `DesignFontFamily` in `designs.contracts.ts` & OpenAPI `3.1.0` to an extensible validated string, add optional `source` / `binding` / `borderRadius` seams on `DesignImageElement`, and validate QR code foreground/background contrast via `color-contrast.util.ts`.
3. **`P2` Lightweight Forward-Compatibility Guards:**
   - Reserve `"f"`, `"forms"`, `"retrieve"`, `"directory"`, `"pathways"`, and `"catalog"` in `RESERVED_ORG_SLUGS` to prevent tenant slug squatting against future public routes (keeping `/org/[slug]` singular so Caddy's `/orgs/*` DID routes never collide).
   - Add `defaultLocale`, `preventDuplicateRecipientEmail` (+ composite lookup index), `isPublicCatalog`, and `enrollUrl` metadata seams on `Organization` / `Workspace` / `Achievement`, and include optional `amr?: string[]` on access JWT payload types for future additive MFA/SSO.

---

## 2. Explicit Non-Goals

- Building user-facing UI or workflows for multi-page rendering (pages 3–10), 6-digit email-OTP unlock flows, custom role management screens, per-achievement member scoping, automated lifecycle reminders, intake forms (`/f/[code]`), `CredentialDraft` (`/v1/credential-drafts`), public issuer portals (`/org/[slug]`, `/directory`), stackable pathways, TOTP MFA, per-org SAML 2.0 SSO, custom org font uploads, dynamic remote image rendering, `NotoSansHebrew`, or 23-language portal i18n/RTL (all intentionally deferred as purely additive post-`v1.0.0` specs).
- Making `IssuedCredential.recipientEmail`, `recipientEmailHash`, or `identitySalt` nullable (deferred per `ADR-011` to a future `Credify-Version`).
- Adding `DRAFT` or `SCHEDULED` to `CredentialStatus` on `issued_credentials` (drafts will live in a separate `CredentialDraft` table per `ADR-012`).
- Print-on-demand physical fulfillment, managed custom CSS/JS injection, or third-party polling connectors (explicitly out of scope).
- Changing any deployed `*WorkflowV1` Temporal workflow history or activity signature (`CONSTITUTION.md` Law #7).

---

## 3. Data Model & Squashed `v1.0.0` Baseline Migration

All schema additions below are folded cleanly into `libraries/server/src/database/prisma/migrations/00000000000000_init_v1/migration.sql` (per `ADR-011` & `ADR-012`, since `stage` and `prod` have zero deployments).

### 3.1 Prefixed IDs (`libraries/helpers/src/utils/prefixed-id.util.ts`)
- Add new Crockford Base32 UUIDv7 prefixes to `ENTITY_ID_PREFIXES`:
  - `AchievementDesignAttachment: "ada"`
  - `IssuedCredentialArtifact: "art"`
  - `EmailDelivery: "emd"`

### 3.2 Workspace-Optional Overrides & Updated Uniqueness
- **`Workspace` (`workspaces`):** Add nullable override columns (null = inherit from `Organization`):
  - `displayName String? @map("display_name")`
  - `logoUrl String? @map("logo_url")`
  - `logoStorageKey String? @map("logo_storage_key")`
  - `brandPrimaryColor String? @map("brand_primary_color")`
  - `faviconUrl String? @map("favicon_url")`
  - `issuerWebsiteUrl String? @map("issuer_website_url")`
  - `portalSupportEmail String? @map("portal_support_email")`
  - `portalFooterText String? @map("portal_footer_text")`
  - `linkedinOrganizationId String? @map("linkedin_organization_id")`
  - `defaultLocale String? @map("default_locale")`
  - `searchEngineIndexing Boolean? @map("search_engine_indexing")`
  - `monthlyIssuedCap Int? @map("monthly_issued_cap")`
- **`Organization` (`organizations`):**
  - Add `defaultLocale String @default("en") @map("default_locale")`
  - Add `searchEngineIndexing Boolean @default(true) @map("search_engine_indexing")`
- **`CustomDomain` (`custom_domains`):**
  - Add `workspaceId String? @map("workspace_id")` with FK to `workspaces(id) ON DELETE SET NULL` and index `@@index([organizationId, workspaceId, deletedAt])`.
  - Replace `custom_domains_org_primary_uidx` with:
    ```sql
    CREATE UNIQUE INDEX "custom_domains_scope_primary_uidx"
      ON "custom_domains" ("organization_id", COALESCE("workspace_id", ''))
      WHERE "is_primary" = true AND "deleted_at" IS NULL;
    ```
- **`SmtpConfig` (`smtp_configs`):**
  - Add `workspaceId String? @map("workspace_id")` with FK to `workspaces(id) ON DELETE CASCADE` and index `@@index([organizationId, workspaceId])`.
  - Remove `@unique` from `organizationId` (`smtp_configs_organization_id_key`) and add:
    ```sql
    CREATE UNIQUE INDEX "smtp_configs_scope_uidx"
      ON "smtp_configs" ("organization_id", COALESCE("workspace_id", ''));
    ```
  - Update `smtp_configs_ses_domain_uidx` from global `("ses_domain")` to `("organization_id", "ses_domain") WHERE "ses_domain" IS NOT NULL` so sibling workspaces in the same org can share a verified SES domain while cross-org hijacking remains blocked.
  - Keep `encryptedSmtpPassword` encrypted via `EncryptionService` with existing `buildOrgSmtpAad(organizationId, configId)` and strictly omitted from all public `select` projections (`CONSTITUTION.md` Law #4).

### 3.3 Multi-Page Artifacts & Visibility Seams
- **New Enums:**
  - `ArtifactKind` (`artifact_kind`): `CERTIFICATE | BADGE | TRANSCRIPT | LETTER | SYLLABUS | TRAINING_RECORD | ASSESSMENT | TRANSLATION | ATTACHMENT`
  - `CredentialVisibility` (`credential_visibility`): `PUBLIC | UNLISTED_NOINDEX | OWNER_OTP_ONLY`
- **`Achievement` (`achievements`):**
  - Add `defaultLocale String? @map("default_locale")`
  - Add `searchEngineIndexing Boolean? @map("search_engine_indexing")`
  - Add `defaultVisibility CredentialVisibility @default(PUBLIC) @map("default_visibility")`
  - Add `preventDuplicateRecipientEmail Boolean @default(false) @map("prevent_duplicate_recipient_email")`
  - Add `isPublicCatalog Boolean @default(false) @map("is_public_catalog")`
  - Add `enrollUrl String? @map("enroll_url")`
- **`IssuedCredential` (`issued_credentials`):**
  - Add `visibility CredentialVisibility @default(PUBLIC) @map("visibility")`
  - Add composite lookup index `@@index([workspaceId, achievementId, recipientEmailHash, deletedAt])` to support O(log N) duplicate-recipient checks when `preventDuplicateRecipientEmail = true`.
  - Keep `issued_credentials_status_mode_lists_chk`, `recipientEmail`, `certificate*Key`, and `badge*Key` unchanged.
- **New Model `AchievementDesignAttachment` (`achievement_design_attachments`):**
  - `id String @id` (`ada_`), `organizationId String`, `workspaceId String`, `achievementId String`, `designTemplateId String`, `kind ArtifactKind`, `label String`, `locale String?`, `sortOrder Int @default(0)`, `visibility CredentialVisibility @default(PUBLIC)`, `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt`.
  - FKs: `achievementId → achievements(id) ON DELETE CASCADE`, `designTemplateId → design_templates(id) ON DELETE RESTRICT`.
  - Index: `@@index([achievementId, sortOrder])`, `@@index([designTemplateId])`.
- **New Model `IssuedCredentialArtifact` (`issued_credential_artifacts`):**
  - `id String @id` (`art_`), `organizationId String`, `workspaceId String`, `credentialId String`, `designTemplateId String?`, `kind ArtifactKind`, `label String`, `locale String?`, `sortOrder Int @default(0)`, `visibility CredentialVisibility @default(PUBLIC)`, `pdfStorageKey String?`, `pngStorageKey String?`, `svgStorageKey String?`, `designSnapshotJson Json?`, `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt`.
  - FKs: `credentialId → issued_credentials(id) ON DELETE CASCADE`, `designTemplateId → design_templates(id) ON DELETE SET NULL`.
  - Indexes: `@@index([credentialId, sortOrder])`, `@@index([organizationId, workspaceId, credentialId])`.

### 3.4 Permission-First `Role` Scope
- **`Role` (`roles`):**
  - Add `organizationId String? @map("organization_id")` with FK to `organizations(id) ON DELETE CASCADE`.
  - Drop global `@unique` on `key` (`roles_key_key`) and replace with:
    ```sql
    CREATE UNIQUE INDEX "roles_scope_key_uidx"
      ON "roles" (COALESCE("organization_id", ''), "key");
    ```
  - System roles (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) remain `organizationId = NULL, isSystem = true`.

### 3.5 Day-1 Analytics & `EmailDelivery` Ledger
- **`CredentialAnalyticsDaily` (`credential_analytics_daily`):**
  - Add non-null integer counters (`@default(0)`):
    - `sharesLinkedinProfileCount Int @default(0) @map("shares_linkedin_profile_count")`
    - `sharesLinkedinFeedCount Int @default(0) @map("shares_linkedin_feed_count")`
    - `sharesXCount Int @default(0) @map("shares_x_count")`
    - `sharesEmailCount Int @default(0) @map("shares_email_count")`
    - `sharesWalletCount Int @default(0) @map("shares_wallet_count")`
    - `sharesEmbedCount Int @default(0) @map("shares_embed_count")`
    - `ctaClicksCount Int @default(0) @map("cta_clicks_count")`
  - Continue incrementing `sharesLinkedinCount` whenever either `linkedin_profile` or `linkedin_feed` is tracked (backward compatibility for existing charts & API callers).
- **New Enums & Model `EmailDelivery` (`email_deliveries`):**
  - `EmailDeliveryKind` (`email_delivery_kind`): `INITIAL_CLAIM | RESEND | REMINDER_OPEN | REMINDER_SHARE | REMINDER_EXPIRY | REMINDER_EXPIRED | TEST`
  - `EmailDeliveryStatus` (`email_delivery_status`): `QUEUED | SENT | DELIVERED | OPENED | CLICKED | SOFT_BOUNCED | HARD_BOUNCED | COMPLAINED | FAILED | SUPPRESSED`
  - Columns: `id String @id` (`emd_`), `organizationId String`, `workspaceId String?`, `credentialId String?`, `recipientEmailHash String`, `kind EmailDeliveryKind @default(INITIAL_CLAIM)`, `provider String`, `providerMessageId String?`, `status EmailDeliveryStatus @default(QUEUED)`, `bounceType String?`, `bounceReason String?`, `errorSummary String?`, `sentAt DateTime?`, `deliveredAt DateTime?`, `openedAt DateTime?`, `clickedAt DateTime?`, `bouncedAt DateTime?`, `complainedAt DateTime?`, `createdAt DateTime @default(now())`, `updatedAt DateTime @updatedAt`.
  - FKs: `organizationId → organizations(id) ON DELETE CASCADE`, `workspaceId → workspaces(id) ON DELETE SET NULL`, `credentialId → issued_credentials(id) ON DELETE SET NULL`.
  - Indexes: `@@index([organizationId, workspaceId, createdAt])`, `@@index([credentialId, createdAt])`, `@@index([provider, providerMessageId])`, `@@index([organizationId, recipientEmailHash, createdAt])`.
  - **Explicit `select` Enforcement (`CONSTITUTION.md` Law #4):** Add `"emailDelivery"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs` and never store raw recipient email plaintext on `EmailDelivery` (store `recipientEmailHash` only, participating in GDPR DSAR export/erasure correlation).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Mail Provider Interface & Webhook Correlation (`libraries/server/src/providers/mail/` & `domains/mail/`)
- Extend `SendEmailInput` (`email-provider.interface.ts`):
  - Add optional `cc?: string[]` and `bcc?: string[]`.
  - Fix `EmailService.buildResolvedMessage`: resolve `replyTo` as `input.replyTo?.trim() || overrides?.replyTo?.trim()` (per-email takes priority over org/workspace default).
  - Forward `cc` and `bcc` cleanly in `NodemailerSmtpProvider`, `ResendEmailProvider`, `AwsSesV2DkimProvider`, and `ConsoleEmailProvider`.
  - Update `EmailService.sendForOrganization` (and add `sendForWorkspace(organizationId, workspaceId, input)`) to:
    1. Resolve workspace-scoped `SmtpConfig` first, falling back to org-scoped `SmtpConfig` (`workspaceId IS NULL`).
    2. Apply `filterSuppressedRecipients` and daily/ramp quota counting across `to`, `cc`, and `bcc` combined.
    3. Record an `EmailDelivery` row (`SENT` / `SUPPRESSED` / `FAILED`) storing `provider` and returned `providerMessageId` when `credentialId` is supplied in send metadata.
- Extend `MailWebhooksService` (`mail-webhooks.service.ts`) while upholding Law #8 (no-throw):
  - Correlate Resend Svix events (`email.delivered`, `email.opened`, `email.clicked`, `email.bounced` [soft & permanent], `email.complained`) and AWS SES SNS notifications (`Delivery`, `Open`, `Click`, `Bounce` [Transient & Permanent], `Complaint`) against `EmailDelivery` by `(provider, providerMessageId)` to update status & timestamps (preserving existing global `EmailSuppression` writes on permanent hard bounce / complaint).

### 4.2 Snapshot Background Retention & Orphan GC (`libraries/server/src/domains/designs/` & `maintenance-cleanup.service.ts`)
- In `DesignsService.updateDesign`:
  - Remove immediate `storageService.delete(previousBackgroundKey)` when a background is replaced.
  - Instead, keep replaced keys in storage when any non-deleted `IssuedCredential` references the design (or defer deletion unconditionally to a bounded reference-checked sweep in `MaintenanceCleanupService` that deletes orphaned `public/designs/<orgId>/*` keys not referenced by any `DesignTemplate.backgroundStorageKey`, `DesignTemplate.elementsJson`, `IssuedCredential.designSnapshotJson`, or `IssuedCredentialArtifact.designSnapshotJson`).

### 4.3 Renderer, Design Contracts, OpenAPI `3.1.0` & MIT SDKs
- **`@credify/helpers` (`designs.contracts.ts`, `credentials.contracts.ts`, `analytics-backpack.contracts.ts`, `reserved-slugs.util.ts`):**
  - Widen `DesignFontFamily` from a closed 6-value union to `BuiltInDesignFontFamily | (string & {})` (with `BUILT_IN_DESIGN_FONT_FAMILIES` constant and validation regex permitting built-ins or `^org_font:[a-z0-9_-]{4,64}$`; current `FontRegistryService` falls back or rejects unregistered `org_font:*` cleanly until custom font upload ships).
  - Extend `DesignImageElement` with optional `source?: "storage" | "binding"` (default `"storage"`), `binding?: string`, and `borderRadius?: number` (`0..512`). Current `validateDesignElements` enforces `storageKey` whenever `source !== "binding"` and validates `binding` format (`^\{\{custom\.[a-zA-Z0-9_.-]+\}\}$`) while rejecting unimplemented runtime bindings cleanly or returning structured validation error until dynamic rendering ships.
  - Add WCAG contrast validation for `DesignQrElement` (`dark` vs `light` hex format + contrast ratio `>= 4.5` via `color-contrast.util.ts`, returning clear `400` on unreadable low-contrast QR codes).
  - Add `ArtifactKind`, `CredentialVisibility`, `IssuedCredentialArtifactDto`, optional `visibility?: CredentialVisibility`, and optional `artifacts?: IssuedCredentialArtifactDto[]` to `IssuedCredentialDto` & `PublicCredentialResponseDto` (and OpenAPI `v1-openapi.builder.ts`, regenerated into `sdks/sdk/src/generated/v1-openapi.ts`).
  - Add `"linkedin_profile" | "linkedin_feed" | "embed_badge" | "apple_wallet" | "google_wallet"` to `AnalyticsShareChannel` and `"CTA_CLICK"` to `AnalyticsEventType`.
  - Add `"f"`, `"forms"`, `"retrieve"`, `"directory"`, `"pathways"`, `"catalog"` to `RESERVED_ORG_SLUGS`.
- **`@credify/react-certificate` (`sdks/react-certificate/src/index.tsx`):**
  - Add `"NotoSerif"` and `"DancingScript"` to `CertificateFontFamily` (preserving MIT isolation per Law #2).
- **`apps/frontend` (`recipient-portal-client.tsx`):**
  - Track "Add to LinkedIn Profile" with `"linkedin_profile"` and "Share to LinkedIn Feed" with `"linkedin_feed"` (instead of collapsing both into `"linkedin"`).
  - Respect `robots: { index: false, follow: false }` in `apps/frontend/src/app/(portal)/c/[id]/page.tsx` whenever effective `searchEngineIndexing === false` or `visibility !== "PUBLIC"`.

### 4.4 Workspace Host Isolation & Brand Resolution (`libraries/server/src/domains/domains/`, `portal/`, `b2b/`)
- Update `DomainResolverPort` / `DomainsResolverAdapter` to return `{ organizationId: string; workspaceId: string | null; hostname: string }`.
- Update `PortalUrlService.resolvePortalOrigin(organizationId, workspaceId?)` to check workspace-bound primary `CustomDomain` before falling back to org-level primary `CustomDomain` (`workspaceId IS NULL`) and then platform origin.
- Update `PublicPortalService.assertHostAccessForCredential`: if the request arrived on a workspace-bound `CustomDomain` (`host.workspaceId !== null`), require `credential.workspaceId === host.workspaceId` (fail-closed `404` otherwise).
- Add a shared `resolveEffectiveBranding(organization, workspace?)` helper used by `PublicPortalService`, `CredentialArtifactService`, and `B2bCredentialsService.sendCredentialEmail` so workspace branding overrides inherit null fields from `Organization`.
- Keep `DidService` resolving `/.well-known/did.json` on workspace-bound custom domains using the parent `Organization`'s active `OrganizationKey`s (`keyUsage = "ASSERTION"`), preserving `ADR-011` hybrid anchoring.

### 4.5 Fail-Closed Public Cache Control & Visibility Guard (`apps/backend/src/api/portal/` & `credentials/`)
- In `PublicPortalController.getPortalCredential` and `PublicCredentialsController` (`/preview`, `/og-image`, `/download`, `/api/public/credentials/:id`):
  - Resolve effective credential `visibility` (and requested artifact `visibility`).
  - Whenever `visibility === "OWNER_OTP_ONLY"` (or an unauthenticated request targets a non-public artifact): emit `Cache-Control: private, no-store` (never `public`) and return fail-closed `403 CREDENTIAL_OWNER_ACCESS_REQUIRED` (or redacted public shell without leaking private artifacts/OG images).
  - Whenever `visibility === "UNLISTED_NOINDEX"` or effective `searchEngineIndexing === false`: emit `X-Robots-Tag: noindex, nofollow` alongside `robots: { index: false, follow: false }` in SSR metadata.
  - Keep existing `F042` `Cache-Control: public, max-age=15, stale-while-revalidate=30` + weak `ETag` strictly for `visibility === "PUBLIC"` active credentials.

### 4.6 Permission-First RBAC Migration & JWT `amr` Seam
- Migrate the 12 role-hardcoded endpoints in `apps/backend/src/api/organizations/organizations.controller.ts` (7 routes) and `apps/backend/src/api/workspaces/workspaces.controller.ts` (5 routes) from `@RequireOrgRoles(...)` / `@RequireWorkspaceRoles(...)` to existing fine-grained permissions (`org:update`, `org:delete`, `org:members:manage`, `org:invites:manage`, `workspace:create`, `workspace:update`, `workspace:delete`, `workspace:members:manage`), keeping owner-only transfer/deletion semantics checked cleanly via explicit permission + owner guard where required.
- Replace `isOrgAdminRole(roleKey)` string checks in `WorkspacesService` and `RolesService` with explicit permission checks (e.g., `hasPermission(permissions, "workspace:update")` / `org:members:manage`) while keeping system-role hierarchy protection intact.
- Update `RoleRepository.findByKey(key, organizationId?)` to look up org-scoped role first (when `organizationId` is provided) and fall back to system role (`organizationId IS NULL`).
- Add optional `amr?: string[]` to the TypeScript `AccessTokenPayload` interface in `auth` (zero breaking change to existing tokens; preserves `OAuthIdentity.provider` as flexible `String`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant & Workspace Isolation:** Every query against `AchievementDesignAttachment`, `IssuedCredentialArtifact`, `EmailDelivery`, workspace `CustomDomain`, workspace `SmtpConfig`, and org-scoped `Role` MUST filter by `organizationId` (and `workspaceId` where scoped). A workspace-bound custom domain MUST fail closed (`404`) when accessing credentials in a sibling workspace of the same organization.
- **Zero CDN Cache Poisoning:** Non-public credentials/artifacts (`visibility !== "PUBLIC"`) MUST unconditionally set `Cache-Control: private, no-store` on API, preview, OG image, and download endpoints so Cloudflare/Caddy never cache owner-restricted assets.
- **Secret Projection Hygiene (`Law #4`):** `SmtpConfig.encryptedSmtpPassword` stays excluded from all public `select` projections; `EmailDelivery` stores only `recipientEmailHash` (never raw recipient email) and is added to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
- **GDPR DSAR Compliance (`F023`):** `PrivacyDsarService` export and erasure workflows MUST include `EmailDelivery` records (matched by `(organizationId, recipientEmailHash)`) and scrub `IssuedCredentialArtifact` rendered storage objects alongside primary credential files on Art. 17 erasure.
- **Duplicate-Email Guard Semantics:** When `Achievement.preventDuplicateRecipientEmail === true`, live issuance (`isTest = false`) rejects a second non-deleted, non-revoked credential for the same `(workspaceId, achievementId, recipientEmailHash)` with `409 DUPLICATE_RECIPIENT_CREDENTIAL` (test issuances `isTest = true` remain isolated and never block live issuances).
- **Zero-Fork Self-Hosted Parity (`Law #3`):** Workspace overrides, `monthlyIssuedCap` sub-caps, visibility/noindex controls, and `EmailDelivery` tracking work identically when `BILLING_ENABLED !== "true"`.

---

## 6. Acceptance Criteria

- `AC-1` **(Snapshot Background Fix):** Updating a `DesignTemplate` background does NOT delete the old `previousBackgroundKey` referenced by an already-issued credential's `designSnapshotJson`, and calling `PATCH /api/v1/credentials/:id` or `POST /api/v1/credentials/:id/re-render` (`designSource: "snapshot"`) succeeds and renders the original background intact.
- `AC-2` **(`replyTo` & `cc`/`bcc`):** Sending an email with explicit `input.replyTo` preserves `input.replyTo` even when `SmtpConfig.replyTo` is configured; `cc` and `bcc` recipients pass through `filterSuppressedRecipients`, count toward email quotas, and are delivered by all mail providers.
- `AC-3` **(`EmailDelivery` Ledger & Webhooks):** Issuing/resending a credential records an `EmailDelivery` (`emd_`) row with `provider` and `providerMessageId`; simulated Resend and AWS SES `delivered`, `opened`, `clicked`, `soft_bounced`, `hard_bounced`, and `complained` webhooks update the matching `EmailDelivery` row without throwing (and still suppress hard bounces/complaints).
- `AC-4` **(Workspace-Optional Overrides & Isolation):** An organization can bind a `CustomDomain` and `SmtpConfig` to Workspace A (`workspaceId = wsA`) and another to Workspace B (`workspaceId = wsB`) under one org; accessing a Workspace B credential via Workspace A's custom domain returns `404`; Workspace A's `/.well-known/did.json` resolves cleanly with parent org keys; Workspace branding overrides fall back to `Organization` when null.
- `AC-5` **(Multi-Page Artifact Schema & OpenAPI):** `AchievementDesignAttachment` (`ada_`) and `IssuedCredentialArtifact` (`art_`) exist in the squashed baseline migration; `IssuedCredentialDto` exposes optional `visibility` and `artifacts[]` in OpenAPI `3.1.0` and regenerated `@credify/sdk` with zero breaking changes to existing `certificate`/`badge` fields.
- `AC-6` **(Fail-Closed Privacy & `noindex`):** Setting `visibility = "OWNER_OTP_ONLY"` on a credential causes public portal/preview/OG/download routes to emit `Cache-Control: private, no-store` and reject unauthenticated access; setting `searchEngineIndexing = false` or `visibility = "UNLISTED_NOINDEX"` emits `X-Robots-Tag: noindex, nofollow` and SSR `robots: { index: false, follow: false }`.
- `AC-7` **(Permission-First RBAC):** `Role` supports nullable `organizationId` with composite `(COALESCE(organization_id, ''), key)` uniqueness; all 12 previously role-hardcoded routes in `organizations.controller.ts` and `workspaces.controller.ts` authorize via fine-grained permissions (verified by E2E test with a custom org-scoped role holding those permissions).
- `AC-8` **(LinkedIn Profile vs. Feed Telemetry Split):** Clicking "Add to LinkedIn Profile" increments `sharesLinkedinProfileCount` (and `sharesLinkedinCount`), while clicking "Share to LinkedIn Feed" increments `sharesLinkedinFeedCount` (and `sharesLinkedinCount`); `x`, `email`, `wallet`, `embed_badge`, and `CTA_CLICK` increment their dedicated columns.
- `AC-9` **(Renderer Extensibility & SDK Sync):** OpenAPI `DesignFontFamily` accepts built-in fonts and valid `org_font:*` strings; `DesignImageElement` accepts optional `source`/`binding`/`borderRadius`; low-contrast QR codes (`< 4.5:1`) are rejected with `400`; `@credify/react-certificate` exports all 6 bundled server font families including `NotoSerif` and `DancingScript`.
- `AC-10` **(Reserved Slugs & Duplicate Guard):** Creating an org with slug `f`, `forms`, `retrieve`, `directory`, `pathways`, or `catalog` fails validation (`400`); enabling `Achievement.preventDuplicateRecipientEmail = true` blocks duplicate live issuance for the same `(workspaceId, achievementId, recipientEmailHash)` with `409` while ignoring `isTest = true` credentials.
- `AC-11` **(Zero Temporal `v1` Regression & DSAR Parity):** All existing `*WorkflowV1` workflows pass determinism & E2E tests untouched; GDPR DSAR export includes `EmailDelivery` rows and erasure removes `IssuedCredentialArtifact` storage objects.
- `AC-12` **(Mechanical Gate):** `pnpm run verify`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` pass with `0` errors and clean `sdks/sdk` OpenAPI sync.

---

## 7. Verification Plan

```bash
# 1. Regenerate Prisma client & OpenAPI-typed MIT SDK after schema/DTO updates
pnpm run db:generate
pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run generate

# 2. Full mechanical, lint, format, typecheck, unit & build verification
pnpm run verify

# 3. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites (schema/migration, RBAC, isolation, webhooks)
pnpm run test:e2e

# 4. Playwright browser E2E suite (LinkedIn Profile vs Feed tracking, noindex meta, portal rendering)
pnpm run test:e2e:browser
```
