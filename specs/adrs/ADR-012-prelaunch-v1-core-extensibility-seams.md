---
id: ADR-012
title: Pre-Launch v1.0.0 Core Extensibility Seams — Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, RBAC & Day-1 Telemetry
status: accepted
date: 2026-12-29
---

# ADR-012 — Pre-Launch `v1.0.0` Core Extensibility Seams: Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, RBAC & Day-1 Telemetry

## Context

Following completion of Milestone 10 (`F039`–`F041`, `ADR-011`) and Milestone 11 (`F042`), Credify remains pre-`v1.0.0` in `stage` and `prod` (zero live production tenants). A full pre-launch core-architecture extensibility audit against enterprise credentialing capabilities—multi-brand workspaces, multi-page credential packets (3–10 documents with per-page privacy), un-signed drafts and intake forms, automated lifecycle reminders, stackable pathways, public issuer catalogs, custom RBAC, and granular LinkedIn/email analytics—identified three live pre-launch defects and a narrow set of irreversible schema, index, OpenAPI `2027-01-01`, and CDN caching traps that would require painful breaking migrations or cause irreversible Day-1 telemetry loss if discovered after production launch:

1. **Live Pre-Launch Defects:**
   - `DesignsService.updateDesign` immediately deletes `previousBackgroundKey` from `StorageService` when a background is replaced, even though previously issued credentials store `backgroundStorageKey` by reference inside `IssuedCredential.designSnapshotJson`—breaking future `PATCH` or `reRender(designSource: "snapshot")` calls.
   - `EmailService.buildResolvedMessage` resolves `replyTo` as `overrides?.replyTo?.trim() || input.replyTo?.trim()`, causing org-level `SmtpConfig.replyTo` to silently override per-email / per-achievement `replyTo`.
   - `@credify/react-certificate` (`CertificateFontFamily`) omits `NotoSerif` and `DancingScript`, drifting from the 6 bundled server fonts.
2. **Irreversible Database & Tenancy Constraints:**
   - `custom_domains_org_primary_uidx` and `smtp_configs_organization_id_key` enforce a hard 1-per-organization limit, `smtp_configs_ses_domain_uidx` blocks sibling workspaces from sharing a verified SES domain, and `PublicPortalService` / `DomainsResolverAdapter` isolate custom domains by `organizationId` only—blocking multi-brand workspaces under one billing organization.
   - `Role` has no `organizationId` column (global `roles_key_key` unique constraint) and 12 routes in `organizations.controller.ts` and `workspaces.controller.ts` (plus `RolesService.assertCanManageTargetRole` and `isOrgAdminRole` callers) still hardcode system role keys instead of fine-grained permissions.
   - `Achievement` and `IssuedCredential` model only 2 scalar deliverable slots (`certificate` + `badge`), while `PublicPortalController` and `PublicCredentialsController` emit `Cache-Control: public, max-age=15..300` without visibility awareness or `noindex` controls.
3. **Irreversible Day-1 Telemetry & Contract Freezes:**
   - Both "Add to LinkedIn Profile" and "Share to LinkedIn Feed" collapse into a single `sharesLinkedinCount` counter (and X, email, wallets, and embeds collapse into `sharesOtherCount`), permanently losing historical channel splits once production traffic begins.
   - `MailWebhooksService` writes only to the global `EmailSuppression` table and discards `providerMessageId`, `credentialId`, delivery, open, click, and soft-bounce events; `SendEmailInput` omits `cc` and `bcc`.
   - `DesignFontFamily` is a closed 6-value OpenAPI enum and `DesignImageElement` accepts static `storageKey` only (blocking future custom org fonts and dynamic recipient photo / signature URL bindings without touching `2027-01-01` schemas).
   - Early organizations could squat future public route slugs (`f`, `forms`, `retrieve`, `directory`, `pathways`, `catalog`) unless reserved prior to launch.

## Decision

We authorize **Milestone 12 (`F043`)** as the final pre-`v1.0.0` core-extensibility foundation wave, folded cleanly into the single `00000000000000_init_v1` baseline migration while zero production tenants exist:

1. **Workspace-Optional Overrides (Inheritance Model):** Keep `Organization` as the default branding, key-custody (`OrganizationKey` / `StatusList`), and billing parent, while allowing `Workspace` to optionally override branding fields, `defaultLocale`, `searchEngineIndexing`, and `monthlyIssuedCap` (schema seam). Add nullable `workspaceId` to `CustomDomain` and `SmtpConfig` (updating partial unique indexes and repository queries), introduce a lightweight `OrganizationSesDomain` ownership table (`sesDomain @id`, `organizationId`, `@@unique([organizationId, sesDomain])`) referenced by composite FK `(organization_id, ses_domain)` from `smtp_configs` so PostgreSQL simultaneously enforces global cross-org SES domain uniqueness and allows sibling workspaces in the same org to share a verified SES domain, enforce strict fail-closed `workspaceId` host isolation across all public portal/credential/artifact/wallet endpoints when a custom domain is bound to a workspace, and serve parent `OrganizationKey`s under `did:web:<workspace-domain>`.
2. **Primary Slots + Ordered Multi-Page Artifact & Privacy Seam:** Preserve `certificate` + `badge` as primary first-class slots (zero regression for `F030` UX and OBv3 primary baking), and introduce ordered `AchievementDesignAttachment` (`ada_`) and `IssuedCredentialArtifact` (`art_`) tables with `ArtifactKind` and `CredentialVisibility` (`PUBLIC | UNLISTED_NOINDEX | OWNER_OTP_ONLY`). Add `visibility` on `IssuedCredential`, `searchEngineIndexing` on `Organization`/`Workspace`/`Achievement`, optional `artifacts[]` on `IssuedCredentialDto`, and upfront fail-closed `Cache-Control: private, no-store` on all public portal/preview/OG/download/wallet endpoints whenever `visibility !== "PUBLIC"`.
3. **Cryptographically Pure `IssuedCredential` (Separate Future Drafts):** Keep `IssuedCredential` strictly for signed, StatusList-allocated OBv3 credentials (retaining `issued_credentials_status_mode_lists_chk` and required `recipientEmail` per `ADR-011`). Future un-signed drafts, approval queues, and pre-signing scheduled releases will live in a separate additive `CredentialDraft` staging table (`/v1/credential-drafts`), never polluting `issued_credentials` or wasting Bitstring Status List slots.
4. **Permission-First RBAC Foundation:** Add nullable `organizationId` to `Role` with composite uniqueness `(COALESCE(organization_id, ''), key)` plus a SQL `CHECK` constraint preventing org-scoped roles from setting `is_system = true` or shadowing reserved system keys (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`), migrate all 12 remaining `@RequireOrgRoles` / `@RequireWorkspaceRoles` routes, `RolesService.assertCanManageTargetRole`, and all `isOrgAdminRole` / role-key callers to fine-grained permissions.
5. **Day-1 Telemetry, Email Ledger & Renderer/SDK Extensibility:**
   - Split LinkedIn Profile vs. Feed and granular share/CTA counters on `CredentialAnalyticsDaily` (preserving `sharesLinkedinCount` and `sharesOtherCount` as backward-compatible aggregates with zero double-counting in `rowShares`).
   - Introduce `EmailDelivery` (`emd_`) correlated to Resend/SES webhooks by `(provider, providerMessageId)` with monotonic status precedence, add `cc`/`bcc` to `SendEmailInput` across all mail providers (never emitting `Bcc:` headers in SESv2 raw MIME), and fix `replyTo` precedence (`input.replyTo` before org/workspace default).
   - Stop eager deletion of `previousBackgroundKey` in `DesignsService.updateDesign` (removing `replacingKey` quota bypass and deferring `StorageObjectStat`-backed orphan GC with a `>= 24h` grace window to `maintenanceCleanupWorkflowV1`), relax `DesignFontFamily` to an extensible validated string in OpenAPI `3.1.0`, add optional `source`/`binding`/`borderRadius` on `DesignImageElement`, add WCAG contrast validation on QR `foregroundColor`/`backgroundColor`, and sync `@credify/react-certificate` font types.
   - Reserve future public route slugs (`f`, `forms`, `retrieve`, `directory`, `pathways`, `catalog`), add lightweight `Achievement` metadata seams (`preventDuplicateRecipientEmail` + index, `isPublicCatalog`, `enrollUrl`, `defaultLocale`), and preserve optional `amr?: string[]` across `JwtTokenService.signAccessToken` / `verifyAccessToken` for future additive MFA/SSO.

## Alternatives Considered

- **Indexing `("organization_id", "ses_domain")` on `smtp_configs`:** Rejected because a composite unique index on `(organization_id, ses_domain)` both blocks sibling workspaces in the same org from sharing a verified domain and fails to prevent cross-org domain hijacking; a dedicated `OrganizationSesDomain` ownership table + composite FK satisfies both invariants cleanly in PostgreSQL with zero raw SQL.
- **Moving branding, keys, and billing completely onto `Workspace`:** Rejected because single-brand organizations would suffer unnecessary setup duplication and per-workspace KMS/DID key sprawl; optional workspace overrides with inheritance preserve Day-1 simplicity while unlocking multi-brand isolation cleanly.
- **Replacing fixed `certificate`/`badge` columns with a unified polymorphic document list before launch:** Rejected because it creates a large breaking churn across `F030` UI, OBv3 baking, and `2027-01-01` DTOs, whereas preserving primary slots alongside ordered `IssuedCredentialArtifact` rows keeps `v1.0.0` simple and 100% backward-compatible.
- **Adding `DRAFT` / `SCHEDULED` directly to `IssuedCredential.status`:** Rejected because it forces loosening 6 `NOT NULL` columns and `issued_credentials_status_mode_lists_chk`, risks leaking Bitstring StatusList bits, and breaks `IssuedCredentialDto` proof invariants.
- **Making `recipientEmail` nullable in `v1.0.0`:** Deferred per `ADR-011`; `DROP NOT NULL` is non-blocking in PostgreSQL and is better paired with a future `Credify-Version` bump for OpenID4VCI / CLR v2 anonymous credentials.
- **Building full post-launch features (Forms, Reminders, Pathways, SAML 2.0, 23-lang UI) before `v1.0.0`:** Rejected to keep launch risk tightly bounded; installing only the structural seams now ensures every one of those features ships purely additively post-`v1.0.0`.

## Consequences

- `v1.0.0` ships with zero known snapshot re-render or email `replyTo` defects, zero Day-1 LinkedIn/email-delivery telemetry loss, fail-closed CDN privacy guardrails, sound cross-org SES domain isolation, and clean additive seams for multi-brand workspaces, multi-page credentials, custom RBAC, intake forms, lifecycle reminders, issuer catalogs, pathways, and multilingual portals.
- All 10 laws in `CONSTITUTION.md` remain fully upheld—including zero-fork self-hosted parity (Law #3), explicit Prisma `select` projections on `EmailDelivery`, `IssuedCredentialArtifact`, and secret-bearing models (Law #4), zero-Chromium rendering (Law #6), and MIT SDK isolation (Law #2).
- Existing deployed `*WorkflowV1` Temporal workflow contracts require zero breaking modifications.
