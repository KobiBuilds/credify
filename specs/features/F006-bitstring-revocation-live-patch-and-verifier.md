---
id: F006
title: W3C Bitstring Status List Revocation (Decoupled from deletedAt), Live PATCH Post-Issuance Updates, & Public Verifier API
milestone: M1
wedge: W1 / W2
license_zone: AGPL-3.0
status: verified
depends_on: [F005]
---

# F006 — W3C Bitstring Status List Revocation, Live `PATCH` Post-Issuance Updates, & Public Verifier API

> **Superseded in part by [`F025 §4.3`](./F025-obv3-core-conformance-baking-and-validator-gate.md):** `GET /api/public/credentials/:id` now returns raw `OpenBadgeCredential` JSON-LD (`application/vc+ld+json`) by default per `OB-30 §5.2`, and returns the `{ credential }` DTO envelope when `?format=envelope` is requested.

## 1. Objective & Market Link

Eliminate the core operational and trust failures identified across Certifier, Accredible, and Badgr (`Wedge #1` & `Wedge #2`):

- **Decoupled W3C Bitstring Status List Revocation (`CONSTITUTION.md` Law #5, `ADR-004`):** Implement W3C Bitstring Status List v1.0 (`131,072`-bit = `16 KB` GZIP + multibase base64url `u...` shards) so revoking a credential flips `status = "REVOKED"`, records `revokedAt` + `revocationReason`, flips its shard bit, and **never** sets `deletedAt`. Public JSON-LD and Verifier endpoints always return `"REVOKED"` (never `404`).
- **Live Post-Issuance `PATCH` Updates (`Wedge #2`):** Allow issuers to fix typos in recipient names, email addresses, achievement descriptions, expiry dates, or custom fields **without** revoking the credential or breaking its public URL/QR code (`id`, public credential URL, and `(statusListId, statusListIndex)` remain immutable; `revision` increments and `signedPayloadJson` re-signs immediately).
- **Privacy-Preserving Earner Identity & SSRF-Safe Public Verifier (`Wedge #1` & `Wedge #3`):** Never expose raw earner email addresses in public OBv3 JSON-LD (defaulting to salted SHA-256 `IdentityObject` while retaining `recipientName`), and ship a public `POST /api/verify` endpoint + `/verify` web inspector capable of verifying both local credentials in-process and external HTTPS `did:web` credentials through an SSRF/DNS-rebinding-hardened HTTP fetcher.

---

## 2. Explicit Non-Goals

- Deterministic `satori` / `@resvg/resvg-js` / `pdf-lib` certificate rendering, `CredentialTemplate` overlay authoring, and `POST /api/verify/file` baked binary extraction (`F007`) — `F006` defines only the optional `BAKED_CREDENTIAL_EXTRACTOR_PORT` and `CREDENTIAL_ASSET_LIFECYCLE_PORT` ports so `F007`/`F008` plug in cleanly.
- Scoped B2B API keys (`cred_live_`/`cred_test_`), `Idempotency-Key`, `?dry_run=true`, `IssuanceBatch`, and outbound webhook delivery (`F008`).
- White-label recipient portal `/c/[id]` with host-aware OpenGraph & LinkedIn share (`F011`) and learner backpack `/p/[username]` (`F012`).
- Reversible `statusPurpose: "suspension"` lists (`F006` focuses strictly on irreversible `revocation` per Bitstring Status List).
- Bulk CSV/XLSX roster preflight (`F010`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f006_status_lists_and_issued_credentials`). All primary keys use `@id @default(uuid())` and tables/columns map to `snake_case`.

### 3.1 Prisma Enums & Models

1. **`CredentialStatus` Enum** (`@@map("credential_status")`)
   - Values: `PENDING`, `PROCESSING`, `ACTIVE`, `REVOKED`, `EXPIRED`, `FAILED`
   - Lifecycle semantics:
     - `F006` synchronous direct issuance writes `ACTIVE` immediately; revocation writes `REVOKED` (`deletedAt` remains `null`).
     - `PENDING`, `PROCESSING`, and `FAILED` are declared in the enum now so `F008` asynchronous batch/render states require no breaking enum migration.
     - `EXPIRED`: Stored `ACTIVE` rows whose `expiresAt !== null && expiresAt <= now()` resolve dynamically as effective status `"EXPIRED"` at read/verification time (while explicit `status = "REVOKED"` always takes precedence over expiry).

2. **`StatusListPurpose` Enum** (`@@map("status_list_purpose")`)
   - Values: `REVOCATION`

3. **`StatusList`** (`@@map("status_lists")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `signingKeyId String? @map("signing_key_id")` (FK → `OrganizationKey.id`, `onDelete: SetNull`) — tracks which `OrganizationKey` signed `signedListCredentialJson`
   - `shardNumber Int @map("shard_number")` — monotonically incrementing per `(organizationId, purpose)` starting at `1`
   - `purpose StatusListPurpose @default(REVOCATION)`
   - `bitLength Int @default(131072) @map("bit_length")` — `131,072` bits (`16,384` bytes uncompressed)
   - `nextAvailableIndex Int @default(0) @map("next_available_index")`
   - `encodedList String @map("encoded_list")` — multibase `u` + base64url(gzip(16KB bitset)), initialized to all zeros
   - `signedListCredentialJson Json? @map("signed_list_credential_json")` — cached signed `BitstringStatusListCredential` JSON-LD document, refreshed atomically whenever a bit flips or signing key rotates/revokes
   - `isFull Boolean @default(false) @map("is_full")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
     - `signingKey OrganizationKey? @relation(fields: [signingKeyId], references: [id], onDelete: SetNull)`
     - `credentials IssuedCredential[]`
   - Constraints & indexes:
     - `@@unique([organizationId, purpose, shardNumber])`
     - `@@index([organizationId, purpose, isFull])`

4. **`IssuedCredential`** (`@@map("issued_credentials")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `signingKeyId String? @map("signing_key_id")` (FK → `OrganizationKey.id`, `onDelete: SetNull`)
   - `standardType CredentialStandard @default(OBV3) @map("standard_type")`
   - `status CredentialStatus @default(ACTIVE)`
   - `revision Int @default(1)` — increments on every live `PATCH` re-signing
   - `recipientName String @map("recipient_name")`
   - `recipientEmail String @map("recipient_email")` — stored normalized lowercase; **never** exposed in public projections or public JSON-LD
   - `identitySalt String @map("identity_salt")` — random per-credential hex salt used for salted SHA-256 `IdentityObject`; **never** exposed in public projections
   - `achievementName String @map("achievement_name")`
   - `achievementDescription String @map("achievement_description")`
   - `achievementCriteriaNarrative String? @map("achievement_criteria_narrative")`
   - `achievementImageUrl String? @map("achievement_image_url")`
   - `evidenceJson Json? @map("evidence_json")`
   - `customFieldsJson Json? @map("custom_fields_json")`
   - `signedPayloadJson Json @map("signed_payload_json")`
   - `proofSummaryJson Json @map("proof_summary_json")`
   - `statusListId String @map("status_list_id")` (FK → `StatusList.id`, `onDelete: Restrict`)
   - `statusListIndex Int @map("status_list_index")`
   - `issuedAt DateTime @default(now()) @map("issued_at")`
   - `expiresAt DateTime? @map("expires_at")`
   - `revokedAt DateTime? @map("revoked_at")`
   - `revocationReason String? @map("revocation_reason")`
   - `pdfKey String? @map("pdf_key")`
   - `pngKey String? @map("png_key")`
   - `svgKey String? @map("svg_key")`
   - `ogImageKey String? @map("og_image_key")`
   - `deletedAt DateTime? @map("deleted_at")` — strictly `null` on `REVOKED` credentials (`CONSTITUTION.md` Law #5)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
     - `workspace Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)`
     - `signingKey OrganizationKey? @relation(fields: [signingKeyId], references: [id], onDelete: SetNull)`
     - `statusList StatusList @relation(fields: [statusListId], references: [id], onDelete: Restrict)`
   - Constraints & indexes:
     - `@@unique([statusListId, statusListIndex])`
     - `@@index([organizationId, workspaceId, deletedAt, createdAt])`
     - `@@index([workspaceId, status, deletedAt])`
     - `@@index([recipientEmail])`
   - **Inverse Relations Added to Existing Models:**
     - `Organization`: `statusLists StatusList[]`, `issuedCredentials IssuedCredential[]`
     - `Workspace`: `issuedCredentials IssuedCredential[]`
     - `OrganizationKey`: `statusLists StatusList[]`, `issuedCredentials IssuedCredential[]`

### 3.2 Explicit `select` Projections & Privacy (`CONSTITUTION.md` Law #4)

- Register `"issuedCredential"` in `scripts/repo-check.mjs` `SENSITIVE_PRISMA_MODELS` so every returning Prisma query on `IssuedCredential` must use an explicit `select` projection:
  - `ISSUED_CREDENTIAL_ISSUER_SELECT`: Selects issuer-visible fields including `recipientEmail` (for authenticated workspace members only) and **omits** `identitySalt`.
  - `ISSUED_CREDENTIAL_PUBLIC_SELECT`: Selects only public verification fields (`id`, `organizationId`, `workspaceId`, `standardType`, `status`, `revision`, `recipientName`, `achievementName`, `achievementDescription`, `achievementCriteriaNarrative`, `achievementImageUrl`, `evidenceJson`, `signedPayloadJson`, `proofSummaryJson`, `statusListId`, `statusListIndex`, `issuedAt`, `expiresAt`, `revokedAt`, `revocationReason`, `pdfKey`, `pngKey`, `svgKey`, `ogImageKey`, `createdAt`, `updatedAt`) and **strictly omits** `recipientEmail` and `identitySalt`.

### 3.3 System RBAC & Workspace Permission Enforcement

1. **System RBAC Permission Extensions (`libraries/server/src/domains/rbac/rbac.constants.ts`):**
   - `workspace:credentials:read`: granted to `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`.
   - `workspace:credentials:write`: granted to `OWNER`, `ADMIN`, `MEMBER` (not `VIEWER`).
   - `workspace:credentials:revoke`: granted to `OWNER`, `ADMIN`, `MEMBER` (not `VIEWER`).
2. **Workspace Permission Resolution & Guard Support:**
   - Extend `WorkspaceContext` (`libraries/server/src/domains/workspaces/workspaces.service.ts`) to include `permissions: Permission[]` resolved in `WorkspacesService.resolveWorkspaceContext()` from the user's effective `Role` (either `workspaceMember.role` or inherited `orgMember.role`).
   - Add `WORKSPACE_PERMISSIONS_KEY` and `@RequireWorkspacePermissions(...permissions: Permission[])` in `apps/backend/src/common/decorators/auth.decorators.ts`.
   - Extend `WorkspaceRolesGuard` (`apps/backend/src/common/guards/workspace-roles.guard.ts`) to check both `@RequireWorkspaceRoles` and `@RequireWorkspacePermissions` against `req.workspaceContext.permissions`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Internal Ports (`libraries/server/src/providers/credentials/` & `domains/credentials/`)

- **`CREDENTIAL_ASSET_LIFECYCLE_PORT` (`@Optional()` DI Port for `F007`/`F008`):**
  ```ts
  export const CREDENTIAL_ASSET_LIFECYCLE_PORT = Symbol("CREDENTIAL_ASSET_LIFECYCLE_PORT");
  export interface CredentialAssetLifecyclePort {
    onCredentialPatched(input: {
      organizationId: string;
      workspaceId: string;
      credentialId: string;
      revision: number;
    }): Promise<void>;
    onCredentialRevoked(input: {
      organizationId: string;
      workspaceId: string;
      credentialId: string;
      reason: string;
    }): Promise<void>;
  }
  ```
- **`BAKED_CREDENTIAL_EXTRACTOR_PORT` (`@Optional()` DI Port for `F007`):**
  ```ts
  export const BAKED_CREDENTIAL_EXTRACTOR_PORT = Symbol("BAKED_CREDENTIAL_EXTRACTOR_PORT");
  export interface BakedCredentialExtractorPort {
    extractFromBuffer(
      buffer: Buffer,
      contentType?: string,
    ): Promise<{ format: "png" | "svg" | "pdf"; payload: Record<string, unknown> }>;
  }
  ```
- **Key Lifecycle Integration (`F005` `KEY_LIFECYCLE_PORT`):** `StatusListService` implements `KeyLifecyclePort` and binds `KEY_LIFECYCLE_PORT` in `ServerModule`, atomically re-signing all active `StatusList` documents inside `SigningKeyService`'s key rotation/revocation transaction. On read, `StatusListService.getSignedStatusListCredential()` also checks whether `signingKeyId` matches the org's current `ACTIVE` key and lazily re-signs if stale.

### 4.2 Shared AGPL Contracts (`@credify/helpers`)

Add to `libraries/helpers/src/contracts/credentials.contracts.ts`:
- `CredentialStatusKey = "PENDING" | "PROCESSING" | "ACTIVE" | "REVOKED" | "EXPIRED" | "FAILED"`
- `IssuedCredentialDto`: issuer summary (`id`, `organizationId`, `workspaceId`, `standardType`, `status`, `effectiveStatus`, `revision`, `recipientName`, `recipientEmail`, `achievementName`, `achievementDescription`, `achievementCriteriaNarrative`, `achievementImageUrl`, `evidence`, `customFields`, `signedPayloadJson`, `proofSummaryJson`, `publicCredentialUrl`, `issuedAt`, `expiresAt`, `revokedAt`, `revocationReason`, `pdfKey`, `pngKey`, `svgKey`, `ogImageKey`, `createdAt`, `updatedAt`)
- `PaginatedCredentialsDto`: `{ items: IssuedCredentialDto[]; total: number; page: number; limit: number }`
- `PublicCredentialResponseDto`: public view omitting `recipientEmail`, always exposing `status`, `effectiveStatus`, `revokedAt`, `revocationReason`, `signedPayloadJson`
- `VerificationResultDto`: `{ valid: boolean; status: "VALID" | "REVOKED" | "EXPIRED" | "INVALID_SIGNATURE" | "UNTRUSTED_ISSUER" | "MALFORMED"; standardType: string | null; issuerDid: string | null; subjectName: string | null; achievementName: string | null; issuedAt: string | null; expiresAt: string | null; revokedAt: string | null; revocationReason: string | null; checks: Array<{ name: string; passed: boolean; detail: string }> }`

### 4.3 `StatusListService` (`libraries/server/src/domains/credentials/status-list.service.ts`)

- **Bitstring Encoding (W3C Bitstring Status List v1.0):**
  - `131,072` bits = `16,384` bytes (`Buffer.alloc(16384)`).
  - MSB-first bit addressing: `byteIndex = Math.floor(index / 8)`, `bitMask = 1 << (7 - (index % 8))`.
  - Compression: `zlib.gzipSync(bitset)` prefixed with `"u"` + `Buffer.toString("base64url")`.
  - Decoding validates uncompressed size `<= 1 MB` (gzip-bomb protection) and exact bit length bounds (`index >= 0 && index < bitLength`).
- **Concurrency-Safe Index Allocation (`allocateIndex(tx, organizationId)`):**
  - Inside `prisma.$transaction`, locks the organization row (`tx.organization.update`) and reads the active non-full `StatusList` (or creates shard `1` / increments `shardNumber` when `nextAvailableIndex >= bitLength`), claims `index = nextAvailableIndex`, increments `nextAvailableIndex` (and sets `isFull = true` if reaching `bitLength`), and returns `{ statusListId, shardNumber, statusListIndex, statusListUrl }`.
- **Revocation Flip (`setBit(tx, statusListId, index, value: boolean)`):**
  - Locks the target `StatusList` row inside `tx`, decodes `encodedList`, flips bit at `index` to `1`, re-encodes GZIP + multibase `"u..."`, re-signs `signedListCredentialJson` using the org's `ACTIVE` signing key (`signingKeyId` updated), and persists atomically inside the same transaction as `IssuedCredential.status = "REVOKED"`.

### 4.4 `CredentialsService` (`libraries/server/src/domains/credentials/credentials.service.ts`)

- **`issueDirectCredential(orgId, workspaceId, dto)`:**
  - Enforces `BillingService.reserveCredentialsQuota(tx, orgId, 1)` inside the transaction (`402 PLAN_LIMIT_EXCEEDED` when Cloud quota exceeded; zero-gate when `!billingEnabled`).
  - Allocates `(statusListId, statusListIndex)` via `StatusListService`.
  - Generates per-credential `identitySalt` (`16` random bytes hex), signs via `CredentialStandardManager.getProvider(standardType).sign(...)`, and inserts `IssuedCredential` (`status: "ACTIVE"`, `revision: 1`, `deletedAt: null`).
- **`patchCredential(orgId, workspaceId, credentialId, dto)`:**
  - Inside `prisma.$transaction`: loads existing `IssuedCredential` scoped to `(organizationId, workspaceId, deletedAt: null)` (`404` if missing or in another workspace).
  - Rejects `status === "REVOKED"` with `409 Conflict` (`"Cannot update a revoked credential."`).
  - Updates only mutable fields supplied (`recipientName`, `recipientEmail` — regenerating `identitySalt` if email changed, `achievementName`, `achievementDescription`, `achievementCriteriaNarrative`, `achievementImageUrl`, `evidenceJson`, `expiresAt`, `customFieldsJson`), preserves `id`, `(statusListId, statusListIndex)`, and `issuedAt`, increments `revision` (`revision + 1`), re-signs `signedPayloadJson` with the org's current `ACTIVE` signing key, persists, and triggers `credentialAssetLifecycle?.onCredentialPatched(...)`.
- **`revokeCredential(orgId, workspaceId, credentialId, reason)`:**
  - Inside `prisma.$transaction`: verifies `(organizationId, workspaceId, deletedAt: null)`. Rejects already-`REVOKED` credentials cleanly with `409 Conflict` (`"Credential is already revoked."`).
  - Sets `status = "REVOKED"`, `revokedAt = now()`, `revocationReason = reason`, keeps `deletedAt = null`, flips bit in `StatusListService.setBit(tx, statusListId, statusListIndex, true)`, and invokes `credentialAssetLifecycle?.onCredentialRevoked(...)`.

### 4.5 `SsrfSafeHttpClient` & `VerifierService` (`libraries/server/src/domains/verifier/`)

- **`SsrfSafeHttpClient`:**
  - Shared security utility accepting explicit per-call options:
    ```ts
    export interface SsrfSafeFetchOptions {
      allowHttp?: boolean;
      allowPrivateIp?: boolean;
      timeoutMs?: number; // default 5_000
      maxBytes?: number; // default 2_097_152 (2 MB)
    }
    ```
  - Always rejects embedded URL credentials (`user:pass@`), blocks redirects (`redirect: "manual"`), and resolves DNS via `dns.lookup(..., { all: true })` pinning the validated IP on the request/dispatcher to prevent DNS rebinding.
  - When `allowPrivateIp !== true` (always enforced by `VerifierService`), rejects loopback (`127.0.0.0/8`, `::1`), RFC1918 private networks, link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), and IPv6 ULA (`fc00::/7`) even if `ALLOW_PRIVATE_WEBHOOK_TARGETS="true"` (`F008`).
- **`VerifierService.verifyJsonCredential(payload)` (5-step pipeline):**
  1. **Structure & Standard Detection:** Uses `CredentialStandardManager.detectProvider(payload)` to validate standard-specific structure (`MALFORMED` if unrecognized).
  2. **Issuer DID Resolution:** If `issuerDid` matches local `ISSUER_DID_BASE_URL` / configured `did:web` host, resolves `DidService` in-process (zero self-HTTP loopback); otherwise resolves `https://<did:web-path>/did.json` via `SsrfSafeHttpClient.fetchJson(url, { allowHttp: ALLOW_HTTP_DID_WEB === "true", allowPrivateIp: false })`. Checks `verificationMethod` exists, matches `controller === issuerDid`, and is not `revoked`.
  3. **Cryptographic Proof Verification:** Delegates to `provider.verifyProof(...)` (`eddsa-rdfc-2022` / `eddsa-jcs-2022`).
  4. **Bitstring Status List Revocation Check:** If `credentialStatus` is present, resolves `StatusList` in-process (if local) or via `SsrfSafeHttpClient.fetchJson(..., { allowPrivateIp: false })` (if external), verifies the `BitstringStatusListCredential` signature, decodes `encodedList`, and checks bit `statusListIndex` (`bit === 1` → `status: "REVOKED"`). For local credentials, cross-checks `IssuedCredential.revokedAt` / `revocationReason`.
  5. **Validity Window Check:** Compares `validFrom` / `validUntil` against `now()` (`expired = true` → `status: "EXPIRED"` if not revoked and signature valid).

### 4.6 Backend HTTP Endpoints (`apps/backend`)

Extend `configureBackendApp(app)` (`apps/backend/src/app.bootstrap.ts`, shared with `e2e-app.ts`) so `exclude` includes `"/orgs/:slug/status-lists/:listId"`.

| Method | Path | Guards / Roles | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/orgs/:slug/status-lists/:listId` | Public | — | `200` (`application/vc+ld+json; charset=utf-8`, `Cache-Control: public, max-age=60`) serving signed `BitstringStatusListCredential` JSON-LD for active org `:slug` and `:listId`. `404` if not found. |
| `GET` | `/api/public/credentials/:id` | Public | — | `200` (`application/vc+ld+json` when `Accept` includes `application/vc+ld+json` or `application/ld+json`, else `application/json` returning `{ credential: PublicCredentialResponseDto }`) using `ISSUED_CREDENTIAL_PUBLIC_SELECT`. **Always returns `200` with `status: "REVOKED"` when revoked (`deletedAt === null`)**; returns `404` only if missing or `deletedAt !== null`. |
| `POST` | `/api/verify` | Public + `AuthRateLimitGuard` (`60 req/min/IP`) | — | Body: `{ credential: Record<string, unknown> }`. `200 VerificationResultDto` (`valid` + `status` + detailed `checks`). |
| `GET` | `/api/credentials` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:credentials:read")` | `x-credify-org`, `x-credify-workspace` | `200 PaginatedCredentialsDto` scoped to `(orgId, workspaceId, deletedAt: null)` using `ISSUED_CREDENTIAL_ISSUER_SELECT`, sorted `createdAt DESC`. Pagination: `page >= 1` (default `1`), `limit` `1..100` (default `20`). Filterable by `status` and `q` (recipient name/email or achievement name). |
| `POST` | `/api/credentials` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:credentials:write")` + `@RequiresPlanLimit("credentials")` + `PlanGateGuard` | `x-credify-org`, `x-credify-workspace` | `201 IssuedCredentialDto` — direct synchronous issuance of headless OBv3 credential. |
| `GET` | `/api/credentials/:id` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:credentials:read")` | `x-credify-org`, `x-credify-workspace` | `200 IssuedCredentialDto` (`404` if missing or belongs to another workspace/org). |
| `PATCH` | `/api/credentials/:id` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:credentials:write")` | `x-credify-org`, `x-credify-workspace` | `200 IssuedCredentialDto` — live post-issuance edit (`409` if `REVOKED`), preserves `id` and Bitstring index, increments `revision`, re-signs `signedPayloadJson`. |
| `POST` | `/api/credentials/:id/revoke` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `@RequireWorkspacePermissions("workspace:credentials:revoke")` | `x-credify-org`, `x-credify-workspace` | Body: `{ reason }`. `200 IssuedCredentialDto` — marks `REVOKED` (`deletedAt: null`), flips Bitstring bit (`409` if already `REVOKED`). |

### 4.7 Frontend UI Surface (`libraries/react-shared` & `apps/frontend`)

- **`libraries/react-shared`:**
  - Add `useCredentials(orgId, workspaceId, params)` (`GET /credentials`, key `orgId && workspaceId ? ["/credentials", orgId, workspaceId, params, apiBaseUrl] : null`, `{ shouldRetryOnError: false }`) and `useCredential(orgId, workspaceId, id)` (`GET /credentials/:id`, key including `apiBaseUrl`) SWR hooks plus mutations (`createCredential`, `patchCredential`, `revokeCredential`, `verifyCredentialJson`).
- **`apps/frontend`:**
  - **`(public)/layout.tsx` & `(public)/verify/page.tsx` (`/verify`):** Dedicated unauthenticated wide public layout (`(public)/layout.tsx`) without `TenantProvider` auth redirects or `(auth)/layout.tsx` `max-w-md` narrowing. `/verify` accepts pasted OBv3 JSON-LD (or `?id=<credentialId>` prefill fetching `/api/public/credentials/:id`), calls `POST /api/verify`, and displays `"VALID"`, `"REVOKED"` (with `revokedAt` & `revocationReason`), `"EXPIRED"`, or `"INVALID_SIGNATURE"` check breakdowns.
  - **`(dashboard)/credentials/page.tsx`:** Replace M1 empty state with live `DataTable` of issued credentials (status `Badge`, recipient name/email, achievement, `revision`, `issuedAt`), pagination, status filter, row inspect `<Dialog>`, **Edit Credential** `<Dialog>` (`PATCH /api/credentials/:id`, disabled when `REVOKED`), and **Revoke Credential** `<Dialog>` (`POST /api/credentials/:id/revoke` with required reason).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Decoupled Revocation Invariant (`CONSTITUTION.md` Law #5):** Every revoke path is forbidden from setting `deletedAt`. Public `/api/public/credentials/:id` and `/orgs/:slug/status-lists/:listId` filter `deletedAt: null` only and serve `REVOKED` credentials with `200 OK`.
- **SSRF & DNS Rebinding Protection:** `SsrfSafeHttpClient` in `VerifierService` passes `allowPrivateIp: false` (independent of `ALLOW_PRIVATE_WEBHOOK_TARGETS`), blocking `localhost`, RFC1918, `169.254.0.0/16` cloud metadata, IPv6 loopback/ULA, and HTTP redirects.
- **Public Email Privacy:** `IssuedCredential.recipientEmail` and `identitySalt` are excluded from `ISSUED_CREDENTIAL_PUBLIC_SELECT` and never serialized in `GET /api/public/credentials/:id` or `signedPayloadJson`.
- **Concurrent Bitstring Rollover & Mutation Locking:** `StatusListService` locks the `Organization` / `StatusList` row inside Prisma `$transaction` so concurrent issuances or simultaneous revocations never overwrite each other's bit flips.
- **Role & Workspace Isolation:** `VIEWER` cannot `POST`, `PATCH`, or `revoke` (`403 Forbidden`); credentials in Workspace A cannot be read, patched, or revoked with `x-credify-workspace` set to Workspace B (`404`/`403`).

---

## 6. Acceptance Criteria

- `AC-1`: Issuing a credential allocates a unique `(statusListId, statusListIndex)` in a `131,072`-bit GZIP multibase `StatusList` (rolling over cleanly to shard `2` when shard `1` fills), signs `signedPayloadJson` with `credentialStatus`, and hashes `recipientEmail` via salted SHA-256 `IdentityObject` without leaking raw email in public JSON-LD.
- `AC-2`: Revoking a credential via `POST /api/credentials/:id/revoke` sets `status = "REVOKED"`, `revokedAt`, and `revocationReason`, leaves `deletedAt = null`, flips the corresponding bit to `1` in `StatusList.encodedList`, re-signs `signedListCredentialJson`, and rejects duplicate revocation with `409 Conflict`.
- `AC-3`: After revocation, `GET /api/public/credentials/:id` returns `200` (never `404`) with `status: "REVOKED"`, `GET /orgs/:slug/status-lists/:listId` serves the updated signed `BitstringStatusListCredential`, and `POST /api/verify` reports `valid: false, status: "REVOKED"` with `revocationReason`.
- `AC-4`: `PATCH /api/credentials/:id` updates mutable fields on `ACTIVE` credentials, preserves `id`, public URL, and `(statusListId, statusListIndex)`, increments `revision`, immediately re-signs `signedPayloadJson` so `POST /api/verify` passes on the updated JSON-LD, and rejects `PATCH` on `REVOKED` credentials with `409 Conflict`.
- `AC-5`: `POST /api/verify` detects tampered payloads (`INVALID_SIGNATURE`), expired credentials (`EXPIRED`), and revoked credentials (`REVOKED`), verifies external `https://` `did:web` fixtures, and blocks SSRF probes to loopback/private/metadata IPs (`127.0.0.1`, `169.254.169.254`).
- `AC-6`: Cloud quota enforcement (`BILLING_ENABLED="true"`) blocks credential creation with `402 PLAN_LIMIT_EXCEEDED` once `FREE` limit (`250`) is reached, while self-host mode (`BILLING_ENABLED="false"`) bypasses all gates.
- `AC-7`: `scripts/repo-check.mjs` includes `issuedCredential` in `SENSITIVE_PRISMA_MODELS`, and all queries on `IssuedCredential` pass AST `select` projection checks (`ISSUED_CREDENTIAL_ISSUER_SELECT` / `ISSUED_CREDENTIAL_PUBLIC_SELECT`).
- `AC-8`: `(dashboard)/credentials` renders live paginated credentials with `PATCH` edit and `Revoke` `<Dialog>`s, `/verify` renders public verification results for valid/revoked/tampered payloads, and `VIEWER` cannot mutate credentials (`@RequireWorkspacePermissions` enforced via `WorkspaceContext.permissions`).
- `AC-9`: Prisma migration `f006_status_lists_and_issued_credentials`, `pnpm run verify`, `pnpm run config:check`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` pass with zero errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser
```
