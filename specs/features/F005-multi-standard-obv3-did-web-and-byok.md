---
id: F005
title: Multi-Standard CredentialStandardManager + OpenBadgesV3Provider (did:web, /.well-known/did.json, Encrypted Keys, BYOK)
milestone: M1
wedge: W1 / W3
license_zone: AGPL-3.0
status: in-progress
depends_on: [F003]
---

# F005 — Multi-Standard `CredentialStandardManager` + `OpenBadgesV3Provider` (`did:web`, `/.well-known/did.json`, Encrypted Keys, BYOK)

## 1. Objective & Market Link

Establish Credify's cryptographic identity and multi-standard credential issuance spine (`Wedge #1` portability and `Wedge #3` W3C/1EdTech Open Badges 3.0 compliance) without locking core services to a single credential format (`CONSTITUTION.md` Law #9, `ADR-004`):

- **Standard-Agnostic Pluggable Engine (`CONSTITUTION.md` Law #9, `ADR-004`):** Define `CredentialStandardProvider` and `CredentialStandardManager` (`libraries/server/src/providers/credentials/`) so issuance, verification, and lifecycle services never branch on specific standards (`if (standard === "obv3")`). Ship `OpenBadgesV3Provider` (`id: "OBV3"`) with offline-bundled W3C VC v2.0, OBv3 `3.0.3`, DID v1, Multikey v1, and Data Integrity v2 JSON-LD contexts (zero outbound HTTP context fetches during signing or verification).
- **W3C `DataIntegrityProof` (`eddsa-rdfc-2022` / `eddsa-jcs-2022`):** Sign Open Badges 3.0 `OpenBadgeCredential` envelopes using `eddsa-rdfc-2022` over `Multikey` (`z6Mk...` multicodec `0xed01`) via Pure-ESM RDF Dataset Canonicalization (`rdf-canonize`) + Node 24 built-in `node:crypto` Ed25519 (`Ed25519` Sign/Verify), while verifying both `eddsa-rdfc-2022` and `eddsa-jcs-2022` proofs.
- **Per-Organization Encrypted Key Custody & BYOK (`CONSTITUTION.md` Law #4 & #10):** Store Ed25519 private keys in `OrganizationKey`, encrypted at rest with `EncryptionService` (`aad = "org:" + organizationId + ":signing-key:" + id`), supporting zero-downtime key generation, rotation (retaining `RETIRED` public keys in `did.json` so historical credentials continue verifying), compromise revocation, and Bring-Your-Own-Key (BYOK) import in `OKP` Ed25519 JWK or PKCS#8 Ed25519 PEM formats.
- **Dual `did:web` Discovery (`ADR-004`):** Serve path-based `did:web:<host>:orgs:<slug>` at `GET /orgs/:slug/did.json` for every active organization on a shared host, and serve root `did:web:<host>` at `GET /.well-known/did.json` for single-org self-hosts (`activeOrgCount === 1`), configured `DEFAULT_ISSUER_ORG_SLUG`, or custom CNAME domains via `DomainResolverPort` (`F009`).

---

## 2. Explicit Non-Goals

- `StatusList` (W3C Bitstring Status List) and `IssuedCredential` persistence, live `PATCH` updates, and `POST /api/verify` (`F006`).
- Deterministic `satori` / `@resvg/resvg-js` / `pdf-lib` certificate rendering and PNG/SVG/PDF metadata baking (`F007`).
- Scoped B2B API keys (`cred_live_`/`cred_test_`), `Idempotency-Key`, and `/api/v1/*` issuance endpoints (`F008`).
- Custom CNAME domain provisioning (`CaddyOnDemandProvider` / `CloudflareSaasProvider`) and per-org SMTP (`F009`) — `F005` exposes only the `DOMAIN_RESOLVER_PORT` injection hook so `F009` plugs in custom-host lookup without modifying `DidService`.
- Additional standard adapters beyond `OpenBadgesV3Provider` (`ClrV2Provider`, `W3cVcJwtProvider`, `EuEbsiProvider`) — `F005` establishes the `CredentialStandardProvider` interface and registry they will implement later.
- External KMS hardware signing (`AwsKmsProvider` HSM asymmetric Ed25519) — `OrganizationKey` encrypts private keys via `F003`'s `EncryptionService` (`local` AES-256-GCM or `aws-kms` envelope encryption).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f005_org_keys_and_did_web`). All primary keys use `@id @default(uuid())` and all tables/columns map to `snake_case`.

### 3.1 Prisma Enums & Models

1. **`CredentialStandard` Enum** (`@@map("credential_standard")`)
   - Values: `OBV3` (extensible in future specs for `CLR_V2`, `VC_JWT`)

2. **`OrgKeyStatus` Enum** (`@@map("org_key_status")`)
   - Values: `ACTIVE`, `RETIRED`, `REVOKED`
   - Semantics:
     - `ACTIVE`: At most one active key per organization (enforced via partial unique index in migration SQL + transaction). Used to sign new credentials and exposed in `did.json` `verificationMethod` and `assertionMethod`.
     - `RETIRED`: Rotated-out key. Never signs new credentials, but public key remains published in `did.json` `verificationMethod` and `assertionMethod` so previously issued credentials continue verifying (`Wedge #1` long-term verifiability).
     - `REVOKED`: Compromised key. Never signs new credentials; omitted from `did.json` `assertionMethod` and kept in `verificationMethod` with `"revoked": revokedAt.toISOString()` so verifiers report explicit revoked-key failures rather than missing-key errors.

3. **`OrgKeyOrigin` Enum** (`@@map("org_key_origin")`)
   - Values: `GENERATED`, `BYOK`

4. **`OrganizationKey`** (`@@map("organization_keys")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `keyFragment String @map("key_fragment")` — URL-safe DID fragment (e.g., `"key-1"` or `"key-20261126-a1b2"`), matching `/^[a-zA-Z0-9_-]{1,64}$/`
   - `algorithm String @default("Ed25519")`
   - `origin OrgKeyOrigin @default(GENERATED)`
   - `status OrgKeyStatus @default(ACTIVE)`
   - `publicKeyMultibase String @map("public_key_multibase")` — `z6Mk...` multicodec (`0xed01` + 32-byte Ed25519 public key) encoded in base58btc
   - `publicKeyJwkJson Json @map("public_key_jwk_json")` — `{ kty: "OKP", crv: "Ed25519", x: "<base64url>" }`
   - `encryptedPrivateKey String @map("encrypted_private_key")` — ciphertext envelope (`enc:v1:<keyId>:<base64>`) from `EncryptionService.encrypt(pkcs8Pem, aad)`
   - `fingerprint String` — SHA-256 hex digest of raw 32-byte Ed25519 public key for display/deduplication
   - `rotatedAt DateTime? @map("rotated_at")`
   - `revokedAt DateTime? @map("revoked_at")`
   - `revocationReason String? @map("revocation_reason")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations:
     - `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
   - Constraints & indexes:
     - `@@unique([organizationId, keyFragment])`
     - `@@index([organizationId, status, deletedAt])`
     - Partial unique constraint in migration SQL: `CREATE UNIQUE INDEX organization_keys_single_active_idx ON organization_keys (organization_id) WHERE status = 'ACTIVE' AND deleted_at IS NULL;`
   - **Inverse Relation on `Organization`:** Add `keys OrganizationKey[]` on `Organization`.

### 3.2 Encrypted Fields & Explicit `select` Projections (`CONSTITUTION.md` Law #4)

- **Encrypted at Rest:** `OrganizationKey.encryptedPrivateKey` stores PKCS#8 Ed25519 private key PEM encrypted via `EncryptionService.encrypt(pem, "org:" + organizationId + ":signing-key:" + id)`. The row UUID `id` is pre-generated via `randomUUID()` before `prisma.organizationKey.create(...)` so the `AAD` binds both `organizationId` and the exact `OrganizationKey.id`, preventing cross-org or cross-row ciphertext transplant attacks.
- **Explicit `select` Projections (`scripts/repo-check.mjs` enforced):**
  - `ORGANIZATION_KEY_PUBLIC_SELECT` selects `{ id, organizationId, keyFragment, algorithm, origin, status, publicKeyMultibase, publicKeyJwkJson, fingerprint, rotatedAt, revokedAt, revocationReason, createdAt, updatedAt }` and **strictly omits** `encryptedPrivateKey`.
  - `ORGANIZATION_KEY_SIGNING_SELECT` (private to `OrganizationKeyRepository.findActiveSigningKey()` and consumed exclusively inside `SigningKeyService`, never returned to controllers or HTTP DTOs) selects `{ id, organizationId, keyFragment, algorithm, status, publicKeyMultibase, encryptedPrivateKey }`.

### 3.3 System RBAC Permission Extensions

Extend `Permission` and `SYSTEM_ROLES` in `libraries/server/src/domains/rbac/rbac.constants.ts` (idempotently applied via `RolesService.ensureSystemRoles()` on boot and `prisma/seed.ts`):
- Add `"org:keys:read"` to `OWNER`, `ADMIN`, and `MEMBER` (`VIEWER` does **not** receive `org:keys:read` or `org:keys:manage`).
- Add `"org:keys:manage"` to `OWNER` and `ADMIN` only.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Environment Variables, `ConfigurationChecker` & Dependencies

- **Environment variables** (document in `.env.example`, pass through in `turbo.json` `test:e2e.passThroughEnv`, and validate in `ConfigurationChecker`):
  - `ISSUER_DID_BASE_URL` (optional URL, defaults to `API_BASE_URL` origin when omitted): If set, must be a valid `http://` or `https://` origin without trailing slash (`error` if malformed). Determines the authority host (and optional `:port`) for `did:web` identifiers.
  - `DEFAULT_ISSUER_ORG_SLUG` (optional string, defaults to `""`): If set, must match `SLUG_REGEX` (`error` otherwise). Used by `GET /.well-known/did.json` when multiple organizations exist on a shared host without a custom CNAME.
  - `ALLOW_HTTP_DID_WEB` (optional `"true" | "false"`, defaults to `"false"`): Validated against `VALID_BOOLEAN_STRINGS`. Permits `http://` `did:web` origins in local development/E2E (`localhost` / `127.0.0.1`); production deployments with `https://` `ISSUER_DID_BASE_URL` leave this `"false"`.
- **New Dependencies (`libraries/server/package.json`):** `rdf-canonize` (`BSD-3-Clause`, Pure-ESM RDFC-1.0 canonicalization) and `jsonld` (`BSD-3-Clause`, JSON-LD expansion/N-Quads conversion with custom offline `documentLoader`). Both licenses are fully compatible with `AGPL-3.0`.

### 4.2 Shared AGPL Contracts (`@credify/helpers`, `ADR-008`)

- **Consolidate `SLUG_REGEX`:** Move `SLUG_REGEX` into `@credify/helpers` and re-export from `@credify/server` and `@credify/react-shared` so slug validation has a single source of truth across backend DTOs, `ConfigurationChecker`, and frontend forms.
- Export pure zero-dependency types from `libraries/helpers/src/contracts/credentials.contracts.ts` (re-exported from `@credify/helpers`) for shared use across `@credify/server`, `@credify/react-shared`, and `apps/frontend`:
  - `CredentialStandardKey = "OBV3"`
  - `OrgKeyStatusKey = "ACTIVE" | "RETIRED" | "REVOKED"`
  - `OrgKeyOriginKey = "GENERATED" | "BYOK"`
  - `PublicOrganizationKeyDto`: `{ id, organizationId, keyFragment, algorithm, origin, status, publicKeyMultibase, publicKeyJwk, fingerprint, didUri, verificationMethodId, rotatedAt, revokedAt, revocationReason, createdAt }`
  - `OrganizationDidSummaryDto`: `{ organizationId, slug, rootDidUri, pathDidUri, activeDidUri, pathDidDocumentUrl, rootDidDocumentUrl, keys: PublicOrganizationKeyDto[] }`

### 4.3 Multi-Standard Interfaces (`libraries/server/src/providers/credentials/`)

Per `CONSTITUTION.md` Law #9, domain services inject `CredentialStandardManager` and never branch on `"OBV3"` strings:

```ts
export interface SigningKeyMaterial {
  keyId: string;
  verificationMethodId: string;
  issuerDid: string;
  publicKeyMultibase: string;
  privateKeyPkcs8Pem: string;
}

export interface CredentialSubjectInput {
  id?: string;
  recipientName: string;
  recipientEmail: string;
  identitySalt?: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  issuedAt: Date;
  expiresAt?: Date;
  statusListEntry?: {
    id: string;
    statusListCredential: string;
    statusListIndex: string;
    statusPurpose: "revocation";
  };
  customFields?: Record<string, string | number | boolean>;
  evidence?: Array<{ id?: string; name?: string; narrative?: string }>;
}

export interface CredentialSignRequest {
  credentialId: string;
  credentialUri: string;
  issuer: {
    did: string;
    name: string;
    url?: string;
    imageUrl?: string;
    email?: string;
  };
  subject: CredentialSubjectInput;
  signingKey: SigningKeyMaterial;
}

export interface SignedCredentialEnvelope {
  standardType: CredentialStandardKey;
  signedPayloadJson: Record<string, unknown>;
  proofSummaryJson: {
    type: "DataIntegrityProof";
    cryptosuite: string;
    verificationMethod: string;
    created: string;
    proofPurpose: "assertionMethod";
    issuerDid: string;
  };
  identitySalt: string;
  recipientIdentityHash: string;
}

export interface CredentialVerificationCheck {
  name: string;
  passed: boolean;
  detail: string;
}

export interface CredentialVerificationInput {
  payload: Record<string, unknown>;
  resolveVerificationMethod: (verificationMethodId: string) => Promise<{
    id: string;
    controller: string;
    publicKeyMultibase?: string;
    publicKeyJwk?: Record<string, unknown>;
    revoked?: boolean;
  } | null>;
}

export interface CredentialVerificationOutput {
  standardType: CredentialStandardKey;
  signatureValid: boolean;
  cryptosuite: string | null;
  issuerDid: string | null;
  verificationMethodId: string | null;
  expired: boolean;
  checks: CredentialVerificationCheck[];
}

export interface CredentialStandardProvider {
  readonly id: CredentialStandardKey;
  readonly displayName: string;
  supportsPayload(payload: Record<string, unknown>): boolean;
  sign(request: CredentialSignRequest): Promise<SignedCredentialEnvelope>;
  verifyProof(input: CredentialVerificationInput): Promise<CredentialVerificationOutput>;
}
```

- **`OpenBadgesV3Provider` (`id: "OBV3"`):**
  - **Offline JSON-LD Context Loader (`libraries/server/src/providers/credentials/obv3-contexts/`):** Bundles exact W3C/1EdTech context JSON files (`https://www.w3.org/ns/credentials/v2`, `https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json`, `https://purl.imsglobal.org/spec/ob/v3p0/extensions.json`, `https://www.w3.org/ns/did/v1`, `https://w3id.org/security/multikey/v1`, `https://w3id.org/security/data-integrity/v2`) in-memory via a strict `documentLoader` that rejects unknown remote `@context` fetches during signing (eliminating external network flakiness and SSRF in signing).
  - **OBv3 Payload Construction:** Builds a valid `["VerifiableCredential", "OpenBadgeCredential"]` JSON-LD document with:
    - `@context`: `["https://www.w3.org/ns/credentials/v2", "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json"]`
    - `id`: `credentialUri`
    - `issuer`: `{ id: issuer.did, type: ["Profile"], name: issuer.name, ...(url/image/email) }`
    - `validFrom`: ISO-8601 UTC (`issuedAt`) and optional `validUntil` (`expiresAt`)
    - `credentialSubject`: `{ type: ["AchievementSubject"], name: recipientName, identifier: [{ type: "IdentityObject", identityHash: "sha256$<hex>", identityType: "emailAddress", hashed: true, salt }], achievement: { id: "urn:uuid:...", type: ["Achievement"], name, description, criteria: { narrative }, ...(image) }, ...(evidence) }` (salt + `SHA-256(recipientEmail + salt)` keeps public OBv3 compliant while never exposing raw earner email).
    - Optional `credentialStatus`: W3C `BitstringStatusListEntry` (populated when `F006` passes `statusListEntry`).
  - **Signing (`eddsa-rdfc-2022`):** Uses `jsonld` (with the strict offline `documentLoader`) + `rdf-canonize` (RDFC-1.0) to canonicalize the proof options and credential RDF datasets, computes `SHA-256(canonProofOptions) || SHA-256(canonDocument)`, signs the 64-byte digest with Node 24 `crypto.sign(null, payload, privateKeyObject)`, encodes `proofValue` as multibase base58btc (`z...`), and attaches `DataIntegrityProof` (`cryptosuite: "eddsa-rdfc-2022"`, `proofPurpose: "assertionMethod"`, `verificationMethod`).
  - **Verification (`eddsa-rdfc-2022` & `eddsa-jcs-2022`):** Supports both `eddsa-rdfc-2022` (RDFC-1.0) and `eddsa-jcs-2022` (RFC 8785 canonical JSON) proofs, decodes `publicKeyMultibase` (`z6Mk...`, stripping `0xed01` 2-byte prefix) or `publicKeyJwk` (`OKP`/`Ed25519`), verifies `verificationMethod.controller === issuerDid` and `!verificationMethod.revoked`, and verifies signature via `crypto.verify`.
- **`CredentialStandardManager`:** DI registry holding all `CredentialStandardProvider` instances (`getProvider(id)`, `detectProvider(payload)`, `listStandards()`).

### 4.4 `did:web` & Signing Key Services (`libraries/server/src/domains/keys/`)

- **`DOMAIN_RESOLVER_PORT` (`@Optional()` DI Port for `F009`):**
  ```ts
  export const DOMAIN_RESOLVER_PORT = Symbol("DOMAIN_RESOLVER_PORT");
  export interface DomainResolverPort {
    resolveOrganizationSlugByHost(host: string): Promise<string | null>;
  }
  ```
  `DidService` injects `@Optional() @Inject(DOMAIN_RESOLVER_PORT)` so `F009` custom CNAME resolution attaches without modifying `DidService`.
- **`KEY_LIFECYCLE_PORT` (`@Optional()` DI Port for `F006`):**
  ```ts
  export const KEY_LIFECYCLE_PORT = Symbol("KEY_LIFECYCLE_PORT");
  export interface KeyLifecyclePort {
    onSigningKeyChanged(tx: Prisma.TransactionClient, organizationId: string): Promise<void>;
  }
  ```
  Called by `SigningKeyService.rotateKey`, `importByokKey` (when activated), and `revokeKey` inside the Prisma transaction so `F006`'s `StatusListService` can proactively re-sign active `StatusList` documents with the new key.
- **`DidService`:**
  - `buildDidWebForHostAndPath(baseUrl: string, pathSegments?: string[]): string`: Formats `did:web:<host>` (percent-encoding `:port` as `%3A` per W3C `did:web` spec) or `did:web:<host>:orgs:<slug>`.
  - `validateRequestHost(rawHostHeader?: string): Promise<{ hostAuthority: string; customOrgSlug: string | null }>`: Validates `Host` against (1) `DomainResolverPort.resolveOrganizationSlugByHost(host)`, else (2) configured `ISSUER_DID_BASE_URL` / `API_BASE_URL` host[:port], or (3) `127.0.0.1[:port]` / `localhost[:port]` when `ALLOW_HTTP_DID_WEB === "true"`. Rejects unrecognized arbitrary `Host` headers with `404 Not Found` so callers cannot mint `did:web:arbitrary.evil` documents.
  - `resolveActiveIssuerDid(organizationId: string, requestHost?: string): Promise<string>`: Uses matched `DomainResolverPort` host (`did:web:<customHost>`), else configured `ISSUER_DID_BASE_URL` (fallback `API_BASE_URL` origin): if single active org or matches `DEFAULT_ISSUER_ORG_SLUG`, returns root `did:web:<host>`; otherwise returns `did:web:<host>:orgs:<slug>`.
  - `buildDidDocument(organizationId: string, didUri: string): Promise<DidDocument>`: Emits `@context: ["https://www.w3.org/ns/did/v1", "https://w3id.org/security/multikey/v1"]`, `id: didUri`, `verificationMethod` entries (`type: "Multikey"`, `controller: didUri`, `publicKeyMultibase`, plus `revoked: revokedAt.toISOString()` when `status === "REVOKED"`), and `assertionMethod` array listing `#<keyFragment>` for `ACTIVE` and `RETIRED` keys only (`REVOKED` keys strictly excluded from `assertionMethod`).
- **`SigningKeyService`:**
  - `ensureOrganizationHasActiveKey(organizationId: string): Promise<PublicOrganizationKeyDto>`: Idempotent provisioner invoked on first credential issuance (or internally by `SigningKeyService.getActiveSigningMaterial`) — generates an Ed25519 keypair via `crypto.generateKeyPairSync("ed25519")`, computes `z6Mk...` multibase + JWK + fingerprint, encrypts PKCS#8 PEM via `EncryptionService.encrypt(pem, aad)` with `finally { privateKeyBuf.fill(0) }`, and stores inside a transaction (catching unique partial-index race cleanly and returning the existing `ACTIVE` key).
  - `rotateKey(organizationId: string, keyFragment?: string): Promise<PublicOrganizationKeyDto>`: Atomically transitions current `ACTIVE` key → `RETIRED` (`rotatedAt = now()`), inserts a new `ACTIVE` generated key, and invokes `keyLifecyclePort?.onSigningKeyChanged(tx, organizationId)` inside `prisma.$transaction`.
  - `importByokKey(organizationId: string, input: ImportByokKeyDto): Promise<PublicOrganizationKeyDto>`: Accepts either `format: "jwk"` (`{ kty: "OKP", crv: "Ed25519", d, x? }`) or `format: "pem"` (PKCS#8 Ed25519 PEM), validates via `crypto.createPrivateKey`, verifies public key derivation matches supplied `x` (if given), rejects duplicate fingerprint within org (`409 Conflict`), encrypts via `EncryptionService`, atomically retires previous `ACTIVE` key and invokes `keyLifecyclePort` if `activateImmediately !== false`, and zeroes key buffers in `finally`.
  - `revokeKey(organizationId: string, keyId: string, reason: string): Promise<{ revokedKey: PublicOrganizationKeyDto; replacementKey?: PublicOrganizationKeyDto }>`: Marks key `REVOKED` (`revokedAt = now()`, `revocationReason = reason`); if the revoked key was `ACTIVE`, automatically generates a fresh `ACTIVE` replacement key and invokes `keyLifecyclePort` in the same transaction.
  - `getActiveSigningMaterial(organizationId: string): Promise<SigningKeyMaterial>`: Ensures an active key exists, decrypts `encryptedPrivateKey` via `EncryptionService` with org+key `AAD`, and returns material strictly inside `@credify/server` (never exposed over HTTP).

### 4.5 Backend HTTP Endpoints & App Configuration (`apps/backend`)

Extract a shared `configureBackendApp(app)` helper (`apps/backend/src/app.bootstrap.ts`) consumed by **both** `apps/backend/src/main.ts` and `apps/backend/test/e2e/helpers/e2e-app.ts` so HTTP prefix exclusions, validation pipes, and cookie/CORS behavior are identical in runtime and live `test:e2e`. Configure `app.setGlobalPrefix("api", { exclude: ["/.well-known/{*path}", "/orgs/:slug/did.json"] })` (NestJS 12 `path-to-regexp` v8 syntax).

| Method | Path | Guards / Permissions | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/.well-known/did.json` | Public | `Host` | `200` (`application/did+json; charset=utf-8`, `Cache-Control: public, max-age=300`). Validates `Host` via `DidService.validateRequestHost`, then resolves org via: (1) `DomainResolverPort` matching `Host`, else (2) `DEFAULT_ISSUER_ORG_SLUG`, else (3) sole active org (`activeOrgCount === 1`). Returns `404` on unrecognized `Host`, `0` active orgs, or ambiguous multi-org host without `DEFAULT_ISSUER_ORG_SLUG`. |
| `GET` | `/orgs/:slug/did.json` | Public | `Host` | `200` (`application/did+json; charset=utf-8`, `Cache-Control: public, max-age=300`) for active org matching `:slug` (`deletedAt: null`), `id = did:web:<host>:orgs:<slug>`. Validates `Host` via `DidService.validateRequestHost`. Returns `404` if org missing, soft-deleted, or `Host` unrecognized. |
| `GET` | `/api/orgs/current/keys` | `JwtAuthGuard` + `OrgContextGuard` + `org:keys:read` | `x-credify-org` | Strictly side-effect-free read (`200 OrganizationDidSummaryDto`); returns `keys: []` until initialized via `rotate`, `import`, or first issuance. |
| `POST` | `/api/orgs/current/keys/rotate` | `JwtAuthGuard` + `OrgContextGuard` + `org:keys:manage` (`OWNER\|ADMIN`) | `x-credify-org` | Body: `{ keyFragment? }`. `201` generates a new `ACTIVE` Ed25519 key (retiring any prior `ACTIVE` key). Never exposes `encryptedPrivateKey`. |
| `POST` | `/api/orgs/current/keys/import` | `JwtAuthGuard` + `OrgContextGuard` + `org:keys:manage` (`OWNER\|ADMIN`) | `x-credify-org` | Body: `{ format: "jwk" \| "pem", privateKeyJwk? \| privateKeyPem?, keyFragment?, activateImmediately? }`. `201` validates, encrypts via `EncryptionService`, and stores BYOK `OrganizationKey` (`400` on invalid key/curve, `409` on duplicate fingerprint or fragment). |
| `POST` | `/api/orgs/current/keys/:keyId/revoke` | `JwtAuthGuard` + `OrgContextGuard` + `org:keys:manage` (`OWNER\|ADMIN`) | `x-credify-org` | Body: `{ reason }`. `200 { revokedKey, replacementKey? }`. Marks key `REVOKED` and auto-provisions a new `ACTIVE` key if the revoked key was `ACTIVE`. |

### 4.6 Frontend UI Surface (`libraries/react-shared` & `apps/frontend`)

- **`libraries/react-shared`:**
  - Add `useOrgSigningKeys(orgId, enabled)` SWR hook (`GET /orgs/current/keys`, key `orgId && enabled ? ["/orgs/current/keys", orgId, apiBaseUrl] : null`, `{ shouldRetryOnError: false }`) and mutations `rotateOrgSigningKey`, `importOrgSigningKey`, `revokeOrgSigningKey` in `src/api/mutations.ts`.
- **`apps/frontend` (`(dashboard)/settings/page.tsx`):**
  - Add a **Signing Keys & `did:web` Identity** section inside `/settings` (visible for `OWNER`, `ADMIN`, and `MEMBER` via `org:keys:read`; mutation buttons gated to `OWNER` / `ADMIN` with `org:keys:manage`):
    - Displays active `did:web` URI + clickable/copyable `did.json` URL (`pathDidDocumentUrl` and `rootDidDocumentUrl` when active).
    - `DataTable` of org signing keys showing `keyFragment`, `algorithm`, `origin` (`GENERATED` / `BYOK`), `status` `Badge` (`ACTIVE`, `RETIRED`, `REVOKED`), `fingerprint`, `revocationReason` (when present), and `createdAt`.
    - `Generate / Rotate Key` button + confirmation `<Dialog>`, `Import BYOK Key` `<Dialog>` (toggle between Ed25519 JWK JSON and PKCS#8 PEM, strictly clearing form state on close and never storing plaintext keys in `localStorage`), and `Revoke Key` `<Dialog>` requiring a revocation reason.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Private Key Zeroing & Non-Exposure:** Buffers holding Ed25519 private key material (generated or decrypted) are zeroed (`buf.fill(0)`) in `finally` blocks. `OrganizationKeyRepository` enforces `ORGANIZATION_KEY_PUBLIC_SELECT` on all public queries (`scripts/repo-check.mjs` verifies `organizationKey` never omits `select`).
- **`ENCRYPTION_READ_ONLY="true"` Degradation:** When `ENCRYPTION_READ_ONLY === "true"`, key generation, rotation, and BYOK import fail cleanly with `503 Service Unavailable` (from `EncryptionService.encrypt`), while `SigningKeyService.getActiveSigningMaterial()` and `did.json` resolution remain fully operational for existing keys.
- **No Raw HTTP Context Fetching:** `OpenBadgesV3Provider` rejects unknown remote `@context` URLs during signing so malicious or flaky external URLs cannot trigger outbound requests from signing paths.
- **BYOK Validation:** Rejects RSA/EC/P-256 keys, malformed PEM/JWK, mismatched JWK `x` public coordinate vs `d` private scalar, or duplicate key fragments (`409`).
- **Host Header & Tenant Isolation:** Public `did.json` routes validate `Host` against configured/verified issuer domains (`404` otherwise). All `/api/orgs/current/keys*` routes require `JwtAuthGuard` + `OrgContextGuard` (`x-credify-org`), filtering every query by `organizationId` and `deletedAt: null`.

---

## 6. Acceptance Criteria

- `AC-1`: `OpenBadgesV3Provider` executes behind `CredentialStandardProvider` / `CredentialStandardManager` (zero standard-specific `if` branches in domain services), bundles all required JSON-LD contexts offline (zero outbound HTTP requests during signing), signs valid `DataIntegrityProof` `eddsa-rdfc-2022` credentials, and verifies both `eddsa-rdfc-2022` and `eddsa-jcs-2022` proofs while rejecting any tampered field.
- `AC-2`: `OrganizationKey` stores Ed25519 private keys encrypted via `EncryptionService` with per-org+key `AAD`, passes `pnpm run repo:check` (`ORGANIZATION_KEY_PUBLIC_SELECT` omits `encryptedPrivateKey`), and enforces at most one `ACTIVE` key per organization via database partial unique index + transaction.
- `AC-3`: Rotating a key transitions the prior key to `RETIRED` and keeps its public key in `did.json` `verificationMethod` and `assertionMethod` so previously signed credentials still verify; revoking a key marks it `REVOKED` (with `revoked` timestamp in `verificationMethod`), removes it from `assertionMethod`, and auto-provisions a new `ACTIVE` replacement key.
- `AC-4`: BYOK import (`POST /api/orgs/current/keys/import`) supports valid Ed25519 `OKP` JWK and PKCS#8 PEM keys, rejects invalid curves or mismatched `x`/`d` pairs with `400`, and rejects duplicate fingerprints/fragments with `409`.
- `AC-5`: `GET /orgs/:slug/did.json` serves valid `application/did+json` for any active org (`did:web:<host>:orgs:<slug>`), and `GET /.well-known/did.json` serves root `did:web:<host>` when `activeOrgCount === 1`, `DEFAULT_ISSUER_ORG_SLUG` is configured, or `DomainResolverPort` matches `Host` (returning `404` on ambiguous multi-org hosts or unrecognized `Host` headers).
- `AC-6`: `VIEWER` cannot read `/api/orgs/current/keys` (`403`), `MEMBER` can read (`200`) but cannot rotate/import/revoke (`403`), and cross-org `x-credify-org` probes return `403`.
- `AC-7`: `(dashboard)/settings` displays the org's `did:web` URIs, signing keys `DataTable`, key rotation `<Dialog>`, BYOK import `<Dialog>`, and key revocation `<Dialog>`, hiding mutation controls from `MEMBER`/`VIEWER` roles.
- `AC-8`: `ConfigurationChecker` validates `ISSUER_DID_BASE_URL`, `DEFAULT_ISSUER_ORG_SLUG`, and `ALLOW_HTTP_DID_WEB`; Prisma migration `f005_org_keys_and_did_web`, `pnpm run verify`, live-stack `pnpm run test:e2e`, and Playwright `pnpm run test:e2e:browser` pass with zero errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser
```
