---
id: F043
title: Pre-Launch v1.0.0 Core Extensibility Seams — Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, Permission-First RBAC, Day-1 Telemetry & Snapshot Integrity Fixes
milestone: M12
wedge: Core / W2 / W3
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F002, F007, F008, F009, F011, F012, F014, F022, F023, F030, F031, F035, F036, F039, F040, F041, F042]
---

# F043 — Pre-Launch `v1.0.0` Core Extensibility Seams: Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, Permission-First RBAC, Day-1 Telemetry & Snapshot Integrity Fixes

## 1. Objective & Market Link

Close the verified pre-`v1.0.0` structural seams and live defects identified in `ADR-012` before production tenants onboard to `stage` and `prod`, so post-`v1.0.0` feature waves (multi-brand workspaces, 3–10 page credentials with per-page OTP privacy, automated lifecycle reminders, custom RBAC, intake forms, public issuer catalogs, stackable pathways, and multilingual portals) ship **100% additively** with zero breaking migrations, zero `Credify-Version` churn, and zero Day-1 data loss:

1. **`P0` Live Defect Fixes:**
   - Prevent `DesignsService.updateDesign` from eagerly deleting `previousBackgroundKey` objects referenced by `IssuedCredential.designSnapshotJson`, remove the `replacingKey` quota bypass from `uploadDesignBackground`, and defer `StorageObjectStat`-backed orphan GC (with a `>= 24h` grace window) to `maintenanceCleanupWorkflowV1`.
   - Fix `replyTo` precedence in `EmailService.buildResolvedMessage` so per-email `input.replyTo` takes priority over org/workspace default `SmtpConfig.replyTo`, and extend `SendEmailInput` across all mail providers with `cc` and `bcc` (never emitting `Bcc:` headers in AWS SESv2 raw MIME payloads).
   - Sync missing `NotoSerif` and `DancingScript` entries into `CertificateFontFamily` in MIT `@credify/react-certificate`.
2. **`P1` Structural Data-Model, Multi-Tenancy, Privacy, RBAC & OpenAPI Seams:**
   - **Workspace-Optional Overrides & SES Domain Ownership:** Allow `Workspace` to optionally override branding, locale, search-indexing, and `monthlyIssuedCap` (schema/DTO seam), allow nullable `workspaceId` on `CustomDomain` and `SmtpConfig` (updating 1:1 relations and repository queries), introduce `OrganizationSesDomain` (`sesDomain @id`, `organizationId`) + composite FK `(organization_id, ses_domain)` to enforce global cross-org SES uniqueness while allowing sibling workspaces to share an org's verified SES domain, and enforce fail-closed `workspaceId` host isolation across all public portal/credential/artifact/wallet endpoints while serving parent `OrganizationKey`s under `did:web:<workspace-domain>`.
   - **Multi-Page Attachment & Fail-Closed Privacy Cache Seams:** Preserve `certificate` + `badge` primary slots, add ordered `AchievementDesignAttachment` (`ada_`) and `IssuedCredentialArtifact` (`art_`) tables with `ArtifactKind` & `CredentialVisibility` (`PUBLIC | UNLISTED_NOINDEX | OWNER_OTP_ONLY`), add `visibility` on `IssuedCredential` and `searchEngineIndexing` on `Organization`/`Workspace`/`Achievement`, expose optional `visibility` and `artifacts?: IssuedCredentialArtifactDto[]` in OpenAPI `3.1.0` / `@credify/sdk`, and emit upfront fail-closed `Cache-Control: private, no-store` (+ `X-Robots-Tag` / SSR `noindex` & `403` handling) whenever `visibility !== "PUBLIC"`.
   - **Permission-First RBAC Foundation:** Add nullable `organizationId` to `Role` with composite uniqueness `(COALESCE(organization_id, ''), key)` plus a SQL `CHECK` constraint blocking system-role shadowing, and migrate all 12 remaining hardcoded `@RequireOrgRoles` / `@RequireWorkspaceRoles` routes, `RolesService.assertCanManageTargetRole`, and all `isOrgAdminRole` / role-key callers to fine-grained permissions.
   - **Day-1 Telemetry & Email Ledger:** Split `sharesLinkedinProfileCount` vs. `sharesLinkedinFeedCount` (plus granular `sharesXCount`, `sharesEmailCount`, `sharesWalletCount`, `sharesEmbedCount`, `ctaClicksCount`) on `CredentialAnalyticsDaily` and `recipient-portal-client.tsx` without double-counting `rowShares`, and introduce `EmailDelivery` (`emd_`) correlated to Resend/SES delivery, open, click, and bounce webhooks via `(provider, providerMessageId)` with monotonic status precedence.
   - **Renderer & OpenAPI Extensibility:** Relax `DesignFontFamily` in `designs.contracts.ts` & OpenAPI `3.1.0` to an extensible validated string, add optional `source` / `binding` / `borderRadius` seams on `DesignImageElement` (making `storageKey` optional when `source === "binding"`), and validate QR `foregroundColor`/`backgroundColor` contrast via a new `computeContrastRatio` helper in `color-contrast.util.ts`.
3. **`P2` Lightweight Forward-Compatibility Guards:**
   - Reserve `"f"`, `"forms"`, `"retrieve"`, `"directory"`, `"pathways"`, and `"catalog"` in `RESERVED_ORG_SLUGS` to prevent tenant slug squatting against future public routes (keeping `/org/[slug]` singular so Caddy's `/orgs/*` DID routes never collide).
   - Add `defaultLocale`, `preventDuplicateRecipientEmail` (+ composite lookup index + runtime enforcement), `isPublicCatalog`, and `enrollUrl` metadata seams on `Organization` / `Workspace` / `Achievement`, and preserve optional `amr?: string[]` in `JwtTokenService.signAccessToken` / `verifyAccessToken`.

---

## 2. Explicit Non-Goals

- Building user-facing UI or runtime pipelines for: multi-page rendering (pages 3–10), 6-digit email-OTP unlock flows, custom role management screens, per-achievement member scoping, automated lifecycle reminders, intake forms (`/f/[code]`), `CredentialDraft` (`/v1/credential-drafts`), public issuer portals (`/org/[slug]`, `/directory`), stackable pathways, TOTP MFA, per-org SAML 2.0 SSO, custom org font uploads, dynamic remote image rendering, `NotoSansHebrew`, or 23-language portal i18n/RTL (all intentionally deferred as purely additive post-`v1.0.0` specs).
- **Schema/DTO-seam-only fields in `F043` (persisted and validated, runtime enforcement/UI deferred post-`v1.0.0`):**
  - `Workspace.monthlyIssuedCap` (stored/validated on `UpdateWorkspaceDto` / `WorkspaceDto`; runtime sub-budget issuance enforcement deferred to the post-`v1.0.0` multi-brand workspace administration spec).
  - `Achievement.isPublicCatalog` and `Achievement.enrollUrl` (stored/validated on Achievement DTOs; public catalog UI deferred to the post-`v1.0.0` Issuer Profile/Directory spec).
  - Workspace-scoped `SmtpConfig` HTTP management endpoints (in `F043`, `SmtpConfig.workspaceId` is installed at the schema, `OrgEmailConfigRepository`, and `EmailService.sendForWorkspace` layers; existing `/api/orgs/current/email-config` routes continue managing org-level `workspaceId: null` config until the workspace settings UI spec ships).
- Making `IssuedCredential.recipientEmail`, `recipientEmailHash`, or `identitySalt` nullable (deferred per `ADR-011` to a future `Credify-Version`).
- Adding `DRAFT` or `SCHEDULED` to `CredentialStatus` on `issued_credentials` (drafts will live in a separate `CredentialDraft` table per `ADR-012`).
- Print-on-demand physical fulfillment, managed custom CSS/JS injection, or third-party polling connectors.
- Changing any deployed `*WorkflowV1` Temporal workflow history or activity signature (`CONSTITUTION.md` Law #7).

---

## 3. Data Model & Squashed `v1.0.0` Baseline Migration

All schema additions below are folded cleanly into `libraries/server/src/database/prisma/migrations/00000000000000_init_v1/migration.sql` (per `ADR-011` & `ADR-012`, since `stage` and `prod` have zero deployments).

### 3.1 Prefixed IDs (`libraries/helpers/src/utils/prefixed-id.util.ts`)
- Add Crockford Base32 UUIDv7 prefixes to `ENTITY_ID_PREFIXES`:
  - `AchievementDesignAttachment: "ada"`
  - `IssuedCredentialArtifact: "art"`
  - `EmailDelivery: "emd"`

### 3.2 Workspace-Optional Overrides, `OrganizationSesDomain` & Repository Rewrites
- **`Workspace` (`workspaces`):** Add nullable override columns (null = inherit from `Organization`) and reverse relations (`customDomains CustomDomain[]`, `smtpConfigs SmtpConfig[]`, `achievementDesignAttachments AchievementDesignAttachment[]`, `issuedCredentialArtifacts IssuedCredentialArtifact[]`, `emailDeliveries EmailDelivery[]`):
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
  - Update 1:1 relation `smtpConfig SmtpConfig?` → `smtpConfigs SmtpConfig[]`, and add reverse relations (`roles Role[]`, `sesDomains OrganizationSesDomain[]`, `achievementDesignAttachments AchievementDesignAttachment[]`, `issuedCredentialArtifacts IssuedCredentialArtifact[]`, `emailDeliveries EmailDelivery[]`).
- **`CustomDomain` (`custom_domains`):**
  - Add `workspaceId String? @map("workspace_id")` with relation `workspace Workspace? @relation(fields: [workspaceId], references: [id], onDelete: SetNull)` and index `@@index([organizationId, workspaceId, deletedAt])`.
  - Replace `custom_domains_org_primary_uidx` with:
    ```sql
    CREATE UNIQUE INDEX "custom_domains_scope_primary_uidx"
      ON "custom_domains" ("organization_id", COALESCE("workspace_id", ''))
      WHERE "is_primary" = true AND "deleted_at" IS NULL;
    ```
  - **Repository & Lifecycle Invariants (`CustomDomainRepository` & `WorkspaceRepository`):**
    - Add `findPrimaryActiveByScope(organizationId: string, workspaceId: string | null)` filtering `workspaceId: workspaceId ?? null` and (when `workspaceId !== null`) `workspace: { deletedAt: null }`.
    - Update `findVerifiedActiveByHostname` to reject domains whose bound `workspaceId !== null` points to a soft-deleted workspace (`workspace.deletedAt !== null`).
    - Scope `applyVerificationResult` and `setPrimaryAtomic` strictly to the target domain's `workspaceId` (`where: { organizationId, workspaceId: target.workspaceId, isPrimary: true, deletedAt: null }`) so promoting Workspace A's domain never unsets the org-level primary or Workspace B's primary.
    - In `WorkspaceRepository.softDeleteAndPromoteDefaultIfNeeded` (inside the same transaction before soft-deleting the workspace), set `isPrimary = false` and `deletedAt = now` on all active `CustomDomain` rows with `workspaceId = deletedWorkspaceId` (preventing both dangling workspace domains and any future `ON DELETE SET NULL` primary collision), returning the deleted hostnames so `WorkspacesService.softDeleteWorkspace` invokes `domainResolver?.invalidateDomainCache(organizationId, deletedHostnames, workspaceId)` post-commit.
- **New Model `OrganizationSesDomain` (`organization_ses_domains`) & `SmtpConfig` (`smtp_configs`):**
  - Add `OrganizationSesDomain`:
    - `sesDomain String @id @map("ses_domain")`
    - `organizationId String @map("organization_id")`
    - `createdAt DateTime @default(now()) @map("created_at")`
    - Relation: `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
    - Constraint: `@@unique([organizationId, sesDomain])`, `@@index([organizationId])`.
  - On `SmtpConfig` (`smtp_configs`):
    - Add `workspaceId String? @map("workspace_id")` with relation `workspace Workspace? @relation(fields: [workspaceId], references: [id], onDelete: Cascade)` and index `@@index([organizationId, workspaceId])`.
    - Drop `@unique` on `organizationId` (`smtp_configs_organization_id_key`) and drop global `smtp_configs_ses_domain_uidx`.
    - Add scope uniqueness index:
      ```sql
      CREATE UNIQUE INDEX "smtp_configs_scope_uidx"
        ON "smtp_configs" ("organization_id", COALESCE("workspace_id", ''));
      ```
    - Add optional Prisma relation `sesDomainClaim OrganizationSesDomain? @relation(fields: [organizationId, sesDomain], references: [organizationId, sesDomain], onDelete: NoAction)` generating a PostgreSQL `MATCH SIMPLE` composite FK (`ON DELETE NO ACTION`, avoiding diamond-cascade `RESTRICT` aborts when deleting an `Organization` while still blocking direct deletion of an in-use `organization_ses_domains` row):
      ```sql
      ALTER TABLE "smtp_configs"
        ADD CONSTRAINT "smtp_configs_org_ses_domain_fkey"
        FOREIGN KEY ("organization_id", "ses_domain")
        REFERENCES "organization_ses_domains" ("organization_id", "ses_domain")
        ON DELETE NO ACTION;
      ```
    - Keep `encryptedPassword` (`@map("encrypted_password")`) encrypted via `EncryptionService` with existing `buildOrgSmtpAad(organizationId, configId)` and strictly omitted from all public `select` projections (`CONSTITUTION.md` Law #4).
  - **Repository Rewrites Required by Dropping `@unique` on `SmtpConfig.organizationId`:**
    - Rewrite all 9 `where: { organizationId }` `findUnique`/`upsert`/`update` queries in `OrgEmailConfigRepository` (`org-email-config.repository.ts`) to resolve by `(organizationId, workspaceId: workspaceId ?? null)` (`findFirst` + `create` / `update({ where: { id } })`), atomically upserting `OrganizationSesDomain` when `sesDomain` is assigned and deleting unused `OrganizationSesDomain` rows when no `SmtpConfig` in the org references that `sesDomain` anymore.
    - Rewrite `OrganizationRepository.recomputeVerifiedDomain` (`organization.repository.ts:348`) and `findEmailRampStateById` (`organization.repository.ts:398–419`) to query `smtpConfigs` (`where: { organizationId, workspaceId: null }` / `findFirst` for org-level verified SES domain & active custom SMTP/SES config).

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
  - Add reverse relation `designAttachments AchievementDesignAttachment[]`.
- **`IssuedCredential` (`issued_credentials`):**
  - Add `visibility CredentialVisibility @default(PUBLIC) @map("visibility")`
  - Add reverse relation `artifacts IssuedCredentialArtifact[]`.
  - Add composite lookup index `@@index([workspaceId, achievementId, recipientEmailHash, deletedAt])`.
  - Keep `issued_credentials_status_mode_lists_chk`, `recipientEmail`, `certificate*Key`, and `badge*Key` unchanged.
- **`DesignTemplate` (`design_templates`):**
  - Add reverse relations `achievementAttachments AchievementDesignAttachment[]` and `credentialArtifacts IssuedCredentialArtifact[]`.
- **New Model `AchievementDesignAttachment` (`achievement_design_attachments`):**
  - `id String @id` (`ada_`)
  - `organizationId String @map("organization_id")`
  - `workspaceId String @map("workspace_id")`
  - `achievementId String @map("achievement_id")`
  - `designTemplateId String @map("design_template_id")`
  - `kind ArtifactKind`
  - `label String`
  - `locale String?`
  - `sortOrder Int @default(0) @map("sort_order")`
  - `visibility CredentialVisibility @default(PUBLIC)`
  - `createdAt DateTime @default(now()) @map("created_at")`
  - `updatedAt DateTime @updatedAt @map("updated_at")`
  - FKs: `organization → organizations(id) ON DELETE CASCADE`, `workspace → workspaces(id) ON DELETE CASCADE`, `achievement → achievements(id) ON DELETE CASCADE`, `designTemplate → design_templates(id) ON DELETE CASCADE` (designs are soft-deleted operationally; `CASCADE` avoids hard-delete org/workspace FK ordering failures).
  - Indexes: `@@index([achievementId, sortOrder])`, `@@index([designTemplateId])`, `@@index([organizationId, workspaceId])`.
- **New Model `IssuedCredentialArtifact` (`issued_credential_artifacts`):**
  - `id String @id` (`art_`)
  - `organizationId String @map("organization_id")`
  - `workspaceId String @map("workspace_id")`
  - `credentialId String @map("credential_id")`
  - `designTemplateId String? @map("design_template_id")`
  - `kind ArtifactKind`
  - `label String`
  - `locale String?`
  - `sortOrder Int @default(0) @map("sort_order")`
  - `visibility CredentialVisibility @default(PUBLIC)`
  - `pdfStorageKey String? @map("pdf_storage_key")`
  - `pngStorageKey String? @map("png_storage_key")`
  - `svgStorageKey String? @map("svg_storage_key")`
  - `designSnapshotJson Json? @map("design_snapshot_json")`
  - `createdAt DateTime @default(now()) @map("created_at")`
  - `updatedAt DateTime @updatedAt @map("updated_at")`
  - FKs: `organization → organizations(id) ON DELETE CASCADE`, `workspace → workspaces(id) ON DELETE CASCADE`, `credential → issued_credentials(id) ON DELETE CASCADE`, `designTemplate → design_templates(id) ON DELETE SET NULL`.
  - Indexes: `@@index([credentialId, sortOrder])`, `@@index([organizationId, workspaceId, credentialId])`.

### 3.4 Permission-First `Role` Scope & System-Role Protection
- **`Role` (`roles`):**
  - Add `organizationId String? @map("organization_id")` with relation `organization Organization? @relation(fields: [organizationId], references: [id], onDelete: Cascade)` and index `@@index([organizationId])`.
  - Drop global `@unique` on `key` (`roles_key_key`) and add:
    ```sql
    CREATE UNIQUE INDEX "roles_scope_key_uidx"
      ON "roles" (COALESCE("organization_id", ''), "key");

    ALTER TABLE "roles"
      ADD CONSTRAINT "roles_org_scope_chk" CHECK (
        ("organization_id" IS NULL)
        OR ("is_system" = false AND "key" NOT IN ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER'))
      );
    ```
  - **Repository & Seed Rewrites:**
    - Rewrite `RoleRepository.findByKey(key, organizationId?)` to query `findFirst` checking org-scoped role first when `organizationId` is given and falling back to system role (`organizationId: null`).
    - Rewrite `RoleRepository.upsertSystemRole` and `libraries/server/src/database/prisma/seed.ts` (and E2E helpers in `infra-billing.e2e.spec.ts` & `f022-async-jobs-and-hygiene.e2e.spec.ts`) from `prisma.role.findUnique/upsert({ where: { key } })` to `findFirst({ where: { organizationId: null, key } })` + `create`/`update({ where: { id } })`.
    - Scope `OrgMemberRepository.countOwners` and `hasAnyOwnerRole` strictly to `role: { key: "OWNER", isSystem: true, organizationId: null }`.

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
- **New Enums & Model `EmailDelivery` (`email_deliveries`):**
  - `EmailDeliveryKind` (`email_delivery_kind`): `INITIAL_CLAIM | RESEND | REMINDER_OPEN | REMINDER_SHARE | REMINDER_EXPIRY | REMINDER_EXPIRED | TEST`
  - `EmailDeliveryStatus` (`email_delivery_status`): `QUEUED | SENT | DELIVERED | OPENED | CLICKED | SOFT_BOUNCED | HARD_BOUNCED | COMPLAINED | FAILED | SUPPRESSED`
  - Columns: `id String @id` (`emd_`), `organizationId String @map("organization_id")`, `workspaceId String? @map("workspace_id")`, `credentialId String? @map("credential_id")`, `recipientEmailHash String @map("recipient_email_hash")`, `kind EmailDeliveryKind @default(INITIAL_CLAIM)`, `provider String`, `providerMessageId String? @map("provider_message_id")`, `status EmailDeliveryStatus @default(QUEUED)`, `bounceType String? @map("bounce_type")`, `bounceReason String? @map("bounce_reason")`, `errorSummary String? @map("error_summary")`, `sentAt DateTime? @map("sent_at")`, `deliveredAt DateTime? @map("delivered_at")`, `openedAt DateTime? @map("opened_at")`, `clickedAt DateTime? @map("clicked_at")`, `bouncedAt DateTime? @map("bounced_at")`, `complainedAt DateTime? @map("complained_at")`, `createdAt DateTime @default(now()) @map("created_at")`, `updatedAt DateTime @updatedAt @map("updated_at")`.
  - FKs: `organization → organizations(id) ON DELETE CASCADE`, `workspace → workspaces(id) ON DELETE SET NULL`, `credential → issued_credentials(id) ON DELETE SET NULL`.
  - Indexes: `@@index([organizationId, workspaceId, createdAt])`, `@@index([credentialId, createdAt])`, `@@index([provider, providerMessageId])`, `@@index([organizationId, recipientEmailHash, createdAt])`, `@@index([createdAt])`.
- **Explicit `select` Enforcement (`CONSTITUTION.md` Law #4):**
  - Add **both** `"emailDelivery"` and `"issuedCredentialArtifact"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
  - `EmailDelivery` NEVER stores raw plaintext recipient emails (only `recipientEmailHash`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Mail Provider Interface, `cc`/`bcc`, `EmailDelivery` & Monotonic Webhook Correlation
- **Provider Interface (`libraries/server/src/providers/mail/email-provider.interface.ts`):**
  - Add optional `cc?: string[]` and `bcc?: string[]` to `SendEmailInput`.
  - Fix `EmailService.buildResolvedMessage`: resolve `replyTo` as `input.replyTo?.trim() || overrides?.replyTo?.trim()` (per-email takes priority over org/workspace default).
  - Forward `cc` and `bcc` in `NodemailerSmtpProvider`, `ResendEmailProvider`, `AwsSesV2DkimProvider`, and `ConsoleEmailProvider`.
  - **AWS SESv2 Raw MIME Privacy Invariant (`aws-sesv2-dkim.provider.ts`):** In `buildRawMimeMessage`, emit `Cc:` when `cc` is present, **NEVER** emit a `Bcc:` header inside the raw MIME payload, and pass both `CcAddresses` and `BccAddresses` in `SendEmailCommand.Destination`.
- **Suppression, Quota & `EmailDelivery` Recording (`EmailService`):**
  - Extend the existing 3rd `options` parameter on `sendForOrganization(organizationId, input, options?)` and new `sendForWorkspace(organizationId, workspaceId, input, options?)` to `options?: { quotaMode?: "sync" | "async"; deliveryContext?: { credentialId?: string; workspaceId?: string; kind: EmailDeliveryKind } }` (preserving existing `quotaMode` callers).
  - Resolution order for `SmtpConfig`: workspace-scoped `(organizationId, workspaceId)` → org-scoped `(organizationId, null)` → platform default.
  - Suppression & Quota Rules:
    - Run `filterSuppressedRecipients` across `to`, `cc`, and `bcc`. If **all** `to` recipients are suppressed, suppress the entire send (never dispatch with empty `to` even if `cc`/`bcc` contains unsuppressed addresses).
    - Pass all unsuppressed `[...to, ...cc, ...bcc]` recipients to `EmailVelocityRampService` and daily email quota counting.
  - Recording `EmailDelivery` (1 row per primary `to` recipient when `options?.deliveryContext` is provided):
    - On successful provider dispatch: persist `status: "SENT"`, `provider`, `providerMessageId`, `sentAt: now`.
    - On suppression skip: persist `status: "SUPPRESSED"`, `errorSummary: "recipient_suppressed"`.
    - On velocity-ramp deferral/skip (`rate_limited_skip`) or provider throw: persist `status: "FAILED"`, `errorSummary: "rate_limited_skip"` (or truncated sanitized error message).
- **Webhook Correlation (`MailWebhooksService`, `CONSTITUTION.md` Law #8 No-Throw):**
  - Correlate Resend Svix events (`email.delivered`, `email.opened`, `email.clicked`, `email.bounced` [soft & permanent], `email.complained`) using `provider = "resend"` and `providerMessageId = data.email_id` (narrowed by `recipientEmailHash` when recipient email is present in payload).
  - Correlate AWS SES SNS notifications (`Delivery`, `Open`, `Click`, `Bounce` [Transient & Permanent], `Complaint`) using `provider = "ses"` (matching `AwsSesV2DkimProvider.id`) and `providerMessageId = sesMessage.mail.messageId` (narrowed by `recipientEmailHash` per recipient).
  - **Monotonic Status Precedence:** Enforce rank order `QUEUED (0) < SENT (1) < SOFT_BOUNCED (2) < DELIVERED (3) < OPENED (4) < CLICKED (5) < HARD_BOUNCED (6) < COMPLAINED (7)` so a transient soft bounce (e.g., greylisting) still records `bouncedAt`/`bounceType`/`bounceReason` while allowing subsequent delivery/engagement retries to advance `status`, and late `DELIVERED` events never downgrade `OPENED`, `CLICKED`, `HARD_BOUNCED`, or `COMPLAINED` (always preserving first-occurrence timestamps via `existing ?? eventTime`).
  - Wrap all `EmailDelivery` updates in isolated `try/catch` blocks so DB errors log and never throw or block existing global `EmailSuppression` writes on permanent hard bounces / complaints.

### 4.2 Snapshot Background Retention, Storage Accounting & Maintenance Cleanup
- **Snapshot Retention (`designs.service.ts`):**
  - In `DesignsService.updateDesign`, unconditionally retain `previousBackgroundKey` on replacement (remove immediate `storageService.delete(previousBackgroundKey)`) AND remove `replacingKey: previousBackgroundKey` from `uploadDesignBackground` so `OrgStorageAccountingService.uploadForOrg` counts the new upload accurately against `storageMb` quota until orphan GC reclaims unreferenced assets.
- **`MaintenanceCleanupService` (`maintenance-cleanup.service.ts`) & `MaintenanceCleanupResultDto`:**
  - **Orphan Design Asset GC:** Scan `StorageObjectStat` rows with `category = "design_bg"`, `storageKey` starting with `"public/designs/"`, and `createdAt < now - 24h` (24-hour grace window protects active in-progress Design Studio overlay uploads via `uploadDesignAsset`). Respect `StorageProvider` Law #9 (never require bucket `list()`). Delete an object (via `OrgStorageAccountingService.deleteForOrg`) only if its `storageKey` is absent from all `DesignTemplate.backgroundStorageKey`, `DesignTemplate.elementsJson`, `IssuedCredential.designSnapshotJson`, and `IssuedCredentialArtifact.designSnapshotJson` for that `organizationId`.
  - **`isTest: true` Artifact Pruning:** Before deleting expired `isTest: true` `IssuedCredential` rows in step 11, delete all non-null `pdfStorageKey`/`pngStorageKey`/`svgStorageKey` objects from their `IssuedCredentialArtifact` rows via `OrgStorageAccountingService.deleteForOrg`.
  - **`EmailDelivery` Retention:** Add env-configurable `RETENTION_EMAIL_DELIVERY_DAYS` (default `180` days, registered in `ConfigurationChecker`) pruning `EmailDelivery` rows older than cutoff in bounded batches.
  - Extend `MaintenanceCleanupResultDto` with `orphanedDesignAssetsDeleted: number` and `emailDeliveriesPruned: number`.

### 4.3 DTOs, OpenAPI `3.1.0`, Analytics Channels, Renderer & MIT SDKs
- **New/Updated DTOs & Validation Rules:**
  - **`IssuedCredentialArtifactDto` (`credentials.contracts.ts` & `v1-openapi.builder.ts`):**
    ```ts
    export interface IssuedCredentialArtifactDto {
      id: string; // art_...
      kind: ArtifactKind;
      label: string;
      locale: string | null;
      sortOrder: number;
      visibility: CredentialVisibility;
      hasPdf: boolean;
      hasPng: boolean;
      hasSvg: boolean;
      createdAt: string;
    }
    ```
    Expose `visibility: CredentialVisibility` and `artifacts: IssuedCredentialArtifactDto[]` (default `[]`) on `IssuedCredentialDto` and `PublicCredentialResponseDto` (public endpoints strip any artifact with `visibility === "OWNER_OTP_ONLY"`).
  - **`CreateCustomDomainDto` / `CustomDomainDto`:** Add optional `workspaceId?: string | null` (`ParseEntityId` prefix `ws_`). When non-null, `DomainsService.createDomain` validates that `workspaceId` belongs to `organizationId` and `deletedAt === null` (else `404 WORKSPACE_NOT_FOUND`).
  - **`UpdateWorkspaceDto` / `WorkspaceDto` (`PATCH /api/workspaces/current`, `GET /api/workspaces*`):** Add optional nullable branding/override fields (`displayName` ≤ 120 chars, `logoUrl` / `faviconUrl` / `issuerWebsiteUrl` safe `https://` URLs, `brandPrimaryColor` `#RRGGBB`, `portalSupportEmail` valid email, `portalFooterText` ≤ 280 chars, `linkedinOrganizationId` numeric string, `defaultLocale` BCP-47 regex `^[a-z]{2,3}(-[A-Za-z]{2,4})?$`, `searchEngineIndexing` boolean, `monthlyIssuedCap` int `>= 1` or null).
  - **`UpdateOrganizationDto` / `UpdateOrgBrandingDto` / `OrganizationDto`:** Add optional `defaultLocale` (BCP-47) and `searchEngineIndexing` (boolean).
  - **`CreateAchievementDto` / `UpdateAchievementDto` / `AchievementDto` & `/v1/achievements` OpenAPI:** Add optional `defaultLocale` (BCP-47 or null), `searchEngineIndexing` (boolean or null), `defaultVisibility` (`CredentialVisibility`), `preventDuplicateRecipientEmail` (boolean), `isPublicCatalog` (boolean), `enrollUrl` (safe `https://` URL ≤ 512 chars or null).
  - **`CreateCredentialDto` / `IssueV1CredentialDto` / `PatchCredentialDto`:** Add optional `visibility?: CredentialVisibility` (on creation defaults to `achievement?.defaultVisibility ?? "PUBLIC"`; `PATCH` allows updating `visibility`).
- **Analytics Channel Split & Non-Double-Counting Contract (`analytics-backpack.contracts.ts`, `analytics.dto.ts`, `analytics.service.ts`):**
  - `AnalyticsShareChannel` already includes `"embed_badge"`, `"apple_wallet"`, `"google_wallet"`; add `"linkedin_profile"` and `"linkedin_feed"` (and add `"CTA_CLICK"` to `AnalyticsEventType` + `RecordAnalyticsEventDto`).
  - **Exact Increment Table (zero double-counting — `rowShares = sharesLinkedinCount + sharesCopyLinkCount + sharesOtherCount` stays unchanged so all existing charts & E2E tests pass):**
    - `"linkedin_profile"` → `sharesLinkedinProfileCount++` **and** `sharesLinkedinCount++`
    - `"linkedin_feed"` → `sharesLinkedinFeedCount++` **and** `sharesLinkedinCount++`
    - `"linkedin"` (legacy) → `sharesLinkedinCount++` only
    - `"copy_link"` → `sharesCopyLinkCount++`
    - `"x"` → `sharesXCount++` **and** `sharesOtherCount++`
    - `"email"` → `sharesEmailCount++` **and** `sharesOtherCount++`
    - `"apple_wallet"` / `"google_wallet"` → `sharesWalletCount++` **and** `sharesOtherCount++`
    - `"embed_badge"` → `sharesEmbedCount++` **and** `sharesOtherCount++`
    - `"other"` → `sharesOtherCount++` only
    - `eventType: "CTA_CLICK"` → `ctaClicksCount++` (not added to `rowShares`).
  - Extend `AnalyticsSharesByChannelDto` with `linkedinProfile`, `linkedinFeed`, `x`, `email`, `wallet`, `embed`; extend `AnalyticsSummaryKpisDto` with `totalCtaClicks`; extend `AnalyticsDailyPointDto` with `ctaClicks`; update `AnalyticsService.recordShare` signature & persistence; update `apps/frontend/src/components/recipient-portal-client.tsx` to emit `"linkedin_profile"` on "Add to LinkedIn Profile" and `"linkedin_feed"` on "Share to LinkedIn Feed".
- **Renderer Extensibility, QR Contrast & MIT SDK Sync:**
  - `DesignFontFamily`: widen to `BuiltInDesignFontFamily | (string & {})` with OpenAPI `anyOf` (`enum` of 6 built-ins OR `pattern: "^org_font:[a-z0-9_-]{4,64}$"`). Deterministic runtime rule: `validateDesignElements` accepts built-ins and valid `org_font:*` strings; `FontRegistryService` falls back cleanly to `"NotoSans"` for unregistered `org_font:*` IDs until custom font upload ships.
  - `DesignImageElement`: add optional `source?: "storage" | "binding"` (default `"storage"`), `binding?: string` (`^\{\{custom\.[a-zA-Z0-9_.-]+\}\}$`), and `borderRadius?: number` (`0..512`), making `storageKey` optional when `source === "binding"`. Deterministic runtime rule: `validateDesignElements` accepts valid `source: "binding"` elements; `CredentialRenderService` skips `source: "binding"` layers safely until dynamic image rendering ships.
  - `DesignQrElement` Contrast Validation: export `computeContrastRatio(fgHex: string, bgHex: string): number` in `libraries/helpers/src/utils/color-contrast.util.ts`; validate `foregroundColor` (default `#0f172a`) and `backgroundColor` (default `#ffffff`) as valid `#RRGGBB` hex strings with contrast ratio `>= 4.5` in `validateDesignElements` (returning `400 QR_LOW_CONTRAST` otherwise).
  - Reserve `"f"`, `"forms"`, `"retrieve"`, `"directory"`, `"pathways"`, and `"catalog"` in `RESERVED_ORG_SLUGS` (`libraries/helpers/src/utils/reserved-slugs.util.ts`).
  - Add `"NotoSerif"` and `"DancingScript"` to `CertificateFontFamily` in `sdks/react-certificate/src/index.tsx` (preserving MIT isolation per Law #2), and regenerate `sdks/sdk/src/generated/v1-openapi.ts`.

### 4.4 Workspace Host Isolation, DID Anchoring & Brand Resolution
- **Signature Compatibility:** Preserve existing positional arguments on `PortalUrlService`:
  - `resolvePortalOrigin(organizationId: string, verifiedCustomHost?: string | null, workspaceId?: string | null): Promise<string>`
  - `buildCredentialPortalUrl(organizationId: string, credentialId: string, verifiedCustomHost?: string | null, workspaceId?: string | null): Promise<string>`
- **Resolver & Cache Keys:**
  - Extend `ResolvedCustomHostOrg` on `DomainResolverPort` / `DomainsResolverAdapter` with `workspaceId: string | null` while preserving all existing fields (`organizationId: string`, `organizationSlug: string`, `hostname: string`, `isPrimary: boolean`).
  - Key primary domain cache per scope: `credify:domain:primary:${organizationId}:${workspaceId ?? "org"}` (invalidating the exact scope key on domain verify/promote/delete).
  - Preserve existing positional parameters on `DidService.resolveActiveIssuerDid(organizationId: string, requestHost?: string, tx?: Prisma.TransactionClient, workspaceId?: string | null)` so it checks workspace-bound primary `CustomDomain` before falling back to org-level primary `CustomDomain` and platform DID; `/.well-known/did.json` on workspace-bound custom domains serves the parent `Organization`'s active `OrganizationKey`s (`keyUsage = "ASSERTION"`).
- **Mandatory Host Isolation Across All 6 Public Call Sites:**
  - Update `PublicPortalService.assertHostAccessForCredential(organizationId: string, workspaceId: string, effectiveHost?: string | null)` — when the request arrives on a workspace-bound `CustomDomain` (`host.workspaceId !== null`), require `host.workspaceId === workspaceId` (fail-closed `404` otherwise).
  - Thread `credential.workspaceId` through all 6 call sites:
    1. `PublicPortalService.getPortalCredential`
    2. `PublicCredentialsController.getPublicCredential` (`GET /api/public/credentials/:id`)
    3. `PublicCredentialsController.getPublicCredentialAchievement` (`GET /api/public/credentials/:id/achievement`)
    4. `CredentialArtifactService.loadPublicPreviewArtifact` (`GET /api/public/credentials/:id/preview`)
    5. `CredentialArtifactService.loadPublicOgImageArtifact` (`GET /api/public/credentials/:id/og-image`)
    6. `CredentialArtifactService.loadPublicDownloadArtifact` (`GET /api/public/credentials/:id/download`) **and** `WalletPassService` (`/wallet/apple`, `/wallet/google`).
- **Effective Branding Inheritance Helper:**
  - Add `resolveEffectiveBranding(organization, workspace?)` (null workspace fields inherit from `Organization`) and apply it consistently across `PublicPortalService.resolveHostContext` (loading bound workspace when `host.workspaceId !== null`), `PublicPortalService.getPortalCredential` (including `badgeEmbedHtml` and `shareActions`), `CredentialArtifactService`, and `B2bCredentialsService.sendCredentialEmail`.

### 4.5 Fail-Closed Public Cache Control, Visibility & SSR `403` / `noindex`
- **Upfront Fail-Closed Headers:** On all public credential endpoints (`PublicPortalController.getPortalCredential`, `PublicCredentialsController` `GET /:id`, `/:id/achievement`, `/preview`, `/og-image`, `/download`, and `PublicWalletController` `/wallet/apple`, `/wallet/google`), set `res.setHeader("Cache-Control", "private, no-store")` **before** calling service methods so any thrown `403` / `404` / `451` response can never be cached by Cloudflare or Caddy.
- **Visibility Policy (100% consistent across `§4.5` and `§5`):**
  - `visibility === "OWNER_OTP_ONLY"`: Keep `Cache-Control: private, no-store` (no `ETag`), emit `X-Robots-Tag: noindex, nofollow`, and throw `403 CREDENTIAL_OWNER_ACCESS_REQUIRED` across portal, public JSON-LD, preview, OG image, download, and wallet pass endpoints. In `B2bCredentialsService.sendCredentialEmail`, omit the inline `/preview` `<img>` tag when `visibility === "OWNER_OTP_ONLY"`.
  - `visibility === "UNLISTED_NOINDEX"`: Keep `Cache-Control: private, no-store` (no `ETag`) and emit `X-Robots-Tag: noindex, nofollow` (never publicly edge-cached).
  - `visibility === "PUBLIC"`: Preserve existing `F042` status-aware `Cache-Control: public, max-age=...` + weak `ETag`; if resolved `searchEngineIndexing === false` (`achievement.searchEngineIndexing ?? workspace.searchEngineIndexing ?? organization.searchEngineIndexing`), still emit `X-Robots-Tag: noindex, nofollow`.
- **Frontend SSR Contract (`portal.contracts.ts`, `portal-ssr.ts`, `c/[id]/page.tsx`):**
  - Add `searchEngineIndexing: boolean` to `PublicPortalCredentialDto` (always `false` when `visibility !== "PUBLIC"`).
  - In `apps/frontend/src/lib/portal-ssr.ts`, handle HTTP `403` cleanly as `{ status: "owner_access_required" }`; in `apps/frontend/src/app/(portal)/c/[id]/page.tsx`, emit `robots: { index: false, follow: false }` whenever `result.status === "quarantined" || result.status === "owner_access_required" || (result.status === "ok" && !result.data.searchEngineIndexing)` and render a clean owner-restricted notice shell on `owner_access_required`.

### 4.6 Permission-First RBAC Migration & JWT `amr` Seam
- **Exact 12-Route Migration Table (`organizations.controller.ts` & `workspaces.controller.ts`):**

  | Route | Previous Guard | New Permission Guard |
  | :--- | :--- | :--- |
  | `PATCH /api/orgs/current` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:update")` |
  | `DELETE /api/orgs/current` | `@RequireOrgRoles("OWNER")` | `@RequireOrgPermissions("org:delete")` |
  | `PATCH /api/orgs/current/members/:userId` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:members:manage")` |
  | `DELETE /api/orgs/current/members/:userId` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:members:manage")` |
  | `GET /api/orgs/current/invites` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:invites:manage")` |
  | `POST /api/orgs/current/invites` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:invites:manage")` |
  | `DELETE /api/orgs/current/invites/:inviteId` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("org:invites:manage")` |
  | `POST /api/workspaces` | `@RequireOrgRoles("OWNER", "ADMIN")` | `@RequireOrgPermissions("workspace:create")` |
  | `PATCH /api/workspaces/current` | `@RequireWorkspaceRoles("OWNER", "ADMIN")` | `@RequireWorkspacePermissions("workspace:update")` |
  | `DELETE /api/workspaces/current` | `@RequireWorkspaceRoles("OWNER", "ADMIN")` | `@RequireWorkspacePermissions("workspace:delete")` |
  | `POST /api/workspaces/current/members` | `@RequireWorkspaceRoles("OWNER", "ADMIN")` | `@RequireWorkspacePermissions("workspace:members:manage")` |
  | `DELETE /api/workspaces/current/members/:userId` | `@RequireWorkspaceRoles("OWNER", "ADMIN")` | `@RequireWorkspacePermissions("workspace:members:manage")` |

- **Non-Decorator Callers & Role-Hierarchy Safety:**
  - Define `hasImplicitAllWorkspaceAccess(permissions: readonly string[]): boolean` returning `permissions.includes("workspace:create")` (held by system `OWNER` and `ADMIN`, not by `MEMBER` or `VIEWER`).
  - Update `WorkspacesService.listWorkspaces` & `resolveWorkspaceContext`, `workspaces.controller.ts:57`, `mcp-oauth.service.ts:506`, and `org-invites.service.ts:207` to pass `permissions` and check `hasImplicitAllWorkspaceAccess(permissions)`.
  - Update `apps/backend/src/api/v1/v1-audit-logs.controller.ts:62` to check `req.orgContext.permissions.includes("org:audit:read")` instead of `isOrgAdminRole`.
  - Refactor `RolesService.assertCanManageTargetRole(actorPermissions, targetRolePermissions, targetRoleKey, isTargetSystemOwner)` to authorize via actor permissions (`org:members:manage` / `org:invites:manage` / `workspace:members:manage`), reserving assigning/modifying/removing the system `OWNER` role (`key === "OWNER" && isSystem`) strictly to actors holding `"org:delete"`, and blocking privilege escalation (actors without `"org:delete"` cannot assign a role containing permissions they do not themselves hold).
- **JWT `amr` Seam (`libraries/server/src/domains/auth/jwt.service.ts`):**
  - Add optional `amr?: string[]` to `AccessTokenPayload` and update both `JwtTokenService.signAccessToken` (include `amr` when provided) and `JwtTokenService.verifyAccessToken` (parse and preserve validated `string[]` `amr` instead of stripping it). Keep `OAuthIdentity.provider` unconstrained `String`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant & Workspace Isolation:** Every query against `AchievementDesignAttachment`, `IssuedCredentialArtifact`, `EmailDelivery`, `OrganizationSesDomain`, workspace `CustomDomain`, workspace `SmtpConfig`, and org-scoped `Role` MUST filter by `organizationId` (and `workspaceId` where scoped). Cross-workspace custom-domain requests fail closed (`404`).
- **Cross-Org SES Domain Protection:** `OrganizationSesDomain` primary key on `ses_domain` plus composite FK `(organization_id, ses_domain)` on `smtp_configs` enforces at the database level that two different organizations can never share or hijack a verified SES domain, while sibling workspaces in the same organization can share it safely.
- **Zero CDN Cache Poisoning:** All public credential, portal, preview, OG, download, and wallet endpoints set `Cache-Control: private, no-store` upfront before any service call and never attach `ETag` or `public` cache headers when `visibility !== "PUBLIC"`.
- **Secret Projection Hygiene (`Law #4`):** `SmtpConfig.encryptedPassword` stays excluded from all public `select` projections; `EmailDelivery` stores only `recipientEmailHash` (never plaintext email); both `emailDelivery` and `issuedCredentialArtifact` are added to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
- **GDPR DSAR Compliance (`F023`):**
  - Extend `DsarExportPayloadDto` (`libraries/helpers/src/contracts/governance.contracts.ts`) with `emailDeliveries` (exporting sanitized `id`, `credentialId`, `kind`, `provider`, `status`, `sentAt`, `deliveredAt`, `openedAt`, `bouncedAt`, `complainedAt` matched by `(organizationId, recipientEmailHash)`).
  - On GDPR Art. 17 erasure in `PrivacyDsarService`: anonymize matching `EmailDelivery` rows (re-hash `recipientEmailHash` with erasure salt and set `bounceReason = null`, `errorSummary = null` so SMTP diagnostic strings cannot retain PII), collect all `IssuedCredentialArtifact` storage keys (`pdfStorageKey`, `pngStorageKey`, `svgStorageKey`), null those columns in DB inside the erasure transaction, and delete the storage objects post-commit via `OrgStorageAccountingService.deleteForOrg`.
- **Duplicate-Email Guard Ordering (`Achievement.preventDuplicateRecipientEmail`):**
  - Execute the duplicate check **after** `externalId` idempotent dedup (so idempotent retries still return `200 OK`) and **before** `EmailVelocityRampService` and billing quota consumption.
  - Exclude `status IN ('REVOKED', 'FAILED')`, `isTest = true`, and `deletedAt IS NOT NULL`.
  - Direct issuance throws `409 DUPLICATE_RECIPIENT_CREDENTIAL`; batch issuance (`issueBatchWorkflowV1`) records a per-row `DUPLICATE_RECIPIENT_CREDENTIAL` failure without aborting other valid rows in the batch.
- **Zero-Fork Self-Hosted Parity (`Law #3`):** Workspace branding/domain overrides, visibility/`noindex` controls, duplicate-email guards, and `EmailDelivery` tracking work identically when `BILLING_ENABLED !== "true"`.

---

## 6. Acceptance Criteria

- `AC-1` **(Snapshot Background Fix & Orphan GC):** Replacing a `DesignTemplate` background retains `previousBackgroundKey` without bypassing `storageMb` quota (`replacingKey` removed); `PATCH /api/v1/credentials/:id` and `POST /api/v1/credentials/:id/re-render` (`designSource: "snapshot"`) succeed with the original background; `MaintenanceCleanupService` deletes unreferenced `design_bg` objects older than `24h` while keeping objects referenced by snapshots or uploaded `< 24h` ago.
- `AC-2` **(`replyTo`, `cc`/`bcc` & SESv2 MIME Privacy):** Explicit `input.replyTo` overrides `SmtpConfig.replyTo`; `cc`/`bcc` pass suppression & quota/ramp checks; suppressing all `to` recipients suppresses the entire send; `AwsSesV2DkimProvider` raw MIME includes `Cc:` and never emits a `Bcc:` header.
- `AC-3` **(`EmailDelivery` Ledger, Monotonic Webhooks & Retention):** Issuing/resending a credential writes an `EmailDelivery` (`emd_`) row; simulated Resend (`data.email_id`) and AWS SES (`mail.messageId`, `provider = "ses"`) webhooks update status/timestamps monotonically (transient `SOFT_BOUNCED` advances on subsequent `DELIVERED`, while late `DELIVERED` never downgrades `OPENED`, `CLICKED`, `HARD_BOUNCED`, or `COMPLAINED`) without throwing; `MaintenanceCleanupService` prunes rows older than `RETENTION_EMAIL_DELIVERY_DAYS`.
- `AC-4` **(Workspace Overrides, SES Sharing & 6-Site Host Isolation):** Sibling workspaces in the same org can share a verified `OrganizationSesDomain` while a second org attempting to claim the same `sesDomain` is rejected; binding distinct `CustomDomain`s to Workspace A and Workspace B isolates all 6 public routes (`portal`, `GET /:id`, `/:id/achievement`, `/preview`, `/og-image`, `/download`, plus `/wallet/*`) with fail-closed `404`; Workspace A's `/.well-known/did.json` serves parent org keys; soft-deleting Workspace A cleans up its primary custom domain and invalidates its domain cache post-commit; workspace branding overrides fall back to `Organization` when null.
- `AC-5` **(Multi-Page Artifact Schema & OpenAPI):** `AchievementDesignAttachment` (`ada_`) and `IssuedCredentialArtifact` (`art_`) exist in the squashed baseline migration; `IssuedCredentialDto` and `PublicCredentialResponseDto` expose `visibility` and `artifacts[]` (`IssuedCredentialArtifactDto`) in OpenAPI `3.1.0` and regenerated `@credify/sdk`, stripping `OWNER_OTP_ONLY` artifacts on public responses.
- `AC-6` **(Fail-Closed Privacy, `noindex` & SSR `403`):** `OWNER_OTP_ONLY` credentials emit `Cache-Control: private, no-store` + `X-Robots-Tag: noindex, nofollow`, return `403 CREDENTIAL_OWNER_ACCESS_REQUIRED` across portal/JSON-LD/preview/OG/download/wallet endpoints, omit `/preview` images in claim emails, and render an owner-restricted `noindex` SSR shell on `/c/[id]`; `UNLISTED_NOINDEX` emits `Cache-Control: private, no-store` (no `ETag`) + `noindex`; `searchEngineIndexing = false` emits `noindex` on `PUBLIC` credentials.
- `AC-7` **(Permission-First RBAC & Shadowing Guard):** `Role` supports nullable `organizationId` and rejects org-scoped `is_system = true` or `key IN ('OWNER','ADMIN','MEMBER','VIEWER')` at the DB level; all 12 migrated routes in `organizations.controller.ts` and `workspaces.controller.ts`, plus `v1-audit-logs.controller.ts`, `WorkspacesService.listWorkspaces`, and `RolesService.assertCanManageTargetRole`, authorize a custom org-scoped role holding the required permissions (while blocking privilege escalation and reserving system `OWNER` edits to holders of `org:delete`).
- `AC-8` **(Analytics Split Without Double-Counting):** "Add to LinkedIn Profile" increments `sharesLinkedinProfileCount` + `sharesLinkedinCount`; "Share to LinkedIn Feed" increments `sharesLinkedinFeedCount` + `sharesLinkedinCount`; `x`, `email`, `apple_wallet`/`google_wallet`, `embed_badge` increment both their granular columns and `sharesOtherCount`; `CTA_CLICK` increments `ctaClicksCount` only; `totalShares` has zero double-counting and all existing analytics/wallet E2E tests pass.
- `AC-9` **(Renderer Extensibility, QR Contrast & MIT SDK):** OpenAPI `DesignFontFamily` accepts built-ins and `org_font:*` (falling back to `"NotoSans"` at render time); `DesignImageElement` accepts `source: "binding"` without `storageKey` (skipped safely at render time); QR `foregroundColor`/`backgroundColor` contrast `< 4.5:1` fails with `400 QR_LOW_CONTRAST`; `@credify/react-certificate` exports `NotoSerif` and `DancingScript`.
- `AC-10` **(Reserved Slugs, Duplicate Guard & JWT `amr`):** Unit tests confirm `isReservedOrgSlug("f") === true`, and HTTP org creation returns `400` for `f`, `forms`, `retrieve`, `directory`, `pathways`, and `catalog`; `Achievement.preventDuplicateRecipientEmail = true` returns `409 DUPLICATE_RECIPIENT_CREDENTIAL` on live duplicates (after `externalId` dedup and before velocity ramp/quota), ignores `isTest`/`REVOKED`/`FAILED`, and isolates failures per row in batches; `JwtTokenService` round-trips optional `amr: string[]`.
- `AC-11` **(Zero Temporal `v1` Regression & GDPR DSAR):** All existing `*WorkflowV1` workflows pass determinism & E2E tests untouched; GDPR DSAR export includes `emailDeliveries`, and Art. 17 erasure anonymizes `EmailDelivery` rows (nulling `bounceReason`/`errorSummary`) and clears/deletes `IssuedCredentialArtifact` storage keys.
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

# 3. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites (schema/migration, SES ownership, RBAC, isolation, webhooks, DSAR)
pnpm run test:e2e

# 4. Playwright browser E2E suite (LinkedIn Profile vs Feed tracking, noindex meta, 403 owner-access shell, portal rendering)
pnpm run test:e2e:browser
```
