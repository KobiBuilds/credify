---
id: F032
title: OBv3 Lifecycle Completeness — Scheduled validFrom & Opt-In SUSPENDED Bitstring Status Lists
milestone: M8
wedge: W1 / Core
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F026, F031]
---

# F032 — OBv3 Lifecycle Completeness: Scheduled `validFrom` & Opt-In `SUSPENDED` Bitstring Status Lists

## 1. Objective & Market Link

Complete issuer-side Open Badges 3.0 (`v3.0.3` / `v1.4.5`) and W3C Bitstring Status List `v1.0` credential lifecycle controls while maintaining **100% strict 1EdTech `vc.1ed.tech` certification conformance by default** (`Wedge #1` / `Core`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), `CONSTITUTION.md` Laws #4, #5 & #9):

1. **Scheduled Validity (`validFrom`):**
   - Allow issuers to set an explicit `validFrom` timestamp (including future dates for scheduled graduation/cohort release or historical dates for migrations) on single issuance, batch issuance, dry-run previews, and achievement defaults.
   - Emit `validFrom` natively in the OB 3.0 `AchievementCredential` (preserving `awardedDate = issuedAt` per `F026`), computing `Achievement.defaultExpiresInDays` relative to `validFrom` when `expiresAt` is omitted, and enabling `NOT_YET_VALID` verification states before activation without breaking strict 1EdTech JSON Schema validation.
2. **Opt-In Reversible Suspension (`SUSPENDED` + `StatusListPurpose.SUSPENSION`):**
   - Support temporary credential suspension and reinstatement (vital for continuing education, licensing boards, membership renewals, and pending academic investigations) via W3C Bitstring Status List `v1.0` (`statusPurpose: "suspension"`, reversible bit `0 ↔ 1`).
   - Because 1EdTech's official `ob_v3p0_achievementcredential_schema.json` enforces a **single-object** `credentialStatus` property (whereas W3C VC 2.0 allows an array `[revocation, suspension]`), keep **`REVOCATION_ONLY` as the default** on every Achievement and credential so 100% of default credentials pass strict `vc.1ed.tech` certification, and expose opt-in `statusMode`:
     - `REVOCATION_ONLY` *(default)*: single `BitstringStatusListEntry` (`statusPurpose: "revocation"`) — strict 1EdTech OB 3.0 compliant.
     - `SUSPENSION_ONLY`: single `BitstringStatusListEntry` (`statusPurpose: "suspension"`) — strict 1EdTech OB 3.0 compliant; supports reversible suspend/reinstate.
     - `REVOCATION_AND_SUSPENSION`: two-entry W3C VC 2.0 `credentialStatus` array (`[revocationEntry, suspensionEntry]`, retaining `credentialSchema: [OBV3_ACHIEVEMENT_SCHEMA_URL]`) — supports both reversible suspension and permanent revocation; clearly documented in UI/API as W3C VC 2.0 extended mode outside 1EdTech's strict single-object JSON Schema.
3. **Full Portal, Containment, API, Webhook, SDK & Architecture Alignment:**
   - Add `POST /api/credentials/:id/{suspend,reinstate}` and `POST /api/v1/credentials/:id/{suspend,reinstate}`, `credential.suspended` / `credential.reinstated` webhook events, strict containment across previews/downloads/OG/wallets/LinkedIn when `SUSPENDED` or `NOT_YET_VALID`, `@credify/sdk` parity, and `specs/ARCHITECTURE.md` synchronization.

---

## 2. Explicit Non-Goals

- Making `REVOCATION_AND_SUSPENSION` the default issuance mode (would break strict 1EdTech `ob_v3p0_achievementcredential_schema.json` single-object validation).
- Using `statusPurpose: "message"` with `statusSize: 2` to encode revocation/suspension (W3C Bitstring Status List v1.0 treats `"message"` as informational only; third-party verifiers would mark revoked credentials `VALID`).
- Auto-sending delayed emails via Temporal timers when `validFrom` arrives (issuance renders and delivers immediately or respects `sendRecipientEmail: false` for silent pre-issuance).
- Suspension on `IssuedEndorsement` (endorsements remain `REVOCATION_ONLY`).
- Adding new `@credify/cli` suspend/reinstate subcommands (`@credify/react-verify` already renders `SUSPENDED` and `NOT YET VALID` badges; SDK scope in this spec is `@credify/sdk`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (named migration `f032_obv3_valid_from_and_opt_in_suspension`).

### 3.1 Enum Updates

1. **`CredentialStatus`** (`credential_status`): add `SUSPENDED` (`PENDING`, `PROCESSING`, `ACTIVE`, `SUSPENDED`, `REVOKED`, `EXPIRED`, `FAILED`).
2. **`StatusListPurpose`** (`status_list_purpose`): add `SUSPENSION` (`REVOCATION`, `SUSPENSION`).
3. **New `CredentialStatusMode`** (`@@map("credential_status_mode")`): `REVOCATION_ONLY`, `SUSPENSION_ONLY`, `REVOCATION_AND_SUSPENSION`.

### 3.2 Model Updates

1. **`Achievement`** (`achievements`):
   - Add `defaultStatusMode CredentialStatusMode @default(REVOCATION_ONLY) @map("default_status_mode")`.
2. **`IssuedCredential`** (`issued_credentials`):
   - Make `statusListId String? @map("status_list_id")` and `statusListIndex Int? @map("status_list_index")` nullable (populated when `statusMode` is `REVOCATION_ONLY` or `REVOCATION_AND_SUSPENSION`; `null` only for `SUSPENSION_ONLY`).
   - Add `statusMode CredentialStatusMode @default(REVOCATION_ONLY) @map("status_mode")`.
   - Add `suspensionStatusListId String? @map("suspension_status_list_id")` (FK → `StatusList.id`, `onDelete: Restrict`).
   - Add `suspensionStatusListIndex Int? @map("suspension_status_list_index")`.
   - Add `validFrom DateTime @default(now()) @map("valid_from")`.
   - Add `suspendedAt DateTime? @map("suspended_at")`.
   - Add `suspensionReason String? @map("suspension_reason")`.
   - Add constraints & indexes:
     - `@@unique([suspensionStatusListId, suspensionStatusListIndex])`
     - `@@index([organizationId, workspaceId, status, validFrom])`
     - Strict SQL `CHECK` constraint in migration:
       ```sql
       ALTER TABLE "issued_credentials"
         ADD CONSTRAINT "issued_credentials_status_mode_lists_chk" CHECK (
           ("status_mode" = 'REVOCATION_ONLY'
             AND "status_list_id" IS NOT NULL AND "status_list_index" IS NOT NULL
             AND "suspension_status_list_id" IS NULL AND "suspension_status_list_index" IS NULL)
           OR
           ("status_mode" = 'SUSPENSION_ONLY'
             AND "suspension_status_list_id" IS NOT NULL AND "suspension_status_list_index" IS NOT NULL
             AND "status_list_id" IS NULL AND "status_list_index" IS NULL)
           OR
           ("status_mode" = 'REVOCATION_AND_SUSPENSION'
             AND "status_list_id" IS NOT NULL AND "status_list_index" IS NOT NULL
             AND "suspension_status_list_id" IS NOT NULL AND "suspension_status_list_index" IS NOT NULL)
         );
       ```
3. **`StatusList`** (`status_lists`):
   - Add named reverse relations `credentials IssuedCredential[] @relation("CredentialRevocationStatusList")` and `suspendedCredentials IssuedCredential[] @relation("CredentialSuspensionStatusList")`.
   - Existing `@@unique([organizationId, purpose, shardNumber])` cleanly partitions `REVOCATION` and `SUSPENSION` shards per org.
4. **Explicit `select` Projections (`Law #4`, `Law #5`):**
   - Update all `IssuedCredential` repository projections to explicitly include `statusMode`, `validFrom`, `suspendedAt`, `suspensionReason`, `suspensionStatusListId`, and `suspensionStatusListIndex` where appropriate.
   - Add `IssuedCredentialRepository.findPublicBySuspensionStatusListEntry(statusListId, index)` (explicit `select`, zero PII) so `VerifierService` can enrich locally-hosted `SUSPENDED` verifications with `suspendedAt` and `suspensionReason`.
   - Suspension and revocation NEVER touch `deletedAt` (`CONSTITUTION.md` Law #5).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`@credify/helpers`) & Provider Interface (`Law #9`)

- In `libraries/helpers/src/contracts/credentials.contracts.ts`:
  - Export `CredentialStatusMode = "REVOCATION_ONLY" | "SUSPENSION_ONLY" | "REVOCATION_AND_SUSPENSION"`.
  - Add `"SUSPENDED"` to `CredentialStatusKey`; add and export `EffectiveCredentialStatusKey = CredentialStatusKey | "NOT_YET_VALID"` and `computeEffectiveCredentialStatus(cred, now)` enforcing deterministic precedence `REVOKED > SUSPENDED > NOT_YET_VALID > EXPIRED > status`, updating all 6 callers (`CredentialsService`, `EndorsementsService`, `PublicPortalService`, `LearnerBackpackService`, `WalletPassService`, and frontend status badges).
  - Extend `IssuedCredentialDto`, `PublicCredentialResponseDto` (inside `PublicPortalCredentialDto.credential`), and `LearnerBackpackCredentialDto` (`libraries/helpers/src/contracts/analytics-backpack.contracts.ts`, widening `effectiveStatus` to `EffectiveCredentialStatusKey`) with `statusMode`, `validFrom`, `suspendedAt`, `suspensionReason`, and `effectiveStatus`.
  - Extend `VerificationResultDto` with optional `suspendedAt?: string | null` and `suspensionReason?: string | null`.
- In `libraries/helpers/src/contracts/b2b.contracts.ts` & `governance.contracts.ts`:
  - Add `"credential.suspended"` and `"credential.reinstated"` to `WebhookEventType` and `ALL_WEBHOOK_EVENTS`.
  - Add `CREDENTIAL_SUSPENDED: "credential.suspended"` and `CREDENTIAL_REINSTATED: "credential.reinstated"` to `AUDIT_ACTIONS`.
- In `libraries/server/src/providers/credentials/credential-standard-provider.interface.ts`:
  - Extend `CredentialSubjectInput` (`request.subject`): add optional `validFrom?: Date` (defaults to `subject.issuedAt`; validated `< expiresAt` when `expiresAt` is set) and replace/generalize `statusListEntry` to `statusEntries: CredentialStatusEntryInput[]` (1 entry for `REVOCATION_ONLY` or `SUSPENSION_ONLY`, serialized as a single JSON object `{ id, type: "BitstringStatusListEntry", statusPurpose, statusListIndex, statusListCredential }`; 2 entries for `REVOCATION_AND_SUSPENSION`, serialized as a 2-element JSON array).
- `StatusListService`:
  - Signature matches existing transaction-first convention: `allocateIndex(tx: Prisma.TransactionClient, organizationId: string, purpose: StatusListPurpose = "REVOCATION", bitLengthOverride?: number)` (keeping default `"REVOCATION"` so `EndorsementsService` stays backward-compatible).
  - `setBit(tx: Prisma.TransactionClient, statusListId: string, index: number, value: boolean, organizationId?: string)`: enforces monotonic `false → true` only when `locked.purpose === "REVOCATION"` (rejecting `true → false` with `409`), while allowing reversible `false ↔ true` when `locked.purpose === "SUSPENSION"`.
  - Public `GET /orgs/:orgId/status-lists/:listId` serves signed `BitstringStatusListCredential` with `credentialSubject.statusPurpose = "revocation" | "suspension"`.

### 4.2 Backend Endpoints, Lifecycle Invariants & Guards

- **Issuance, Batch, Dry-Run & Achievement DTOs:**
  - `CreateAchievementDto` / `UpdateAchievementDto`: optional `defaultStatusMode?: CredentialStatusMode`.
  - `CreateCredentialDto` / `IssueV1CredentialDto` / `BatchCredentialItemDto` / `StoredBatchItemV2`: optional `validFrom?: string` (ISO-8601) and optional `statusMode?: CredentialStatusMode` (defaults to `achievement.defaultStatusMode ?? "REVOCATION_ONLY"`).
  - **Expiration calculation rule:** When `expiresAt` is omitted and `achievement.defaultExpiresInDays` is set, compute `expiresAt = new Date(effectiveValidFrom.getTime() + defaultExpiresInDays * 86_400_000)` (relative to `validFrom`, never earlier than `validFrom`). When explicit `expiresAt` is supplied, reject `validFrom >= expiresAt` with `400 INVALID_VALIDITY_WINDOW`.
  - `ListCredentialsQueryDto`: allow `status: "SUSPENDED"`.
  - `B2bCredentialsService.dryRunCredential`: computes `defaultExpiresInDays` from `effectiveValidFrom` and emits `previewPayloadJson.validFrom` and `statusMode` faithfully in preview payloads.
  - Pre-revoked historical import (`CredentialsService.parseHistoricalImportFields` when `revokedAt` / `revocationReason` are supplied on issuance): reject `statusMode === "SUSPENSION_ONLY"` with `400 CREDENTIAL_REVOCATION_UNSUPPORTED`, and honor `validFrom` cleanly.
- **Revoke, Suspend, Reinstate, `PATCH`, Re-Render & GDPR DSAR Contracts:**
  - `POST /api/credentials/:id/revoke` & `POST /api/v1/credentials/:id/revoke`: reject `statusMode === "SUSPENSION_ONLY"` with `400 CREDENTIAL_REVOCATION_UNSUPPORTED`.
  - Add `onCredentialSuspended` and `onCredentialReinstated` to `CredentialAssetLifecyclePort` + `TemporalCredentialAssetLifecycleAdapter` for `credential.suspended` and `credential.reinstated` webhook enqueueing (Apple PassKit refresh in Credify is pull-based via `IssuedCredential.updatedAt` → `listUpdatedApplePasses` → `getLatestApplePass`, with no APNs push client).
  - `POST /api/credentials/:id/suspend` (`JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`, `@RequireWorkspacePermissions("workspace:credentials:revoke")`) and `POST /api/v1/credentials/:id/suspend` (`CombinedAuthGuard`, `ScopesGuard`, `IdempotencyGuard`, `@UseInterceptors(IdempotencyInterceptor)`, `@RequireScopes("credentials:revoke")`):
    - Body: `SuspendCredentialDto` (`{ reason?: string }`, max 500 chars).
    - Rejects `statusMode === "REVOCATION_ONLY"` with `400 CREDENTIAL_SUSPENSION_UNSUPPORTED`.
    - Rejects `status === "REVOKED"` with `409 CREDENTIAL_ALREADY_REVOKED`.
    - Rejects `status IN ("PENDING", "PROCESSING", "FAILED", "EXPIRED")` (or `expiresAt <= now`) with `409 CREDENTIAL_NOT_SUSPENDABLE`.
    - Idempotent if already `SUSPENDED` (returns `200`).
    - Atomically sets `status = "SUSPENDED"`, `suspendedAt = now`, `suspensionReason`, updates `updatedAt` (so pull-based Apple PassKit `listUpdatedApplePasses` surfaces the pass update), flips suspension Bitstring bit `0 → 1`, re-signs `StatusList`, invokes `CredentialAssetLifecyclePort.onCredentialSuspended` to enqueue `credential.suspended` webhooks, records `AuditLog`, and preserves `deletedAt = null`.
  - `POST /api/credentials/:id/reinstate` and `POST /api/v1/credentials/:id/reinstate` (same guards/interceptors/permissions):
    - Rejects `status === "REVOKED"` with `409 CREDENTIAL_ALREADY_REVOKED`, and `status !== "SUSPENDED"` with `409 CREDENTIAL_NOT_SUSPENDED`.
    - Atomically sets `status = "ACTIVE"`, `suspendedAt = null`, `suspensionReason = null`, updates `updatedAt` (surfacing active pass restoration on pull-based Apple PassKit refresh), flips suspension Bitstring bit `1 → 0`, re-signs `StatusList`, invokes `CredentialAssetLifecyclePort.onCredentialReinstated` to enqueue `credential.reinstated` webhooks, and records `AuditLog`.
  - **`PATCH /api/credentials/:id`, `/api/v1/credentials/:id` & `POST .../re-render`:**
    - Both `PATCH` and `POST /api/credentials/:id/re-render` / `POST /api/v1/credentials/:id/re-render` (`F031 §4.3`) reject `status === "SUSPENDED"` with `409 CREDENTIAL_SUSPENDED` (issuer must reinstate before mutating content or re-rendering artifacts).
    - `PATCH` rebuilds `statusEntries` faithfully from `existing.statusMode` (`statusListId` and/or `suspensionStatusListId`), persists `validFrom = nextValidFrom` on the `IssuedCredential.validFrom` DB column so DB state stays synchronized with `signedPayloadJson.validFrom`, and allows optional `PatchCredentialDto.validFrom` (must be strictly `> prevValidFrom` and `< expiresAt`).
  - **GDPR DSAR Erasure (`PrivacyDsarService.eraseRecipientData`):**
    - Selects `statusMode`, `statusListId`, `statusListIndex`, `suspensionStatusListId`, `suspensionStatusListIndex`, `suspendedAt`, `suspensionReason`, `validFrom`; rebuilds all `statusEntries` matching `statusMode` on re-sign; preserves `status`, `suspendedAt`, `suspensionReason`, and syncs `validFrom = nextValidFrom` (Law #5).
- **Public Portal, Portfolio, Verifier & Containment Behavior:**
  - `GET /api/public/portal/credentials/:idOrCode`, `GET /api/public/credentials/:idOrCode`, and `POST /api/verify` always return `200` with explicit `SUSPENDED` or `NOT_YET_VALID` status (never `404`).
  - Containment when `SUSPENDED` or `NOT_YET_VALID`:
    - Artifact downloads (`/download`), public previews (`loadPublicPreviewArtifact`), OpenGraph images (`loadPublicOgImageArtifact`), and Apple/Google Wallet pass generation (`/wallet/apple`, `/wallet/google`) return `409 CREDENTIAL_SUSPENDED` or `409 CREDENTIAL_NOT_YET_VALID` (resuming `200` automatically upon reinstatement or once `now >= validFrom`).
    - Extend both `WalletShareInput` and `WalletPassRenderInput` (`libraries/server/src/providers/wallets/wallet-provider.interface.ts`) with `validFrom?: Date | null`, `effectiveStatus: EffectiveCredentialStatusKey`, `suspendedAt?: Date | null`, and `suspensionReason?: string | null` (gating `isApplicable` across `ApplePassKitProvider`, `GoogleWalletProvider`, and `LinkedInDeepLinkProvider`); update `WalletPassService.getLatestApplePass` to suppress badge imagery when `SUSPENDED` and update `ApplePassKitProvider.generatePkpassBuffer` to emit `voided: true` plus a suspension-reason back-field when `SUSPENDED` (matching `REVOKED` behavior), restoring the active pass and badge image upon reinstatement.
    - Update `LearnerVisibilityRepository.listPublicVisibleForProfile` to exclude `status: { notIn: ["REVOKED", "SUSPENDED"] }` and `validFrom: { lte: now }` so suspended or not-yet-valid credentials never appear as `"VERIFIED"` on public `/p/[username]` portfolios, and update `apps/frontend/src/app/(public)/backpack/page.tsx` to render `SUSPENDED` / `NOT_YET_VALID` badges while disabling visibility and selective-disclosure actions when `effectiveStatus` is `REVOKED | SUSPENDED | NOT_YET_VALID`.
    - Extend `isRevoked` UI/DTO gates across `PublicPortalService.getPortalCredential`, `CredentialsService.toPublicDto`, `LearnerBackpackService`, and `c/[id]/page.tsx` `generateMetadata` to check `effectiveStatus` (`REVOKED | SUSPENDED | NOT_YET_VALID`), omitting download URLs, OpenGraph image tags, LinkedIn deep links (`LinkedInDeepLinkProvider`), and wallet share actions while `SUSPENDED` or `NOT_YET_VALID`.
- **`activeHosted` Billing Quota Anti-Bypass Policy (`F034` / `F035` Alignment):**
  - `BillingService.countActiveHostedCredentials` counts all live (`isTest: false`, `deletedAt: null`) non-revoked, non-expired credentials (`status IN ("ACTIVE", "SUSPENDED")`, including future-scheduled `validFrom > now`, where `expiresAt IS NULL OR expiresAt > now`). Only terminal `REVOCED` and `EXPIRED` credentials are excluded—eliminating both future-dated `validFrom` quota evasion and suspend/re-issue/reinstate cycling.
- **OpenAPI:** Regenerate `specs/openapi/v1.openapi.json` with `/v1/credentials/{id}/suspend`, `/v1/credentials/{id}/reinstate`, `validFrom`, and `statusMode`.

### 4.3 Frontend, MIT SDK & Docs Surfaces

- **Issuer UI (`apps/frontend`):**
  - Achievement settings (`/credentials/[id]`): `"Status List Mode"` selector defaulting to `Revocation only (Strict OB 3.0 Certified)` with helper note for `Suspension only` and `Revocation + Suspension (W3C VC 2.0 Extended)`.
  - Issuance form & Batch Studio: optional `"Valid From (Scheduled Start)"` UTC datetime input.
  - Issued Ledger (`/issued`): `"Suspend"` / `"Reinstate"` actions on eligible credentials + `SUSPENDED` and `NOT_YET_VALID` status badges + `SUSPENDED` status filter option.
- **Recipient Portal (`/c/<code>`):**
  - Warning banner when `SUSPENDED` (displaying `suspensionReason` and hiding downloads/LinkedIn/wallet buttons) and informational notice when `NOT_YET_VALID` (displaying formatted `validFrom` UTC timestamp).
- **MIT SDK (`sdks/sdk`, `Law #2`):**
  - Add `credentials.suspend(id, { reason })` and `credentials.reinstate(id)` + `validFrom`, `statusMode`, `suspendedAt`, `suspensionReason` fields to `@credify/sdk` (zero AGPL imports).
- **Architecture Doc:** Update `specs/ARCHITECTURE.md` to document `statusMode`, `validFrom`, `suspensionStatusListId`, and `publicCode`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Law #4 Zero-Raw-SQL Bitstring Concurrency Lock:** `StatusListService.setBit` acquires a concurrency-safe row lock strictly via Prisma (`tx.statusList.update({ where: { id: statusListId }, data: { updatedAt: new Date() }, select: { id: true, organizationId: true, purpose: true, bitLength: true, encodedList: true } })`) — NEVER raw `SELECT ... FOR UPDATE` — and verifies `locked.organizationId === organizationId` inside the transaction before mutating the bitstring.
- **Strict 1EdTech & `ecdsa-sd-2023` Conformance Gates:**
  - Unit tests assert `REVOCATION_ONLY` and `SUSPENSION_ONLY` pass `validateStrictIssuanceSchema()`, while `REVOCATION_AND_SUSPENSION` passes `validateAchievementForVerifier()` and gives `REVOKED` precedence over `SUSPENDED`.
  - Unit tests verify `ecdsa-sd-2023` base signing, mandatory-only derived public proofs (`CORE_ECDSA_SD_MANDATORY_POINTERS` includes `"/credentialStatus"`), and verification preserve both entries in `REVOCATION_AND_SUSPENSION` mode.
- **Monotonicity Guard on `PATCH` with Future `validFrom`:** Live `PATCH` on a not-yet-valid credential bumps `validFrom` by `+1ms` relative to previous `validFrom` (while `< expiresAt`) so `1EdTechCredentialRefresh` version ordering stays monotonic without prematurely activating a future credential.
- **Revocation Irreversibility:** `StatusListService.setBit` rejects any attempt to flip a `REVOCATION` bit from `1` back to `0` (`409`).

---

## 6. Acceptance Criteria

- `AC-1`: Issuing a credential with future `validFrom` persists `validFrom` in DB and OB 3.0 JSON-LD, preserves `awardedDate = issuedAt`, computes `defaultExpiresInDays` relative to `validFrom`, passes `validateStrictIssuanceSchema()`, verifies as `NOT_YET_VALID` (`valid: false`) until `now >= validFrom`, and returns `409 CREDENTIAL_NOT_YET_VALID` on previews/downloads/OG/wallets until active.
- `AC-2`: Default issuance (`REVOCATION_ONLY`) emits a single-object `credentialStatus` passing strict `ob_v3p0_achievementcredential_schema.json`; calling `/suspend` returns `400 CREDENTIAL_SUSPENSION_UNSUPPORTED`.
- `AC-3`: `SUSPENSION_ONLY` emits a single-object `statusPurpose: "suspension"` entry passing strict `ob_v3p0_achievementcredential_schema.json`; calling `/revoke` or pre-revoked import returns `400 CREDENTIAL_REVOCATION_UNSUPPORTED`; `POST /suspend` flips Bitstring bit to `1` (`VerifierService` returns `SUSPENDED` with `suspendedAt`/`suspensionReason`, downloads/previews/OG/wallets return `409`, `PATCH` returns `409 CREDENTIAL_SUSPENDED`), and `POST /reinstate` flips bit back to `0` (`VALID`, downloads `200`).
- `AC-4`: `REVOCATION_AND_SUSPENSION` emits a 2-entry W3C VC 2.0 `credentialStatus` array (passing `validateAchievementForVerifier()` and `ecdsa-sd-2023` selective disclosure tests); revoking after suspension gives `REVOKED` precedence, and reinstating a `REVOKED` credential fails with `409 CREDENTIAL_ALREADY_REVOKED`.
- `AC-5`: `credential.suspended` and `credential.reinstated` webhooks fire and `AuditLog` records both transitions without touching `deletedAt`; GDPR DSAR erasure preserves all `statusMode` entries and `validFrom` monotonicity; `activeHosted` counts `ACTIVE` + `SUSPENDED` + future `validFrom` live credentials (preventing quota bypass).
- `AC-6`: Recipient portal `/c/<code>` renders distinct `SUSPENDED` and `NOT_YET_VALID` banners with downloads/LinkedIn/wallets hidden; `@credify/sdk` exposes typed `suspend` and `reinstate`; `specs/ARCHITECTURE.md` documents `statusMode`, `validFrom`, `suspensionStatusListId`, and `publicCode`.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
