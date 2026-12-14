---
id: F026
title: Open Badges 3.0 Lifecycle Refresh (awardedDate, validFrom, 1EdTechCredentialRefresh), credentialSchema & Full §9.1/§9.3 Verifier Parity
milestone: M5
wedge: W1 / Core
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F025]
---

# F026 — Open Badges 3.0 Lifecycle Refresh, `credentialSchema` & Full `§9.1` / `§9.3` Verifier Parity

> **Sequential Implementation Prerequisite:** `F026` depends on [`F025`](./F025-obv3-core-conformance-baking-and-validator-gate.md) (`obv3-schemas/`, `ajv`/`ajv-formats`, `obv3-spec-manifest.json`, `scripts/check-obv3-upstream-drift.mjs`, and `F025`'s `OB-30 §5.2` / `§5.3` fixes). `F025` MUST be implemented and `verified` before `F026` implementation begins.

## 1. Objective & Market Link

Complete Credify's end-to-end **Open Badges 3.0 (`v1.4.5`)** lifecycle and verification compliance (`Wedge #1` & `Core`) on top of [`F025`](./F025-obv3-core-conformance-baking-and-validator-gate.md), aligning Credify's live post-issuance `PATCH` updates and public verifier with **OB-30 `§5.3`, `§8.2`, `§8.3`, `§8.5`, `§9.1`, `§9.3`, `§10`, `§11`**, **1EdTech Credential Refresh Service (`VCCR v1.0`)**, **1EdTech JSON Schema Validator 2019 (`VCCS v1.0`)**, and **W3C Bitstring Status List `v1.0`**:

1. **Standards-Native Live `PATCH` Versioning & Refresh (`OB-30 §B.1.2`, `§10`, `§11`, `VCCR v1.0`):**
   - Always emit `https://purl.imsglobal.org/spec/ob/v3p0/extensions.json` in `@context`, `credentialSchema` (`1EdTechJsonSchemaValidator2019`), `refreshService` (single object `{ id: credentialUri, type: "1EdTechCredentialRefresh" }`), and `awardedDate` (preserving original award timestamp).
   - Keep `validFrom = issuedAt` on initial issuance (`revision = 1`) and bump `validFrom` monotonically (clamped safely below `expiresAt` so `validFrom < validUntil` always holds, and guarded against same-ms `NOT_YET_VALID` flakes) on live `PATCH` and GDPR DSAR erasure while keeping `awardedDate` frozen at original `issuedAt` — so external wallets and verifiers holding an earlier baked PNG/SVG or JSON copy automatically discover and trust the latest revision per `OB-30 §10`.
2. **Full `OB-30 §9.1` Verification Pipeline & External Interoperability (`VerifierService`):**
   - Enforce **offline JSON Schema conformance** (`1EdTechJsonSchemaValidator2019` via precompiled bundled Draft `2019-09` schemas covering both VC `2.0` and legacy VC `1.1` OB 3.0 credentials; never compiling untrusted remote schemas) plus mandatory `credentialSubject.id` or `credentialSubject.identifier` presence (`§9.1` step 1).
   - Support **multi-format cryptographic verification** (`§8.2` / `§8.3` / `§8.5`) with zero new npm dependencies: `DataIntegrityProof` (`eddsa-rdfc-2022`, `eddsa-jcs-2022`), **`VC-JWT` Compact JWS** (`RS256`, `ES256`, `EdDSA` via already-installed `jose`, including baked PNG `openbadgecredential` JWS and baked SVG `<openbadges:credential verify="..." />`), `did:web`, `did:key` (`Ed25519` + `P-256`), `did:jwk`, and HTTPS Profile / JWK / JWKS / Multikey URLs with **strict bidirectional issuer↔key trust binding** via `SsrfSafeHttpClient`.
   - Execute **automatic single refresh** (`1EdTechCredentialRefresh`, `§9.1` step 3) strictly *after* initial proof verification (local in-process short-circuit for Credify platform and verified custom domains or SSRF-safe HTTPS fetch for external issuers, verifying `(id, issuer.id)` equality and non-downgrade `validFrom`, with graceful fallback to the original verified credential on refresh failure and an opt-out `skipRefresh` flag).
   - Upgrade **W3C Bitstring Status List v1.0** verification to check `statusPurpose` matching (`revocation` → `REVOKED`, `suspension` → `SUSPENDED`, `message` → `statusMessage`), status list `id` + type + `validFrom`/`validUntil` window, `VC-JWT` and `DataIntegrityProof` status list credentials, and `statusSize > 1` + `statusMessage` decoding, alongside **`validFrom` / `issuanceDate` not-yet-valid checks** (`NOT_YET_VALID`) and VC 1.1 `expirationDate` support (`§9.1` step 4).
3. **Optional Recipient Verification (`OB-30 §9.3`), `/verify` UX & MIT SDK Parity:**
   - Allow verifiers to pass optional `recipientIdentifier` (email / DID / identifier) + `recipientIdentifierType` to `POST /api/verify` and `POST /api/verify/file`, failing closed with `status: "RECIPIENT_MISMATCH"` (`valid: false`, `recipientVerified: false`) when an explicitly provided identifier does not match (`recipientVerified: null` when omitted).
   - Update `/verify` UI (VC-JWT paste support, optional recipient email/DID verification field, `NOT_YET_VALID` / `SUSPENDED` / `RECIPIENT_MISMATCH` badges, refreshed credential banner, `statusMessage` display) and sync MIT-licensed `@credify/sdk` and `@credify/react-verify` types, hooks, and badges (`CONSTITUTION.md` Law #2).

---

## 2. Explicit Non-Goals

- Adding issuer-side credential suspension (`SUSPENDED` Prisma enum, `SUSPENSION` `StatusList` shards, `POST /credentials/:id/suspend`) — `F026` stays **zero-migration** on the issuer side (preserving OB 3.0's single-object `credentialStatus` schema for permanent `REVOKED`) while supporting full Bitstring `suspension` and `message` verification on external credentials.
- Verifying embedded `EndorsementCredential`s (`OB-30 §9.2`, `endorsement` / `endorsementJwt`), implementing `ecdsa-sd-2023` selective disclosure, adding TrustEd Credentials 1.0 profile fields (`alignment`, `credits`, `achievementType`, `result`), or implementing OB 3.0 Host/Wallet REST API (`/ims/ob/v3p0/*`) — explicitly scoped to **`F027`**.
- Fetching or compiling untrusted third-party JSON Schema URLs at runtime in `Ajv` (security boundary against ReDoS and SSRF — runtime schema validation is strictly offline against bundled 1EdTech OB 3.0 schemas).
- Modifying Prisma schema or adding database migrations (`None` required for `F026`).
- Issuing `VC-JWT` credentials from Credify (Credify continues issuing `eddsa-rdfc-2022` `DataIntegrityProof` credentials; `F026` adds **verification** of external `VC-JWT` OB 3.0 credentials).
- Modifying `specs/openapi/v1.openapi.json` (confirmed: `/api/verify*` is outside `/api/v1/*`, and `IssuedCredentialDto.signedPayloadJson` / `DryRunCredentialResponseDto.previewPayloadJson` are already `{ type: "object", additionalProperties: true }`).
- Modifying private `credify-cloud-infra` Terraform or Compose files.

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

- Existing `IssuedCredential.issuedAt` remains the immutable original award timestamp (`awardedDate`).
- Existing `IssuedCredential.signedPayloadJson` stores the active signed `validFrom` timestamp.
- **Explicit `select` Projection Update (`CONSTITUTION.md` Law #4):** Add `signedPayloadJson: true` (non-secret public JSON-LD payload) to `PrivacyDsarService.eraseRecipientData`'s `issuedCredential.findMany` `select` projection in [`libraries/server/src/domains/governance/privacy-dsar.service.ts`](../../libraries/server/src/domains/governance/privacy-dsar.service.ts) (lines 397–413) so DSAR erasure can read the previous `validFrom` timestamp when computing the monotonic re-sign timestamp (updating the mock credential in [`privacy-dsar.service.spec.ts`](../../libraries/server/src/domains/governance/privacy-dsar.service.spec.ts)). All other `IssuedCredential` and `StatusList` (`purpose: REVOCATION`) `select` projections remain unchanged (`CONSTITUTION.md` Law #4 & Law #5).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared AGPL Contracts (`@credify/helpers`)

Update [`libraries/helpers/src/contracts/credentials.contracts.ts`](../../libraries/helpers/src/contracts/credentials.contracts.ts):

- Extend `VerificationStatusKey`:
  ```ts
  export type VerificationStatusKey =
    | "VALID"
    | "REVOKED"
    | "SUSPENDED"
    | "EXPIRED"
    | "NOT_YET_VALID"
    | "RECIPIENT_MISMATCH"
    | "INVALID_SIGNATURE"
    | "UNTRUSTED_ISSUER"
    | "MALFORMED";
  ```
- Extend `VerificationResultDto` with backward-compatible optional/nullable fields:
  ```ts
  export interface VerificationResultDto {
    valid: boolean;
    status: VerificationStatusKey;
    standardType: string | null;
    issuerDid: string | null;
    subjectName: string | null;
    achievementName: string | null;
    issuedAt: string | null;
    awardedAt?: string | null;
    expiresAt: string | null;
    revokedAt: string | null;
    revocationReason: string | null;
    statusMessage?: string | null;
    refreshed?: boolean;
    originalValidFrom?: string | null;
    recipientVerified?: boolean | null;
    proofFormat?: "DATA_INTEGRITY" | "VC_JWT" | null;
    checks: Array<{ name: string; passed: boolean; detail: string }>;
  }
  ```

### 4.2 Credential Standard Provider, Manager & Issuance Payload Updates (`OB-30 §5.1`, `§10`, `§11`)

1. **Pluggable Provider Interface & Manager ([`credential-standard-provider.interface.ts`](../../libraries/server/src/providers/credentials/credential-standard-provider.interface.ts), [`credential-standard.manager.ts`](../../libraries/server/src/providers/credentials/credential-standard.manager.ts), Law #9):**
   - `CredentialSubjectInput`: add optional `awardedAt?: Date` (defaults to `issuedAt` when omitted).
   - `CredentialSignRequest`: add optional `refreshServiceUrl?: string`.
   - Define `VerificationKeyReference` explicitly:
     ```ts
     export interface VerificationKeyReference {
       verificationMethodId?: string;
       issuerId: string | null;
       inlineJwk?: Record<string, unknown>;
       expectedAlg?: "RS256" | "ES256" | "EdDSA";
     }
     ```
   - `CredentialVerificationInput`:
     - Widen `payload` type to `Record<string, unknown> | string` (JSON-LD object or Compact JWS string).
     - Keep `resolveVerificationMethod` for backward compatibility with existing unit tests, and add optional `resolvePublicKey?: (keyRef: VerificationKeyReference) => Promise<ResolvedVerificationMethod | null>` (used by `VerifierService` via `VerificationKeyResolverService` for `did:web`, `did:key`, `did:jwk`, and HTTPS Profile/JWK/JWKS/Multikey URLs with bidirectional trust binding).
   - `CredentialVerificationOutput`:
     - Add `notYetValid: boolean` (alongside `expired: boolean`).
     - Add `proofFormat: "DATA_INTEGRITY" | "VC_JWT" | null`.
     - Add `normalizedPayload?: Record<string, unknown>`.
   - Add `NormalizedCredentialPayload`:
     ```ts
     export interface NormalizedCredentialPayload {
       normalizedPayload: Record<string, unknown>;
       proofFormat: "DATA_INTEGRITY" | "VC_JWT";
       checks: CredentialVerificationCheck[];
       malformedReason?: string;
     }
     ```
   - Update `CredentialStandardProvider`:
     - `supportsPayload(payload: Record<string, unknown> | string): boolean`
     - Optional `normalizePayload?(payload: Record<string, unknown> | string): NormalizedCredentialPayload` (so `VerifierService` extracts the unwrapped credential object and checks outer JWT claim consistency strictly via the provider interface — zero format-specific JWT branching in `VerifierService` per `CONSTITUTION.md` Law #9).
     - Optional `validateConformance?(payload: Record<string, unknown>): { valid: boolean; checks: CredentialVerificationCheck[] }`.
   - Update `CredentialStandardManager.detectProvider(payload: Record<string, unknown> | string): CredentialStandardProvider | null` in [`credential-standard.manager.ts`](../../libraries/server/src/providers/credentials/credential-standard.manager.ts).

2. **`OpenBadgesV3Provider.sign` ([`open-badges-v3.provider.ts`](../../libraries/server/src/providers/credentials/open-badges-v3.provider.ts)):**
   - `@context`: always emit the ordered 3-element array:
     ```json
     [
       "https://www.w3.org/ns/credentials/v2",
       "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
       "https://purl.imsglobal.org/spec/ob/v3p0/extensions.json"
     ]
     ```
   - `awardedDate`: `(request.subject.awardedAt ?? request.subject.issuedAt).toISOString()`
   - `validFrom`: `request.subject.issuedAt.toISOString()`
   - `credentialSchema`:
     ```json
     [
       {
         "id": "https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential_schema.json",
         "type": "1EdTechJsonSchemaValidator2019"
       }
     ]
     ```
   - `refreshService` (when `request.refreshServiceUrl` is provided — always populated with `credentialUri` on Credify issuance, live `PATCH`, GDPR erasure, and dry-run preview):
     ```json
     {
       "id": "<credentialUri>",
       "type": "1EdTechCredentialRefresh"
     }
     ```
     (Single object matching verbatim `ob_v3p0_achievementcredential_schema.json`'s `$ref: "#/$defs/RefreshService"`.)

3. **Bounded Monotonic `validFrom` & Immutable `awardedDate` Across All 4 Issuance/Update Sites:**
   - Add a shared helper `computeNextMonotonicValidFrom(input: { previousValidFrom: Date; expiresAt: Date | null; nowMs?: number }): Promise<Date>` (used by `patchCredential` and `eraseRecipientData`):
     1. Compute `candidateMs = Math.max(nowMs, previousValidFrom.getTime() + 1)`.
     2. **Expired-credential clamp:** If `expiresAt` is non-null and `candidateMs >= expiresAt.getTime()`, clamp strictly below `expiresAt` (`previousValidFrom.getTime() < expiresAt.getTime() - 1 ? Math.min(candidateMs, expiresAt.getTime() - 1) : previousValidFrom.getTime()`) so `validFrom < validUntil` always holds when re-signing an already-expired credential (required for GDPR erasure which must never fail on expired credentials, and for live `PATCH` when `expiresAt` is not being extended).
     3. **Same-millisecond `NOT_YET_VALID` flake guard:** If the computed `nextValidFromMs > Date.now()` and `nextValidFromMs - Date.now() <= 50` (e.g., rapid consecutive `PATCH` calls within the same millisecond), `await` until `Date.now() >= nextValidFromMs` before signing so immediate post-`PATCH` verification never spuriously returns `NOT_YET_VALID`.
   - [`CredentialsService.issueDirectCredentialWithMeta`](../../libraries/server/src/domains/credentials/credentials.service.ts): `awardedAt: historical.issuedAt`, `issuedAt: historical.issuedAt`, `refreshServiceUrl: credentialUri`.
   - [`CredentialsService.patchCredential`](../../libraries/server/src/domains/credentials/credentials.service.ts): read `prevValidFrom` from `existing.signedPayloadJson.validFrom` (fallback `existing.issuedAt`). If caller explicitly supplies a new `dto.expiresAt` whose timestamp is `<= Math.max(Date.now(), prevValidFrom.getTime() + 1)`, reject with `400 BadRequestException` ("Expiration timestamp must be after credential validFrom."). Otherwise compute `nextValidFrom = await computeNextMonotonicValidFrom({ previousValidFrom: prevValidFrom, expiresAt: nextExpiresAt })`, and pass `awardedAt: existing.issuedAt`, `issuedAt: nextValidFrom`, `refreshServiceUrl: credentialUri`.
   - [`PrivacyDsarService.eraseRecipientData`](../../libraries/server/src/domains/governance/privacy-dsar.service.ts): read `prevValidFrom` from `cred.signedPayloadJson.validFrom` (fallback `cred.issuedAt`), compute `nextValidFrom = await computeNextMonotonicValidFrom({ previousValidFrom: prevValidFrom, expiresAt: cred.expiresAt })`, and pass `awardedAt: cred.issuedAt`, `issuedAt: nextValidFrom`, `refreshServiceUrl: credentialUri` so cached copies refresh to the redacted payload without ever failing on expired credentials.
   - [`B2bCredentialsService.dryRunCredential`](../../libraries/server/src/domains/b2b/b2b-credentials.service.ts): align `previewPayloadJson` with the exact 3 `@context` entries, `awardedDate`, `validFrom`, `credentialSchema`, `refreshService`, placeholder `credentialSubject.identifier` (`IdentityObject` for `dto.recipientEmail`), and default `criteria: { narrative }` fallback (matching `OpenBadgesV3Provider.sign`) so dry-run previews pass `validateConformance` cleanly.

### 4.3 Bundled VC `1.1` / Status / OB 3.0 Contexts & Schemas + Offline Schema Conformance (`OB-30 §9.1` Step 1)

1. **Additional Bundled Static Assets (100% Live `200 OK` Upstream URLs, Tracked by `F025` Drift Canary):**
   - Context files added under `libraries/server/src/providers/credentials/obv3-contexts/` and registered in [`offline-context-loader.ts`](../../libraries/server/src/providers/credentials/offline-context-loader.ts) (bringing total bundled contexts from 6 to **10**; update `expect(urls).toHaveLength(10)` in [`open-badges-v3.provider.spec.ts`](../../libraries/server/src/providers/credentials/open-badges-v3.provider.spec.ts) line 37):
     - `w3c-credentials-v1.json` — `W3C_VC_V1_CONTEXT_URL = "https://www.w3.org/2018/credentials/v1"` (`200 OK`, 7,687 B)
     - `w3c-credentials-status-v1.json` — `W3C_VC_STATUS_V1_CONTEXT_URL = "https://www.w3.org/ns/credentials/status/v1"` (`200 OK`, 2,022 B — required for VC `1.1` + `BitstringStatusListEntry` under `jsonld` `safe: true`!)
     - `obv3-context-3.0.2.json` — `OBV3_CONTEXT_3_0_2_URL = "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.2.json"` (`200 OK`, 13,956 B — external OB 3.0.2 VC `1.1`/`2.0` interoperability)
     - `obv3-context-unversioned.json` — `OBV3_CONTEXT_UNVERSIONED_URL = "https://purl.imsglobal.org/spec/ob/v3p0/context.json"` (`200 OK`, 14,883 B — external OB 3.0 unversioned context interoperability)
   - Schema file added verbatim under `libraries/server/src/providers/credentials/obv3-schemas/`:
     - `ob_v3p0_anyachievementcredential_schema.json` — `"https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_anyachievementcredential_schema.json"` (`200 OK`, 163,000 B; self-contained Draft `2019-09` schema containing `anyOf[0]` = VC `1.1` `AchievementCredentialv1p1`, `anyOf[1]` = VC `2.0` `AchievementCredential`, and shared `$defs`).
     - *(Do NOT vendor or register `*-jsonschema1.json` URLs in `obv3-spec-manifest.json` — live 1EdTech `purl.imsglobal.org` returns HTTP `404` for `*-jsonschema1.json`.)*
   - Register all 5 newly vendored `200 OK` files in `obv3-spec-manifest.json` so `node scripts/check-obv3-upstream-drift.mjs` monitors them weekly automatically.

2. **Offline `Obv3SchemaValidator` (`libraries/server/src/providers/credentials/obv3-schema-validator.util.ts`):**
   - Pre-compiles bundled Draft `2019-09` schemas once at module load via `Ajv2019({ strict: false, allErrors: true })` + `addFormats` (reusing `F025`'s `ajv`/`ajv-formats`; zero runtime network fetches).
   - **Strict Issuance Mode vs. Verifier Mode (resolving W3C VC 2.0 array `credentialStatus` / `refreshService` interoperability):**
     - **Strict issuance validator (`validateStrictIssuanceSchema`):** compiles the **unmodified verbatim** `ob_v3p0_achievementcredential_schema.json` (used in `obv3-conformance.spec.ts` to guarantee Credify's own emitted credentials match 1EdTech's strict single-object `credentialStatus` & `refreshService` schema 100% verbatim).
     - **Verifier-mode validators (`validateForVerifier`):** clone the parsed JSON schema objects in memory before compiling with `Ajv2019`, widening **only** `properties.credentialStatus` and `properties.refreshService` (in `ob_v3p0_achievementcredential_schema.json` and both `anyOf[0]`/`anyOf[1]` branches of `ob_v3p0_anyachievementcredential_schema.json`) from `{ "$ref": "#/$defs/..." }` to `{ "oneOf": [{ "$ref": "#/$defs/..." }, { "type": "array", "items": { "$ref": "#/$defs/..." }, "minItems": 1 }] }`. Every element is still strictly validated against `#/$defs/CredentialStatus` / `#/$defs/RefreshService` while allowing W3C VC 2.0 external credentials carrying multi-entry `credentialStatus: [revocationEntry, suspensionEntry]` or array `refreshService` to pass Step 1 and reach Steps 3–4.
     - Derive the VC `1.1`-specific verifier validator programmatically in memory from `{ $schema: anySchema.$schema, $defs: anySchema.$defs, ...relaxedAnyOf0 }` (zero extra 404 schema files on disk!).
   - Maps official 1EdTech schema URIs offline:
     - `.../ob_v3p0_achievementcredential_schema.json` (and `...-achievementcredential-jsonschema1.json`) → verifier VC `2.0` `AchievementCredential` validator
     - `.../ob_v3p0_anyachievementcredential_schema.json` (and `...-anyachievementcredential-jsonschema1.json`) → verifier `AnyAchievementCredential` validator
     - `.../ob_v3p0_achievementcredentialv1p1-jsonschema1.json` (and `.../ob_v3p0_achievementcredentialv1p1_schema.json`) → programmatic verifier VC `1.1` `AchievementCredentialv1p1` validator
   - `OpenBadgesV3Provider.validateConformance(payload)` implements `OB-30 §9.1` step 1:
     1. If `credentialSchema` includes entries with `type === "1EdTechJsonSchemaValidator2019"`, validate against every matching bundled verifier validator (failing with `schema_validation` `passed: false` → `MALFORMED` on errors). If an entry references an unbundled third-party schema URI, validate against `AnyAchievementCredential` offline and record a passing informational check noting the external custom schema URI was not fetched remotely. If `credentialSchema` is absent, validate structural conformance against `AnyAchievementCredential` offline.
     2. Assert `credentialSubject` has a non-empty string `id` **and/or** a non-empty `identifier` array (`OB-30 §9.1` step 1; fails `subject_identification` → `MALFORMED` if neither is present).
   - Update `OpenBadgesV3Provider.supportsPayload` to explicitly recognize **both** `"OpenBadgeCredential"` and `"AchievementCredential"` (`OB-30 §9.1`), as well as Compact JWS strings whose decoded payload (`vc ?? payload`) matches OB 3.0.

### 4.4 Multi-Format Proofs (`VC-JWT` + `DataIntegrityProof`), Bidirectional Trust Key Resolution (`§8.5`) & Baked JWS Extraction

1. **Key & DID Resolution with Strict Bidirectional Issuer↔Key Trust Binding (`libraries/server/src/domains/verifier/verification-key-resolver.service.ts`):**
   - **Invariant:** A verification key is **never** trusted solely because a fetched document claims `"controller": "<issuerId>"`. Resolution MUST originate from, or be explicitly authorized by, `issuerId`:
   - **`did:web` issuer:** Resolve exclusively from `issuerId`'s DID Document (local in-process via `DidService.resolveLocalDidDocumentByDidUri` first, else HTTPS via `SsrfSafeHttpClient` with `{ allowHttp: false, allowPrivateIp: false }`, keeping `didWebToDocumentUrl` re-exported from `verifier.service.ts` and `libraries/server/src/index.ts` for backward compatibility). Enforce `assertionMethod` authorization (exact ID or matching `#fragment`), non-revoked status, and `vm.controller === issuerId` (or DID document `id`). NEVER fetch an arbitrary external `https://` key URL for a `did:web` issuer unless that exact URI appears in the issuer's DID Document `assertionMethod` / `verificationMethod`.
   - **`did:key` issuer:** Pure offline resolution (zero network calls) decoding multibase `z...` base58btc from `issuerId` (`did:key:<multibase>`):
     - If `verificationMethodId` / `kid` is provided, require exact match to `issuerId` or `${issuerId}#<multibase>` (reject mismatched fragments or external URLs → `null` / `UNTRUSTED_ISSUER`).
     - Ed25519 multicodec varint `[0xed, 0x01]` + 32-byte raw public key (`OKP` / `Ed25519`).
     - P-256 multicodec varint `[0x80, 0x24]` + 33-byte compressed SEC1 point (`0x02`/`0x03` prefix; decompressed via `node:crypto` `ECDH.convertKey` into `EC` / `P-256` `x`/`y` JWK coordinates). Wrap point decompression in `try/catch` so invalid, non-compressed, or off-curve points return `null` (`UNTRUSTED_ISSUER`) cleanly without ever throwing HTTP 500.
     - Reject unknown or malformed multicodec prefixes cleanly.
   - **`did:jwk` issuer:** Pure offline resolution decoding base64url JWK from `issuerId` (`did:jwk:<base64url>`):
     - If `verificationMethodId` / `kid` is provided, require exact match to `issuerId` or `${issuerId}#0` per W3C `did:jwk` (reject other fragments or external URLs).
     - Accept public `OKP` (`Ed25519`), `EC` (`P-256`), and `RSA` (`>= 2048`-bit modulus); strictly reject any JWK containing private key fields (`d`, `p`, `q`, `dp`, `dq`, `qi`, `oth`) or `use === "enc"`.
   - **`https://` Profile URL issuer (`OB-30 §8.5`):** Fetch `issuerId` strictly via `SsrfSafeHttpClient` (`{ allowHttp: false, allowPrivateIp: false, timeoutMs: 5_000 }`). Accept a `verificationMethodId` / `kid` ONLY if:
     1. It resolves directly from `issuerId` (same base URL `issuerId` or `issuerId#<fragment>`, matching a single JWK, JWKS `keys[]` entry by `kid`/fragment or sole key, Multikey/VerificationMethod object, or `verificationMethod`/`assertionMethod`/`publicKey` entry in the Profile document); OR
     2. The dereferenced `issuerId` Profile document explicitly references that exact `verificationMethodId` / `kid` (or its base key document URL) inside `verificationMethod`, `assertionMethod`, or `publicKey` (in which case fetch that authorized `https://` key document via `SsrfSafeHttpClient` and extract the matching key).
     - NEVER trust a self-asserted `controller` field from an unrelated `https://` origin not authorized by `issuerId`. Once authorized by `issuerId`, bind `ResolvedVerificationMethod.controller = issuerId` (including for bare JWK/JWKS documents that lack a `controller` field) so `verifyDocumentDataIntegrityEddsa`'s `vm.controller === issuerId` check passes cleanly. Reject any returned JWK with private key fields or `use === "enc"`.
   - **Strict JWS `alg` ↔ Key-Type / Curve / `use` Enforcement:** Whenever `expectedAlg` is set:
     - `EdDSA` requires `kty === "OKP"` & `crv === "Ed25519"` (or Ed25519 `publicKeyMultibase`).
     - `ES256` requires `kty === "EC"` & `crv === "P-256"`.
     - `RS256` requires `kty === "RSA"` with RSA modulus length `>= 2048` bits.
     - Reject `jwk.use === "enc"`, reject `jwk.alg` if present and `!== expectedAlg`, and reject `jwk.key_ops` if present and not containing `"verify"`.
   - **VC-JWT Inline `jwk` Without `kid` (`OB-30 §8.2.3`, Fail-Closed):**
     - Reject any inline `jwk` containing private key fields (`d`, `p`, `q`, `dp`, `dq`, `qi`, `oth`), `use === "enc"`, or incompatible `alg`/`kty`/`crv`.
     - Resolve the authoritative active public key(s) from `issuerId` (`did:key`, `did:jwk`, `did:web`, or `https://` Profile) and assert exact public-key equality via RFC 7638 JWK thumbprint (`jose.calculateJwkThumbprint(jwk, "sha256")`). If `issuerId` is absent or does not authorize an identical public key, **fail closed** returning `null` → `UNTRUSTED_ISSUER` (`valid: false`).

2. **`VC-JWT` Compact JWS Unwrapping & Verification (`libraries/server/src/providers/credentials/vc-jwt.util.ts` using existing `jose`):**
   - Strict Compact JWS parsing (`header.payload.signature`, 3 base64url segments, UTF-8 byte length `<= 131_072`).
   - Validates JOSE header (`OB-30 §8.2.3`):
     - Allowed algorithms: `RS256`, `ES256`, `EdDSA` (strict allowlist; never `none` or symmetric `HS*`).
     - If `typ` is present, compare **case-insensitively** (`typ.toLowerCase()`) against `["jwt", "vc+jwt", "application/vc+jwt"]`.
     - Requires `kid` or inline public `jwk` (resolved and issuer-bound via `VerificationKeyResolverService`).
   - Unwrapping & outer JWT claim consistency + projection (`OB-30 §8.2.4`, `§8.2.4.1`, `§8.2.6.1`) — executed during `normalizePayload` **prior to Step 1 schema conformance**:
     - Supports both direct VC `2.0` payload claims and legacy `{ vc: { ... }, iss, sub, nbf, exp, jti }` envelope.
     - If both outer JWT claim and inner VC property are present, enforce exact equality (mismatch → `MALFORMED`): `iss` === `issuer.id` (or `issuer` string), `jti` === `id`, `sub` === `credentialSubject.id`.
     - Project missing outer claims onto the normalized credential object so Step 1 schema `required` checks succeed on compliant VC-JWTs: `jti` → `id`, `iss` → `issuer` (if absent), `sub` → `credentialSubject.id` (if absent), numeric `nbf` → `validFrom` (VC 2.0) or `issuanceDate` (VC 1.1) as ISO-8601 UTC string, numeric `exp` → `validUntil` (VC 2.0) or `expirationDate` (VC 1.1) as ISO-8601 UTC string.
   - Verifies JWS cryptographic signature via `jose.compactVerify` using the `KeyObject` / `CryptoKey` imported from the verified `ResolvedVerificationMethod`.

3. **Baked `VC-JWT` Extraction ([`credential-baking.service.ts`](../../libraries/server/src/rendering/credential-baking.service.ts) & [`baked-credential-extractor.port.ts`](../../libraries/server/src/providers/credentials/baked-credential-extractor.port.ts)):**
   - Widen `BakedCredentialExtractorPort.extractFromBuffer` and `CredentialBakingService` (`extractFromPng`, `extractFromSvg`, `extractFromBuffer`) return types to `Record<string, unknown> | string` (buffer result: `{ format: "png" | "svg" | "pdf"; payload: Record<string, unknown> | string }`).
   - **`extractFromPng` (`OB-30 §5.3.1.1`):** If the `"openbadgecredential"` `iTXt` payload is a Compact JWS string (3 base64url segments separated by `.`, not starting with `{`), return the raw trimmed JWS string instead of throwing `not valid JSON`.
   - **`extractFromSvg` (`OB-30 §5.3.2.1`):** Match **both** self-closing `<openbadges:credential\b([^>]*?)\/>` and paired `<openbadges:credential\b([^>]*)>([\s\S]*?)<\/openbadges:credential>` elements (and update `bakeSvg`'s stripping regex to strip self-closing elements too). Check for `verify="..."` or `verify='...'` attribute first — if non-empty and valid Compact JWS format, return the trimmed JWS string; otherwise fall back to CDATA / XML-escaped JSON body extraction.

4. **DI Registration & Barrel Exports (`libraries/server`):**
   - [`libraries/server/src/server.module.ts`](../../libraries/server/src/server.module.ts): register and export `VerificationKeyResolverService` in `SERVICES` and `exports`; inject `VerificationKeyResolverService` and `@Optional() @Inject(DOMAIN_RESOLVER_PORT) private readonly domainResolver?: DomainResolverPort` into `VerifierService`.
   - [`libraries/server/src/index.ts`](../../libraries/server/src/index.ts): export `VerificationKeyResolverService`, `VerifyFileBodyDto`, `getBitstringStatusValue`, `W3C_VC_V1_CONTEXT_URL`, `W3C_VC_STATUS_V1_CONTEXT_URL`, `OBV3_CONTEXT_3_0_2_URL`, `OBV3_CONTEXT_UNVERSIONED_URL`, `VerificationKeyReference`, `NormalizedCredentialPayload`, and preserve the existing `didWebToDocumentUrl` re-export from `verifier.service.ts` and `index.ts`.

### 4.5 Full `OB-30 §9.1` Verification Order, Refresh-Once, Bitstring v1.0 & `§9.3` Recipient Matching (`VerifierService`)

Update [`VerifierService`](../../libraries/server/src/domains/verifier/verifier.service.ts):

- **Method Signatures:**
  ```ts
  export interface VerifyCredentialOptions {
    skipRefresh?: boolean;
    recipientIdentifier?: string;
    recipientIdentifierType?: string;
  }

  verifyCredential(
    credential: Record<string, unknown> | string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto>;

  verifyBakedFile(
    buffer: Buffer,
    contentType?: string,
    options?: VerifyCredentialOptions,
  ): Promise<VerificationResultDto>;
  ```
  (Preserve `verifyJsonCredential(payload: Record<string, unknown> | string, options?: VerifyCredentialOptions)` as a backward-compatible delegating alias to `verifyCredential`.)
- **Internal Caller Optimization (Zero Unnecessary Double Verification):**
  - Update [`PublicPortalService.getPortalCredential`](../../libraries/server/src/domains/portal/public-portal.service.ts) (line 232) — which already loaded the authoritative DB row — and [`McpServerService`](../../libraries/server/src/domains/mcp/mcp-server.service.ts) (line 1159, when verifying by `credentialId`) to pass `{ skipRefresh: true }`.
- **Exact `OB-30 §9.1` Verification Pipeline:**
  1. **Step 1 — Standard Detection, Normalization & Conformance:**
     - Detect provider via `CredentialStandardManager.detectProvider(credential)` (`MALFORMED` if unsupported).
     - Call `provider.normalizePayload?.(credential)` (obtaining `normalizedPayload`, `proofFormat`, and any outer JWT claim consistency checks; if `malformedReason` is returned → fail immediately with `MALFORMED`).
     - Run `provider.validateConformance?.(normalizedPayload)` (`1EdTechJsonSchemaValidator2019` offline verifier-mode Ajv validation + `credentialSubject` `id`/`identifier` presence → `MALFORMED` if failed).
  2. **Step 2 — Cryptographic Proof Verification:**
     - Run `provider.verifyProof({ payload: credential, resolveVerificationMethod, resolvePublicKey })` supporting both `DataIntegrityProof` (`eddsa-rdfc-2022` with `safe: true`, `eddsa-jcs-2022`) and `VC-JWT` (`RS256`, `ES256`, `EdDSA`).
     - Failure returns `UNTRUSTED_ISSUER` (DID/key resolution, controller/key-binding, or revoked signing key failure) or `INVALID_SIGNATURE`.
  3. **Step 3 — Single Credential Refresh (`1EdTechCredentialRefresh`, `§9.1` step 3):**
     - Triggered **at most once**, strictly **after** Step 2 passes, when `options?.skipRefresh !== true` and `refreshService` (single object or array) contains an entry with `type === "1EdTechCredentialRefresh"` and a valid `id` URL.
     - **Resolution (Zero Loopback Hijacking & Full Custom-Domain Tenant Isolation):**
       - If `parsed.pathname` matches `/^\/api\/public\/credentials\/([^/]+)$/`:
         - Check exact platform origin match (`parsed.origin.toLowerCase() === configuredOrigin.toLowerCase()`) — NEVER blindly match arbitrary `localhost:<other-port>` URLs.
         - Else if `this.domainResolver` is present and `parsed.protocol === "https:"`, check `customOrg = await this.domainResolver.resolveOrganizationByHost(parsed.host)`.
         - When local platform or verified custom domain matches, load `row = await this.issuedCredentialRepository.findPublicById(id)` (which filters `deletedAt: null` and returns `organizationId` & `signedPayloadJson`). If `customOrg` matched, strictly require `row.organizationId === customOrg.organizationId`. If `row` is `null` (e.g., soft-deleted `deletedAt != null`) or fails tenant check, fall back safely to the original verified credential (`refreshed: false`).
       - Otherwise (external issuer), fetch strictly via `SsrfSafeHttpClient.requestText(refreshUrl, { allowHttp: false, allowPrivateIp: false, timeoutMs: 5_000, headers: { Accept: "application/json, application/vc+ld+json, application/ld+json, text/plain" } })` (`VCCR v1.0` headers; unit tests mock `SsrfSafeHttpClient`). Parse response as JSON object or Compact JWS string.
     - **Fast-Path Deep-Equality Short-Circuit:** If the fetched/local candidate is structurally identical to the original input (`deepEqual` / identical raw JWS string), skip redundant Step 1+2 re-execution, record a passing `credential_refresh` check ("Credential is already at the latest issuer revision."), and keep `refreshed: false`.
     - **Safety & Equality Binding (`OB-30 §10`):** When the candidate differs:
       - Re-run Step 1 (normalize + conformance) and Step 2 (proof verification) on the refreshed candidate.
       - Assert normalized `(id, issuer.id)` equality (after `decodeURIComponent` + trim per `§10`) between the original and refreshed credential.
       - Assert anti-downgrade: if both original and refreshed carry `validFrom` / `issuanceDate`, reject refresh if refreshed timestamp is strictly older than original.
     - **Failure & Post-Refresh Behavior (`OB-30 §9.1` & Law #5):**
       - If fetch, parse, equality, anti-downgrade, or proof verification fails, do **not** fail verification — record a passing `credential_refresh` check noting fallback to the original verified credential (`refreshed: false`) and continue Steps 4–6 using the original verified credential.
       - When refresh succeeds with a newer/changed credential: set `refreshed: true`, record `originalValidFrom`, replace the active `normalizedPayload`, **re-extract** `subjectName`, `achievementName`, `issuedAt`, `awardedAt`, `expiresAt`, and `issuerDid` from the refreshed `normalizedPayload`, and proceed to Steps 4–6 (so a refreshed credential that has since been `REVOKED` with `deletedAt: null` per Law #5 cleanly enters Step 4 and returns `status: "REVOKED"`, `refreshed: true`).
  4. **Step 4 — W3C Bitstring Status List v1.0 Check (Revocation, Suspension & Message):**
     - Normalize `credentialStatus` into an array of entries (supporting single object or array).
     - For any entry whose `type` is NOT `"BitstringStatusListEntry"` (and does not include `"BitstringStatusListEntry"`): fail closed with `status: "UNTRUSTED_ISSUER"`, `status_list_unsupported` (`passed: false`, naming the unsupported `credentialStatus.type`).
     - For each `BitstringStatusListEntry`:
       - Validate `statusListCredential` URL, non-negative integer `statusListIndex`, `statusSize` (default `1`, must be in `{1, 2, 4, 8}`), and `statusPurpose` in `["revocation", "suspension", "message"]` (invalid fields or unknown `statusPurpose` → `MALFORMED`).
       - Resolve `statusListCredential` via `resolveStatusListDocument`: local in-process short-circuit matching `configuredOrigin` OR verified custom domain (`customOrg.organizationSlug === slug` via `DOMAIN_RESOLVER_PORT`), else `SsrfSafeHttpClient.requestText(statusListUrl, { allowHttp: false, allowPrivateIp: false, timeoutMs: 5_000 })` accepting **both JSON objects and Compact JWS strings** (`VC-JWT` status lists).
       - Verify the status list credential's cryptographic proof (`DataIntegrityProof` via `verifyDocumentDataIntegrityEddsa` or `VC-JWT` via `verifyVcJwt`, both using `VerificationKeyResolverService`), verify `listDocument.id === entry.statusListCredential`, verify `listDocument.type` includes `"BitstringStatusListCredential"`, verify `listSubject.statusPurpose === entry.statusPurpose` (mismatch → `UNTRUSTED_ISSUER`), and verify the status list validity window (`start <= now`, and if `end` is present, `now < end`; expired or not-yet-valid status list → `UNTRUSTED_ISSUER`).
       - Decode the multi-bit value using `getBitstringStatusValue(encodedList, statusIndex, statusSize)` in [`bitstring.util.ts`](../../libraries/server/src/domains/credentials/bitstring.util.ts) with **MSB-first** bit-group extraction (`bitOffset = statusIndex * statusSize`, reading `statusSize` bits from bit 7 down to bit 0 per byte, preserving the 1 MB gunzip-bomb cap and bounds check `(statusIndex + 1) * statusSize <= bitLength`).
       - When `statusSize > 1`, look up matching message in `entry.statusMessage` (matching `0x`-prefixed hex `status` strings case-insensitively, e.g., `"0x1"` → `1`).
       - When `value !== 0`:
         - `statusPurpose === "revocation"` → mark `isRevoked = true`, enrich `revokedAt`/`revocationReason` for local Credify credentials, populate `statusMessage` if decoded, emit failing `revocation_status` check.
         - `statusPurpose === "suspension"` → mark `isSuspended = true`, populate `statusMessage` if decoded, emit failing `suspension_status` check.
         - `statusPurpose === "message"` → keeps `valid: true` (does NOT revoke or suspend), populates `statusMessage` (decoded message or `0x`-hex code fallback), emits passing `status_message` check.
     - Precedence when multiple status entries are set: `REVOKED` takes precedence over `SUSPENDED` (and `statusMessage` from the highest-precedence non-zero entry is surfaced).
  5. **Step 5 — Validity Window Check (`NOT_YET_VALID` & `EXPIRED`, VC `2.0` + VC `1.1`):**
     - Resolve effective start date from `validFrom ?? issuanceDate` and effective end date from `validUntil ?? expirationDate` on the active `normalizedPayload` (which already carries projected JWT `nbf`/`exp` when omitted in `vc`).
     - If `startDate` is valid and `Date.now() < startDate.getTime()` → return `status: "NOT_YET_VALID"`, `valid: false`, `validity_window` check `passed: false`.
     - If `endDate` is valid and `Date.now() >= endDate.getTime()` → return `status: "EXPIRED"`, `valid: false`, `validity_window` check `passed: false`.
  6. **Step 6 — Optional Recipient Verification (`OB-30 §9.3`):**
     - Executed only when `options?.recipientIdentifier` is a non-empty string (`recipientVerified: null` when omitted).
     - Default `recipientIdentifierType`: `"emailAddress"` (if `recipientIdentifier` starts with `"did:"` and no explicit type was given, treat as `"id"`).
     - If `type === "id"`: compare trimmed `recipientIdentifier` against `credentialSubject.id` using constant-time comparison (`crypto.timingSafeEqual` on SHA-256 digests).
     - Otherwise: iterate `credentialSubject.identifier` (`IdentityObject[]`) matching `identityType === recipientIdentifierType`:
       - When `hashed === true`: parse algorithm prefix (`sha256$<hex>`); compute `sha256(candidateValue + (salt ?? ""))` (for `emailAddress`, test both exact trimmed value and lowercased `normalizeEmail` value for cross-issuer interoperability) and compare with `timingSafeEqual`.
       - When `hashed === false`: compare plaintext `identityHash` with `timingSafeEqual` (case-insensitive trim for `emailAddress`, exact for other types).
     - If matched → `recipientVerified: true`, `recipient_match` check `passed: true`.
     - If NOT matched → return `valid: false`, `status: "RECIPIENT_MISMATCH"`, `recipientVerified: false`, `recipient_match` check `passed: false`.
- **Existing E2E Test Alignment:** Update `ssrfProbe` in [`apps/backend/test/e2e/credentials-verifier.e2e.spec.ts`](../../apps/backend/test/e2e/credentials-verifier.e2e.spec.ts) (lines 287–311) to include valid OB 3.0 required fields (`id`, `validFrom`, `credentialSubject.id`/`identifier`, `credentialSubject.achievement`) so it passes Step 1 conformance and continues genuinely exercising Step 2 SSRF blocking (`UNTRUSTED_ISSUER`).

### 4.6 Backend HTTP Endpoints & `ValidationPipe` Contracts (`apps/backend`)

Update [`apps/backend/src/app.bootstrap.ts`](../../apps/backend/src/app.bootstrap.ts), [`VerifyController`](../../apps/backend/src/api/verify/verify.controller.ts), and [`verify-credential.dto.ts`](../../libraries/server/src/dtos/credentials/verify-credential.dto.ts):

- **Body Parser Limit (`app.bootstrap.ts`):** Mount a route-scoped `app.use("/api/verify", express.json({ limit: "256kb", verify: captureRawBody }))` immediately ahead of the global `express.json({ limit: "100kb", verify: captureRawBody })` at line 292 so JSON envelopes carrying a `<= 128 KB` Compact JWS string + options are not rejected with `413 Payload Too Large` before DTO validation.
- **DTO Validation under `ValidationPipe({ whitelist: true, transform: true, forbidNonWhitelisted: true })` (no `enableImplicitConversion`):**
  - `VerifyCredentialDto` (`POST /api/verify`):
    - Replace `@IsObject()` on `credential` with `@IsDefined()` + custom `@Validate(IsCredentialPayloadConstraint)` accepting either a plain non-array JSON object OR a non-empty UTF-8 string `<= 131_072` bytes (rejecting arrays, `null`, numbers, booleans, empty strings, and oversized strings with `400`, preserving `f019-runtime-hardening.e2e.spec.ts:179`).
    - `@IsOptional() @IsBoolean() skipRefresh?: boolean`
    - `@IsOptional() @IsString() @MaxLength(320) recipientIdentifier?: string`
    - `@IsOptional() @IsString() @MaxLength(100) recipientIdentifierType?: string`
  - `VerifyFileBodyDto` (`POST /api/verify/file`, exported from `verify-credential.dto.ts` and `libraries/server/src/index.ts`):
    - `@IsOptional() @IsIn(["true", "false"]) skipRefresh?: "true" | "false"` (Multer parses multipart text fields as strings — consistent with `ListCredentialsQueryDto`, avoiding bare `@IsBoolean()` 400 errors)
    - `@IsOptional() @IsString() @MaxLength(320) recipientIdentifier?: string`
    - `@IsOptional() @IsString() @MaxLength(100) recipientIdentifierType?: string`
  - `VerifyController.verifyFile`: inject `@Body() body: VerifyFileBodyDto`, coerce `skipRefresh: body.skipRefresh === "true"`, and pass options to `this.verifierService.verifyBakedFile(file.buffer, file.mimetype, options)`.

| Method | Path | Guards / Rate Limit | Request Contract | Response (`200 OK`) |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/verify` | Public + `AuthRateLimitGuard` (`60 req/min/IP`) | JSON (`VerifyCredentialDto`, route limit `256kb`): `{ credential: Record<string, unknown> \| string (Compact JWS <= 128 KB), skipRefresh?: boolean, recipientIdentifier?: string (<= 320), recipientIdentifierType?: string (<= 100) }` | `VerificationResultDto` (`status`, `awardedAt`, `statusMessage`, `refreshed`, `originalValidFrom`, `recipientVerified`, `proofFormat`, `checks`) |
| `POST` | `/api/verify/file` | Public + `AuthRateLimitGuard` (`30 req/min/IP`) | `multipart/form-data`: `file` (PNG/SVG/PDF `<= 10 MB`, baked JSON-LD or baked VC-JWT) + `VerifyFileBodyDto` (`recipientIdentifier`, `recipientIdentifierType`, `skipRefresh: "true"\|"false"`) | `VerificationResultDto` with leading `baked_extraction` check |

- Both routes remain exempt from `MaintenanceModeGuard` (`isAlwaysExemptPath`).

### 4.7 Frontend UI (`libraries/react-shared` & `apps/frontend`) & MIT SDKs (`sdks/*`)

1. **`libraries/react-shared` (`AGPL-3.0`, native UI only):**
   - Update `verifyCredentialJson(credential: Record<string, unknown> | string, baseUrl?: string, options?: { skipRefresh?: boolean; recipientIdentifier?: string; recipientIdentifierType?: string })` and `verifyCredentialFile(file: File, baseUrl?: string, options?: { skipRefresh?: boolean; recipientIdentifier?: string; recipientIdentifierType?: string })` in [`mutations.ts`](../../libraries/react-shared/src/api/mutations.ts) (preserving existing 2-argument call signatures; appending multipart fields `recipientIdentifier`, `recipientIdentifierType`, `skipRefresh` when present).
2. **`apps/frontend` (`AGPL-3.0`, owned native primitives only):**
   - [`apps/frontend/src/app/(public)/verify/page.tsx`](../../apps/frontend/src/app/(public)/verify/page.tsx):
     - Allow pasting **either** an OB 3.0 JSON-LD document **or** a Compact JWS (`VC-JWT`) string into the textarea (auto-detecting 3-segment Compact JWS vs JSON instead of rejecting non-JSON strings).
     - Add an optional **"Verify Recipient (Optional)"** `<Input>` (`recipientIdentifier`, e.g., email address or `did:...`) applied to both paste and baked file uploads; clear `recipientIdentifier` when clicking **Clear** (`lines 196–201`), and reset `event.target.value = ""` inside `handleFileChange` (`lines 113–118`) so users can re-upload the same file after entering a recipient email.
     - Render clear `<Badge>` variants and copy for all new statuses (`NOT_YET_VALID` → `warning`, `SUSPENDED` → `warning`, `RECIPIENT_MISMATCH` → `danger`), display a `"Refreshed to latest issuer revision"` notice when `result.refreshed === true` (including `originalValidFrom` when present), and display `proofFormat` (`DataIntegrityProof` vs `VC-JWT`), `awardedAt`, and `statusMessage` when present.
   - [`apps/frontend/src/components/recipient-portal-client.tsx`](../../apps/frontend/src/components/recipient-portal-client.tsx):
     - Handle `SUSPENDED` and `NOT_YET_VALID` → `"warning"` in **both** the primary Metadata card status `<Badge>` (`lines 539–557`) and the proof drawer (`lines 695–704`).
     - Update verification check list keys (`line 743`) from `key={chk.name}` to `key={`${chk.name}-${idx}`}` to prevent React duplicate-key warnings when multiple Bitstring status entries are rendered.
3. **MIT Public SDKs (`sdks/sdk` & `sdks/react-verify`, `CONSTITUTION.md` Law #2 — zero AGPL imports, preserving `< 15 KB` gzipped bundle budgets):**
   - [`sdks/sdk/src/client.ts`](../../sdks/sdk/src/client.ts) & [`sdks/sdk/src/index.ts`](../../sdks/sdk/src/index.ts):
     - Expand `VerificationResult["status"]` union with `"SUSPENDED" | "NOT_YET_VALID" | "RECIPIENT_MISMATCH"` and add optional fields `awardedAt?: string | null`, `statusMessage?: string | null`, `refreshed?: boolean`, `originalValidFrom?: string | null`, `recipientVerified?: boolean | null`, `proofFormat?: "DATA_INTEGRITY" | "VC_JWT" | null`.
     - Add and re-export `VerifyJsonOptions = { skipRefresh?: boolean; recipientIdentifier?: string; recipientIdentifierType?: string }` from `sdks/sdk/src/client.ts` and `sdks/sdk/src/index.ts`, and update `client.verify.json(credential: Record<string, unknown> | string, options?: VerifyJsonOptions)`.
   - [`sdks/react-verify/src/index.tsx`](../../sdks/react-verify/src/index.tsx):
     - Expand `VerificationStatus` union and `STATUS_BADGE_STYLES` with `SUSPENDED`, `NOT_YET_VALID`, and `RECIPIENT_MISMATCH`, and add `awardedAt`, `statusMessage`, `refreshed`, `originalValidFrom`, `recipientVerified`, `proofFormat` to `VerifiedCredentialData`.
     - Extend `UseCredentialVerificationInput` and `CredentialVerifierProps` with `credentialJson?: Record<string, unknown> | string`, `recipientIdentifier?: string`, `recipientIdentifierType?: string`, and `skipRefresh?: boolean` (including all three in `useEffect` dependencies).
     - Support raw Compact JWS strings in `credentialJson` without failing `JSON.parse`.
     - **Prevent Silent Recipient Bypass:** When `credentialId` is passed WITH a non-empty `recipientIdentifier` OR `skipRefresh === true`, `useCredentialVerification` MUST fetch the raw credential JSON (from `/api/public/credentials/${credentialId}` or portal `signedPayloadJson`) and invoke `POST /api/verify` with `{ credential, recipientIdentifier, recipientIdentifierType, skipRefresh }` rather than returning the un-recipient-checked `GET /api/public/portal/credentials/:id` summary.
     - Switch check list key (`line 554`) from `key={check.name}` to `key={`${check.name}-${idx}`}` to prevent duplicate-key warnings on multi-entry Bitstring status lists.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Bidirectional Issuer↔Key Trust Binding (`OB-30 §8.2.3`, `§8.5`):** External `https://` keys and inline VC-JWT `jwk` headers are NEVER trusted from self-asserted `controller` fields or unbound inline keys. Every resolved key MUST be derived from or explicitly authorized by `issuer.id` (matching RFC 7638 JWK thumbprints for inline `jwk`), failing closed with `UNTRUSTED_ISSUER` on mismatch or missing authorization.
- **Anti-Spoofing Refresh Gate (`OB-30 §9.1`):** `1EdTechCredentialRefresh` MUST NEVER execute before the original credential's cryptographic proof passes Step 2 — preventing an attacker from using `POST /api/verify` as an SSRF oracle or replacing an unverified document with an arbitrary URL response.
- **Anti-Downgrade, Identity Binding & Custom-Domain Tenant Isolation on Refresh (`OB-30 §10`):** A refreshed credential MUST have matching normalized `(id, issuer.id)`, valid schema & cryptographic proof, and `validFrom` >= original `validFrom`; otherwise verification safely discards the refresh and proceeds with the original verified credential. Local refresh short-circuits check exact `configuredOrigin` or verified custom domain (`DOMAIN_RESOLVER_PORT` with `row.organizationId === customOrg.organizationId`), never hijacking arbitrary loopback ports. Refresh executes **at most once**.
- **SSRF Protection on All Outbound Dereferencing:** All external `did:web`, `BitstringStatusListCredential`, `1EdTechCredentialRefresh`, and HTTPS public key (`§8.5`) fetches route exclusively through `SsrfSafeHttpClient` (`allowHttp: false`, `allowPrivateIp: false`, DNS-pinned IP validation, redirects blocked, `5s` timeout, `2 MB` max body). Local Credify resources short-circuit in-process with zero HTTP loopback.
- **Zero Untrusted Remote Schema Execution:** `1EdTechJsonSchemaValidator2019` validates strictly against precompiled bundled 1EdTech schemas; untrusted third-party schema URIs are never fetched or compiled in `Ajv`.
- **Private Key Leak Prevention & Strict Algorithm Binding (`OB-30 §8.2.3`):** `did:jwk`, HTTPS JWK/JWKS, and VC-JWT inline `jwk` handlers reject private key fields (`d`, `p`, `q`, `dp`, `dq`, `qi`, `oth`) and `use === "enc"`. VC-JWT enforces asymmetric allowlist (`RS256` `>= 2048`-bit RSA, `ES256` P-256, `EdDSA` Ed25519 — never `none`/`HS*`) with strict `alg`↔key-type matching.
- **Timing-Safe Matching & Privacy:** `§9.3` recipient identifier checks use `crypto.timingSafeEqual` on fixed-length SHA-256 digests and never log or persist caller-supplied `recipientIdentifier` values.
- **Bitstring Safety:** `getBitstringStatusValue` uses MSB-first extraction, preserves the `1 MB` gunzip-bomb cap, rejects invalid `statusSize` outside `{1, 2, 4, 8}`, enforces `(index + 1) * statusSize <= bitLength`, and fails closed (`UNTRUSTED_ISSUER`) on unsupported `credentialStatus.type` values.
- **Dual-License Boundary (`CONSTITUTION.md` Law #2):** Changes in `sdks/sdk` and `sdks/react-verify` remain 100% self-contained MIT TypeScript with zero imports from `apps/*` or `libraries/*` and stay under their `< 15 KB` gzipped bundle budgets.

---

## 6. Acceptance Criteria

- `AC-1`: `OpenBadgesV3Provider.sign` emits `@context` with `credentials/v2`, `context-3.0.3.json`, and `extensions.json`; `awardedDate`; `validFrom`; `credentialSchema` (`1EdTechJsonSchemaValidator2019` → `ob_v3p0_achievementcredential_schema.json`); and `refreshService` (single object `{ id: credentialUri, type: "1EdTechCredentialRefresh" }`) — passing JSON-LD `safe: true` and strict verbatim `Ajv2019` validation with 0 errors.
- `AC-2`: Live `PATCH` (`CredentialsService.patchCredential`) and GDPR erasure (`PrivacyDsarService.eraseRecipientData`, with `signedPayloadJson: true` in its `select`) keep `awardedDate` frozen at original `issuedAt` while monotonically bumping `validFrom` (clamped safely below `expiresAt` on expired credentials and guarded against same-ms `NOT_YET_VALID` flakes); verifying an older `r1` copy via `POST /api/verify` automatically refreshes once to `r2` (`refreshed: true`, updated metadata/status, `originalValidFrom` set) unless `skipRefresh: true` is passed.
- `AC-3`: `VerifierService` executes `OB-30 §9.1` step 1 offline schema conformance (`Ajv2019` verifier-mode on bundled VC `2.0` + VC `1.1` schemas supporting single-object or array `credentialStatus`/`refreshService`; never fetching untrusted remote schemas; projecting outer VC-JWT claims prior to Step 1) and `credentialSubject` (`id` / `identifier`) presence check, returning `MALFORMED` on non-conformant credentials, and recognizes both `"OpenBadgeCredential"` and `"AchievementCredential"` types plus offline contexts `w3c-credentials-v1`, `w3c-credentials-status-v1`, `context-3.0.2`, `context.json`, and `context-3.0.3`.
- `AC-4`: `VerifierService` verifies external `VC-JWT` Compact JWS credentials (`RS256`, `ES256`, `EdDSA`) via `POST /api/verify` (route body limit `256kb`, Compact JWS `<= 128 KB`), baked PNG (`openbadgecredential` Compact JWS), and baked SVG (both self-closing `<openbadges:credential verify="..." />` and paired tags), rejecting `alg: "none"`, `alg`/key-type mismatches, private-key JWKs (`"d"`), `use: "enc"`, unbound inline `jwk`, and mismatched `iss`/`jti`/`sub` claims.
- `AC-5`: `VerificationKeyResolverService` resolves `did:web`, `did:key` (`Ed25519` + `P-256` with safe off-curve error handling), `did:jwk` (`#0` fragment validation), and `https://` Profile/JWK/JWKS/Multikey URLs (`OB-30 §8.5`) over `SsrfSafeHttpClient` (`allowHttp: false`, `allowPrivateIp: false`), strictly enforcing bidirectional issuer↔key trust binding (rejecting forged external-origin keys and unbound inline JWKs with `UNTRUSTED_ISSUER`).
- `AC-6`: `VerifierService` enforces full W3C Bitstring Status List v1.0 verification: JSON and `VC-JWT` status lists, `listDocument.id` + `BitstringStatusListCredential` type + `statusPurpose` matching, status list `validFrom`/`validUntil`, MSB-first `statusSize > 1` + `0x`-hex `statusMessage` decoding, `REVOKED` (`revocation`), `SUSPENDED` (`suspension`), `message` (`VALID` + `statusMessage`), `REVOKED`-over-`SUSPENDED` precedence on multi-entry arrays, fail-closed `UNTRUSTED_ISSUER` on unsupported `credentialStatus.type`, plus `NOT_YET_VALID` and `EXPIRED` across both VC `2.0` and VC `1.1`.
- `AC-7`: `1EdTechCredentialRefresh` never runs when the original proof fails; short-circuits locally for platform & verified custom domains with tenant isolation (`row.organizationId === customOrg.organizationId`) and deep-equality fast-path; rejects refreshes with mismatched `(id, issuer.id)` or downgraded `validFrom`; executes at most once; falls back cleanly to the original verified credential on refresh error or soft-deleted row; and returns `REVOKED` + `refreshed: true` when a refreshed credential is revoked.
- `AC-8`: `OB-30 §9.3` optional recipient verification (`recipientIdentifier` / `recipientIdentifierType`, supported on both `POST /api/verify` and `POST /api/verify/file` via `VerifyFileBodyDto`) matches salted `sha256$` `IdentityObject` hashes, unhashed identifiers, and `credentialSubject.id` using timing-safe comparison, returning `recipientVerified: true` on match and `valid: false` + `status: "RECIPIENT_MISMATCH"` + `recipientVerified: false` on mismatch (`recipientVerified: null` when omitted).
- `AC-9`: `/verify` UI accepts both JSON-LD and Compact JWS paste, exposes optional recipient verification input (reset on Clear; same-file re-upload enabled), and renders `NOT_YET_VALID`, `SUSPENDED`, `RECIPIENT_MISMATCH`, `statusMessage`, and refreshed notices; `recipient-portal-client.tsx` updates both primary badge and proof drawer with unique check keys; MIT `@credify/sdk` (re-exporting `VerifyJsonOptions`) and `@credify/react-verify` (including `POST /api/verify` path when `credentialId` + `recipientIdentifier`/`skipRefresh` are combined) expose updated unions, options, and badge styles with zero AGPL imports and passing `< 15 KB` bundle budgets.
- `AC-10`: `pnpm run verify`, `pnpm run test:e2e`, `pnpm run test:e2e:browser`, and `node scripts/check-obv3-upstream-drift.mjs` (tracking only live `200 OK` upstream URLs) pass with zero errors, and live credentials with `extensions.json`, `credentialSchema`, `awardedDate`, and `refreshService` achieve `outcome === "VALID"` (0 fatals, 0 errors, 0 warnings) on `https://vc.1ed.tech/` (`OB30Inspector`).

---

## 7. Verification Plan

```bash
# 1. Unit tests across server (OBv3 VC-JWT, did:key, did:jwk, Bitstring statusSize, §9.1/§9.3, refresh), backend, react-shared, frontend & MIT SDKs
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm --filter @credify/react-verify test

# 2. Full monorepo constitutional, MIT boundary, lint, format, typecheck, test & build gate
pnpm run verify

# 3. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites + Playwright Chromium browser E2E (/verify UI)
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser

# 4. Upstream OB 3.0 context & schema manifest alignment check (all 10 contexts + 3 schemas)
node scripts/check-obv3-upstream-drift.mjs

# 5. Live external 1EdTech vc.1ed.tech validation against deployed dev credential (post-deploy)
python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --bundle "https://dev-api.opencredify.com/api/public/credentials/<credential-id>"
```
