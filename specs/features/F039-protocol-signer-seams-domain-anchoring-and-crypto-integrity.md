---
id: F039
title: Protocol & Signer Seams, Custom-Domain DID Anchoring, Crypto/Privacy Integrity & Clean v1.0.0 Schema Baseline
milestone: M10
wedge: Core / W1
license_zone: AGPL-3.0
status: in-progress
depends_on: [F005, F006, F009, F023, F026, F028, F031, F032]
---

# F039 — Protocol & Signer Seams, Custom-Domain DID Anchoring, Crypto/Privacy Integrity & Clean `v1.0.0` Schema Baseline

## 1. Objective & Market Link

Establish irreversible pre-`v1.0.0` cryptographic, data-model, and multi-standard seams before the first production tenant launches (`ADR-011`), while fixing live security, privacy, custom-domain, and transaction-timeout defects uncovered during pre-launch architecture audits:

1. **Forward-Compatibility for OBv4, CLR v2, SD-JWT-VC, mDoc & HSM Signing:** Decouple signing from raw in-memory PEM keys via an async `CredentialSigner` port with explicit ECDSA signature encoding semantics (`ieee-p1363` vs `der`), add polymorphic payload/status/key columns to `IssuedCredential`, `IssuedEndorsement`, and `OrganizationKey`, widen provider detection/envelope interfaces, and embed a provider discriminator in `EncryptionService` envelopes (`enc:v2:<provider>:<keyId>:<base64>`) so Cloud KMS/HSM asymmetric signing, X.509 DS keys, compact token formats, and KEK provider migrations plug in additively post-launch.
2. **Hybrid Custom-Domain Anchoring & StatusList Permanence:** Persist immutable `issuerDid` on `IssuedCredential` and `IssuedEndorsement` (preserving OB-30 §10 `(id, issuer.id)` refresh identity across domain changes), sign platform StatusLists exclusively with the immutable platform DID (`did:web:<platform>:orgs:<orgId>`), validate issuer DID on both fast-path and locked StatusList cache reads with singleflight coalescing, and block deleting custom domains with active credentials or endorsements unless explicitly confirmed via break-glass.
3. **Live `ecdsa-sd-2023` Privacy & Verifier Parity Fixes:** Enforce fail-closed serving of `publicSignedPayloadJson` (preventing `hmacKey` disclosure), select `mandatoryPointersJson` on public reads, redact non-mandatory claims across public DTOs, `/achievement`, `PublicPortalService` share actions, and `WalletPassService`, and stop `VerifierService` from downgrading a holder's patched `ecdsa-sd-2023` base proof to a redacted derived proof.
4. **Concurrency, 5s `$transaction` Timeout & Scheduled `validFrom` Fixes:** Add optimistic CAS to `patchCredential`, eliminate serial KMS/signing inside 5-second Prisma `$transaction` blocks during key rotation/revocation and GDPR Art. 17 erasure (plus provider-agnostic `StorageService` batch/roster PII scrubbing), fix `?status=ACTIVE` / `EXPIRED` / `NOT_YET_VALID` filtering and future `validFrom` editing, and scope `Obv3HostApiService.listCredentials` strictly to `standardType: "OBV3"` + `validFrom <= now`.

---

## 2. Explicit Non-Goals

- Implementing `Obv4Provider`, `ClrV2Provider`, `SdJwtVcProvider`, `MdocProvider`, OpenID4VCI/OpenID4VP endpoints, or IETF OAuth Token Status List providers (strictly post-launch; `F039` installs the non-breaking seams only).
- Implementing live Cloud KMS / AWS KMS `AsymmetricSign` HSM adapters or X.509 certificate chain validation (`F039` installs the `CredentialSigner` port and `OrganizationKey` schema seams while retaining envelope-encrypted `LOCAL_ENCRYPTED` signing as default).
- Making `IssuedCredential.recipientEmail`, `identitySalt`, `achievementName`, or `achievementDescription` nullable (`DROP NOT NULL` is an instant additive migration when CLR v2 / OpenID4VCI ship).
- Changing `POST /api/v1/credentials/dry-run`, OpenAPI 3.1 nullability, MCP resource regexes, Redis/PG pool reliability, or Temporal workflows (`deliver-webhook.v1.ts` / `send-credential-email.v1.ts` covered in `F040`).
- Frontend Dashboard / Design Studio / Billing UX changes (covered in `F041`).

---

## 3. Data Model & Squashed `v1.0.0` Baseline Migration

All pre-launch migrations (`00000000000000_init_v1` through `20261224010000_f036_trust_verification_and_email_suppression`) plus the `F039` columns below are squashed into a single clean `libraries/server/src/database/prisma/migrations/00000000000000_init_v1/migration.sql` baseline (per `ADR-011`, since `stage` and `prod` have zero deployments).

### 3.1 `IssuedCredential` (`issued_credentials`) & `IssuedEndorsement` (`issued_endorsements`)
- On `IssuedCredential`:
  - Add `issuerDid String @map("issuer_did")` — immutable issuer DID recorded at issuance (e.g., `did:web:<platform>:orgs:<orgId>` or `did:web:<custom-host>`).
  - Add `proofFormat String @default("DATA_INTEGRITY") @map("proof_format")` — extensible wire format discriminator (`"DATA_INTEGRITY" | "VC_JWT" | "SD_JWT" | "MDOC_CBOR"`).
  - Add `signedPayloadCompact String? @map("signed_payload_compact")` — compact JWS / SD-JWT wire payload for future non-JSON-LD standards.
  - Make `signedPayloadJson Json? @map("signed_payload_json")` nullable at DB level (OBv3 issuance always populates non-null `signedPayloadJson`).
  - Add index `@@index([organizationId, issuerDid, deletedAt])` to make custom-domain deletion active-credential count checks O(log N) with zero raw SQL.
- On `IssuedEndorsement`:
  - Add `issuerDid String @map("issuer_did")` and index `@@index([organizationId, issuerDid, deletedAt])` so custom-domain deletion guards check both credentials and endorsements via indexed Prisma `count()` queries (zero raw SQL, zero full-table JSON scans).
- **`CredentialStatusMode` (`credential_status_mode`):** Add enum value `NONE`. Update SQL `CHECK` constraint `issued_credentials_status_mode_lists_chk` to allow:
  ```sql
  ("status_mode" = 'NONE'
    AND "status_list_id" IS NULL AND "status_list_index" IS NULL
    AND "suspension_status_list_id" IS NULL AND "suspension_status_list_index" IS NULL)
  ```
  (OBv3 issuance continues defaulting to `REVOCATION_ONLY` and rejects `NONE` at the OBv3 provider/DTO layer until future standards opt in.)

### 3.2 `OrganizationKey` (`organization_keys`)
- Make `encryptedPrivateKey String? @map("encrypted_private_key")` nullable (required for future HSM/KMS asymmetric keys where private material never leaves KMS; still encrypted at rest via `EncryptionService` when `signerProvider = "LOCAL_ENCRYPTED"` and strictly omitted from all public `select` projections).
- Add `signerProvider String @default("LOCAL_ENCRYPTED") @map("signer_provider")` (`"LOCAL_ENCRYPTED" | "GCP_KMS_ASYMMETRIC" | "AWS_KMS_ASYMMETRIC"`).
- Add `externalKeyRef String? @map("external_key_ref")` (KMS cryptoKeyVersion resource URI / ARN for future HSM signers; strictly omitted from public `select` projections).
- Add `keyUsage String @default("ASSERTION") @map("key_usage")` (`"ASSERTION" | "MDOC_DS" | "AUTH"`).
- Update partial unique index `organization_keys_single_active_per_alg_idx` to scope by `(organization_id, algorithm, key_usage) WHERE status = 'ACTIVE' AND deleted_at IS NULL`.
- Update `OrganizationKeyRepository` (`findActivePublicByOrg`, `findActiveSigningKey`, `retireActiveKeys`, `listByOrganization`) to filter by `keyUsage` (defaulting to `"ASSERTION"` for signing/rotation and passing explicit `keyUsage` where needed).
- Update `DidService.buildDidDocument` to include only keys with `keyUsage === "ASSERTION"` in `verificationMethod` / `assertionMethod`.

### 3.3 `WebhookEndpoint` (`webhook_endpoints`) — Pre-Squashed Seam for `F040`
- Add `previousEncryptedSecret String? @map("previous_encrypted_secret")` (encrypted via `EncryptionService`, strictly omitted from all public `select` projections).
- Add `previousSecretExpiresAt DateTime? @map("previous_secret_expires_at")`.

### 3.4 Repository Explicit `select` Discipline (`CONSTITUTION.md` Law #4)
- `ISSUED_CREDENTIAL_PUBLIC_SELECT` MUST include `issuerDid: true`, `proofFormat: true`, `signedPayloadCompact: true`, and `mandatoryPointersJson: true` (required for `ecdsa-sd-2023` claim redaction). `recipientEmail` and `identitySalt` remain strictly excluded from all public selects, and every public consumer MUST read payloads exclusively through `resolvePublicSignedPayloadOrThrow(row)` (fail closed when `cryptosuite === "ecdsa-sd-2023"` and `publicSignedPayloadJson` is null).
- `ISSUED_CREDENTIAL_ISSUER_SELECT` MUST include `issuerDid: true`, `proofFormat: true`, and `signedPayloadCompact: true`, and every returning query/read-back in `CredentialsService.patchCredential` MUST use explicit `select: ISSUED_CREDENTIAL_ISSUER_SELECT` (`repo:check` Law #4).
- `OrganizationKeyRepository` public selects MUST strictly omit `encryptedPrivateKey` and `externalKeyRef`.
- `WebhookEndpointRepository` public selects MUST strictly omit `encryptedSecret` and `previousEncryptedSecret`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Async `CredentialSigner` Port & Widened Provider Contracts (`libraries/server/src/providers/credentials/`)
- Define `CredentialSigner` interface:
  ```ts
  export type CredentialSignatureEncoding = "ieee-p1363" | "der";

  export interface CredentialSigner {
    readonly keyId: string;
    readonly verificationMethodId: string;
    readonly issuerDid: string;
    readonly algorithm: SigningKeyAlgorithm;
    readonly publicKeyMultibase: string;
    /**
     * Signs raw message bytes.
     * - `Ed25519`: ignores `hashAlgorithm`/`signatureEncoding`; returns raw 64-byte Ed25519 signature.
     * - `P-256`: defaults to `hashAlgorithm = "sha256"` and `signatureEncoding = "ieee-p1363"` (64-byte raw `r || s`,
     *   matching W3C `ecdsa-sd-2023` / `ES256` JWS). Future KMS/HSM signers convert ASN.1 DER -> IEEE P1363 internally
     *   when `signatureEncoding !== "der"`.
     */
    sign(
      payload: Uint8Array,
      options?: { hashAlgorithm?: "sha256"; signatureEncoding?: CredentialSignatureEncoding },
    ): Promise<Uint8Array>;
  }
  ```
- Refactor `SigningKeyMaterial` to expose `signer: CredentialSigner` alongside public metadata (`keyId`, `verificationMethodId`, `issuerDid`, `publicKeyMultibase`, `algorithm`), removing raw `privateKeyPkcs8Pem: string` from `CredentialStandardProvider`, `data-integrity-eddsa.util.ts`, `data-integrity-ecdsa-sd.util.ts`, and `status-list.service.ts`.
- `SigningKeyService` constructs a `LocalEncryptedCredentialSigner` (wrapping a Node `KeyObject` decrypted via `EncryptionService` strictly inside the signer implementation, never leaking PEM strings across domain/provider boundaries) and exposes:
  - `getActiveSigningMaterial(organizationId: string, tx?: Prisma.TransactionClient, algorithm?: SigningKeyAlgorithm): Promise<SigningKeyMaterial>` (preserving existing positional compatibility)
  - `getPlatformSigningMaterial(organizationId: string, tx?: Prisma.TransactionClient, algorithm?: SigningKeyAlgorithm): Promise<SigningKeyMaterial>` (always binding `issuerDid` to the immutable platform DID)
  - `getSigningMaterialForDid(organizationId: string, explicitIssuerDid: string, tx?: Prisma.TransactionClient, algorithm?: SigningKeyAlgorithm): Promise<SigningKeyMaterial>` (binding `issuerDid` and `verificationMethodId` to a verified DID owned by `organizationId`)
- Widen `CredentialStandardProvider` & `CredentialStandardManager` interfaces for non-JSON-LD future standards:
  - `SignedCredentialEnvelope`: add `proofFormat: CredentialProofFormat`, make `signedPayloadJson: Record<string, unknown> | null`, add `signedPayloadCompact?: string | null`, and widen `proofSummaryJson.type` and `proofSummaryJson.proofPurpose` to `string`.
  - `CredentialVerificationInput.payload`, `CredentialStandardProvider.supportsPayload`, `normalizePayload`, and `CredentialStandardManager.detectProvider`: accept `Record<string, unknown> | string | Uint8Array`.
  - `NormalizedCredentialPayload.proofFormat` and `CredentialVerificationOutput.proofFormat`: widen to `CredentialProofFormat`.
- Update shared contracts in `@credify/helpers` (`credentials.contracts.ts`):
  - Add `CredentialProofFormat = "DATA_INTEGRITY" | "VC_JWT" | "SD_JWT" | "MDOC_CBOR" | (string & {})`.
  - Add `CredentialStatusFilter = CredentialStatusKey | "NOT_YET_VALID"`.
  - Add `issuerDid: string`, `proofFormat: CredentialProofFormat`, `signedPayloadCompact?: string | null` to `IssuedCredentialDto` and `PublicCredentialResponseDto` (keeping `signedPayloadJson: Record<string, unknown> | null` in shared types while OBv3 always emits non-null JSON).

### 4.2 Multi-Provider Encryption Envelope (`enc:v2:`)
- In `libraries/server/src/providers/encryption/encryption-provider.interface.ts`:
  - Support both `enc:v2:<provider>:<keyId>:<base64>` (all new `encrypt()` writes) and legacy `enc:v1:<keyId>:<base64>` (read compatibility).
  - Bind AAD to `enc:v2:<provider>:<keyId>:<aad>` for `v2` envelopes and `enc:v1:<keyId>:<aad>` for `v1` envelopes.
  - Reject mismatched embedded `parsed.provider !== this.id` inside each `EncryptionProvider.decrypt(...)` implementation.
- In `EncryptionProviderManager`: add `getProviderById(id: EncryptionProviderId): EncryptionProvider`.
- In `EncryptionService`:
  - `encrypt`: guard against double-encryption of BOTH `enc:v1:` and `enc:v2:` prefixes.
  - `decrypt`: parse envelope version; route `enc:v2:<provider>:...` directly to `providerManager.getProviderById(provider)`, and route `enc:v1:...` to `providerManager.getActiveProvider()`.
- Update `LocalAesGcmProvider.verifyHealth()` (and AWS/GCP KMS provider tests) for the `enc:v2:<provider>:` format.
- Update `libraries/server/src/observability/redact.util.ts` to redact `/\benc:v[12]:[^\s"'`]+/g`.

### 4.3 Custom Domain Hybrid Anchoring & Deletion Guard
- `CredentialsService.issueCredential` and `EndorsementsService.issueEndorsement`: persist `issuerDid: signingKey.issuerDid`.
- `CredentialsService.patchCredential` & `PrivacyDsarService.eraseRecipientData`: re-sign using `existing.issuerDid` (via `getSigningMaterialForDid`) whenever `existing.issuerDid` is still controlled by `organizationId` (platform DID or an active verified custom domain of that org), preserving OB-30 §10 `(id, issuer.id)` refresh identity across domain additions/switches. If a custom domain was break-glass deleted, fall back to active org DID and emit an audit warning.
- `StatusListService`:
  - Add `DidService.resolvePlatformIssuerDid(organizationId: string)` returning the immutable platform DID (`did:web:<platform>` if `DEFAULT_ISSUER_ORG_ID` matches, else `did:web:<platform>:orgs:<orgId>`).
  - Require ALL StatusList callers (`CredentialsService`, `EndorsementsService`, `StatusListService`) to pass `getPlatformSigningMaterial` AND require `StatusListService.signStatusListDocumentTx` to verify `preloadedSigningMaterial?.issuerDid === platformDidUri && preloadedSigningMaterial.algorithm === "Ed25519"` (re-resolving via `getPlatformSigningMaterial` whenever mismatched).
  - In `getSignedStatusListCredential`: check `cachedIssuer === platformDidUri` (alongside `shard.signingKeyId === activeKey.id`) on **BOTH** the fast-path cache check AND the post-row-lock check inside `prisma.$transaction`.
  - Add an in-process singleflight `Map<string, Promise<Record<string, unknown>>>` keyed by `statusListId` so concurrent unauthenticated requests coalesce into a single KMS decrypt + DB re-sign.
  - Remove the dead custom-domain StatusList resolution branch in `VerifierService.resolveStatusListDocument`.
- `DomainsService.deleteDomain(orgId, domainId, options?: { force?: boolean })`:
  - Count active (`deletedAt: null`) rows in BOTH `issued_credentials` and `issued_endorsements` where `organizationId = orgId` and `issuerDid = "did:web:<hostname>"` via indexed Prisma `count()` queries.
  - When `activeCount > 0` and `!options?.force`, throw `409 ConflictException` with `{ code: "DOMAIN_HAS_ACTIVE_CREDENTIALS", activeCredentialCount, activeEndorsementCount, hostname, message: "..." }`.
  - When `options?.force === true`, allow deletion and emit an immutable `AuditLog` entry recording `force: true`, `hostname`, `activeCredentialCount`, and `activeEndorsementCount`.
  - Expose optional `?force=true` query flag on `DELETE /api/orgs/current/domains/:id` (`apps/backend/src/api/domains/domains.controller.ts`, guarded by `@RequireOrgPermissions("org:domains:manage")` + `ParseEntityIdPipe("dom")`).

### 4.4 `ecdsa-sd-2023` Privacy Hardening & Verifier Base-Proof Fix
- **Fail-Closed Helper:** Add `resolvePublicSignedPayloadOrThrow(row)` — whenever `row.cryptosuite === "ecdsa-sd-2023"`, throw `InternalServerErrorException("Missing redacted public payload for selective-disclosure credential.")` if `row.publicSignedPayloadJson` is null (NEVER fall back to `row.signedPayloadJson` / base proof containing `hmacKey`). Apply uniformly across `CredentialsService.toPublicDto`, `CredentialsService.getPublicCredentialAchievement`, `PublicPortalService`, `VerifierService`, and `CredentialArtifactService`.
- **`getPublicCredentialAchievement` (`GET /api/public/credentials/:id/achievement`):** Read exclusively from `resolvePublicSignedPayloadOrThrow(row)`, never raw `row.signedPayloadJson`.
- **`toPublicDto`, `PublicPortalService`, & `WalletPassService`:** When `row.cryptosuite === "ecdsa-sd-2023"`, compute effective mandatory pointers (`row.mandatoryPointersJson ?? CORE_ECDSA_SD_MANDATORY_POINTERS`) and redact `recipientName` (`"[Selective Disclosure Protected]"` when `/credentialSubject/name` is not mandatory), `achievementDescription` (`""` when `/credentialSubject/achievement/description` is not mandatory), `achievementCriteriaNarrative`, `achievementMetadata`, `subjectMetadata`, and `evidence` unless explicitly covered by mandatory pointers. Pass the redacted `publicCredential` fields (never raw `row.*`) into `walletProviderManager.getShareActions(...)` in `PublicPortalService` and apply identical mandatory-pointer redaction in `WalletPassService` (Apple `.pkpass` and Google Wallet JWT). Also null all artifact storage keys in `toPublicDto` whenever `effectiveStatus` is contained (`REVOKED`, `SUSPENDED`, or `NOT_YET_VALID`).
- **`VerifierService.attemptSingleRefresh`:** When the presented credential is an `ecdsa-sd-2023` **base proof** (`isEcdsaSd2023BaseProof(presented)`) and the refreshed document fetched from the public endpoint is a **derived proof** (`isEcdsaSd2023DerivedProof(refreshed)`), do NOT overwrite the presented base proof with the redacted derived proof; record an informational refresh check noting a newer revision exists while verifying the holder's presented base proof claims (preventing `RECIPIENT_MISMATCH`).

### 4.5 Concurrency, 5s `$transaction` Timeout Elimination & `validFrom` Fixes
- **`CredentialsService.patchCredential`:**
  - Read `existing` outside the transaction; reject `status !== "ACTIVE"` (including `REVOKED`, `SUSPENDED`, `EXPIRED`) or `erasedAt !== null` early.
  - Run validation, `validFrom` calculation, KMS decrypt, and cryptographic signing *outside* any DB transaction.
  - Commit inside a short transaction using optimistic CAS (`tx.issuedCredential.updateMany({ where: { id: existing.id, organizationId, workspaceId, revision: existing.revision, status: "ACTIVE", erasedAt: null, deletedAt: null }, data: { ... } })`), then read back with `select: ISSUED_CREDENTIAL_ISSUER_SELECT`. If `count === 0`, throw `409 ConflictException({ code: "CREDENTIAL_CONFLICT", message: "Credential was modified, revoked, suspended, or erased concurrently. Retry with latest revision." })`.
  - While `existing.validFrom > now` (`NOT_YET_VALID`), allow patching `validFrom` to any timestamp `>= existing.issuedAt` and strictly `< nextExpiresAt` (so a mistyped future year can be fixed before activation); for metadata-only patches on a future-dated credential, advance `revision` without pushing `validFrom` further forward. (Update `F032` unit/E2E assertions that previously forbade moving an unactivated future `validFrom` earlier.)
- **`SigningKeyService` (`rotateKey`, `importByokKey`, `revokeKey`):**
  - Generate/parse keypair and run `encryptionService.encrypt(...)` *outside* the DB transaction.
  - Inside a fast DB transaction (`timeout: 15_000`): lock `organizations` row (`tx.organization.update({ where: { id: organizationId }, data: { updatedAt: new Date() }, select: { id: true } })`) to eliminate `P2002` races, retire/revoke previous key scoped to `(organizationId, algorithm, keyUsage)`, insert new active key, and—strictly when `algorithm === "Ed25519" && keyUsage === "ASSERTION"` (and `activateImmediately` for BYOK)—atomically invalidate cached StatusList documents (`statusList.updateMany({ where: { organizationId }, data: { signedListCredentialJson: Prisma.DbNull, signingKeyId: null } })`).
  - After transaction commit (when Ed25519 `ASSERTION` key changed), best-effort pre-warm/re-sign active StatusList shards *outside* the tx using a single preloaded `platformSigningMaterial` (lazy singleflight on `GET /orgs/:orgId/status-lists/:id` guarantees consistency even if pre-warm is interrupted).
- **`PrivacyDsarService.eraseRecipientData`:**
  - Preload signing material once per distinct `issuerDid` outside any DB transaction.
  - Process matching credentials in bounded chunks (10 per chunk), running cryptographic re-signing *outside* DB transactions and committing each credential with an optimistic CAS guard (`where: { id, revision, erasedAt: null }`, retrying up to 2 times if a concurrent `patchCredential` incremented `revision`) so concurrent edits can never resurrect PII or trigger 5s `P2028` timeouts.
  - Avoid full-org `IssuanceBatch` scans inside DB transactions: paginate batches outside the main tx, scrub `IssuanceBatch.errorsJson` in DB, and use provider-agnostic `StorageService` / `OrgStorageAccountingService` to:
    1. Overwrite `IssuanceBatch.itemsStorageKey` and `IssuanceBatch.errorsStorageKey` with redacted JSON objects stripping matching recipient name/email (preserving `NOT NULL` storage key invariants).
    2. Scrub `RosterPreflight.rowOverridesJson`, delete `RosterPreflight.overflowPreviewsStorageKey`, and replace `RosterPreflight.rawStorageKey` with an empty redacted tombstone blob (or expire the preflight row) so binary `.xlsx` and CSV staging files retain zero erased PII, reconciling `OrgStorageAccountingService` accurately.
- **Workspace Status Filtering & OBv3 Host API Filtering:**
  - In `IssuedCredentialRepository.buildWorkspaceListWhere`:
    - `status === "ACTIVE"` MUST filter `status: "ACTIVE"`, `validFrom: { lte: now }`, and `OR: [{ expiresAt: null }, { expiresAt: { gt: now } }]`.
    - `status === "EXPIRED"` MUST filter `OR: [{ status: "EXPIRED" }, { status: "ACTIVE", validFrom: { lte: now }, expiresAt: { lte: now } }]` (preserving `NOT_YET_VALID` precedence).
    - `status === "NOT_YET_VALID"` MUST filter `status: "ACTIVE"` and `validFrom: { gt: now }`.
  - Accept `"NOT_YET_VALID"` in `ListCredentialsQueryDto`, `V1ListCredentialsQueryDto`, `CredentialsController.list`, and `V1CredentialsController.list`.
  - Add optional filter options `{ standardType?: CredentialStandard; excludeFutureValidFrom?: boolean }` to `IssuedCredentialRepository.listNonTestForRecipientEmail` and enable `{ standardType: "OBV3", excludeFutureValidFrom: true }` strictly in `Obv3HostApiService.listCredentials` (preserving existing `LearnerBackpackService` and `Obv3HostApiService.upsertCredential` behavior).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant Isolation:** Domain deletion checks strictly filter by `organizationId`; optimistic CAS on `patchCredential` scopes by `{ id, organizationId, workspaceId }`; StatusList singleflight keys include `statusListId` (globally unique UUIDv7) and verify `organizationId`; `OrganizationKey` active queries strictly scope by `(organizationId, algorithm, keyUsage)`.
- **Zero Secret Leakage:** `enc:v1:*` and `enc:v2:*` ciphertexts redacted in structured logs; `privateKeyPkcs8Pem` no longer crosses provider boundaries; `ecdsa-sd-2023` base proof (`hmacKey`) never served on any unauthenticated endpoint even if `publicSignedPayloadJson` is null.
- **GDPR Art. 17 Compliance:** `patchCredential` CAS check (`erasedAt: null`) makes PII resurrection impossible; DSAR erasure scrubs both DB rows and `StorageService` batch/roster artifacts in bounded chunks.
- **Self-Hosted Parity (`CONSTITUTION.md` Law #3):** All `F039` protocol, signer, privacy, and concurrency guarantees work identically with `BILLING_ENABLED !== "true"` and `ENCRYPTION_PROVIDER=local`.

---

## 6. Acceptance Criteria

- **AC-1 (Clean Squashed `v1.0.0` Schema & Seams):** Single `00000000000000_init_v1/migration.sql` deploys cleanly to an empty PostgreSQL 18.7 database with `IssuedCredential.{issuerDid, proofFormat, signedPayloadCompact, signedPayloadJson?}`, `IssuedEndorsement.issuerDid`, `CredentialStatusMode.NONE` + updated `CHECK` constraint, `OrganizationKey.{encryptedPrivateKey?, signerProvider, externalKeyRef?, keyUsage}` + `(organization_id, algorithm, key_usage)` partial unique index, and `WebhookEndpoint.{previousEncryptedSecret?, previousSecretExpiresAt?}`.
- **AC-2 (`CredentialSigner` Port & `enc:v2:` Multi-Provider Envelopes):** `SigningKeyMaterial` exposes async `signer: CredentialSigner` (`Ed25519` 64-byte raw, `P-256` default 64-byte `ieee-p1363`) with zero `privateKeyPkcs8Pem` on the provider interface; `EncryptionService.encrypt` emits `enc:v2:<provider>:<keyId>:<base64>` and rejects double encryption of `enc:v1:`/`enc:v2:`; `EncryptionService.decrypt` decrypts both `enc:v2:` (routing to embedded provider ID and rejecting mismatched providers) and legacy `enc:v1:`; `redact.util.ts` redacts both `enc:v1:` and `enc:v2:`.
- **AC-3 (Custom-Domain Hybrid Anchoring & Deletion Guard):** Credentials and endorsements persist `issuerDid`; `PATCH` and GDPR erasure preserve original `issuerDid`; platform StatusLists always sign with the immutable platform DID across all callers and validate `cachedIssuer === platformDidUri` on both fast-path and locked cache reads with singleflight coalescing; `DELETE /api/orgs/current/domains/:id` returns `409 DOMAIN_HAS_ACTIVE_CREDENTIALS` when active credentials or endorsements exist unless `?force=true` is passed (which audit-logs the break-glass counts).
- **AC-4 (Fail-Closed `ecdsa-sd-2023` Privacy & Verifier Refresh):** Public endpoints fail closed (500, never returning `signedPayloadJson`) if `publicSignedPayloadJson` is null on an `ecdsa-sd-2023` credential; `GET /api/public/credentials/:id/achievement`, `toPublicDto`, `PublicPortalService` share actions, and `WalletPassService` redact non-mandatory claims using `mandatoryPointersJson`; `VerifierService` verifies a patched `ecdsa-sd-2023` holder base proof with recipient email match as `VALID` (never `RECIPIENT_MISMATCH`).
- **AC-5 (Optimistic CAS & Zero 5s Transaction Timeouts):** Concurrent `patchCredential` calls return `409 CREDENTIAL_CONFLICT` with zero lost updates and never mutate `REVOKED`/`SUSPENDED`/`EXPIRED`/`erasedAt != null` credentials; `rotateKey`/`revokeKey`/`importByokKey` invalidate StatusLists inside a fast org-locked tx and pre-warm outside the tx (passing a 25-shard test); `PrivacyDsarService.eraseRecipientData` handles 25+ credentials without `P2028` and scrubs `StorageService` batch/roster PII files.
- **AC-6 (`validFrom` & OBv3 Host Filtering):** `?status=ACTIVE` excludes `validFrom > now`; `?status=EXPIRED` excludes `validFrom > now`; `?status=NOT_YET_VALID` returns future-dated `ACTIVE` credentials; future `validFrom` can be corrected earlier before activation; `Obv3HostApiService.listCredentials` excludes non-`OBV3` and `validFrom > now` rows without affecting `LearnerBackpackService`.
- **AC-7 (Constitutional & Mechanical Gate):** `pnpm run db:generate`, `pnpm run verify`, and `pnpm run test:e2e` pass with zero violations.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm run verify
pnpm --filter @credify/server test
pnpm --filter @credify/backend exec node ../../scripts/e2e-prepare-schema.mjs e2e_backend 2 -- vitest run --config vitest.e2e.config.ts
pnpm run test:e2e
```
