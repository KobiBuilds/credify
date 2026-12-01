---
id: F023
title: Enterprise Governance — Immutable Tenant AuditLog (/audit-logs + /v1/audit-logs) & GDPR DSAR Export / OBv3-Safe Erasure Workflows
milestone: M4
wedge: W2 / Cloud
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F002, F006, F022]
---

# F023 — Enterprise Governance: Immutable Tenant `AuditLog` & GDPR DSAR Export / OBv3-Safe Erasure

> **Implementation Sequencing Note:** `F023` builds on `F021` (`RequestContextStore`, `redactSensitiveData`) and `F022` (`AsyncJob` nullable `workspaceId` admin-only `DATA_EXPORT` & `MaintenanceCleanupService`). Implementation begins after `F022` reaches `verified`.

## 1. Objective & Market Link

Unlock enterprise compliance readiness (SOC 2 Type II, ISO 27001, GDPR Articles 15 & 17) across both Credify Cloud and Self-Hosted deployments (`W2 / Cloud`, `CONSTITUTION.md` Law #3, `ADR-009`):

- **Immutable Append-Only Tenant `AuditLog`:** Record every security- and governance-relevant action (`credential.issued`, `credential.patched`, `credential.revoked`, `batch.dispatched`, `batch.cancelled`, `org_key.generated`, `org_key.rotated`, `org_key.imported_byok`, `org_key.revoked`, `api_key.created`, `api_key.revoked`, `member.invited`, `member.role_updated`, `member.removed`, `org.updated`, `domain.created`, `domain.verified`, `domain.deleted`, `email_config.updated`, `webhook.created`, `webhook.deleted`, `lms.registration_created`, `lms.registration_deleted`, `billing.plan_changed`, `privacy.dsar.exported`, `privacy.dsar.erased`) with actor identity, keyed `ipHash`, trace/request ID, and secret-redacted metadata. Expose admin dashboard UI (`/audit-logs`), CSV/NDJSON export, scoped `/api/v1/audit-logs` API, and MIT `@credify/sdk` `client.auditLogs.list(...)`.
- **GDPR Data Subject Access & Erasure (`DSAR` — Articles 15 & 17) Compatible with OBv3 & Law #5:**
  - **Article 15 Export (`POST /api/orgs/current/privacy/dsar/export`):** Compiles an organization-scoped JSON archive of all personal data held for a recipient email (`IssuedCredential` metadata including `firstViewedAt`/`claimedAt` engagement timestamps, `LmsIssuanceEvent` records, and `OrgInvite` rows), encrypts it at rest via `EncryptionService` before persisting to private storage, records a `DataSubjectRequest` + admin-only `AsyncJob` (`DATA_EXPORT`, `workspaceId: null`), and streams decrypted JSON downloads uniformly across `local`/`s3`/`gcs`.
  - **Article 17 OBv3-Safe Right-to-Erasure (`POST /api/orgs/current/privacy/dsar/erase`):** Irreversibly scrubs all plaintext recipient PII across `IssuedCredential` columns (`recipientEmail`, `recipientName`, `customFieldsJson`, `evidenceJson`, `claimedAt`), rotates `identitySalt`, **cryptographically re-signs** `signedPayloadJson` via `CredentialStandardManager` (updating `signingKeyId`, `proofSummaryJson`, bumping `revision`, preserving `status`, `statusListId`, `statusListIndex`, `revokedAt`, `revocationReason` — **never setting `deletedAt`** per `Law #5`), deletes old rendered binary artifacts (`pdfKey`, `pngKey`, `svgKey`, `ogImageKey`) from `StorageService` **after** DB commit, removes `AppleWalletDeviceRegistration` & org-scoped `LearnerCredentialVisibility` rows, scrubs matching `LmsIssuanceEvent` PII, `IssuanceBatch.errorsJson` emails, and `OrgInvite.email` on matching org invites, and locks erased credentials against subsequent `PATCH` or wallet pass generation while keeping cryptographic verification and Bitstring Status List revocation 100% valid!

---

## 2. Explicit Non-Goals

- Exposing `DELETE` or `UPDATE` endpoints on `AuditLog` (audit records are strictly append-only at the repository and API layers).
- Deleting a learner's global `LearnerProfile` or credentials belonging to *other* organizations when an org admin triggers an org-scoped GDPR erasure (learners manage global profile deletion via `DELETE /api/learner/profile` under `F012`).
- Rewriting immutable historical batch input archives (`IssuanceBatch.itemsStorageKey`) or historical outbound `WebhookDelivery.payloadJson` blobs synchronously during DSAR erasure (those are governed by `F022` `MaintenanceCleanupService` retention pruning and documented clearly as retention boundaries).
- Streaming audit logs to external SIEMs (Datadog/Splunk push — structured JSON logs in `F021` + `/api/v1/audit-logs` pagination cover SIEM polling).
- Introducing any third-party UI libraries for `/audit-logs` (`Law #10`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f023_audit_logs_and_gdpr_dsar`).

### 3.1 Prisma Schema Additions

1. **New Enums:**
   - `enum AuditActorType { USER API_KEY MCP_OAUTH SYSTEM LMS WEBHOOK @@map("audit_actor_type") }`
   - `enum DsarRequestType { EXPORT ERASURE @@map("dsar_request_type") }`
   - `enum DsarRequestStatus { PROCESSING COMPLETED FAILED @@map("dsar_request_status") }`

2. **`AuditLog`** (`@@map("audit_logs")`) — Strictly Append-Only:
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String? @map("workspace_id")` (FK → `Workspace.id`, `onDelete: SetNull`)
   - `actorType AuditActorType @map("actor_type")`
   - `actorId String? @map("actor_id")` — User UUID, ApiKey UUID, McpOAuthClient ID, or `"system"`
   - `actorLabel String? @map("actor_label")` — non-secret display summary (e.g., `"api_key:cred_live_ab12"`, `"user:<uuid>"`)
   - `action String` — dot-namespaced immutable verb (e.g., `"credential.revoked"`, `"org_key.rotated"`)
   - `resourceType String @map("resource_type")`
   - `resourceId String? @map("resource_id")`
   - `metadataJson Json? @map("metadata_json")` — redacted via `redactSensitiveData` prior to write
   - `ipHash String? @map("ip_hash")` — keyed HMAC-SHA256 of client IP (no raw IP stored)
   - `requestId String? @map("request_id")`
   - `traceId String? @map("trace_id")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Relations: `organization Organization`, `workspace Workspace?`
   - Indexes:
     - `@@index([organizationId, createdAt])`
     - `@@index([organizationId, workspaceId, createdAt])`
     - `@@index([organizationId, action, createdAt])`
     - `@@index([organizationId, resourceType, resourceId])`

3. **`DataSubjectRequest`** (`@@map("data_subject_requests")`):
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `type DsarRequestType`
   - `status DsarRequestStatus @default(PROCESSING)`
   - `subjectEmailHash String @map("subject_email_hash")` — SHA-256 of normalized recipient email (never stores plaintext email!)
   - `requestedByUserId String? @map("requested_by_user_id")` (FK → `User.id`, `onDelete: SetNull`)
   - `affectedCredentialsCount Int @default(0) @map("affected_credentials_count")`
   - `affectedEventsCount Int @default(0) @map("affected_events_count")`
   - `exportStorageKey String? @map("export_storage_key")` — private encrypted archive key (`private/dsar/${organizationId}/${requestId}.enc`, auto-purged after 7 days by `F022` `MaintenanceCleanupService`)
   - `errorMessage String? @map("error_message")`
   - `completedAt DateTime? @map("completed_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`, `requestedBy User?`
   - Indexes:
     - `@@index([organizationId, createdAt])`
     - `@@index([organizationId, subjectEmailHash])`

4. **`IssuedCredential` Additions & Repository Selects (`Law #4`):**
   - Add `erasedAt DateTime? @map("erased_at")` and composite index `@@index([organizationId, recipientEmail])` on `IssuedCredential`.
   - Include `erasedAt: true` in `ISSUED_CREDENTIAL_ISSUER_SELECT` and `ISSUED_CREDENTIAL_PUBLIC_SELECT` (and expose `erasedAt: string | null` on credential DTOs where appropriate).
   - Add inverse relations `auditLogs AuditLog[]`, `dataSubjectRequests DataSubjectRequest[]` on `Organization`, `auditLogs AuditLog[]` on `Workspace`, and `dataSubjectRequests DataSubjectRequest[]` on `User`.
   - Register `"auditLog"` and `"dataSubjectRequest"` in `SENSITIVE_PRISMA_MODELS` inside `scripts/repo-check.mjs` so explicit `select` projections are mechanically enforced (`Law #4`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts, RBAC & Privilege-Escalation-Safe Scope Enforcement (`libraries/helpers`, `libraries/server`, `apps/backend`)

1. **Contracts (`libraries/helpers/src/contracts/governance.contracts.ts`):**
   - Export `AuditActorTypeValue`, `AuditLogDto`, `PaginatedAuditLogsDto`, `DsarRequestTypeValue`, `DsarRequestStatusValue`, `DsarRequestDto`, `DsarExportPayloadDto`, `DsarErasureResultDto`, and `AUDIT_ACTIONS` constant catalog.
2. **RBAC (`libraries/server/src/domains/rbac/rbac.constants.ts` + `seed.ts`):**
   - Add `"org:audit:read"` and `"org:privacy:manage"` strictly to **`OWNER` and `ADMIN`** system roles (NEVER `MEMBER` or `VIEWER`).
3. **API Key Scope & Anti-Escalation Guards (Critical Security Boundary):**
   - Add `"audit:read"` to `ApiKeyScope` and `ALL_API_KEY_SCOPES` (`libraries/helpers/src/contracts/b2b.contracts.ts`), mapped to `"org:audit:read"` in `API_KEY_SCOPE_TO_PERMISSION` (`libraries/server/src/domains/b2b/api-keys.service.ts`).
   - **Update `ScopesGuard` (`apps/backend/src/common/guards/scopes.guard.ts`):** For JWT callers, whenever a required `ApiKeyScope` maps in `API_KEY_SCOPE_TO_PERMISSION` to an `"org:*"` permission, evaluate it strictly against **`req.orgContext?.permissions`** (NOT `req.workspaceContext?.permissions`!), preventing an org `MEMBER` with a workspace-only `ADMIN` override from passing `@RequireScopes("audit:read")`!
   - **Update `ApiKeysController.create()` & `ApiKeysService.createKey()` (`libraries/server/src/domains/b2b/api-keys.service.ts`):** Forward `orgPermissions: req.orgContext.permissions` into `createKey()`, and reject any key request containing `"audit:read"` unless **`orgPermissions.includes("org:audit:read")` AND `dto.mode === "LIVE"`** (preventing both workspace-override escalation and `cred_test_*` keys from reading live audit trails!).
   - **Exclude `"audit:read"` from `McpOAuthService` grantable scopes** (no MCP audit tool is exposed in Milestone 4; `McpOAuthService` filters out `"org:*"`-mapped scopes from dynamic OAuth grants so workspace-override `ADMIN`s cannot obtain org-level scopes via MCP OAuth).

### 4.2 `AuditLogService` & Append-Only Repository (`libraries/server/src/domains/governance/`)

- **`AuditLogRepository` (`audit-log.repository.ts`):**
  - Exposes strictly `append(...)`, `listPaginated(...)`, and `listForExport(...)` with explicit `select` projections — exposes **no** `update` or `delete` methods!
- **`AuditLogService` (`audit-log.service.ts`):**
  - Depends solely on `AuditLogRepository` + `F021`'s `RequestContextStore` (avoiding circular DI with domain services).
  - **Automatic Actor/IP Context Enrichment:** Auth guards (`JwtAuthGuard`, `CombinedAuthGuard`, `McpAuthGuard`) and backend middleware populate `RequestContextStore` (`F021`) with `{ actorType, actorId, actorLabel, ipHash, requestId, traceId }` so existing domain service signatures do not need churn when calling `this.auditLogService?.record(...)`.
  - **Keyed `ipHash` Derivation:** Uses optional `AUDIT_IP_HASH_SALT` (validated as `>= 16` chars in `ConfigurationChecker` when set, documented empty in `.env.example`, forwarded in `turbo.json` `test:e2e.passThroughEnv`), falling back cleanly to HKDF-derived key `hkdfSync("sha256", jwtSecret, "credify-audit-ip-hash", "hmac-sha256", 32)` (mirroring `LmsConnectorService`) — never storing raw IPv4/IPv6!
  - Passes `metadataJson` through `redactSensitiveData()` (`F021`) before persisting.
  - Injected with `@Optional()` into core domain services (`CredentialsService`, `B2bCredentialsService`, `SigningKeyService`, `ApiKeysService`, `OrganizationsService`, `OrgInvitesService`, `DomainsService`, `OrgEmailService`, `WebhooksService`, `LmsConnectorService`, `BillingService`, `PrivacyDsarService`).

### 4.3 `PrivacyDsarService` — Encrypted GDPR Export & OBv3-Safe Erasure (`libraries/server/src/domains/governance/privacy-dsar.service.ts`)

1. **`exportRecipientData(ctx, email)`:**
   - Normalizes `email` via `normalizeEmail(email)` and computes `subjectEmailHash = sha256(normalizedEmail)`.
   - Collects all organization-scoped records matching `normalizedEmail`: `IssuedCredential` summaries (including `firstViewedAt`/`claimedAt` engagement timestamps, portal URLs, status, and `erasedAt`), `LmsIssuanceEvent` rows, and `OrgInvite` rows.
   - Encrypts serialized JSON via `EncryptionService.encrypt(serializedJson, "org:${organizationId}:dsar:${requestId}")` and uploads ciphertext to `StorageService` (`private/dsar/${organizationId}/${requestId}.enc`), creating `DataSubjectRequest` (`type: "EXPORT"`, `status: "COMPLETED"`), an org-scoped admin-only `AsyncJob` (`type: "DATA_EXPORT"`, `workspaceId: null` per `F022`), and `AuditLog` (`privacy.dsar.exported`).
   - `downloadExport(ctx, requestId)`: validates `organizationId` ownership, reads encrypted blob from `StorageService.get(exportStorageKey)`, decrypts via `EncryptionService.decrypt(blob, "org:${organizationId}:dsar:${requestId}")`, and streams JSON directly with `Cache-Control: no-store` and `Content-Disposition: attachment; filename="dsar-export-<id>.json"` (works identically on `local`, `s3`, and `gcs` per `Law #3` & `Law #9`!).
2. **`eraseRecipientData(ctx, { email, confirmEmail, reason? })`:**
   - Requires `normalizeEmail(email) === normalizeEmail(confirmEmail)`, otherwise throws `BadRequestException`.
   - Creates `DataSubjectRequest` (`type: "ERASURE"`, `status: "PROCESSING"`).
   - Loads all organization-scoped `IssuedCredential` rows where `recipientEmail` matches `normalizedEmail` (case-insensitive) and `erasedAt === null`.
   - Obtains active signing material via `SigningKeyService.getActiveSigningMaterial(organizationId)` (which invokes `ensureOrganizationHasActiveKey()` automatically if the org has no active key, guaranteeing credentials are never left unsigned!).
   - Inside a Prisma transaction (collecting old storage keys `oldArtifactKeys[]` to delete **strictly after** DB commit so failed transactions never orphan live artifacts!):
     - For each matching credential:
       1. Generates fresh `identitySalt = randomBytes(16).toString("hex")`, sets anonymized `recipientEmail = "erased-" + sha256(cred.id).slice(0, 16) + "@erased.invalid"`, `recipientName = "Redacted Recipient"`, `customFieldsJson = null`, `evidenceJson = null`, `claimedAt = null`.
       2. **Re-signs the OBv3 envelope** via `CredentialStandardManager.getProvider(cred.standardType).sign(...)` using the active org signing key, forwarding `credentialUri`, `issuedAt`, `expiresAt`, `achievementName`, `achievementDescription`, `achievementCriteriaNarrative`, `achievementImageUrl`, and `statusListUrl = statusListService.buildStatusListUrl(org.slug, cred.statusListId)` (preserving `status`, `statusListId`, `statusListIndex`, `revokedAt`, `revocationReason` — **NEVER setting `deletedAt`** per `Law #5`!).
       3. Updates `signingKeyId = signingMaterial.keyId`, `signedPayloadJson = envelope.signedPayloadJson`, `proofSummaryJson = envelope.proofSummaryJson`, `revision = cred.revision + 1`, `erasedAt = now`, `pdfKey = null`, `pngKey = null`, `svgKey = null`, `ogImageKey = null`.
     - Scrubs matching org-scoped `LmsIssuanceEvent` rows (`recipientEmail`, `recipientName`), deletes `LearnerCredentialVisibility` & `AppleWalletDeviceRegistration` rows referencing erased credential IDs, scrubs matching email strings from org-scoped `IssuanceBatch.errorsJson`, and revokes & redacts `OrgInvite.email` (`"erased-<id>@erased.invalid"`) on matching org invites.
     - Marks `DataSubjectRequest` `COMPLETED` with `affectedCredentialsCount` and `affectedEventsCount` and appends immutable `AuditLog` (`privacy.dsar.erased`, storing `subjectEmailHash` — never plaintext email!).
   - **Post-Commit Artifact Deletion:** Best-effort deletes every collected key in `oldArtifactKeys[]` (`pdfKey`, `pngKey`, `svgKey`, `ogImageKey`) from `StorageService`.
   - **Post-Erasure Guards:**
     - `CredentialsService.patchCredential()` rejects credentials with `erasedAt !== null` with `409 Conflict` (`CREDENTIAL_ERASED`) so erased credentials cannot be patched or re-rendered.
     - `WalletPassService.loadAndValidatePortalPassContext()` rejects credentials with `erasedAt !== null` with `409 Conflict` (`CREDENTIAL_ERASED`).
   - Extend `F022`'s `MaintenanceCleanupService` to delete `DataSubjectRequest.exportStorageKey` files older than `7` days.

### 4.4 Backend HTTP, OpenAPI & MIT SDK Endpoints (`apps/backend`, `sdks/sdk`)

1. **Admin Audit & Privacy Endpoints (`apps/backend/src/api/governance/` — Thin Controllers, Law #4):**
   - `AuditLogsController`: `@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)` + `@RequireOrgPermissions("org:audit:read")`:
     - `GET /api/orgs/current/audit-logs` — paginated filterable list (`page`, `limit`, `action?`, `actorType?`, `workspaceId?`, `resourceType?`, `from?`, `to?`).
     - `GET /api/orgs/current/audit-logs/export` — downloads formula-safe CSV or NDJSON (`format=csv|ndjson`, bounded max `10_000` rows per export).
   - `PrivacyDsarController`: `@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)` + `@RequireOrgPermissions("org:privacy:manage")`:
     - `GET /api/orgs/current/privacy/dsar` — lists past `DataSubjectRequest` entries for the organization.
     - `POST /api/orgs/current/privacy/dsar/export` — executes GDPR Article 15 export (`{ email }`).
     - `GET /api/orgs/current/privacy/dsar/:id/download` — streams decrypted JSON export (`Cache-Control: no-store`).
     - `POST /api/orgs/current/privacy/dsar/erase` — `@UseGuards(AuthRateLimitGuard)` + `@AuthRateLimit({ bucket: "org:dsar-erase", limit: 5, windowSeconds: 60 })`, executes GDPR Article 17 OBv3-safe erasure (`{ email, confirmEmail, reason? }`).
2. **Versioned B2B Public API (`apps/backend/src/api/v1/v1-audit-logs.controller.ts`):**
   - Class decorators: **`@UseGuards(CombinedAuthGuard, ScopesGuard)`** + **`@UseInterceptors(CredifyVersionInterceptor)`** (matching all other `V1*` controllers!).
   - `GET /api/v1/audit-logs` (`@RequireScopes("audit:read")`):
     - When authenticated with a workspace-bound API key: strictly enforces `workspaceId = req.apiKey.workspaceId` (and rejects `mode !== "LIVE"` with `403`).
     - When authenticated with a JWT: verifies `isOrgAdminRole(req.orgContext.role.key)` (`OWNER`/`ADMIN` at org level) before permitting org-wide or `?workspaceId=` queries.
   - Register `V1AuditLogsController` + mock `AuditLogService` in `apps/backend/src/openapi/export-openapi.ts`, add `V1_DTO_SCHEMA_OVERRIDES` + `V1_OPERATION_ENRICHMENTS` for `V1AuditLogsController_list` in `apps/backend/src/openapi/v1-openapi.builder.ts`, regenerate `specs/openapi/v1.openapi.json` + `sdks/sdk/src/generated/v1-openapi.ts`, and expose `client.auditLogs.list(...)` in MIT-licensed `@credify/sdk` (`Law #2`).

### 4.5 Frontend `/audit-logs` & Privacy UI (`libraries/react-shared` & `apps/frontend`)

- **SWR Hooks (`libraries/react-shared/src/hooks/governance.hooks.ts`):**
  - `useAuditLogs(params)` (`GET /api/orgs/current/audit-logs`), `useDsarRequests()` (`GET /api/orgs/current/privacy/dsar`), plus mutations `exportDsarData`, `eraseDsarData`.
- **Admin Dashboard Page (`apps/frontend/src/app/(dashboard)/audit-logs/page.tsx`) & Nav:**
  - Add `{ href: "/audit-logs", label: "Audit Logs", icon: ShieldCheck, adminOnly: true }` to `NAV_ITEMS` in `apps/frontend/src/components/dashboard-shell.tsx` (updating `dashboard-parity.spec.tsx`).
  - Gate all SWR hooks behind `isOrgAdmin` and render an explicit `"Administrator access required"` guard state for `MEMBER`/`VIEWER` (matching `billing/page.tsx` and `dashboard-parity.spec.tsx`).
  - Owned `libraries/react-shared` UI (`Law #10`) with two tabs: **Audit Trail** (filterable table, metadata inspector, CSV/NDJSON export) and **GDPR / Privacy (DSAR)** (Export form, download button, destructive Erasure confirmation dialog, and history table).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero Privilege Escalation Across Org vs. Workspace Roles:** `ScopesGuard` checks `req.orgContext.permissions` for `org:*` scopes; `ApiKeysService.createKey()` rejects `"audit:read"` for non-admin org members or `TEST` keys; `McpOAuthService` excludes `"audit:read"`; `/api/orgs/current/audit-logs*` and `/api/orgs/current/privacy/dsar*` enforce `OrgRolesGuard` + `@RequireOrgPermissions(...)`, returning `403 Forbidden` to `MEMBER` and `VIEWER`.
- **Workspace-Bound API Key Containment:** A `LIVE` API key holding `audit:read` strictly reads events where `workspaceId === req.apiKey.workspaceId`, preventing horizontal access to sibling workspaces or org-global admin events.
- **Encrypted DSAR Archives & No PII Resurrection:** `DataSubjectRequest` and `AuditLog` store only `subjectEmailHash` (SHA-256), never plaintext erased emails; export archives are encrypted at rest via `EncryptionService` and purged after 7 days; `AuditLog` redacts secrets via `redactSensitiveData()`.
- **Law #5 & OBv3 Conformance After Erasure:** Erased credentials retain `status` (`ACTIVE` or `REVOKED`), `statusListId`, `statusListIndex`, `revokedAt`, and `revocationReason` (`deletedAt` remains `null`), carry a freshly re-signed Ed25519 Data Integrity proof for `"Redacted Recipient"`, block future `PATCH` / wallet pass creation (`409 CREDENTIAL_ERASED`), and continue verifying cleanly (`VALID` / `REVOKED`) via `POST /api/verify` and `GET /c/[id]` with zero residual PII!
- **Dual-License MIT Boundary (`Law #2`):** `@credify/sdk` exposes `client.auditLogs.list` using generated OpenAPI types only — zero imports from `apps/*` or `libraries/*`.

---

## 6. Acceptance Criteria

- `AC-1`: Prisma migration `f023_audit_logs_and_gdpr_dsar` creates `AuditLog`, `DataSubjectRequest`, `IssuedCredential.erasedAt`, and `@@index([organizationId, recipientEmail])`; `scripts/repo-check.mjs` enforces explicit `select` projections on `auditLog` and `dataSubjectRequest`; `seed.ts` seeds `org:audit:read` and `org:privacy:manage` exclusively on `OWNER` and `ADMIN`.
- `AC-2`: Core mutations (issuance, patch, revocation, key rotation/BYOK, API key create/revoke, member invite/role update, domain verify, SMTP update, webhook create/delete, LMS registration, billing plan change, DSAR export/erase) emit immutable `AuditLog` rows with `requestId`/`traceId`, HKDF/salt keyed `ipHash`, and redacted metadata (zero raw secrets/tokens).
- `AC-3`: `AuditLogRepository` has no update/delete mutation paths; `/api/orgs/current/audit-logs*` and `/api/orgs/current/privacy/dsar*` enforce `OrgRolesGuard` + `@RequireOrgPermissions(...)` and reject `MEMBER` and `VIEWER` with `403`.
- `AC-4`: `ScopesGuard` validates `org:*`-mapped scopes against `req.orgContext.permissions` (blocking workspace-override `ADMIN` escalation); `ApiKeysService.createKey()` rejects `"audit:read"` for non-admin org members or `TEST` keys; `GET /api/v1/audit-logs` (`CombinedAuthGuard`, `ScopesGuard`, `CredifyVersionInterceptor`) pins workspace-bound API keys strictly to their own `workspaceId`, passes `openapi:export -- --check`, and is exposed on MIT `@credify/sdk` (`Law #2`).
- `AC-5`: `POST /api/orgs/current/privacy/dsar/export` compiles all org-scoped data (incl. `firstViewedAt`/`claimedAt`), encrypts the archive via `EncryptionService` into private storage, creates `DataSubjectRequest` (`EXPORT`) + admin-only `AsyncJob` (`DATA_EXPORT`, `workspaceId: null`) + `AuditLog`, streams decrypted JSON via `GET /api/orgs/current/privacy/dsar/:id/download` across `local`/`s3`/`gcs`, and never leaks data from other organizations.
- `AC-6`: `POST /api/orgs/current/privacy/dsar/erase` requires `confirmEmail` match, updates `signingKeyId`/`proofSummaryJson`/`revision`/`erasedAt` and re-signs `signedPayloadJson` inside a DB transaction (preserving `status`, `statusListId`, `statusListIndex`, `revokedAt`, `revocationReason` and keeping `deletedAt = null`), deletes rendered artifacts from `StorageService` post-commit, scrubs `LmsIssuanceEvent`, `IssuanceBatch.errorsJson`, `OrgInvite.email`, `LearnerCredentialVisibility`, and `AppleWalletDeviceRegistration`, blocks subsequent `PATCH` / wallet pass creation (`409 CREDENTIAL_ERASED`), and leaves both `ACTIVE` and previously `REVOKED` credentials cryptographically verifiable (`VALID` / `REVOKED`, `Law #5`).
- `AC-7`: `/audit-logs` dashboard page renders strictly with `libraries/react-shared` primitives (`Law #10`), guards non-admins with `"Administrator access required"`, supports filtering + CSV/NDJSON export, and exposes GDPR Export, Download & Erasure confirmation flows.

---

## 7. Verification Plan

```bash
# Schema & unit tests
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test

# Full static, constitutional (incl. AuditLog/DSAR Prisma select & MIT boundary), OpenAPI drift & build gate
pnpm run verify
pnpm --filter @credify/backend run openapi:export -- --check

# Live-stack E2E tests (PG 18.7 + Redis 8 + Temporal)
# Includes apps/backend/test/e2e/f023-governance-audit-dsar.e2e.spec.ts covering:
# - AuditLog emission & secret redaction across core mutations
# - RBAC & anti-escalation tests (OWNER/ADMIN allowed; MEMBER/VIEWER & workspace-override ADMIN 403;
#   TEST API key rejected for audit:read; LIVE workspace API key strictly pinned to its workspaceId)
# - Encrypted GDPR DSAR export + decrypted download + multi-org isolation
# - GDPR DSAR erasure on both ACTIVE and REVOKED credentials verifying zero residual PII in DB/JSON-LD/Storage/OrgInvite,
#   409 on post-erasure PATCH/wallet pass, AND valid cryptographic verification (VALID / REVOKED) via POST /api/verify!
pnpm run test:e2e

# Live browser E2E verifying /audit-logs admin UI, non-admin guard, export & GDPR DSAR flows
pnpm run test:e2e:browser
```
