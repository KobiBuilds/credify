---
id: F020
title: GCP-Native Pluggable Infrastructure (GcpKmsProvider Cloud KMS Envelope Encryption & GcsStorageProvider Keyless GCS Storage)
milestone: M4
wedge: Cloud / OSS
license_zone: AGPL-3.0
status: in-progress
depends_on: [F003, F019]
---

# F020 — GCP-Native Pluggable Infrastructure (`GcpKmsProvider` & `GcsStorageProvider`)

## 1. Objective & Market Link

Extend Credify's interface-first pluggable provider architecture (`CONSTITUTION.md` Law #9, `F003`, `ADR-009`) with native Google Cloud Platform providers so both Credify Cloud (`europe-west1` Smart-Hybrid GCE → Stage 3 GKE Autopilot) and GCP self-hosters operate **100% keylessly via Google Application Default Credentials (ADC / VM Service Account / GKE Workload Identity)** — eliminating static HMAC keys and raw master encryption keys from environment variables and VM disks:

- **`GcpKmsProvider` (`ENCRYPTION_PROVIDER=gcp-kms`):** Envelope-encrypts per-organization Ed25519 private keys (`OrganizationKey`), SMTP credentials (`SmtpConfig`), webhook signing secrets (`WebhookEndpoint`), LTI 1.3 private keys/webhook secrets (`LmsRegistration`, `LmsCourseRule`), and Apple Wallet push tokens (`AppleWalletDeviceRegistration`) using Google Cloud KMS symmetric keys (`@google-cloud/kms`) with fail-closed CRC32C end-to-end integrity verification and zero plaintext key retention in memory.
- **`GcsStorageProvider` (`STORAGE_PROVIDER=gcs`):** Stores and serves baked PDF/PNG/SVG/OG credential artifacts, uploaded template backgrounds, and staged roster preflights in Google Cloud Storage (`@google-cloud/storage`) with canonical traversal-safe keys (`CONSTITUTION.md` Law #10), keyless V4 signed URLs (via ADC / IAM Credentials `signBlob`), public CDN base-URL support, and emulator endpoint override (`GCS_API_ENDPOINT`) for deterministic testing — while keeping `apps/frontend` `VariableContext` (`storageProvider`) accurately synced with `"local" | "s3" | "gcs"`.

---

## 2. Explicit Non-Goals

- Removing or breaking `LocalAesGcmProvider`, `AwsKmsProvider`, `LocalStorageProvider`, or `S3StorageProvider` (all existing providers remain first-class citizens).
- Automated online re-encryption/migration CLI from `local`/`aws-kms` to `gcp-kms` (key migration uses standard `ENCRYPTION_READ_ONLY` + offline re-wrap patterns).
- Provisioning Terraform GCP IAM, KMS key rings, or GCS buckets inside the public `credify` repo (those live in the private `credify-cloud-infra` repo per `ADR-009`).
- Adding GCP Cloud HSM asymmetric direct signing inside Cloud KMS (per-org Ed25519 signing keys remain envelope-encrypted in `OrganizationKey` for BYOK portability and OBv3 conformance per `ADR-004`).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

- `GcpKmsProvider` produces standard `enc:v1:<keyId>:<base64>` encrypted envelopes (`ENCRYPTION_ENVELOPE_REGEX`) compatible with all existing encrypted columns (`OrganizationKey.encryptedPrivateKey`, `WebhookEndpoint.encryptedSecret`, `SmtpConfig.encryptedPassword`, `LmsRegistration.encryptedToolPrivateKey`, `LmsCourseRule.encryptedWebhookSecret`, `AppleWalletDeviceRegistration.encryptedPushToken`).
- `GcsStorageProvider` stores canonical storage keys (`public/...`, `private/...`) matching all existing storage-key columns (`pdfKey`, `pngKey`, `svgKey`, `ogImageKey`, `backgroundStorageKey`, `itemsStorageKey`, `rawStorageKey`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Encryption Provider Extension (`libraries/server/src/providers/encryption/`)

1. **Interface & Manager Updates:**
   - Widen `EncryptionProviderId` in `encryption-provider.interface.ts`:
     ```ts
     export type EncryptionProviderId = "local" | "aws-kms" | "gcp-kms";
     ```
   - Register `GcpKmsProvider` in `EncryptionProviderManager` (accepting `gcpKmsProvider?: GcpKmsProvider` optionally or updating existing unit tests in `encryption.service.spec.ts` cleanly) and `ServerModule`. Core domain services continue injecting `EncryptionService` with zero provider branching (`Law #9`).

2. **`GcpKmsProvider` (`libraries/server/src/providers/encryption/gcp-kms.provider.ts`):**
   - `readonly id = "gcp-kms" as const;`
   - Uses `@google-cloud/kms` (`KeyManagementServiceClient`), authenticating via standard Google ADC (GCE VM Service Account, GKE Workload Identity, or `GOOGLE_APPLICATION_CREDENTIALS`).
   - Supports `setClientForTesting(client: GcpKmsClientLike | null)` for fast deterministic unit tests (mirroring `AwsKmsProvider`).
   - **Environment Variables:**
     - `GCP_KMS_KEY_NAME` (required when `ENCRYPTION_PROVIDER=gcp-kms`): full Cloud KMS CryptoKey resource path matching:
       `^projects\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/locations\/[a-z0-9-]+\/keyRings\/[a-zA-Z0-9_-]{1,63}\/cryptoKeys\/[a-zA-Z0-9_-]{1,63}$`
     - `GCP_KMS_KEY_ALIAS` (optional, default `"gcpkms"`, must match `ENCRYPTION_KEY_ID_REGEX`).
   - **Envelope Cryptography & Integrity:**
     - `encrypt(plaintext: string, aad?: string): Promise<string>`:
       1. Generates a fresh 32-byte CSPRNG data encryption key (`dek = randomBytes(AES_256_KEY_BYTES)`).
       2. Constructs deterministic `additionalAuthenticatedData = buildEnvelopeAad(keyId, aad)`.
       3. Computes unsigned 32-bit CRC32C checksums (`crc32c.util.ts` — pure TypeScript, zero native binary dependency) for `dek` and `additionalAuthenticatedData`.
       4. Calls Cloud KMS `encrypt({ name: kmsKeyName, plaintext: dek, additionalAuthenticatedData, plaintextCrc32c: { value: ... }, additionalAuthenticatedDataCrc32c: { value: ... } })`.
       5. **Fail-closed integrity verification:** verifies `response.name` is present, `response.verifiedPlaintextCrc32c === true`, `response.verifiedAdditionalAuthenticatedDataCrc32c === true`, `response.ciphertext` is non-empty, `response.ciphertextCrc32c?.value` is present, and local CRC32C of `response.ciphertext` matches `Number(response.ciphertextCrc32c.value)`. Throws immediately on any omission or mismatch!
       6. Encrypts `plaintext` locally using `aes-256-gcm` with 12-byte random IV and `additionalAuthenticatedData`.
       7. Serializes binary payload `[ENVELOPE_BINARY_VERSION (1B), edkLen (2B UInt16BE), encryptedDataKey, iv (12B), authTag (16B), ciphertext]` and wraps via `formatEncryptionEnvelope(keyId, payload)`.
       8. **Always zeroes `dek` (`dek.fill(0)`) inside a `finally` block.**
     - `decrypt(ciphertext: string, aad?: string): Promise<string>`:
       1. Parses envelope via `parseEncryptionEnvelope(ciphertext)` and validates binary version + byte bounds.
       2. Reconstructs `additionalAuthenticatedData = buildEnvelopeAad(keyId, aad)` and CRC32C checksums.
       3. Calls Cloud KMS `decrypt({ name: kmsKeyName, ciphertext: encryptedDataKey, additionalAuthenticatedData, ciphertextCrc32c: { value: ... }, additionalAuthenticatedDataCrc32c: { value: ... } })`.
       4. **Fail-closed integrity verification:** asserts `response.plaintext` is present, `response.plaintextCrc32c?.value` is present (never skipping check if omitted), local CRC32C of `response.plaintext` matches `Number(response.plaintextCrc32c.value)`, and `dek.byteLength === AES_256_KEY_BYTES`.
       5. Decrypts AES-256-GCM payload and returns UTF-8 plaintext, **always zeroing BOTH the local `Buffer` view (`dek.fill(0)`) AND the raw `response.plaintext` `Uint8Array` inside `finally`** (mirroring `AwsKmsProvider`).
     - `verifyHealth(): Promise<void>`:
       - Validates configuration (`GCP_KMS_KEY_NAME`, `GCP_KMS_KEY_ALIAS`) and caches successful metadata checks for a short TTL (`30_000ms`, bypassed when `setClientForTesting` is active) to avoid hammering KMS control-plane quotas on frequent `/api/health/ready` scrapes.
       - Calls `client.getCryptoKey({ name: kmsKeyName })` and asserts `cryptoKey.purpose === "ENCRYPT_DECRYPT"` AND (unless `process.env.ENCRYPTION_READ_ONLY?.trim() === "true"`) `cryptoKey.primary?.state === "ENABLED"`.
   - `ENCRYPTION_READ_ONLY="true"` continues to be enforced upstream in `EncryptionService.encrypt()`, permitting safe Cloud KMS decryption during DR restore drills without allowing writes.

### 4.2 Storage Provider Extension & Frontend Runtime Context (`libraries/server`, `libraries/react-shared`, `apps/frontend`)

1. **Interface & Manager Updates (`libraries/server/src/providers/storage/`):**
   - Widen `StorageProviderId` in `storage-provider.interface.ts`:
     ```ts
     export type StorageProviderId = "local" | "s3" | "gcs";
     ```
   - Register `GcsStorageProvider` in `StorageProviderManager` (updating unit test constructors cleanly in `storage.service.spec.ts` / `storage.controller.spec.ts`) and `ServerModule`.

2. **`GcsStorageProvider` (`libraries/server/src/providers/storage/gcs-storage.provider.ts`):**
   - `readonly id = "gcs" as const;`
   - Uses `@google-cloud/storage` (`Storage`), authenticating via Google ADC (keyless on GCE/GKE), with optional `apiEndpoint` (`GCS_API_ENDPOINT`) for local/CI emulator testing and `setTestingOverrides(bucketLike)` for unit testing.
   - When `GCS_SIGNING_SERVICE_ACCOUNT_EMAIL` is explicitly set (signing as a distinct impersonated SA rather than the VM/pod's own ADC SA), constructs `new Storage({ authClient: new Impersonated({ sourceClient, targetPrincipal: email, targetScopes: ["https://www.googleapis.com/auth/devstorage.read_write"] }) })` via `google-auth-library` (when unset, `new Storage()` natively uses ADC + IAM `signBlob` for the attached VM/Workload Identity SA).
   - **Environment Variables:**
     - `GCS_BUCKET` (required when `STORAGE_PROVIDER=gcs`): valid GCS bucket name (`3`–`63` chars, `/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/`, rejecting `..` and `goog` prefix).
     - `GCS_PUBLIC_URL` (optional): public HTTP/HTTPS CDN origin without trailing slash (used for unsigned `public/*` object URLs).
     - `GCS_API_ENDPOINT` (optional): HTTP/HTTPS emulator endpoint without trailing slash (e.g., `http://127.0.0.1:4443`).
     - `GCS_SIGNING_SERVICE_ACCOUNT_EMAIL` (optional): valid service account email for impersonated V4 URL signing.
   - **Methods & Security Invariants:**
     - Every method (`upload`, `get`, `exists`, `delete`, `getUrl`) first runs `canonicalizeStorageKey(key)` (rejecting `..`, `\\`, null bytes, leading slashes, or invalid prefixes per `Law #10`).
     - `upload(input)`: writes buffer via `file.save(bodyBuf, { resumable: false, contentType: input.contentType, metadata: { contentType: input.contentType, ...(input.cacheControl ? { cacheControl: input.cacheControl } : {}) } })` and returns `StorageObjectMetadata`.
     - `get(key)`: downloads object bytes (`file.download()`) AND fetches metadata (`file.getMetadata()`) to populate `contentType`, `cacheControl`, and `sizeBytes`; maps GCS `404` (`err.code === 404`) cleanly to NestJS `NotFoundException`.
     - `exists(key)`: returns boolean from `file.exists()`.
     - `delete(key)`: deletes object (`file.delete({ ignoreNotFound: true })`) for idempotent cleanup.
     - `getUrl(key, options)`:
       - Validates `options?.expiresInSeconds` identically to `LocalStorageProvider` and `S3StorageProvider` — rejects non-integer or `<= 0` values with `BadRequestException` (clamping valid upper bound at `3600s`, default `900s`).
       - If `options?.signed !== true` and `normalizedKey.startsWith("public/")` and `GCS_PUBLIC_URL` is configured: returns `${GCS_PUBLIC_URL}/${encodeStoragePathSegments(normalizedKey)}`.
       - Otherwise generates a GCS V4 signed read URL (`file.getSignedUrl({ version: "v4", action: "read", expires: Date.now() + ttlSeconds * 1000 })`).
     - **`readForHttpDelivery(_key, _access)` (Critical Auth Boundary — Matches `S3StorageProvider`):**
       - MUST unconditionally throw `NotFoundException("Direct local storage endpoint is disabled when using GCS storage.")` so unauthenticated `GET /api/storage/*key` requests can **never** bypass signed URLs or download `private/*` rosters/PII!
     - `verifyHealth(): Promise<void>`: validates `GCS_BUCKET` and caches a short-TTL (`30_000ms`, bypassed in tests) `bucket.exists()` check asserting `[true]`, throwing a sanitized error otherwise.

3. **Frontend `VariableContext` Parity (`libraries/react-shared` & `apps/frontend`):**
   - Widen `CredifyRuntimeVars.storageProvider` in `libraries/react-shared/src/context/variable-context.tsx` to `"local" | "s3" | "gcs"`.
   - Update `apps/frontend/src/app/layout.tsx` to pass `"gcs"` when `process.env.STORAGE_PROVIDER === "gcs"` (instead of silently coercing it to `"local"`), ensuring `RuntimeStatusCard` accurately renders `gcs`.

### 4.3 `ConfigurationChecker`, `.env.example` & `turbo.json` Updates

- Update `libraries/helpers/src/configuration/configuration.checker.ts`:
  - Add `"gcp-kms"` to `VALID_ENCRYPTION_PROVIDERS` and `"gcs"` to `VALID_STORAGE_PROVIDERS`.
  - When `ENCRYPTION_PROVIDER === "gcp-kms"`: require valid `GCP_KMS_KEY_NAME`; validate optional `GCP_KMS_KEY_ALIAS` against `ENCRYPTION_KEY_ID_REGEX`.
  - When `STORAGE_PROVIDER === "gcs"`: require valid `GCS_BUCKET` (rejecting `..` and `goog` prefix); validate optional `GCS_PUBLIC_URL` and `GCS_API_ENDPOINT` as valid URLs without trailing slashes; validate optional `GCS_SIGNING_SERVICE_ACCOUNT_EMAIL` as a valid email format.
- Update `.env.example` with empty placeholder entries for `GCP_KMS_KEY_NAME`, `GCP_KMS_KEY_ALIAS`, `GCS_BUCKET`, `GCS_PUBLIC_URL`, `GCS_API_ENDPOINT`, and `GCS_SIGNING_SERVICE_ACCOUNT_EMAIL` (`Law #10`), and add them to `turbo.json` `test:e2e.passThroughEnv`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Required Least-Privilege GCP IAM Roles (`ADR-009` Alignment):**
  - Runtime SA (`credify-dev` / `stage` / `prod`):
    - Cloud KMS CryptoKey IAM: `roles/cloudkms.cryptoKeyEncrypterDecrypter` + `roles/cloudkms.viewer` (required for `verifyHealth()` `getCryptoKey`; never `roles/cloudkms.admin` or key destroy permissions).
    - GCS Bucket IAM: `roles/storage.objectAdmin` + `roles/storage.legacyBucketReader` (required for `verifyHealth()` `bucket.exists()`).
    - Service Account IAM (on itself or signing target SA): `roles/iam.serviceAccountTokenCreator` (enables keyless V4 signed URLs via `iamcredentials.googleapis.com`).
  - DR Restore-Drill SA: `roles/cloudkms.cryptoKeyDecrypter` + `roles/cloudkms.viewer` only (paired with `ENCRYPTION_READ_ONLY="true"`).
- **Cryptographic Integrity & AAD Binding:** Every Cloud KMS wrap/unwrap binds `additionalAuthenticatedData = enc:v1:<keyId>:<aad>` AND enforces fail-closed CRC32C checksum verification in both directions. Tampering with `keyId`, `aad`, IV, auth tag, ciphertext, or omitting `plaintextCrc32c` fails closed.
- **Zero Static GCP Keys Required:** Neither provider requires `GOOGLE_APPLICATION_CREDENTIALS` JSON files on GCE or GKE; both rely natively on GCP metadata server ADC.
- **Zero Plaintext DEK Leaks:** Both the local `Buffer` view and raw `Uint8Array` returned by Cloud KMS are zeroed (`fill(0)`) inside `finally` blocks on both success and failure paths, and never logged.
- **Direct Proxy Disabled on GCS:** `readForHttpDelivery()` throws `NotFoundException` (matching `S3StorageProvider`), ensuring `GET /api/storage/private/*` never exposes private objects.
- **Path Traversal Guard (`Law #10`):** `GcsStorageProvider` rejects `../`, `\\`, null bytes, and unprefixed keys identically to `LocalStorageProvider` and `S3StorageProvider`.
- **Self-Host Parity (`Law #3`):** Self-hosters running on GCP VMs or GKE get `gcp-kms` and `gcs` with `BILLING_ENABLED="false"` without restrictions.

---

## 6. Acceptance Criteria

- `AC-1`: `ENCRYPTION_PROVIDER=gcp-kms` resolves to `GcpKmsProvider` via `EncryptionProviderManager` without any domain service checking `process.env.ENCRYPTION_PROVIDER`.
- `AC-2`: `GcpKmsProvider.encrypt()` and `decrypt()` perform full AES-256-GCM envelope round-trip with Cloud KMS DEK wrap/unwrap, enforce matching AAD and fail-closed CRC32C checksum validation (rejecting missing or corrupted CRC32C and mismatched AAD), zero both local `Buffer` and raw `Uint8Array` plaintext DEKs in `finally`, and respect `ENCRYPTION_READ_ONLY="true"`.
- `AC-3`: `GcpKmsProvider.verifyHealth()` validates config, calls `getCryptoKey`, verifies `purpose === "ENCRYPT_DECRYPT"` and `primary.state === "ENABLED"` (unless `ENCRYPTION_READ_ONLY="true"`), and caches healthy checks for 30s.
- `AC-4`: `STORAGE_PROVIDER=gcs` resolves to `GcsStorageProvider` via `StorageProviderManager`; supports `upload`, `get` (with metadata `contentType`/`cacheControl`), `exists`, `delete`, `getUrl` (`GCS_PUBLIC_URL` for unsigned `public/*` and V4 signed URLs rejecting non-integer/`<= 0` TTLs with `BadRequestException`), and cached `verifyHealth()`; `readForHttpDelivery()` unconditionally throws `NotFoundException`.
- `AC-5`: `GcsStorageProvider` canonicalizes all keys and rejects traversal payloads (`../`, leading `/`, null bytes) with `BadRequestException`, and maps missing GCS `404` objects cleanly to `NotFoundException`.
- `AC-6`: `CredifyRuntimeVars.storageProvider` and `apps/frontend/src/app/layout.tsx` support `"gcs"` without coercing it to `"local"`.
- `AC-7`: `ConfigurationChecker` accepts valid `gcp-kms` and `gcs` configs and emits explicit `error` issues for missing/malformed `GCP_KMS_KEY_NAME`, `GCP_KMS_KEY_ALIAS`, `GCS_BUCKET`, `GCS_PUBLIC_URL`, `GCS_API_ENDPOINT`, or `GCS_SIGNING_SERVICE_ACCOUNT_EMAIL`; `.env.example` documents all variables with empty values only (`Law #10`).

---

## 7. Verification Plan

```bash
# ConfigurationChecker & react-shared VariableContext unit tests
pnpm --filter @credify/helpers test
pnpm --filter @credify/react-shared test

# Provider unit tests (mocked Cloud KMS w/ CRC32C tamper & missing-CRC32C fail-closed tests;
# mocked GCS bucket/metadata/signed-URL/traversal/readForHttpDelivery-404 tests)
pnpm --filter @credify/server test

# Full repo hygiene, lint (incl. Law #9 no provider env in domains), typecheck, unit & build gate
pnpm run verify

# Live-stack integration & E2E verification (OBv3 keygen/sign/verify & artifact flows with injectable GcpKmsProvider & GcsStorageProvider)
pnpm run test:e2e

# Live browser E2E verifying frontend SSR VariableContext with updated storageProvider union
pnpm run test:e2e:browser
```
