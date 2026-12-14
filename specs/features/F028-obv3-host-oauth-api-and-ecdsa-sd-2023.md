---
id: F028
title: Open Badges 3.0 Host / Wallet OAuth 2.0 REST API (/ims/ob/v3p0/*) & W3C ecdsa-sd-2023 Selective Disclosure Cryptosuite
milestone: M5
wedge: W1 / W3
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F027]
---

# F028 — Open Badges 3.0 Host / Wallet OAuth 2.0 REST API (`/ims/ob/v3p0/*`) & W3C `ecdsa-sd-2023` Selective Disclosure

> **Sequential Implementation Prerequisite:** `F028` depends on [`F025`](./F025-obv3-core-conformance-baking-and-validator-gate.md), [`F026`](./F026-obv3-lifecycle-refresh-and-verifier-parity.md), and [`F027`](./F027-obv3-rich-data-model-https-achievements-and-endorsements.md). All three MUST be implemented and `verified` before `F028` implementation begins.

## 1. Objective & Market Link

Complete **Milestone 5** (`Wedge #1` & `Wedge #3`) by making Credify a **1EdTech OB 3.0 `v1.4.5` certified Host / Wallet API provider** (`§6`, `§7`) and a **privacy-preserving W3C `ecdsa-sd-2023` selective-disclosure issuer, holder, and verifier**:

1. **1EdTech Open Badges 3.0 Host / Wallet REST API & OAuth 2.0 (`OB-30 §6`, `§7`, `RFC 7591`, `RFC 7009`):**
   - Implement all 5 official OB 3.0 Host API endpoints excluded from the `/api` global prefix:
     - `GET /ims/ob/v3p0/discovery` (schema-conformant OpenAPI 3.0 `ServiceDescriptionDocument` using `components.securitySchemes.OAuth2ACG`, `x-imssf-registrationUrl`, `authorizationUrl`, `tokenUrl`, `refreshUrl`, `x-imssf-revocationUrl`, all 4 OB 3.0 scopes + `offline_access`, and required `info` fields)
     - `GET /ims/ob/v3p0/credentials` (paginated `GetOpenBadgeCredentialsResponse` with `credential[]`, `compactJwsString[]`, `X-Total-Count`, `since`, and RFC 8288 `Link` headers, cleanly deduplicating Credify-issued credentials and imported external credentials)
     - `POST /ims/ob/v3p0/credentials` (`upsertCredential` accepting `application/json`, `application/vc+ld+json`, `application/ld+json`, and `text/plain` Compact JWS; rejecting non-`AchievementCredential`s and invalid/revoked/expired proofs with `422`; deduplicating against Credify-issued rows & applying `OB-30 §10` equality/anti-downgrade → `201 Created` on insert, `200 OK` on replace, `409` on downgrade)
     - `GET /ims/ob/v3p0/profile` & `PUT /ims/ob/v3p0/profile` (validated against bundled `ob_v3p0_profile_schema.json`, strictly keeping `LearnerProfile.email` immutable, supporting `name`, `description`, `url`, `image`, and optional `learnerDid`)
   - Implement an isolated **Learner OAuth 2.0 Authorization Server** (`/ims/ob/v3p0/oauth/{register,authorize,token,revoke}`) completely decoupled from `McpOAuth*` issuer grants, with open RFC 7591 Dynamic Client Registration (no Initial Access Token per `§7.1.1.2`), `client_secret_basic` (`§7.1.2.3`) + `client_secret_post` + PKCE `S256`, `offline_access` refresh-token rotation + reuse & code-replay revocation, and learner consent via `/backpack/oauth/authorize` (supporting new learners without prior Credify credentials).
2. **Full-Lifecycle W3C `ecdsa-sd-2023` Selective Disclosure (`Data Integrity ECDSA Cryptosuites v1.0`):**
   - **Owned Pure-ESM Crypto Engine:** Implement W3C `ecdsa-sd-2023` (`0xd9 0x5d 0x00` base proof, `0xd9 0x5d 0x01` derived proof with exact W3C `compressedLabelMap` `c14n<N>` → 32-byte HMAC digest via `cborg` JS `Map`) + `ecdsa-rdfc-2019` (P-256 `z` multibase + 64-byte IEEE P1363 + `SHA-256`) using Node 24 `node:crypto` + existing `jsonld@9.0.0` / `rdf-canonize@5.0.0` + single tiny dependency `cborg` (`Apache-2.0 OR MIT`, AGPL `@credify/server` only), verified directly against official W3C Data Integrity ECDSA `v1.0` Appendix `A.1` & `A.7` test vectors.
   - **Strict Holder vs. Public Disclosure Boundary (`hmacKey` Protection):** Store the `0xd9 0x5d 0x00` base proof strictly in `IssuedCredential.signedPayloadJson` (returned **only** to authenticated issuers and the authenticated holder for derivation/wallet export) and store a pre-derived **mandatory-only derived proof (`0xd9 0x5d 0x01`, zero `hmacKey`)** in `IssuedCredential.publicSignedPayloadJson` for all unauthenticated public endpoints (`/api/public/credentials/:id`, `/c/[id]`, baked PNG/SVG/PDF).
   - **Opt-In Org P-256 Issuance, Holder Derivation & Universal Verification:** Per-algorithm active keys (`Ed25519` default + opt-in `P-256`, replacing PostgreSQL's single-active partial unique index with a per-algorithm partial unique index and gating `KeyLifecyclePort` strictly to `Ed25519`), learner derivation (`POST /api/learner/credentials/:id/derive` & `/external-credentials/:id/derive`), and universal verification (including `ecdsa-rdfc-2019` status lists and skipping Step 3 auto-refresh on derived proofs).

---

## 2. Explicit Non-Goals

- Changing Credify's default signing cryptosuite away from `eddsa-rdfc-2022` (`Ed25519`) — `ecdsa-sd-2023` (`P-256`) is strictly opt-in per template/credential so default OB 3.0 issuance and `vc.1ed.tech` `OB30Inspector` conformance remain 100% unchanged.
- Supporting `ecdsa-rdfc-2019` with curve `P-384`, `ecdsa-jcs-2019`, `bbs-2023` (BLS12-381), or W3C `SD-JWT` (`vc+sd-jwt`) — submitting those unsupported cryptosuites to `/api/verify` returns a clean `INVALID_SIGNATURE` / `MALFORMED` check without throwing HTTP 500.
- Supporting `ecdsa-sd-2023` for `StatusList` Bitstring credentials or `EndorsementCredential` signing (`StatusList` and `EndorsementCredential` continue signing with the organization's active `Ed25519` key for universal verifier compatibility).
- Allowing `PUT /ims/ob/v3p0/profile` to change `LearnerProfile.email` (verified login identity remains strictly immutable through the OAuth API to prevent account takeover).
- Merging OB 3.0 learner OAuth tokens with `McpOAuth*` issuer/workspace OAuth tokens (strict database, token-prefix, and guard isolation is mandatory).
- Adding `cborg` or any AGPL/crypto dependency to MIT `sdks/*` packages (`CONSTITUTION.md` Law #2).
- Modifying private `credify-cloud-infra` Terraform or Compose files.

---

## 3. Data Model & Migrations

**Prisma Schema & SQL Changes ([`libraries/server/src/database/prisma/schema.prisma`](../../libraries/server/src/database/prisma/schema.prisma) — 1 non-breaking named SQL migration `f028_obv3_host_oauth_and_ecdsa_sd`):**

1. **Multi-Algorithm Partial Unique Index Replacement on `organization_keys` (CRITICAL SQL Migration Step):**
   - Existing migration `20261128185558_f005_org_keys_and_did_web/migration.sql:42-44` defines `organization_keys_single_active_idx` on `("organization_id")` alone, which blocks concurrent active `Ed25519` + `P-256` keys (`P2002`).
   - Migration `f028_obv3_host_oauth_and_ecdsa_sd/migration.sql` MUST execute:
     ```sql
     DROP INDEX IF EXISTS "organization_keys_single_active_idx";
     CREATE UNIQUE INDEX "organization_keys_single_active_per_alg_idx"
       ON "organization_keys" ("organization_id", "algorithm")
       WHERE "status" = 'ACTIVE' AND "deleted_at" IS NULL;
     ```
   - Add `@@index([organizationId, algorithm, status, deletedAt])` on `OrganizationKey` in `schema.prisma`.
2. **`LearnerProfile` (additive nullable column):**
   - `learnerDid String? @map("learner_did")` — optional learner-controlled DID (`did:key`, `did:web`, `did:jwk`) emitted as `Profile.id` on `GET /ims/ob/v3p0/profile` and matched as a secondary recipient identifier during `upsertCredential`. Scrubbed to `null` inside `LearnerProfileRepository.softDeleteAndScrub` on `DELETE /api/learner/profile`.
   - Add back-relations: `externalCredentials LearnerExternalCredential[]`, `obv3OAuthCodes Obv3OAuthAuthorizationCode[]`, `obv3OAuthTokens Obv3OAuthToken[]`.
3. **`CredentialTemplate` & `IssuedCredential` (additive nullable columns for opt-in `ecdsa-sd-2023` & Public Disclosure Boundary):**
   - `CredentialTemplate`:
     - `defaultCryptosuite String @default("eddsa-rdfc-2022") @map("default_cryptosuite")` (`"eddsa-rdfc-2022" | "ecdsa-sd-2023"`)
     - `defaultMandatoryPointersJson Json? @map("default_mandatory_pointers_json")` (`string[]` of extra RFC 6901 JSON Pointers)
   - `IssuedCredential`:
     - `cryptosuite String @default("eddsa-rdfc-2022") @map("cryptosuite")`
     - `mandatoryPointersJson Json? @map("mandatory_pointers_json")` — resolved mandatory JSON Pointers preserved across live `PATCH` and GDPR erasure re-signing.
     - **`publicSignedPayloadJson Json? @map("public_signed_payload_json")`** — for `ecdsa-sd-2023` credentials, stores a pre-derived **mandatory-only derived proof (`0xd9 0x5d 0x01`, zero `hmacKey`, redacted optional claims)** served on all unauthenticated public endpoints (`/api/public/credentials/:id`, `/c/[id]`, baked PNG/SVG/PDF); `null` for `eddsa-rdfc-2022` credentials (which serve `signedPayloadJson`).
4. **New `LearnerExternalCredential` Model (Imported External OB 3.0 Credentials in Learner Backpack):**
   ```prisma
   model LearnerExternalCredential {
     id                 String    @id @default(uuid())
     learnerProfileId   String    @map("learner_profile_id")
     credentialUri      String    @map("credential_uri")       // normalized OB-30 §10 credential.id
     issuerId           String    @map("issuer_id")            // normalized OB-30 §10 issuer.id
     issuerName         String?   @map("issuer_name")
     achievementName    String?   @map("achievement_name")
     proofFormat        String    @map("proof_format")         // "DATA_INTEGRITY" | "VC_JWT"
     cryptosuite        String?   @map("cryptosuite")
     rawPayloadJson     Json?     @map("raw_payload_json")     // populated when DATA_INTEGRITY
     rawCompactJws      String?   @map("raw_compact_jws")      // populated when VC_JWT
     recipientVerified  Boolean   @default(false) @map("recipient_verified")
     validFrom          DateTime? @map("valid_from")
     validUntil         DateTime? @map("valid_until")
     isVisible          Boolean   @default(false) @map("is_visible")
     sourceClientId     String?   @map("source_client_id")
     deletedAt          DateTime? @map("deleted_at")
     createdAt          DateTime  @default(now()) @map("created_at")
     updatedAt          DateTime  @updatedAt @map("updated_at")

     learnerProfile LearnerProfile @relation(fields: [learnerProfileId], references: [id], onDelete: Cascade)

     @@index([learnerProfileId, deletedAt, updatedAt])
     @@map("learner_external_credentials")
   }
   ```
   - **Partial Unique Index in Migration SQL (Allowing Clean Soft-Delete & Re-Import without `P2002`):**
     ```sql
     CREATE UNIQUE INDEX "learner_external_credentials_active_uidx"
       ON "learner_external_credentials" ("learner_profile_id", "credential_uri", "issuer_id")
       WHERE "deleted_at" IS NULL;
     ```
   - Isolated completely from `IssuedCredential`; hard per-learner cap of **`500`** active rows.
5. **New Isolated Learner OAuth 2.0 Models (`Obv3OAuthClient`, `Obv3OAuthAuthorizationCode`, `Obv3OAuthToken`):**
   ```prisma
   model Obv3OAuthClient {
     id                      String    @id @default(uuid())
     clientId                String    @unique @map("client_id")
     clientSecretHash        String?   @map("client_secret_hash")
     clientName              String    @map("client_name")
     clientUri               String    @map("client_uri")
     logoUri                 String?   @map("logo_uri")
     tosUri                  String?   @map("tos_uri")
     policyUri               String?   @map("policy_uri")
     softwareId              String?   @map("software_id")
     softwareVersion         String?   @map("software_version")
     contacts                String[]  @default([])
     redirectUris            String[]  @map("redirect_uris")
     grantTypes              String[]  @map("grant_types")
     responseTypes           String[]  @map("response_types")
     tokenEndpointAuthMethod String    @default("client_secret_basic") @map("token_endpoint_auth_method")
     scope                   String?
     registrationIpHash      String?   @map("registration_ip_hash")
     revokedAt               DateTime? @map("revoked_at")
     createdAt               DateTime  @default(now()) @map("created_at")
     updatedAt               DateTime  @updatedAt @map("updated_at")

     authorizationCodes Obv3OAuthAuthorizationCode[]
     tokens             Obv3OAuthToken[]

     @@index([createdAt])
     @@index([revokedAt])
     @@map("obv3_oauth_clients")
   }

   model Obv3OAuthAuthorizationCode {
     id                  String    @id @default(uuid())
     codeHash            String    @unique @map("code_hash")
     clientId            String    @map("client_id")
     learnerProfileId    String    @map("learner_profile_id")
     scopes              String[]
     redirectUri         String    @map("redirect_uri")
     codeChallenge       String?   @map("code_challenge")
     codeChallengeMethod String?   @map("code_challenge_method")
     state               String?
     tokenFamilyId       String?   @map("token_family_id")
     expiresAt           DateTime  @map("expires_at")
     usedAt              DateTime? @map("used_at")
     createdAt           DateTime  @default(now()) @map("created_at")

     client         Obv3OAuthClient @relation(fields: [clientId], references: [clientId], onDelete: Cascade)
     learnerProfile LearnerProfile  @relation(fields: [learnerProfileId], references: [id], onDelete: Cascade)

     @@index([clientId, createdAt])
     @@index([learnerProfileId])
     @@index([tokenFamilyId])
     @@index([expiresAt])
     @@map("obv3_oauth_authorization_codes")
   }

   model Obv3OAuthToken {
     id                String    @id @default(uuid())
     familyId          String    @map("family_id")
     clientId          String    @map("client_id")
     learnerProfileId  String    @map("learner_profile_id")
     scopes            String[]
     accessTokenPrefix String    @map("access_token_prefix")
     accessTokenHash   String    @unique @map("access_token_hash")
     refreshTokenHash  String    @unique @map("refresh_token_hash")
     accessExpiresAt   DateTime  @map("access_expires_at")
     refreshExpiresAt  DateTime  @map("refresh_expires_at")
     lastUsedAt        DateTime? @map("last_used_at")
     revokedAt         DateTime? @map("revoked_at")
     replacedByTokenId String?   @map("replaced_by_token_id")
     createdAt         DateTime  @default(now()) @map("created_at")
     updatedAt         DateTime  @updatedAt @map("updated_at")

     client         Obv3OAuthClient @relation(fields: [clientId], references: [clientId], onDelete: Cascade)
     learnerProfile LearnerProfile  @relation(fields: [learnerProfileId], references: [id], onDelete: Cascade)

     @@index([learnerProfileId, revokedAt, replacedByTokenId])
     @@index([familyId])
     @@index([refreshExpiresAt])
     @@map("obv3_oauth_tokens")
   }
   ```
   - Distinct token prefixes (`cred_obv3_at_...`, `cred_obv3_rt_...`, `cred_obv3_cli_...`) guarantee zero confusion with `cred_mcp_*`, `cred_live_*`, or `cred_test_*`.
6. **Explicit Repository `select` Projections & Mechanical Enforcement (`CONSTITUTION.md` Law #4):**
   - Add `"learnerExternalCredential"`, `"obv3OAuthClient"`, `"obv3OAuthAuthorizationCode"`, and `"obv3OAuthToken"` to `SENSITIVE_PRISMA_MODELS` in [`scripts/repo-check.mjs`](../../scripts/repo-check.mjs).
   - Add [`learner-external-credential.repository.ts`](../../libraries/server/src/database/repositories/learner-external-credential.repository.ts) and [`obv3-oauth.repository.ts`](../../libraries/server/src/database/repositories/obv3-oauth.repository.ts) with explicit `select` projections (never exposing `clientSecretHash`, `codeHash`, `accessTokenHash`, or `refreshTokenHash` outside internal auth helpers).
   - Update `LEARNER_PROFILE_SELF_SELECT` ([`learner-profile.repository.ts`](../../libraries/server/src/database/repositories/learner-profile.repository.ts):10) to include `learnerDid: true` (keeping `learnerDid` OUT of unauthenticated `LEARNER_PROFILE_PUBLIC_SELECT`).
   - Update `CREDENTIAL_TEMPLATE_SELECT` (`defaultCryptosuite`, `defaultMandatoryPointersJson`), `ISSUED_CREDENTIAL_PUBLIC_SELECT` (`cryptosuite`, `publicSignedPayloadJson` — and `toPublicDto` NEVER returns a `0xd9 0x5d 0x00` base proof!), `ISSUED_CREDENTIAL_LEARNER_SELECT` (`cryptosuite`, `signedPayloadJson` for holder derivation/export), `ISSUED_CREDENTIAL_ISSUER_SELECT` (`cryptosuite`, `mandatoryPointersJson`, `publicSignedPayloadJson`), and `ISSUED_CREDENTIAL_INTERNAL_SIGN_SELECT` (`cryptosuite`, `mandatoryPointersJson`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared AGPL Contracts (`@credify/helpers`)

Add [`libraries/helpers/src/contracts/obv3-host.contracts.ts`](../../libraries/helpers/src/contracts/obv3-host.contracts.ts) (re-exported from `libraries/helpers/src/index.ts`) and update [`credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts), [`templates.contracts.ts`](../../libraries/helpers/src/contracts/templates.contracts.ts), [`analytics-backpack.contracts.ts`](../../libraries/helpers/src/contracts/analytics-backpack.contracts.ts), and [`jobs.contracts.ts`](../../libraries/helpers/src/contracts/jobs.contracts.ts):

1. **OB 3.0 Official OAuth Scope Constants (`OB-30 §6.2.1` & `§7.1.1.2`):**
   ```ts
   export const OBV3_OAUTH_SCOPES = {
     CREDENTIAL_READONLY: "https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.readonly",
     CREDENTIAL_UPSERT: "https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.upsert",
     PROFILE_READONLY: "https://purl.imsglobal.org/spec/ob/v3p0/scope/profile.readonly",
     PROFILE_UPDATE: "https://purl.imsglobal.org/spec/ob/v3p0/scope/profile.update",
     OFFLINE_ACCESS: "offline_access",
   } as const;
   export type Obv3OAuthScope = (typeof OBV3_OAUTH_SCOPES)[keyof typeof OBV3_OAUTH_SCOPES];
   ```
2. **Cryptosuite & Key Algorithm Unions ([`credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts)):**
   - `SigningKeyAlgorithm = "Ed25519" | "P-256"`
   - `CredentialCryptosuiteKey = "eddsa-rdfc-2022" | "ecdsa-sd-2023"`
   - `P256PublicJwk = { kty: "EC"; crv: "P-256"; x: string; y: string }`
   - Widen `PublicOrganizationKeyDto.publicKeyJwk` to `Ed25519PublicJwk | P256PublicJwk`.
   - Add `cryptosuite: CredentialCryptosuiteKey` on both `IssuedCredentialDto` and `PublicCredentialResponseDto` (and `mandatoryPointers?: string[] | null` on `IssuedCredentialDto`).
   - Extend `VerificationResultDto`:
     - `cryptosuite?: string | null`
     - `selectiveDisclosure?: { isBaseProof: boolean; isDerivedProof: boolean; mandatoryPointersCount?: number; revealedStatementCount?: number } | null`
3. **Selective Disclosure, OB 3.0 Host API, Backpack & Hygiene Contracts:**
   - `DeriveSelectiveDisclosureRequestDto` (`selectivePointers: string[]`) and `DeriveSelectiveDisclosureResponseDto` (`derivedCredential: Record<string, unknown>; cryptosuite: "ecdsa-sd-2023"; revealedPointers: string[]; mandatoryPointers: string[]`).
   - `GetOpenBadgeCredentialsResponseDto`: `{ credential: Record<string, unknown>[]; compactJwsString: string[] }` (`OB-30 §B.2.1`).
   - `Obv3ImsxStatusInfoDto`: `{ imsx_codeMajor: "failure" | "success" | "unsupported"; imsx_severity: "error" | "status" | "warning"; imsx_description: string; imsx_codeMinor?: { imsx_codeMinorField: Array<{ imsx_codeMinorFieldName: string; imsx_codeMinorFieldValue: string }> } }`.
   - `Obv3ConnectedAppGrantDto`, `Obv3AuthorizeContextDto`, `LearnerExternalCredentialDto` (including `cryptosuite`, `canDeriveSelectiveDisclosure: boolean`, `disclosablePointers: string[]`).
   - Update [`analytics-backpack.contracts.ts`](../../libraries/helpers/src/contracts/analytics-backpack.contracts.ts): add `learnerDid: string | null` on `LearnerProfileSelfDto`, add `cryptosuite: CredentialCryptosuiteKey`, `canDeriveSelectiveDisclosure: boolean`, `disclosablePointers: string[]` on `LearnerBackpackCredentialDto`, and add `externalCredentials: LearnerExternalCredentialDto[]` on `LearnerBackpackResponseDto`.
   - Update [`templates.contracts.ts`](../../libraries/helpers/src/contracts/templates.contracts.ts): add `defaultCryptosuite: CredentialCryptosuiteKey`, `defaultMandatoryPointers: string[] | null` on `CredentialTemplateDto`.
   - Update `MaintenanceCleanupResultDto` ([`jobs.contracts.ts`](../../libraries/helpers/src/contracts/jobs.contracts.ts):100–115): add `obv3AuthCodesDeleted: number` and `obv3TokensDeleted: number`.

### 4.2 W3C `ecdsa-sd-2023` & `ecdsa-rdfc-2019` Engine, Public/Holder Separation & Multi-Algorithm Keys (`libraries/server`)

1. **Single New Audited Dependency (`libraries/server/package.json`):**
   - Add **`cborg`** (`^4.x`, `Apache-2.0 OR MIT`, zero transitive dependencies, pure ESM, RFC 8949 CBOR) to `libraries/server/package.json` only (never in MIT `sdks/*`).
2. **P-256 Multikey Utility (`libraries/server/src/providers/credentials/p256-multikey.util.ts`):**
   - Encodes/decodes compressed SEC1 33-byte P-256 public keys with multicodec varint `[0x80, 0x24]` (35 raw bytes total, multibase `z` base58btc → `zDn...`), converts to/from Node 24 `KeyObject` & `P256PublicJwk` via `node:crypto` `ECDH.convertKey`, and parses/validates BYOK P-256 JWK/PEM private keys (rejecting non-P-256 curves and off-curve points).
3. **Multi-Algorithm `OrganizationKeyRepository` & `SigningKeyService` (`libraries/server/src/domains/keys/`):**
   - Scope **every** active key query and rotation per `(organizationId, algorithm)` (defaulting `algorithm = "Ed25519"` for 100% backward compatibility):
     - `OrganizationKeyRepository.findActivePublicByOrg(organizationId, db = this.prisma, algorithm: SigningKeyAlgorithm = "Ed25519")`
     - `OrganizationKeyRepository.findActiveSigningKey(organizationId, db = this.prisma, algorithm: SigningKeyAlgorithm = "Ed25519")`
     - `OrganizationKeyRepository.retireActiveKeys(organizationId, rotatedAt, db = this.prisma, algorithm: SigningKeyAlgorithm = "Ed25519")`
     - `SigningKeyService.ensureOrganizationHasActiveKey(organizationId, tx?, algorithm: SigningKeyAlgorithm = "Ed25519")` (including passing `algorithm` in the `P2002` race-retry fallback!)
     - `SigningKeyService.getActiveSigningMaterial(organizationId, tx?, algorithm: SigningKeyAlgorithm = "Ed25519")`
     - `SigningKeyService.rotateKey(organizationId, keyFragment?, algorithm: SigningKeyAlgorithm = "Ed25519")`
     - `SigningKeyService.importByokKey(organizationId, dto)` (interpolating `"An identical ${algorithm} key (matching fingerprint) is already imported in this organization."` to preserve existing `obv3-keys.int.spec.ts:190`)
     - `SigningKeyService.revokeKey(organizationId, keyId, reason)` (replaces within the revoked key's own `algorithm` family).
   - **Preserve `y` in `toPublicKeyDto` (`signing-key.service.ts:71–75`):** Return `{ kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y }` for `P-256` keys and `{ kty: "OKP", crv: "Ed25519", x: jwk.x }` for `Ed25519` keys.
   - **Gate `KeyLifecyclePort.onSigningKeyChanged` strictly to `algorithm === "Ed25519"`** across `rotateKey`, `importByokKey`, and `revokeKey` so rotating/importing/revoking a `P-256` key NEVER triggers `StatusListService` Ed25519 status list re-signing or corrupts status lists!
   - Update [`OrgKeysController`](../../apps/backend/src/api/keys/org-keys.controller.ts):41 to forward `dto.algorithm ?? "Ed25519"` to `signingKeyService.rotateKey`.
   - Add `algorithm?: SigningKeyAlgorithm` to `SigningKeyMaterial` (`credential-standard-provider.interface.ts:3–9`) so `OpenBadgesV3Provider.sign` asserts key-algorithm ↔ cryptosuite parity (`eddsa-rdfc-2022` ↔ `Ed25519`, `ecdsa-sd-2023` ↔ `P-256`).
   - `DidService.buildDidDocument` publishes both `Ed25519` and `P-256` `Multikey` entries in `did.json` automatically.
4. **Owned Pure-ESM W3C `ecdsa-sd-2023` & `ecdsa-rdfc-2019` Engine (`libraries/server/src/providers/credentials/data-integrity-ecdsa-sd.util.ts`):**
   - Implements **W3C Data Integrity ECDSA Cryptosuites `v1.0` (`§3.2`, `§3.4`–`§3.6`)** verbatim using `node:crypto`, `jsonld@9.0.0` (`safe: true`), `rdf-canonize@5.0.0` (`RDFC-1.0` + `canonicalIdMap`), and `cborg`, accepting an optional `documentLoader` parameter (defaulting to `offlineDocumentLoader`) so W3C Appendix `A.1` & `A.7` test vectors run strictly offline in unit tests without polluting production `offlineDocumentLoader`:
     - **`selectPaths` (`§3.4.12`) Guardrails:** Strictly forbid `/__proto__`, `/constructor`, `/prototype`, `/proof`, and `/@context`, use `Object.hasOwn`, validate RFC 6901 pointer syntax, filter absent template-inherited `defaultMandatoryPointers` during issuance while rejecting invalid explicit pointers with `400`, and throw typed `SelectiveDisclosurePointerError` (`PROOF_GENERATION_ERROR`) mapped to `400 BadRequestException` on holder derivation (never HTTP 500).
     - **`signDocumentEcdsaSd2023Base` (`§3.5.1`–`§3.5.3`):**
       - Enforces non-overridable core mandatory pointers on every Credify OB 3.0 credential: `["/id", "/type", "/issuer", "/validFrom", "/credentialStatus", "/credentialSchema", "/credentialSubject/type", "/credentialSubject/achievement/id", "/credentialSubject/achievement/type", "/credentialSubject/achievement/name"]` (plus `/validUntil` when present, plus validated caller/template extra pointers present in the document).
       - Generates fresh 32-byte `hmacKey` and ephemeral P-256 keypair per sign/re-sign, skolemizes expanded JSON-LD via `urn:bnid:`, canonicalizes & HMAC-relabels N-Quads, computes `proofHash` + `mandatoryHash`, signs `[proofHash, ephemeralPublicKey35, mandatoryHash]` with the issuer's P-256 key (`crypto.sign("sha256", ..., { key, dsaEncoding: "ieee-p1363" })` → 64 bytes), signs each non-mandatory N-Quad with the ephemeral P-256 key, and encodes CBOR base proof `[0xd9, 0x5d, 0x00, ...cborg.encode([baseSignature, publicKey35, hmacKey32, signatures, mandatoryPointers])]` (zero CBOR tags!) as multibase `u` (base64url without padding).
     - **`deriveDocumentEcdsaSd2023` (`§3.5.4`–`§3.5.5`):**
       - Verifies `0xd9, 0x5d, 0x00` header & CBOR tuple (rejecting any CBOR tags), validates `selectivePointers` (`<= 50`), merges with `mandatoryPointers`, computes `combinedGroup` & deskolemized N-Quads, runs `rdf-canonize` (`canonicalIdMap`) on `combinedGroup.deskolemizedNQuads` to build **`verifierLabelMap` mapping verifier canonical blank-node ID (`c14n<N>`) → issuer HMAC blank-node ID (`u<base64url>`)** (`§3.5.4`), compresses it into **`compressedLabelMap: Map<number, Uint8Array>`** (unsigned integer `N` → 32-byte decoded HMAC digest, `§3.5.5`), computes `mandatoryIndexes` & filters ephemeral `signatures` strictly to revealed non-mandatory statements (stripping `hmacKey` and all unrevealed signatures!), and encodes CBOR derived proof `[0xd9, 0x5d, 0x01, ...cborg.encode([baseSignature, publicKey35, filteredSignatures, compressedLabelMap, mandatoryIndexes])]` (passing JS `Map` so CBOR encodes unsigned integer keys, zero CBOR tags!) as multibase `u`.
     - **`verifyDocumentEcdsaSd2023` (`§3.5.6`–`§3.5.8`) & `verifyDocumentEcdsaRdfc2019` (`§3.2`):**
       - Resolves P-256 key via `VerificationKeyResolverService` (bidirectional issuer↔key trust binding + `controller === issuerId`); allows optional `proof.created` on external proofs (matching W3C `A.7.1`); selects first supported proof when `proof` is an array.
       - Decodes CBOR strictly with `cborg.decode(bytes, { useMaps: true, rejectDuplicateMapKeys: true })`, rejecting any CBOR tags and enforcing `<= 64 KB` proof cap and `<= 256` signatures cap.
       - **Derived proof (`0xd9, 0x5d, 0x01`):** Decompresses `compressedLabelMap` (`Map<number, Uint8Array>` → `c14n<N>` → `u<base64url>`), canonicalizes proof options & revealed document via `RDFC-1.0` (`safe: true`), relabels canonical blank nodes via `labelMap`, splits mandatory vs non-mandatory N-Quads via `mandatoryIndexes`, verifies 64-byte `baseSignature` under issuer's P-256 key (`crypto.verify("sha256", ..., { key, dsaEncoding: "ieee-p1363" })`), and verifies every non-mandatory N-Quad signature under `ephemeralPublicKey35`.
       - **Base proof (`0xd9, 0x5d, 0x00`):** Verifies `baseSignature` AND every non-mandatory N-Quad signature via `hmacKey` relabeling.
       - **`ecdsa-rdfc-2019` (`§3.2`):** Decodes multibase `z` (base58btc) `proofValue` to 64-byte IEEE P1363 `(r || s)` signature and verifies via `crypto.verify("sha256", sha256(canonize(proofOptions)) || sha256(canonize(document)), { key: publicKey, dsaEncoding: "ieee-p1363" }, signatureBytes)`.
5. **Strict Holder vs. Public Disclosure Boundary (`hmacKey` Protection) & Full Pipeline Wiring:**
   - **Pre-Derived Public Artifact (`publicSignedPayloadJson`):** Whenever `OpenBadgesV3Provider.sign` signs with `cryptosuite === "ecdsa-sd-2023"`, it ALSO computes `publicSignedPayloadJson = await deriveDocumentEcdsaSd2023(baseSignedDocument, [])` (a mandatory-only `0xd9 0x5d 0x01` derived proof with zero `hmacKey` and zero unrevealed optional fields!) and returns it on `SignedCredentialEnvelope.publicSignedPayloadJson`.
   - **Public vs. Holder/Issuer Enforcement:**
     - Unauthenticated public surfaces (`CredentialsService.toPublicDto`, `PublicCredentialsController.getPublicCredential`, `PublicPortalService.getPortalCredential`, and `CredentialArtifactService.renderAndBakeAndStore` for PNG/SVG/PDF baking) ALWAYS use `row.publicSignedPayloadJson ?? row.signedPayloadJson` and omit redacted optional fields (`evidence`, `subjectMetadata`) from `PublicCredentialResponseDto` when `row.cryptosuite === "ecdsa-sd-2023"` — **guaranteeing `hmacKey` and redacted optional fields NEVER leak publicly!**
     - Authenticated issuer endpoints (`GET /api/credentials/:id`, `GET /api/v1/credentials/:id`) and authenticated holder endpoints (`GET /ims/ob/v3p0/credentials`, `POST /api/learner/credentials/:id/derive`) receive/use the holder base proof `row.signedPayloadJson`.
   - **Verifier Integration (`VerifierService` & `Obv3SchemaValidator`):**
     - **Step 1 (Derived Proof Conformance):** When verifying an `ecdsa-sd-2023` derived proof (`0xd9 0x5d 0x01`), validate core VC `2.0` + OB 3.0 structural fields (`@context`, `id`, `type`, `issuer`, `validFrom`, `credentialSubject.type`, `credentialSubject.achievement.id`/`name`) and relax intentionally redacted optional/subject-identifier fields cleanly (recording a passing `selective_disclosure_conformance` check).
     - **Step 3 (`1EdTechCredentialRefresh`):** Skip automatic refresh whenever the verified input is an `ecdsa-sd-2023` derived proof (`0xd9 0x5d 0x01`) — preventing refresh from stripping holder-selected optional pointers — while recording a passing informational `credential_refresh` check and proceeding normally to Step 4 live Bitstring revocation verification!
     - **Step 4 (Status List Proof Dispatch):** Support `ecdsa-rdfc-2019` alongside `eddsa-rdfc-2022`, `eddsa-jcs-2022`, and `VC-JWT` when verifying external `BitstringStatusListCredential`s (handling `proof` as object or array).
   - **Complete Issuance / `PATCH` / Batch / GDPR Wiring:**
     - `CredentialsService.issueDirectCredentialWithMeta`: inherits `template.defaultCryptosuite` / `template.defaultMandatoryPointersJson` when not overridden, selects active `P-256` key (`ensureOrganizationHasActiveKey(orgId, tx, "P-256")`) when `ecdsa-sd-2023`, and persists `cryptosuite`, `mandatoryPointersJson`, and `publicSignedPayloadJson`.
     - `CredentialsService.patchCredential`: preserves `existing.cryptosuite` and `existing.mandatoryPointersJson`, re-signs with the matching algorithm key (`Ed25519` or `P-256`), and regenerates `publicSignedPayloadJson`.
     - `PrivacyDsarService.eraseRecipientData`: selects `cryptosuite` and `mandatoryPointersJson`, resolves the matching algorithm key (`Ed25519` or `P-256`) per credential, re-signs with a **fresh `hmacKey` + fresh ephemeral P-256 key** (preventing blank-node correlation across erasure), and regenerates `publicSignedPayloadJson`.
     - `B2bCredentialsService`: add optional `cryptosuite?` & `mandatoryPointers?` to `BatchCredentialItemDto`, `StoredBatchItemV2`, `issueBatchV1`, `signSingleBatchItemV2`, `resolveTemplateAndAchievement`, `issueCredentialV1WithMeta` (updating the initial AsyncJob step detail to interpolate actual `cryptosuite`/`algorithm`), and `dryRunCredential`.

### 4.3 OB 3.0 Host / Wallet REST API & Learner OAuth 2.0 Endpoints (`OB-30 §6` & `§7`)

1. **Bootstrap, Global Prefix Exclusions, Body Parsers, CORS & Bundled Schemas ([`apps/backend/src/app.bootstrap.ts`](../../apps/backend/src/app.bootstrap.ts)):**
   - Add `"/ims/ob/v3p0/{*path}"` to `BACKEND_GLOBAL_PREFIX_EXCLUDES`.
   - Mount route-scoped body parsers ahead of the global `100kb` default:
     - `app.use("/ims/ob/v3p0/credentials", express.json({ type: ["application/json", "application/vc+ld+json", "application/ld+json"], limit: "512kb", verify: captureRawBody }))`
     - `app.use("/ims/ob/v3p0/credentials", express.text({ type: ["text/plain", "application/vc+jwt", "application/jwt"], limit: "256kb" }))`
     - `app.use("/ims/ob/v3p0/profile", express.json({ type: ["application/json", "application/ld+json"], limit: "100kb", verify: captureRawBody }))`
   - Update `isCookieFreePublicCorsPath` to include `path.startsWith("/ims/ob/v3p0/")`, add `PUT` to cookie-free `Access-Control-Allow-Methods` (`"GET, POST, PUT, DELETE, OPTIONS"`), and add `X-Total-Count, Link` to `COOKIE_FREE_CORS_EXPOSED_HEADERS`.
   - Vendor both live `200 OK` official schemas under `libraries/server/src/providers/credentials/obv3-schemas/` and register in `obv3-spec-manifest.json` (total: 10 contexts + 7 schemas):
     - `ob_v3p0_servicedescriptiondocument_schema.json`
     - `ob_v3p0_getopenbadgecredentialsresponse_schema.json`
   - Attach two distinct controller-scoped exception filters:
     - **`Obv3ApiExceptionFilter`** on `Obv3HostApiController`: formats all errors (`400`, `401` + `WWW-Authenticate: Bearer`, `403`, `404`, `405`, `409`, `415`, `422`, `429`, `500`, `503` preserving `Retry-After` from `MaintenanceModeGuard` per `OB-30 §6.5`) as OB 3.0 `Imsx_StatusInfo` JSON (including `imsx_codeMinor`).
     - **`Obv3OAuthExceptionFilter`** on `Obv3OAuthController`: formats all OAuth errors as RFC 6749 JSON `{ error, error_description }` with `Cache-Control: no-store`, `Pragma: no-cache`, and `WWW-Authenticate: Basic` on `401`.

2. **OB 3.0 Host / Wallet Resource & Discovery Endpoints (`Obv3HostApiController`, `@Controller("ims/ob/v3p0")`):**

| Method | Path | Auth / Scope / Rate Limit | Request & Response Contract |
| :--- | :--- | :--- | :--- |
| `GET` | `/ims/ob/v3p0/discovery` | Public + `AuthRateLimitGuard` (`120 req/min/IP`) | Returns `200 OK` OpenAPI `3.0.3` `ServiceDescriptionDocument` passing `ob_v3p0_servicedescriptiondocument_schema.json`: `openapi: "3.0.3"`, `info` (`title`, `version`, `termsOfService`, `x-imssf-privacyPolicyUrl`, optional `x-imssf-image`), `servers`, `paths` for all 5 operations referencing `security: [{ OAuth2ACG: [...] }]`, and `components.securitySchemes.OAuth2ACG` (`type: "oauth2"`, `x-imssf-registrationUrl`, `x-imssf-name`, `x-imssf-privacyPolicyUrl`, `x-imssf-termsOfServiceUrl`, `x-imssf-revocationUrl`, `flows.authorizationCode` with `authorizationUrl`, `tokenUrl`, `refreshUrl`, and `scopes` containing all 4 OB 3.0 scope URIs + `offline_access`). |
| `GET` | `/ims/ob/v3p0/credentials` | `Obv3OAuthGuard` (`credential.readonly`) + `120 req/min` | Query (`ListObv3HostCredentialsQueryDto`): `limit` (`@Type(() => Number) @IsInt() @Min(1) @Max(100)`, default `25`), `offset` (`@Type(() => Number) @IsInt() @Min(0)`, default `0`), `since` (optional `@IsISO8601()` — strictly `>` effective `issuedAt`/`validFrom` timestamp per `§6.2.2.1`). Unions active Credify-issued credentials for `learner.email` (`deletedAt: null`, `isTest: false` — serving holder `signedPayloadJson`) PLUS `LearnerExternalCredential` rows (`deletedAt: null`), deduplicating by normalized `(credentialUri, issuerId)` before sorting by `(updatedAt DESC, id DESC)`, computing `X-Total-Count`, RFC 8288 `Link` (`first`, `last` using `lastOffset = total === 0 ? 0 : Math.floor((total - 1) / limit) * limit`, `next`, `prev`, preserving `since`), and returning `200 OK` `{ credential: [...], compactJwsString: [...] }` (`ob_v3p0_getopenbadgecredentialsresponse_schema.json`). |
| `POST` | `/ims/ob/v3p0/credentials` | `Obv3OAuthGuard` (`credential.upsert`) + `60 req/min` | Uses `@Req() req` (bypassing `ValidationPipe` on body) with strict Content-Type negotiation (`application/json`, `application/vc+ld+json`, `application/ld+json` → JSON object; `text/plain`, `application/vc+jwt`, `application/jwt` → Compact JWS; else `415 Unsupported Media Type`). Verifies via `VerifierService.verifyCredential(payload, { recipientIdentifier: learner.email })` (and checks `learner.learnerDid` if `recipientVerified === false`). **Rejects** `credentialType !== "AchievementCredential"` and `MALFORMED`/`INVALID_SIGNATURE`/`UNTRUSTED_ISSUER`/`REVOKED`/`SUSPENDED`/`EXPIRED`/`NOT_YET_VALID` with `422` (`Imsx_StatusInfo`); accepts `RECIPIENT_MISMATCH` storing `recipientVerified: false`. Checks Credify-issued rows first by normalized `(credentialUri, issuerId)` (`409` if older, `200 OK` without duplicating into `LearnerExternalCredential` if equal/current). Otherwise upserts `LearnerExternalCredential` enforcing `OB-30 §10` anti-downgrade (`409 Conflict` if strictly older `validFrom`) and max `500` active rows per learner. Returns `201 Created` (insert) or `200 OK` (replace) echoing the stored credential in the matched `Content-Type` (`application/json` or `text/plain`). |
| `GET` | `/ims/ob/v3p0/profile` | `Obv3OAuthGuard` (`profile.readonly`) + `120 req/min` | Returns `200 OK` OB 3.0 `Profile` JSON (`@context`, `id: learner.learnerDid ?? "${frontendOrigin}/p/${learner.username ?? learner.id}"`, `type: ["Profile"]`, `name`, `email`, optional `description`, `url`, `image`). |
| `PUT` | `/ims/ob/v3p0/profile` | `Obv3OAuthGuard` (`profile.update`) + `30 req/min` | Uses `@Req() req` (bypassing `ValidationPipe` on body so standard OB 3.0 `Profile` fields like `@context`, `givenName`, `familyName`, `phone`, `otherIdentifier` are never rejected by `forbidNonWhitelisted: true`!). Validates service-side against bundled `ob_v3p0_profile_schema.json`: rejects differing `email` with `400`, validates `name` (`1–200`), optional `description` (`<= 2000`), strict `https://` `url`/`image.id`, and optional `id` (accepting valid `did:key`/`did:web`/`did:jwk` to update `learnerDid`, or unchanged current `Profile.id`, rejecting other non-DID overrides with `400`), cleanly ignoring unsupported optional OB 3.0 fields per `§6.2.5.2`. Returns `200 OK` updated OB 3.0 `Profile`. |

3. **Isolated Learner OAuth 2.0 Server (`Obv3OAuthController`, `@Controller("ims/ob/v3p0/oauth")`, `RFC_TOLERANT_VALIDATION_PIPE` + `Obv3OAuthExceptionFilter`):**
   - `POST /ims/ob/v3p0/oauth/register` (Public, open RFC 7591 per `§7.1.1.2`, no Initial Access Token, `AuthRateLimitGuard` `10 req/hour/IP`): accepts all standard RFC 7591 + OB 3.0 `§7.1.1.2` fields (`client_name`, `client_uri`, `redirect_uris`, `logo_uri`, `tos_uri`, `policy_uri`, `software_id`, `software_version`, `contacts`, `grant_types`, `response_types`, `token_endpoint_auth_method`, `scope`, ignoring extra unknown RFC 7591 keys cleanly via `RFC_TOLERANT_VALIDATION_PIPE`). Enforces `https://` (loopback `http://` only in non-prod with `ALLOW_HTTP_DID_WEB === "true"`), strict same-hostname matching across `client_uri`/`redirect_uris`/`logo_uri`/`tos_uri`/`policy_uri`, literal IP rejection via existing `isPrivateOrReservedIp` (`ssrf-safe-http.client.ts:93` — zero DNS lookup during DCR so RFC 2606 test hosts work offline), and max `5` redirect URIs. Returns `201 Created` echoing submitted metadata plus `client_id` (`cred_obv3_cli_...`), `client_id_issued_at`, and (for confidential clients) `client_secret` + `client_secret_expires_at: 0`.
   - `GET /ims/ob/v3p0/oauth/authorize`: validates `client_id`, exact `redirect_uri`, `response_type === "code"`, scopes (subset of the 4 OB 3.0 URIs + `offline_access`), optional `code_challenge` (`S256` required when `token_endpoint_auth_method === "none"`), and `state`; redirects `302` to `${frontendOrigin}/backpack/oauth/authorize?<query>` (or error redirect `error`+`state` back to validated `redirect_uri` per `§7.1.2.2.1`).
   - `POST /ims/ob/v3p0/oauth/token` (`application/x-www-form-urlencoded` or JSON, `RFC_TOLERANT_VALIDATION_PIPE`, `AuthRateLimitGuard` `60 req/min/IP`): supports `authorization_code` and `refresh_token` grants, accepting optional `scope` on both (`§7.1.2.3` Example 23, `§7.2.1` Example 27). Authenticates confidential clients via HTTP `Basic` (`client_secret_basic` per `§7.1.2.3`) or `client_secret_post` using `timingSafeEqual` on SHA-256 hashes, verifies PKCE `S256` whenever `code_challenge` was issued, revokes `tokenFamilyId` immediately on authorization-code replay (`§7.1.2.2`) OR refresh-token reuse, and returns `{ access_token, token_type: "Bearer", expires_in: 3600, ...(hasOfflineAccess ? { refresh_token } : {}), scope }`.
   - `POST /ims/ob/v3p0/oauth/revoke` (`RFC 7009`, `RFC_TOLERANT_VALIDATION_PIPE`): validates `token_type_hint` if provided (`"access_token" | "refresh_token"`, else `400 { error: "unsupported_token_type" }` per `§7.3.2`), revokes the token family, and returns `200 OK`.
   - `Obv3OAuthGuard`: verifies `cred_obv3_at_*` hash, active expiry, `revokedAt === null`, required OB 3.0 scope, AND **`learnerProfile.deletedAt === null`**!

4. **Learner Backpack Management, Consent, Soft-Delete Cleanup & Selective Disclosure ([`LearnerBackpackController`](../../apps/backend/src/api/backpack/learner-backpack.controller.ts), `@Controller("learner")`, `LearnerJwtGuard`):**
   - **New-Learner OAuth Sign-In & Safe `returnTo` Preservation:** Allow `POST /api/learner/auth/magic-link` to accept optional `oauthClientId` + `returnTo` (strictly matching `/^\/backpack\/oauth\/authorize\?/` — zero open redirects); when `oauthClientId` matches a registered non-revoked `Obv3OAuthClient`, allow sending the magic link even for a brand-new learner with zero prior Credify credentials (still subject to IP & email rate limits), embed the validated `returnTo` query parameter directly on the emailed magic-link verification URL (`${frontendOrigin}/backpack/verify?token=...&returnTo=...`, requiring zero extra columns on `LearnerMagicLinkToken` and working cross-tab/cross-device), and update [`apps/frontend/src/app/(public)/backpack/verify/page.tsx`](../../apps/frontend/src/app/(public)/backpack/verify/page.tsx):32 to re-validate `returnTo` against `/^\/backpack\/oauth\/authorize\?/` and redirect there when present instead of hardcoding `/backpack`.
   - `GET /api/learner/oauth/authorize/context` & `POST /api/learner/oauth/authorize`: returns `Obv3AuthorizeContextDto`; on approval issues single-use 5-minute auth code and returns `{ redirectUrl }` containing **`?code=...&scope=...&state=...`** (`OB-30 §7.1.2.2`); on denial returns `{ redirectUrl }` with `error=access_denied` + `state`.
   - `GET /api/learner/oauth/grants` & `DELETE /api/learner/oauth/grants/:familyId`: list and revoke connected OB 3.0 apps.
   - `PATCH /api/learner/profile` (`UpdateLearnerProfileDto`): add optional `learnerDid?: string | null` (validated `did:key`/`did:web`/`did:jwk`).
   - `GET /api/learner/backpack`: returns `externalCredentials` + `profile.learnerDid` + `cryptosuite`, `canDeriveSelectiveDisclosure` (true ONLY for `0xd9 0x5d 0x00` base proofs), and `disclosablePointers` on every credential.
   - `DELETE /api/learner/external-credentials/:id`: soft-deletes and scrubs (`rawPayloadJson: Prisma.JsonNull`, `rawCompactJws: null`) an imported external credential.
   - `DELETE /api/learner/profile` (`LearnerBackpackService.deleteProfile`): inside the same Prisma transaction, calls `LearnerProfileRepository.softDeleteAndScrub` (scrubbing `learnerDid: null`), soft-deletes & scrubs all `LearnerExternalCredential` rows, and revokes all `Obv3OAuthToken` & `Obv3OAuthAuthorizationCode` rows!
   - `POST /api/learner/credentials/:id/derive` & `POST /api/learner/external-credentials/:id/derive`: body `DeriveSelectiveDisclosureDto` (`@IsArray() @ArrayMaxSize(50) @IsString({ each: true }) selectivePointers`); verifies learner ownership and `0xd9 0x5d 0x00` base proof, derives via `provider.deriveSelectiveDisclosure` (mapping pointer errors to `400`), and returns `200 OK` `DeriveSelectiveDisclosureResponseDto`.

5. **Org Key, Template, Credential, OpenAPI, Hygiene & DI Updates:**
   - [`OrgKeysController`](../../apps/backend/src/api/keys/org-keys.controller.ts): extend `RotateOrgKeyDto` & `ImportByokKeyDto` with `@IsOptional() @IsIn(["Ed25519", "P-256"]) algorithm?: SigningKeyAlgorithm` (default `"Ed25519"`).
   - Template & Credential DTOs (`CreateTemplateDto`, `UpdateTemplateDto`, `CreateCredentialDto`, `IssueV1CredentialDto`, `BatchCredentialItemDto`): add optional `@IsOptional() @IsIn(["eddsa-rdfc-2022", "ecdsa-sd-2023"]) cryptosuite` (`defaultCryptosuite`) and `@IsOptional() @IsArray() @ArrayMaxSize(30) @Matches(/^(\/([^/~]|~0|~1)*)+$/, { each: true }) mandatoryPointers` (`defaultMandatoryPointers`).
   - Update [`apps/backend/src/openapi/v1-openapi.builder.ts`](../../apps/backend/src/openapi/v1-openapi.builder.ts) (`BATCH_CREDENTIAL_ITEM_SCHEMA`, `IssueV1CredentialDto`, `DryRunCredentialResponseDto`, `IssuedCredentialDto`, `CredentialTemplateDto`) and regenerate [`specs/openapi/v1.openapi.json`](../../specs/openapi/v1.openapi.json) + [`sdks/sdk/src/generated/v1-openapi.ts`](../../sdks/sdk/src/generated/v1-openapi.ts).
   - Extend [`MaintenanceCleanupService`](../../libraries/server/src/domains/maintenance/maintenance-cleanup.service.ts) to purge expired `Obv3OAuthAuthorizationCode` (`expiresAt < now - 1 day`) and expired/revoked `Obv3OAuthToken` (`refreshExpiresAt < now - 7 days`), populating `obv3AuthCodesDeleted` and `obv3TokensDeleted` in `MaintenanceCleanupResultDto`.
   - Register `LearnerExternalCredentialRepository`, `Obv3OAuthRepository`, `Obv3OAuthService`, and `Obv3HostApiService` in [`libraries/server/src/server.module.ts`](../../libraries/server/src/server.module.ts); export from [`libraries/server/src/index.ts`](../../libraries/server/src/index.ts); register `Obv3HostApiController` and `Obv3OAuthController` in [`apps/backend/src/app.module.ts`](../../apps/backend/src/app.module.ts).

### 4.4 Frontend UI (`libraries/react-shared` & `apps/frontend`) & MIT SDKs (`sdks/*`)

1. **`libraries/react-shared` (`AGPL-3.0`, native UI only):**
   - Add learner hooks/mutations (`useObv3OAuthGrants`, `revokeObv3OAuthGrant`, `fetchObv3AuthorizeContext`, `submitObv3AuthorizeDecision`, `deriveSelectiveDisclosureCredential`, `deleteExternalCredential`) and extend key rotation/import + template/credential mutations with `algorithm`, `cryptosuite`, and `mandatoryPointers`.
2. **`apps/frontend` (`AGPL-3.0`, owned native UI primitives only — zero third-party UI kits):**
   - **New OAuth Consent Route (`apps/frontend/src/app/(public)/backpack/oauth/authorize/page.tsx`):** Shows requesting OB 3.0 client name/origin/logo, human-readable scope descriptions (including offline refresh access), and **Approve / Deny** actions; integrates with magic-link login preserving validated `returnTo` query params for both existing and brand-new learners.
   - **Learner Backpack (`apps/frontend/src/app/(public)/backpack/`):**
     - **"Imported External Credentials"** section (issuer name, `"External issuer"` badge, `"Verified email"` vs `"External email"` badge, delete button).
     - **"Connected OB 3.0 Apps"** section (client name, granted scopes, last-used timestamp, **Revoke Access** button).
     - Optional **Learner DID** (`did:key` / `did:web` / `did:jwk`) field in Backpack Profile settings.
     - **"Share Redacted Copy"** modal rendered strictly when `canDeriveSelectiveDisclosure === true`: lists server-provided `disclosablePointers` checkboxes, calls `POST /api/learner/.../derive`, and lets the learner copy or download the derived JSON-LD credential.
   - **Issuer Settings (`/settings` Keys) & Template Studio (`/templates`):**
     - Keys panel: badges by algorithm (`Ed25519` default + optional `P-256` for selective disclosure) with rotate/import controls supporting `"Ed25519" | "P-256"`.
     - Template Studio: opt-in **"Selective Disclosure (`ecdsa-sd-2023`)"** toggle and optional extra mandatory JSON Pointers input.
   - **Public Verifier ([`apps/frontend/src/app/(public)/verify/page.tsx`](../../apps/frontend/src/app/(public)/verify/page.tsx)):** Display `"Selective Disclosure (ecdsa-sd-2023)"` badge (derived vs base) and revealed-statement count when `result.selectiveDisclosure` is present.
3. **MIT Public SDKs (`sdks/sdk` & `sdks/react-verify`, `CONSTITUTION.md` Law #2 — zero AGPL imports, zero `cborg`, preserving `< 15 KB` gzipped budgets):**
   - [`sdks/sdk/src/client.ts`](../../sdks/sdk/src/client.ts) & [`sdks/sdk/src/index.ts`](../../sdks/sdk/src/index.ts): add optional `cryptosuite`, `mandatoryPointers`, `defaultCryptosuite`, `defaultMandatoryPointers` on credential/template types, add `cryptosuite` and `selectiveDisclosure` on `VerificationResult`, and regenerate `sdks/sdk/src/generated/v1-openapi.ts`.
   - [`sdks/react-verify/src/index.tsx`](../../sdks/react-verify/src/index.tsx): propagate `cryptosuite` and `selectiveDisclosure` on both `credentialId` and `credentialJson` branches of `useCredentialVerification`, and render a compact `"Selective Disclosure"` pill inside `<CredentialVerifier />` when `selectiveDisclosure?.isDerivedProof` is true (`< 15 KB` gzipped).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **`ecdsa-sd-2023` `hmacKey` Non-Exposure Boundary (W3C `§3.6.5`):** Base proofs (`0xd9 0x5d 0x00`) NEVER appear on any unauthenticated public endpoint or baked public artifact (`publicSignedPayloadJson` mandatory-only derived proof is served instead). `VerifierService` Step 3 skips automatic `1EdTechCredentialRefresh` on `0xd9 0x5d 0x01` derived proofs while still verifying live Step 4 Bitstring revocation. GDPR erasure re-signs `ecdsa-sd-2023` credentials with a fresh `hmacKey` and fresh ephemeral key.
- **Strict Learner vs. Issuer OAuth Isolation:** `Obv3OAuth*` tables, `cred_obv3_*` token prefixes, and `Obv3OAuthGuard` (checking `learnerProfile.deletedAt === null`) are completely isolated from `McpOAuth*` / `cred_mcp_*` / `ApiKey`.
- **RFC 7591 Dynamic Client Registration Hardening (`OB-30 §7.1.1.2`):** Open registration (no Initial Access Token) is protected by IP rate limiting (`10 req/hour/IP`), `https://`-only URLs (loopback only in non-prod with `ALLOW_HTTP_DID_WEB === "true"`), strict same-hostname matching across `client_uri`/`redirect_uris`/`logo_uri`/`tos_uri`/`policy_uri`, literal private IP rejection via `isPrivateOrReservedIp`, and max `5` redirect URIs.
- **OAuth 2.0 Code-Replay & Refresh-Rotation Revocation:** Authorization codes are single-use (`usedAt`), 5-minute TTL, bound to `(clientId, redirectUri, codeChallenge)`, with `tokenFamilyId` revocation on code replay (`§7.1.2.2`). Refresh tokens rotate per use with reuse detection revoking the entire `familyId`. All secrets/codes/tokens are SHA-256 hashed and compared via `crypto.timingSafeEqual`.
- **Account-Takeover & Soft-Delete Scrubbing:** `PUT /ims/ob/v3p0/profile` strictly rejects email changes (`400`); `DELETE /api/learner/profile` scrubs `learnerDid: null`, soft-deletes & scrubs `LearnerExternalCredential`, and revokes all `Obv3OAuth*` tokens/codes atomically; magic-link `returnTo` is strictly validated against `/^\/backpack\/oauth\/authorize\?/`.
- **CBOR & Pointer DoS Hardening (`ecdsa-sd-2023`):** Decode CBOR with `{ useMaps: true, rejectDuplicateMapKeys: true }`, reject all CBOR tags, cap `proofValue` decoded bytes at `<= 64 KB`, cap `signatures` at `<= 256`, cap `selectivePointers` at `<= 50`, and forbid `/__proto__`, `/constructor`, `/prototype`, `/proof`, `/@context` with `Object.hasOwn`.
- **Multi-Algorithm Key Isolation & KMS Parity:** `P-256` keys are envelope-encrypted through the pluggable `KmsProvider` (zero plaintext keys in DB — Law #4 & Law #9), guarded by `organization_keys_single_active_per_alg_idx`, and isolated from `KeyLifecyclePort.onSigningKeyChanged` (`Ed25519`-only).
- **Dual-License Boundary (`CONSTITUTION.md` Law #2):** `sdks/sdk` and `sdks/react-verify` remain 100% MIT TypeScript with zero AGPL imports, zero `cborg`, and `< 15 KB` gzipped bundle budgets.

---

## 6. Acceptance Criteria

- `AC-1`: Migration `f028_obv3_host_oauth_and_ecdsa_sd` applies cleanly (`db:generate` + `db:migrate`), replacing `organization_keys_single_active_idx` with `organization_keys_single_active_per_alg_idx`, adding `LearnerExternalCredential` (with partial active unique index `WHERE "deleted_at" IS NULL`), `Obv3OAuthClient` (`softwareId`, `softwareVersion`, `contacts`), `Obv3OAuthAuthorizationCode` (`tokenFamilyId`), `Obv3OAuthToken`, `LearnerProfile.learnerDid`, `CredentialTemplate.defaultCryptosuite`/`defaultMandatoryPointersJson`, and `IssuedCredential.cryptosuite`/`mandatoryPointersJson`/`publicSignedPayloadJson`, with all 4 new models in `SENSITIVE_PRISMA_MODELS` (`scripts/repo-check.mjs`).
- `AC-2`: `GET /ims/ob/v3p0/discovery` passes `Ajv2019` validation against bundled `ob_v3p0_servicedescriptiondocument_schema.json` (`OAuth2ACG`, required `info` fields, all 4 OB 3.0 scopes + `offline_access`); `/ims/ob/v3p0/*` is excluded from `/api` prefix, uses cookie-free CORS (`GET, POST, PUT, DELETE, OPTIONS` + `X-Total-Count, Link`), and emits `Imsx_StatusInfo` errors (including `405`, `409`, `415`, `500`, `503` + `Retry-After`).
- `AC-3`: Isolated Learner OAuth 2.0 flow (`POST /register` with `RFC_TOLERANT_VALIDATION_PIPE` + `isPrivateOrReservedIp` → `GET /authorize` → `/backpack/oauth/authorize` consent supporting both existing and new learners with safe `returnTo` → redirect with `?code=...&scope=...&state=...` → `POST /token` supporting `client_secret_basic`/`client_secret_post`/`PKCE S256`/`offline_access`, code-replay & refresh-reuse family revocation → `POST /revoke` returning `unsupported_token_type` on invalid hint) works end-to-end with zero cross-acceptance against `McpOAuth*` or `/api/v1/*`.
- `AC-4`: `GET /ims/ob/v3p0/credentials` passes `ob_v3p0_getopenbadgecredentialsresponse_schema.json` with deduplicated union, `X-Total-Count`, `Link` (`first`/`last`/`next`/`prev`), and `since` filtering; `POST /ims/ob/v3p0/credentials` negotiates `application/json`, `application/vc+ld+json`, `application/ld+json`, and `text/plain` (`415` otherwise), rejects `EndorsementCredential` and invalid/revoked/expired credentials with `422`, deduplicates against Credify-issued rows, allows clean soft-delete re-import without `P2002`, enforces `OB-30 §10` anti-downgrade (`201`/`200`/`409`), and caps imports at `500`.
- `AC-5`: `GET /ims/ob/v3p0/profile` emits OB 3.0 `Profile`; `PUT /ims/ob/v3p0/profile` validates via `ob_v3p0_profile_schema.json` without `forbidNonWhitelisted` rejection on extra OB 3.0 fields, updates mutable fields and valid DID `learnerDid`, and strictly rejects email changes (`400`); `DELETE /api/learner/profile` scrubs `learnerDid: null`, scrubs/soft-deletes `LearnerExternalCredential`, and revokes all `Obv3OAuth*` codes/tokens atomically.
- `AC-6`: Multi-algorithm `SigningKeyService` (`ensureOrganizationHasActiveKey`, `getActiveSigningMaterial`, `rotateKey`, `importByokKey`, `revokeKey`) manages `Ed25519` and `P-256` independently per `(organizationId, algorithm)` via `KmsProvider`, preserves `publicKeyJwk.y` for `P-256`, gates `KeyLifecyclePort.onSigningKeyChanged` strictly to `Ed25519`, and publishes both Multikeys in `did.json`.
- `AC-7`: Pure-ESM W3C `ecdsa-sd-2023` (`cborg` JS `Map` `compressedLabelMap` `c14n<N>` → 32-byte HMAC digest, tag rejection, `selectPaths` prototype guardrails) and `ecdsa-rdfc-2019` (`z` + 64-byte `ieee-p1363` + `SHA-256`) pass official W3C Data Integrity ECDSA `v1.0` Appendix `A.1` & `A.7` test vectors offline; `publicSignedPayloadJson` (`0xd9 0x5d 0x01`) is served on all public endpoints/baked artifacts (zero `hmacKey` leak!); live `PATCH`, batch (`StoredBatchItemV2`), and GDPR erasure preserve/re-sign `ecdsa-sd-2023` with fresh `hmacKey` + regenerated `publicSignedPayloadJson`; `VerifierService` verifies `ecdsa-sd-2023` base/derived proofs (skipping Step 3 refresh on derived proofs while running Step 4 live Bitstring revocation including `ecdsa-rdfc-2019` status lists).
- `AC-8`: `/backpack/oauth/authorize`, Backpack UI (Imported External Credentials, Connected OB 3.0 Apps, Learner DID, Selective Disclosure Share Redacted Copy modal gated by `canDeriveSelectiveDisclosure`), Org Keys P-256 UI, Template Studio `ecdsa-sd-2023` toggle, `/verify` selective-disclosure badge, regenerated `specs/openapi/v1.openapi.json` & `sdks/sdk/src/generated/v1-openapi.ts`, and MIT `@credify/sdk` & `@credify/react-verify` pass all unit/E2E tests and `< 15 KB` gzipped bundle budgets with zero AGPL imports.
- `AC-9`: `pnpm run verify`, `pnpm run test:e2e`, `pnpm run test:e2e:browser`, and `node scripts/check-obv3-upstream-drift.mjs` (10 contexts + 7 schemas) pass with zero errors, and `MaintenanceCleanupService` purges expired `Obv3OAuth*` codes and tokens (`obv3AuthCodesDeleted`, `obv3TokensDeleted`).

---

## 7. Verification Plan

```bash
# 1. Install cborg in @credify/server, generate Prisma client & apply migration
pnpm install
pnpm run db:generate
pnpm run db:migrate

# 2. Regenerate OpenAPI spec & MIT SDK generated types
pnpm --filter @credify/backend build && pnpm --filter @credify/backend run openapi:export
pnpm --filter @credify/sdk run openapi:types

# 3. Unit tests (W3C Appendix A.1/A.7 ecdsa-sd-2023 & ecdsa-rdfc-2019 vectors, P-256 Multikey, Obv3OAuth, Obv3HostApi SDD/credentials Ajv schemas, Backpack, UI & MIT SDKs)
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-verify test

# 4. Full monorepo constitutional, MIT boundary, lint, format, typecheck, test & build gate
pnpm run verify

# 5. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites (OB 3.0 §6/§7 OAuth + upsertCredential + ecdsa-sd-2023 public/holder boundary & derive/verify) & Playwright browser E2E
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser

# 6. Upstream OB 3.0 context & schema manifest alignment check (all 10 contexts + 7 schemas)
node scripts/check-obv3-upstream-drift.mjs
```
