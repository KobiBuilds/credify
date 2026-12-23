---
id: F031
title: Pre-Launch v1.0 Spine — Prefixed UUIDv7 IDs, Short publicCode, Immutable DID Handles, Soft-Delete Indexes, Design Snapshots, Retention Sweeps & Clean Reset
milestone: M8
wedge: Core
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F030]
---

# F031 — Pre-Launch `v1.0` Spine: Prefixed UUIDv7 IDs, Short `publicCode`, Immutable DID Handles, Soft-Delete Indexes, Design Snapshots, Retention Sweeps & Clean Reset

## 1. Objective & Market Link

Lock down every permanent database, cryptographic URI, identifier, and workflow foundation before `v1.0.0` launches to external tenants (`Core`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), `CONSTITUTION.md` Laws #1–#10):

1. **Prefixed Time-Sorted Base32 UUIDv7 Primary Keys (`crd_` Disjoint from `cred_*` Secrets):**
   - Replace random UUIDv4 `@default(uuid())` primary keys across all 45 UUID-keyed Prisma models with big-endian Crockford Base32-encoded UUIDv7 strings prefixed by entity type (29–30 chars total, e.g., `org_`, `ws_`, `usr_`, `crd_`, `ach_`, `dsn_`, `bat_`, `job_`, `end_`, `key_`, `whk_`, `dom_`, `rst_`, `lms_`, `dsr_`, `aud_`). `SystemMeta` (`key String @id`) uses a natural key and is exempt.
   - Strictly reserve `cred_*` for secret tokens (`cred_live_`, `cred_test_`, `cred_whs_`, `cred_mcp_*`, `cred_obv3_*`) so observability and triage redactors never falsely redact `IssuedCredential` IDs (`crd_...`).
   - Improve PostgreSQL 18 B-tree index locality under high-volume issuance and eliminate cross-entity ID confusion across REST APIs, MCP agents, SDKs, and support workflows.
2. **Short Opaque `publicCode` for `/c/<code>` & Low-Density QR Codes:**
   - Add a cryptographically random 12-character Base58 `publicCode` on `IssuedCredential` (excluding ambiguous characters `0`, `O`, `I`, `l`) as the canonical human-facing public portal slug (`https://<host>/c/<publicCode>`), yielding shorter LinkedIn/resume links and lower-density QR codes that scan reliably on printed certificates and badges. Keep `/c/<crd_...>` resolving transparently as an alias with `<link rel="canonical">` pointing to `/c/<publicCode>`, while keeping OB 3.0 `credential.id`, `refreshService.id`, and Apple PassKit `serialNumber` anchored on immutable `crd_...`.
3. **Immutable Platform `did:web` Org Handles (`Organization.id` vs. Mutable `Organization.slug`):**
   - Anchor default platform `did:web` identifiers (`did:web:<host>:orgs:<orgId>`), DID document routes (`/orgs/:orgId/did.json`), and status-list URIs (`/orgs/:orgId/status-lists/:id`) on immutable `Organization.id` (`org_...`) instead of mutable `Organization.slug`.
   - Introduce `DEFAULT_ISSUER_ORG_ID` (`org_...`) for single-org root `/.well-known/did.json` resolution (with documented fallback to `DEFAULT_ISSUER_ORG_SLUG`), and cut over custom-domain DID and status-list resolution from cached slugs to immutable `organizationId` so renaming `Organization.slug` never breaks verification or revocation of any previously issued credential.
4. **Operational vs. Cryptographic Soft-Delete Semantics & Dual-Artifact Design Snapshots:**
   - Replace table-wide `@unique` / `@@unique` constraints on `users(email)`, `organizations(slug)`, and `workspaces(organization_id, slug)` with PostgreSQL partial unique indexes (`WHERE "deleted_at" IS NULL`) so soft-deleted users, orgs, and workspaces can cleanly re-register or reuse slugs while preserving historical foreign keys and audit integrity.
   - Keep `organization_keys(organization_id, key_fragment)`, `issued_credentials(status_list_id, status_list_index)`, and `issued_endorsements(status_list_id, status_list_index)` globally unique forever.
   - Add `IssuedCredential.recipientEmailHash` (`sha256` hex of `email.trim().toLowerCase()`, matching `DataSubjectRequest.subjectEmailHash`) and `IssuedCredential.designSnapshotJson` (immutable dual-artifact render snapshot capturing both Certificate and Badge design configurations at issuance).
5. **Expanded Maintenance Retention Sweeps & One-Time Pre-`v1.0.0` Clean Reset:**
   - Extend `MaintenanceCleanupService` with configurable deletion of aged compacted `WebhookDelivery` rows (`RETENTION_WEBHOOK_DELETE_DAYS`) and optional retention pruning for aged `AuditLog` rows (`RETENTION_AUDIT_LOG_DAYS`, unset = retain forever in self-hosted; wired per-plan in `F035`).
   - Execute the one-time pre-`v1.0.0` cleanup authorized by `ADR-010`: collapse legacy Temporal workflows (`issue-batch.v1..v4`, `issue-credential.v1`, `re-render-credential.v1`) and duplicate activity versions into clean `v1` implementations, and squash the 20 incremental pre-launch Prisma migrations into a clean `v1.0.0` baseline migration (`00000000000000_init_v1`).

---

## 2. Explicit Non-Goals

- Backward-compatible dual-ID lookups for legacy UUIDv4 rows in `dev` (one-time clean-slate reset of `dev` PostgreSQL and Temporal authorized by `ADR-010`; zero production tenants exist).
- Offloading `signedPayloadJson` / `publicSignedPayloadJson` out of PostgreSQL into GCS/S3 (remains inline in PostgreSQL for low-latency verification and queries).
- Adding OB 3.0 `validFrom` or `SUSPENDED` status lists (scoped to [`F032`](./F032-obv3-scheduled-valid-from-and-opt-in-suspension.md)).
- Switching `/v1/*` pagination to cursors or bumping `Credify-Version` (scoped to [`F033`](./F033-b2b-api-2027-01-01-cursor-pagination.md)).
- Replacing `PlanTier` enum with `planKey` or adding `storageUsedBytes` / `suspendedAt` columns (scoped to [`F034`](./F034-experiment-ready-flexible-billing-engine.md) and [`F035`](./F035-universal-resource-quotas-and-abuse-safety-engine.md)).
- Adding self-serve HTTP account deletion endpoints for `User` (this spec provides the transactional `UserRepository.softDeleteUser` / `AuthService.softDeleteUser` foundation and clean re-registration semantics; self-serve UI deletion flows are out of scope).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7 + `@prisma/adapter-pg`).

### 3.1 Prefixed UUIDv7 ID Registry & Bit Layout (`@credify/helpers`)

Implement a pure, zero-framework ID module in `libraries/helpers/src/utils/prefixed-id.util.ts`:
- **UUIDv7 Bit Layout & Monotonic Encoding:** Generate 128-bit RFC 9562 UUIDv7 bytes (48-bit big-endian Unix ms timestamp + 4-bit version `0111` + 12-bit monotonic counter within the same millisecond + 2-bit variant `10` + 62-bit CSPRNG entropy). Prepend **2 zero bits** to form a 130-bit big-endian integer and encode into **26 lowercase Crockford Base32 characters** (`0123456789abcdefghjkmnpqrstvwxyz`; leading character always in `[0-7]`). This guarantees strict lexicographical string sort === chronological UUIDv7 sort (required for `F033` keyset cursors).
- **Length:** 2-char prefixes (`om_`, `ws_`, `wm_`) yield **29 chars**; 3-char prefixes yield **30 chars**.
- **Registry covering all 45 UUID-keyed models (`SystemMeta` is exempt — uses natural `key String @id`):**

| Model | Prefix | Model | Prefix | Model | Prefix |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `Role` | `rol` | `IssuedCredential` | `crd` *(disjoint from `cred_*`)* | `LearnerCredentialVisibility` | `lcv` |
| `User` | `usr` | `DesignTemplate` | `dsn` | `LearnerExternalCredential` | `lec` |
| `OAuthIdentity` | `oai` | `Achievement` | `ach` | `Obv3OAuthClient` | `ooc` |
| `RefreshToken` | `rft` | `IssuedEndorsement` | `end` | `Obv3OAuthAuthorizationCode` | `ooa` |
| `PasswordResetToken` | `prt` | `IssuanceBatch` | `bat` | `Obv3OAuthToken` | `oot` |
| `Organization` | `org` | `ApiKey` | `apk` | `McpOAuthClient` | `moc` |
| `BillingWebhookEvent` | `bwe` | `WebhookEndpoint` | `whk` | `McpOAuthAuthorizationCode` | `moa` |
| `BillingMeterDelivery` | `bmd` | `WebhookDelivery` | `whd` | `McpOAuthToken` | `mot` |
| `OrgMember` | `om` | `IdempotencyRecord` | `idr` | `LmsRegistration` | `lms` |
| `Workspace` | `ws` | `CustomDomain` | `dom` | `LmsCourseRule` | `lmr` |
| `WorkspaceMember` | `wm` | `SmtpConfig` | `smt` | `LmsIssuanceEvent` | `lme` |
| `OrgInvite` | `ogi` | `RosterPreflight` | `rst` | `AppleWalletDeviceRegistration` | `awr` |
| `OrganizationKey` | `key` | `CredentialAnalyticsDaily` | `cad` | `AsyncJob` | `job` |
| `StatusList` | `stl` | `LearnerProfile` | `lrn` | `AsyncJobEvent` | `jbe` |
| `AuditLog` | `aud` | `LearnerMagicLinkToken` | `lml` | `DataSubjectRequest` | `dsr` |

- Export `ENTITY_ID_PREFIXES`, `EntityIdPrefix`, `generatePrefixedId(prefix)`, `isPrefixedId(value, prefix?)`, and `generatePublicCode(length = 12)` (unambiguous Base58 alphabet `123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz`) from `@credify/helpers`.
- **Type-Safe Explicit Assignment (No `$extends` Breakage):**
  - Remove `@default(uuid())` from all 45 UUID-keyed models in `schema.prisma` (keeping `id String @id`). Because Prisma 7 makes `id: string` required in `<Model>CreateInput` / `<Model>CreateManyInput` and `PrismaService extends PrismaClient` relies on `Prisma.TransactionClient` across all repositories, **do NOT use `$extends()`**.
  - Instead, explicitly assign `id: generatePrefixedId("<prefix>")` at every repository `create` / `createMany` / `upsert`, in `libraries/server/src/database/prisma/seed.ts` (for `Role` upserts), and replace all 17 existing pre-allocating `randomUUID()` entity-ID call sites:
    `credentials.service.ts` (`crd`), `status-list.service.ts` (`stl`), `signing-key.service.ts` (`key`), `achievements.service.ts` (`ach`), `designs.service.ts` (`dsn`), `endorsements.service.ts` (`end`), `b2b-credentials.service.ts` (`bat`), `async-jobs.service.ts` (`bat`, `job`), `webhooks.service.ts` (`whk`), `privacy-dsar.service.ts` (`dsr`), `roster-preflight.service.ts` (`rst`), `org-email.service.ts` (`smt`), `lms-connector.service.ts` (`lms`, `lmr`), `refresh-token.repository.ts` (`rft`), `mcp-oauth.service.ts` (`mot`), `obv3-oauth.service.ts` (`oot`), and `qa-seed.service.ts` (`dsn`, `ach`, `bat`).
- **DTO, Guard & Param Validation:**
  - Add `@IsEntityId(prefix)` in `libraries/server/src/dtos/common/is-entity-id.decorator.ts` replacing `@IsUUID()` across all DTOs (including `libraries/server/src/dtos/analytics/analytics.dto.ts`).
  - Update `OrgContextGuard` (`x-credify-org` validated via `isPrefixedId(raw, "org")`) and `WorkspaceContextGuard` (`x-credify-workspace` validated via `isPrefixedId(raw, "ws")`), returning `400` on malformed headers.
  - Add a lightweight `ParseEntityIdPipe(prefix)` (returning `400 INVALID_ENTITY_ID` on malformed/wrong-prefix path params) replacing `ParseUUIDPipe` across **both** authenticated workspace/org resource `:id` routes AND public entity routes (`PublicOrganizationsController` with `org`, `PublicDesignsController` with `dsn`, and `LearnerBackpackController` with `crd` / `lec`). Keep OAuth token `familyId` path params (`mcp-grants.controller.ts` and `learner-backpack.controller.ts` refresh-token family revocation) on UUIDv4 + `ParseUUIDPipe`, and keep public `/c/:idOrCode`, `/api/public/portal/credentials/:idOrCode`, and `/api/public/credentials/:idOrCode` accepting either `publicCode` or `crd_...` (returning `404` when unrecognized).

### 3.2 `IssuedCredential` Schema Additions

Add to `IssuedCredential` (`issued_credentials`):
- `publicCode String @unique @map("public_code")` — 12-char Base58 opaque public identifier; collision-retried up to 3 times on `P2002` insert conflict.
- `recipientEmailHash String @map("recipient_email_hash")` — deterministic `sha256` lowercase hex of `recipientEmail.trim().toLowerCase()`, computed on issuance and updated on `PATCH`. On GDPR DSAR erasure (`PrivacyDsarService.eraseRecipientData`), overwrite `recipientEmailHash` with `sha256Hex("erased:" + credential.id)` so erased credentials cannot be correlated back to the erased email while `DataSubjectRequest.subjectEmailHash` retains the compliance audit hash. `PrivacyDsarService` export/erasure lookups query the indexed `(organizationId, recipientEmailHash)` alongside `recipientEmail`.
- `designSnapshotJson Json? @map("design_snapshot_json")` — immutable dual-artifact render snapshot captured at issuance:
  ```ts
  export interface DesignRenderSnapshot {
    sourceDesignId: string;
    name: string;
    kind: "CERTIFICATE" | "BADGE";
    preset: string;
    widthPx: number;
    heightPx: number;
    transparentBg: boolean;
    starterKey: string | null;
    tintMode: "ORG_BRAND" | "CUSTOM" | "ORIGINAL";
    accentColorHex: string | null;
    backgroundStorageKey: string | null;
    backgroundContentType: string | null;
    elementsJson: unknown;
    sourceDesignUpdatedAt: string;
  }

  export interface CredentialDesignSnapshotJson {
    certificate: DesignRenderSnapshot | null;
    badge: DesignRenderSnapshot | null;
    capturedAt: string;
  }
  ```
- New indexes:
  - `@@index([organizationId, recipientEmailHash])`
  - `@@index([recipientEmailHash])`
- **Explicit `select` Projections (`Law #4`):** Update `IssuedCredentialRepository` projections (including `ISSUED_CREDENTIAL_PUBLIC_SELECT`, `ISSUED_CREDENTIAL_CLAIM_EMAIL_SELECT`, `ISSUED_CREDENTIAL_LEARNER_SELECT`), `PublicPortalService`, `LearnerBackpackService`, and `PrivacyDsarService` to explicitly select `publicCode: true` where portal links are generated, keep `recipientEmailHash` internal (never returned in public portal or unauthenticated responses), and keep `designSnapshotJson` internal to render/re-render services.

### 3.3 Operational Partial Unique Indexes & Soft-Delete Cleanup

1. Remove table-wide `@unique` / `@@unique` from `User.email`, `Organization.slug`, and `Workspace(organizationId, slug)` in `schema.prisma`, replacing them with SQL partial unique indexes in migration:
   - `CREATE UNIQUE INDEX "users_active_email_uidx" ON "users"("email") WHERE "deleted_at" IS NULL;`
   - `CREATE UNIQUE INDEX "organizations_active_slug_uidx" ON "organizations"("slug") WHERE "deleted_at" IS NULL;`
   - `CREATE UNIQUE INDEX "workspaces_active_org_slug_uidx" ON "workspaces"("organization_id", "slug") WHERE "deleted_at" IS NULL;`
2. Keep globally unique forever:
   - `OrganizationKey(organizationId, keyFragment)`
   - `IssuedCredential(statusListId, statusListIndex)`
   - `IssuedEndorsement(statusListId, statusListIndex)`
3. Repository & Auth Updates:
   - Remove `UserRepository.findAnyByEmailIncludingDeleted` and `OrganizationRepository.findAnyBySlug` (switching `organizations.service.ts` and `qa-seed.service.ts` callers to `findActiveBySlug`), and replace `WorkspaceRepository.findAnyBySlugInOrg` with `WorkspaceRepository.findActiveBySlugInOrg` (`findFirst({ where: { organizationId, slug, deletedAt: null }, select: ... })`, updating `workspaces.service.ts` callers); update `UserRepository.findAuthCredentialsByEmail` & `findPublicByEmail` to `findFirst({ where: { email, deletedAt: null }, select: ... })` and `OrganizationRepository.findActiveBySlug` to `findFirst({ where: { slug, deletedAt: null }, select: ... })`.
   - Update `AuthService` OAuth login/link flow (`auth.service.ts`) to query active users (`deletedAt: null`) so a soft-deleted user can cleanly re-register via password or OAuth as a brand-new `usr_...` record with zero inherited memberships.
   - Implement transactional `UserRepository.softDeleteUser(userId, now)` / `AuthService.softDeleteUser(userId)`: inside `prisma.$transaction`, sets `User.deletedAt = now`, revokes all active `RefreshToken`s (`revokedAt = now`), deletes all `OAuthIdentity` rows for `userId`, and invalidates unused `PasswordResetToken`s (`usedAt = now`).

### 3.4 Squashed `v1.0.0` Baseline Migration (`00000000000000_init_v1`)

Replace all 20 incremental pre-launch migration directories under `libraries/server/src/database/prisma/migrations/` with a single clean baseline migration `00000000000000_init_v1/migration.sql` containing all models, enums, and **all 13 exact partial unique indexes**:
1. `users_active_email_uidx` (`users(email) WHERE deleted_at IS NULL`) *(new)*
2. `organizations_active_slug_uidx` (`organizations(slug) WHERE deleted_at IS NULL`) *(new)*
3. `workspaces_active_org_slug_uidx` (`workspaces(organization_id, slug) WHERE deleted_at IS NULL`) *(new)*
4. `organization_keys_single_active_per_alg_idx` (`organization_keys(organization_id, algorithm) WHERE status = 'ACTIVE' AND deleted_at IS NULL`) *(preserved from F028)*
5. `issued_credentials_active_workspace_external_id_uidx` (`issued_credentials(workspace_id, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL`) *(preserved from F015)*
6. `issued_endorsements_active_workspace_external_id_uidx` (`issued_endorsements(workspace_id, external_id) WHERE external_id IS NOT NULL AND deleted_at IS NULL`) *(new, matching credentials dedup parity)*
7. `custom_domains_active_hostname_uidx` (`custom_domains(hostname) WHERE deleted_at IS NULL`) *(preserved from F009)*
8. `custom_domains_org_primary_uidx` (`custom_domains(organization_id) WHERE is_primary = true AND deleted_at IS NULL`) *(preserved from F009)*
9. `smtp_configs_ses_domain_uidx` (`smtp_configs(ses_domain) WHERE ses_domain IS NOT NULL`) *(preserved from F009)*
10. `learner_profiles_active_email_uidx` (`learner_profiles(email) WHERE deleted_at IS NULL`) *(preserved from F012)*
11. `learner_profiles_active_username_uidx` (`learner_profiles(username) WHERE username IS NOT NULL AND deleted_at IS NULL`) *(preserved from F012)*
12. `learner_external_credentials_active_uidx` (`learner_external_credentials(learner_profile_id, credential_uri, issuer_id) WHERE deleted_at IS NULL`) *(preserved from F028)*
13. `lms_registrations_active_workspace_platform_uidx` (`lms_registrations(workspace_id, issuer, client_id, COALESCE(deployment_id, '')) WHERE deleted_at IS NULL`) *(preserved from F016)*

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Immutable Platform `did:web` & Status-List Cutover

- **Environment Variable (`ConfigurationChecker`):** Add optional `DEFAULT_ISSUER_ORG_ID` (validated via `isPrefixedId(val, "org")`), taking precedence over optional legacy `DEFAULT_ISSUER_ORG_SLUG` (which logs a startup deprecation warning when set without `DEFAULT_ISSUER_ORG_ID`). Single-org deployments without `DEFAULT_ISSUER_ORG_ID` emit `did:web:<host>:orgs:<org.id>` (never fragile root `did:web:<host>` that breaks when a 2nd org is created); root `/.well-known/did.json` resolves exclusively for custom domains or explicit `DEFAULT_ISSUER_ORG_ID` / `DEFAULT_ISSUER_ORG_SLUG`.
- **Global Prefix Exclusions (`apps/backend/src/app.bootstrap.ts`):** Update `BACKEND_GLOBAL_PREFIX_EXCLUDES` from `"/orgs/:slug/did.json"` and `"/orgs/:slug/status-lists/:listId"` to `"/orgs/:orgId/did.json"` and `"/orgs/:orgId/status-lists/:listId"`.
- **Controllers & Services Slug→`orgId` Cutover:**
  - `DidController`: `GET /orgs/:orgId/did.json` validates `isPrefixedId(orgId, "org")` (404/400) and calls `didService.resolveOrgPathDidDocument(orgId, host)`.
  - `StatusListsController`: `GET /orgs/:orgId/status-lists/:listId` validates `orgId` (`org_...`) and `listId` (`stl_...`).
  - `DidService`: default platform DID is `did:web:<encodedHost>:orgs:<org.id>`; custom-domain DID resolution (`validateRequestHost`, `resolveRootDidDocument`, `resolveActiveIssuerDid`) resolves organizations by immutable cached `resolved.organizationId` (`findActiveById`) instead of `resolved.organizationSlug`.
  - Cut over all status-list/DID callers from `org.slug` to `org.id`: `VerifierService.resolveStatusListDocument` (matching `customOrg.organizationId === orgId`), `SigningKeyService.listOrganizationKeys`, `StatusListService`, `CredentialsService.patchCredential`, and `PrivacyDsarService.eraseRecipientData`.

### 4.2 Public Portal & QR Code Short URLs

- Add `publicCode: string` to `IssuedCredentialDto` and `PublicCredentialResponseDto` (inside `PublicPortalCredentialDto.credential` in `libraries/helpers/src/contracts/portal.contracts.ts`).
- Canonical human-facing portal URL: `<origin>/c/<credential.publicCode>` (used across `CredentialsService`, `PublicPortalService`, `CredentialArtifactService` QR rendering, `B2bCredentialsService.sendCredentialEmail`, `WalletPassService` pass links, `LearnerBackpackService`, `PrivacyDsarService.exportRecipientData`, LinkedIn deep links, and SSR `alternates.canonical`).
- Keep OB 3.0 `credential.id` (`<apiOrigin>/api/public/credentials/<crd_...>`) and `refreshService.id` and Apple PassKit `serialNumber` anchored on `crd_...`.
- `IssuedCredentialRepository.findPublicByIdOrCode(idOrCode)` resolves both 12-char Base58 `publicCode` and `crd_...` across `PublicPortalController`, `PublicCredentialsController`, `PublicWalletController`, and Next.js `/c/[id]`. Update the UUIDv4 placeholder in `apps/frontend/src/components/portal-credential-lookup-form.tsx` to demonstrate `publicCode` / `crd_...`.
- `WalletPassService` passes the resolved `renderInput.credentialId` (`crd_...`) — never the raw `:id` route param — into `analyticsService.recordShare(...)` so analytics work seamlessly whether learners visit via `publicCode` or `crd_...`.

### 4.3 Dual-Artifact `POST .../re-render` Endpoints & Design Snapshot Option

- **New Routes:**
  - Dashboard: `POST /api/credentials/:id/re-render` — `@UseGuards(JwtAuthGuard, OrgContextGuard, WorkspaceContextGuard, WorkspaceRolesGuard)`, `@RequireWorkspacePermissions("workspace:credentials:write")`, `@HttpCode(HttpStatus.ACCEPTED)`.
  - B2B `/v1`: `POST /api/v1/credentials/:id/re-render` — `@UseGuards(CombinedAuthGuard, ScopesGuard, IdempotencyGuard)`, `@UseInterceptors(IdempotencyInterceptor)`, `@RequireScopes("credentials:write")`, `@HttpCode(HttpStatus.ACCEPTED)`, enforcing `apiKeyMode` (`LIVE`/`TEST`) isolation.
- **Request DTO (`ReRenderCredentialDto`):** `{ designSource?: "live" | "snapshot" }` (defaults to `"live"` on explicit `POST .../re-render`).
- **Response DTO (`ReRenderCredentialResponseDto`, `202 Accepted`):** `{ credentialId: string, jobId: string, temporalWorkflowId: string, designSource: "live" | "snapshot", status: "QUEUED" }`.
- **Error Rules:** `404` if not found in workspace or deleted; `409 CREDENTIAL_REVOKED` if `status === "REVOKED"`; `409 CREDENTIAL_ERASED` if `erasedAt !== null`; `400 DESIGN_SNAPSHOT_UNAVAILABLE` if `designSource === "snapshot"` and `designSnapshotJson === null`.
- **Live `PATCH` Option:** `PatchCredentialDto` adds optional `reRenderDesignSource?: "snapshot" | "live"` (defaults to `"snapshot"` when `designSnapshotJson` is present, falling back to `"live"` if null). Extend `CredentialAssetLifecyclePort.onCredentialPatched` (and `TemporalCredentialAssetLifecycleAdapter`) with optional `designSource?: "live" | "snapshot"` so `CredentialsService.patchCredential` forwards `reRenderDesignSource` cleanly into `ReRenderCredentialWorkflowInput`.
- **Temporal Contract:** `ReRenderCredentialWorkflowInput` adds `designSource: "live" | "snapshot"`; `RenderCredentialInput` passes `designSource` cleanly (zero binary payloads, Law #7).

### 4.4 Temporal Workflow & Activity Collapse (`apps/orchestrator`)

- Collapse legacy workflow files into clean `v1` implementations (authorized one-time pre-`v1.0.0` reset per `ADR-010`):
  - `issue-credential.v1.ts` (adopts current `v2` dual-artifact behavior; delete `issue-credential.v2.ts`)
  - `re-render-credential.v1.ts` (adopts current `v2` dual-artifact + `designSource` behavior; delete `re-render-credential.v2.ts`)
  - `issue-batch.v1.ts` (relocates `cancelBatchSignal` from `issue-batch.v4.ts` into `issue-batch.v1.ts`, adopts current `v5` behavior; delete `issue-batch.v2.ts`, `v3.ts`, `v4.ts`, `v5.ts`, and replace `issue-batch.v2.spec.ts`/`v3.spec.ts` with `issue-batch.v1.spec.ts`)
  - Retain `deliver-webhook.v1.ts`, `flush-billing-meters.v1.ts`, `maintenance-cleanup.v1.ts`, `system-ping.v1.ts`.
- Collapse duplicate activity definitions (`loadBatchSliceV1`, `signSingleBatchItemV1`, `renderAndBakeCredentialV1` — deleting legacy duplicates in `main-queue.activities.ts` and `render-queue.activities.ts`), clean up `libraries/server/src/temporal/temporal.contracts.ts` & `temporal-client.service.ts`, and update callers (`TemporalCredentialAssetLifecycleAdapter`, `B2bCredentialsService`, `AsyncJobsService`).

### 4.5 Maintenance Retention Sweeps & `ConfigurationChecker`

- Add two bounded batch cleanup steps in `MaintenanceCleanupService` (preserving `IssuedCredential`, `StatusList`, `OrganizationKey`, `DesignTemplate`, `Achievement`, `Organization`, `Workspace`; update class docstring accordingly):
  1. `RETENTION_WEBHOOK_DELETE_DAYS` (default `180`, integer `30`–`3650`, must be `>= RETENTION_WEBHOOK_DAYS`): hard-delete terminal `WebhookDelivery` rows older than cutoff.
  2. `RETENTION_AUDIT_LOG_DAYS` (optional; unset = keep indefinitely in self-hosted; when set, integer `30`–`3650`): bounded batch deletion of `AuditLog` rows older than cutoff (extended per-org in `F035`).
- Validate both new env vars in `ConfigurationChecker.checkMaintenanceCleanup()` (including `RETENTION_WEBHOOK_DELETE_DAYS >= RETENTION_WEBHOOK_DAYS`), add placeholder entries to `.env.example`, and extend `MaintenanceCleanupResultDto` in `@credify/helpers` with `webhookDeliveriesDeleted: number` and `auditLogsDeleted: number`.

### 4.6 OpenAPI, MCP Schemas & MIT SDK Alignment (`sdks/*`)

- Remove `format: "uuid"` across `apps/backend/src/openapi/v1-openapi.builder.ts` (adding `/v1/credentials/{id}/re-render` and `publicCode`), regenerate `specs/openapi/v1.openapi.json` and `sdks/sdk/src/generated/v1-openapi.ts`, and remove UUID format expectations from `McpServerService` tool schemas.
- Update `@credify/sdk`, `@credify/cli`, `@credify/react-verify`, and `@credify/react-certificate` types and tests for `publicCode` on `IssuedCredential`, `credentials.reRender(id, { designSource })`, and prefixed `crd_`/`ach_`/`dsn_` IDs (zero AGPL imports, Law #2).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Redaction Safety (`redact.util.ts`):** Update `STRING_SECRET_PATTERNS` in `libraries/server/src/observability/redact.util.ts` to add `\bcred_obv3_(sec|code|at|rt)_[A-Za-z0-9_-]+` (preserving public `cred_obv3_cli_*` client IDs). Unit tests verify `redactString` and `redactSensitiveData` preserve `crd_01...`, `org_01...`, `ach_01...`, `dsn_01...` intact while redacting `cred_live_*`, `cred_test_*`, `cred_whs_*`, `cred_mcp_*`, `cred_mcpr_*`, and `cred_obv3_(sec|code|at|rt)_*`.
- **Cross-Tenant Isolation:** `GET /orgs/:orgId/did.json` and `GET /orgs/:orgId/status-lists/:listId` verify `statusList.organizationId === orgId` and `organization.deletedAt === null`, returning `404` on mismatch.
- **Public Code Entropy:** 12 Base58 chars yield $\approx 70.3$ bits of CSPRNG entropy (unguessable, zero sequential leakage).
- **Re-Registration Isolation:** Re-registering with a previously soft-deleted email creates a fresh `usr_...` with zero old org/workspace memberships.
- **Zero Raw SQL (`Law #4`):** Partial unique indexes live strictly in Prisma SQL migrations; runtime code uses Prisma typed queries only.

---

## 6. Acceptance Criteria

- `AC-1`: Every UUID-keyed entity created via repositories, `seed.ts`, and all 17 pre-allocating services receives a big-endian monotonic prefixed Base32 UUIDv7 ID (`29–30` chars, leading Base32 char `[0-7]`, `crd_` for `IssuedCredential`); DTOs (`@IsEntityId`), `OrgContextGuard`, `WorkspaceContextGuard`, and `ParseEntityIdPipe` reject wrong-prefix or malformed IDs with `400`.
- `AC-2`: Newly issued credentials generate a unique 12-char Base58 `publicCode`; QR codes, claim emails, LinkedIn share URLs, wallet links, and OpenGraph canonical tags use `/c/<publicCode>`, `/c/<crd_...>` resolves transparently (and `WalletPassService` records analytics against resolved `crd_...`), while OB 3.0 `credential.id` and Apple Pass `serialNumber` stay `crd_...`.
- `AC-3`: Platform `did:web` URIs, `/.well-known/did.json` (`DEFAULT_ISSUER_ORG_ID`), `/orgs/:orgId/did.json`, and `/orgs/:orgId/status-lists/:listId` resolve via immutable `org_...` IDs. Renaming `Organization.slug` leaves all previously issued platform and custom-domain credentials 100% verifiable (`VALID`) and revocable (`REVOKED`).
- `AC-4`: Soft-deleting a `User` (via `softDeleteUser`, revoking `RefreshToken`s, deleting `OAuthIdentity` rows, and invalidating `PasswordResetToken`s), `Organization`, or `Workspace` allows creating a fresh active record with the same email/slug with zero unique constraint errors and zero leaked memberships.
- `AC-5`: `IssuedCredential` stores `recipientEmailHash` and dual-artifact `designSnapshotJson` (`{ certificate, badge, capturedAt }`); `POST .../re-render` returns `202` and defaults to `"live"` (returning `409` on revoked/erased, `400` on missing snapshot); `PATCH` defaults to `"snapshot"`; GDPR DSAR erasure scrubs `recipientEmailHash`.
- `AC-6`: `apps/orchestrator/src/workflows/` contains only clean `v1` workflows (with `cancelBatchSignal` inside `issue-batch.v1.ts` and collapsed `v1` activities) and passes bundle determinism + live Temporal E2E tests.
- `AC-7`: `libraries/server/src/database/prisma/migrations/` is squashed to `00000000000000_init_v1` containing all 13 partial unique indexes, deploys cleanly on a blank PostgreSQL 18.7 database, and `MaintenanceCleanupService` deletes aged `WebhookDelivery` rows and optional aged `AuditLog` rows (validated by `ConfigurationChecker`).
- `AC-8`: `redactString` and `redactSensitiveData` preserve `crd_*` IDs unredacted while redacting `cred_live_*`, `cred_test_*`, `cred_whs_*`, `cred_mcp_*`, `cred_mcpr_*`, and `cred_obv3_(sec|code|at|rt)_*`.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/sdk test
pnpm --filter @credify/cli test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
