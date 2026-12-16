---
id: F003
title: Pluggable Infrastructure Providers (Encryption, Storage, Email) & Zero-Fork Self-Host Billing Bypass
milestone: M0
wedge: Core / W1
license_zone: AGPL-3.0
status: verified
depends_on: [F002]
---

# F003 — Pluggable Infrastructure Providers & Zero-Fork Self-Host Billing

## 1. Objective & Market Link

Establish Credify's pluggable infrastructure spine (`EncryptionService`, `StorageService`, `EmailService`, and `BillingService`) with hardened security defaults and **Zero-Fork Self-Hosted Parity** (`CONSTITUTION.md` Law #3):

- **Authenticated Envelope Encryption (`CONSTITUTION.md` Law #4 & #9, `ADR-004`):** Encrypt upcoming per-organization Ed25519 keys (`F005`), outbound webhook secrets (`F008`), and custom SMTP credentials (`F009`) at rest using `enc:v1:<keyId>:<base64>` with Additional Authenticated Data (`AAD`) binding, zero-downtime local keyring rotation (`LocalAesGcmProvider`), AWS KMS envelope data-key encryption (`AwsKmsProvider`), fail-fast `onModuleInit()` self-tests, and `ENCRYPTION_READ_ONLY` maintenance mode.
- **Traversal-Safe & XSS-Hardened Object Storage (`CONSTITUTION.md` Law #7 & #10, `ADR-003`):** Provide a unified `StorageService` across `LocalStorageProvider` and `S3StorageProvider` (AWS S3, Cloudflare R2, MinIO) that rejects path traversal, symlink escapes, and unsafe SVG payloads (`<script>`, inline `on*` handlers, `javascript:`/`data:text/html` URIs, `<foreignObject>`, XXE) **without mutating valid bytes**, while serving `public/*` assets directly and protecting non-public local files with expiring HMAC-SHA256 URLs.
- **Zero-Lock-In Transactional Email (`CONSTITUTION.md` Law #9):** Support `console`, `nodemailer` (any self-hosted SMTP server), `resend` (native `fetch`), and `ses` (`@aws-sdk/client-sesv2`) behind `EmailProvider`, wiring `EmailService` into `F002`'s `AUTH_MAILER_PORT` without modifying `AuthService` or `OrgInvitesService`.
- **Zero-Fork Self-Host Billing & Atomic Batch Quota Enforcement (`CONSTITUTION.md` Law #3 & #8):** Bypass every plan limit with zero database overhead whenever `BILLING_ENABLED !== "true"` (`UnlimitedSelfHostProvider`). In Cloud mode (`BILLING_ENABLED === "true"`), unlock unlimited workspaces, members, and templates on all paid tiers (`STARTER`, `GROWTH`, `SCALE`), enforce full batch deltas (`currentUsage + requestedDelta <= effectiveLimit`) atomically before creating rows, and process Stripe webhooks under strict no-throw discipline.

---

## 2. Explicit Non-Goals

- Per-organization custom `SmtpConfig` database model, custom CNAME domain routing, and automated SESv2 DKIM DNS record wizard (`F009`).
- `OrganizationKey` (`did:web` Ed25519 signing keys, `F005`) and `WebhookEndpoint` (outbound B2B webhook secrets, `F008`) tables — both consume `F003`'s `EncryptionService` when introduced.
- `CredentialTemplate` (`F007`) and `IssuedCredential` (`F005` / `F008`) tables — `F003` introduces atomic usage/reservation counters on `Organization` (`periodCredentialsIssued`, `activeTemplatesCount`) so `PlanGateGuard` and `BillingService` work end-to-end now and plug directly into `F005`–`F008`.
- Public or tenant-facing HTTP file upload endpoints (e.g., `POST /api/storage` or `POST /api/orgs/current/assets`) — `StorageService.upload()` is an internal `@credify/server` capability consumed by template/render/roster services (`F007`, `F010`). Only the hardened read route `GET /api/storage/*` is exposed for `STORAGE_PROVIDER=local`.
- Active Hosted Credential metering rollup jobs and overage invoice line-items (`F018`).
- Frontend dashboard Billing UI pages and SWR hooks (`F004`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f003_pluggable_infra_and_billing`). All primary keys use `@id @default(uuid())` and all tables/columns map to `snake_case`.

### 3.1 Prisma Enums & Models

1. **`PlanTier` Enum** (`@@map("plan_tier")`)
   - Values: `FREE`, `STARTER`, `GROWTH`, `SCALE`

2. **`BillingWebhookStatus` Enum** (`@@map("billing_webhook_status")`)
   - Values: `PROCESSING`, `PROCESSED`, `IGNORED`, `FAILED`

3. **`Organization` (`@@map("organizations")`) — extends `F002` model**
   - Existing `F002` fields preserved unchanged (`id`, `name`, `slug`, `logoUrl`, `deletedAt`, `createdAt`, `updatedAt`).
   - Added columns:
     - `planTier PlanTier @default(FREE) @map("plan_tier")`
     - `stripeCustomerId String? @unique @map("stripe_customer_id")`
     - `stripeSubscriptionId String? @unique @map("stripe_subscription_id")`
     - `extraCredits Int @default(0) @map("extra_credits")`
     - `periodCredentialsIssued Int @default(0) @map("period_credentials_issued")`
     - `activeTemplatesCount Int @default(0) @map("active_templates_count")`
     - `billingPeriodStart DateTime? @map("billing_period_start")`
     - `billingPeriodEnd DateTime? @map("billing_period_end")`
   - Added relation:
     - `billingWebhookEvents BillingWebhookEvent[]`
   - **Explicit `select` Projections (`CONSTITUTION.md` Law #4):**
     - `ORGANIZATION_PUBLIC_SELECT` (from `F002`) remains `{ id, name, slug, logoUrl, createdAt, updatedAt }` so general organization and auth endpoints never expose Stripe IDs or internal counters.
     - `ORGANIZATION_BILLING_SELECT` (internal to `OrganizationRepository` / `BillingService`) selects `{ id, planTier, extraCredits, periodCredentialsIssued, activeTemplatesCount, billingPeriodStart, billingPeriodEnd, stripeCustomerId, stripeSubscriptionId }`.
     - `stripeCustomerId` and `stripeSubscriptionId` are **never** serialized in HTTP responses; `GET /api/orgs/current/billing` maps them to boolean flags `hasBillingCustomer` and `hasActiveSubscription`.

4. **`BillingWebhookEvent` (`@@map("billing_webhook_events")`)**
   - `id String @id @default(uuid())`
   - `stripeEventId String @unique @map("stripe_event_id")`
   - `type String` — Stripe event type (e.g., `"checkout.session.completed"`, `"invoice.paid"`)
   - `organizationId String? @map("organization_id")` (FK → `Organization.id`, `onDelete: SetNull`)
   - `status BillingWebhookStatus`
   - `errorMessage String? @map("error_message")` — sanitized failure summary (truncated to `<= 1024` chars; never raw stack traces or secrets)
   - `processedAt DateTime? @map("processed_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes: `@@index([organizationId, createdAt])`, `@@index([status, createdAt])`
   - **Privacy & Projection Note:** Raw Stripe event JSON payloads are intentionally not persisted to avoid storing cardholder/billing PII in PostgreSQL.

### 3.2 Encrypted Fields at Rest

None in `F003`'s own tables (`stripeCustomerId` and `stripeSubscriptionId` are opaque non-secret identifiers requiring `@unique` index equality lookups for webhook routing, protected via `select` omission). `F003` ships `EncryptionService` so `OrganizationKey` (`F005`), `WebhookEndpoint` (`F008`), and `SmtpConfig` (`F009`) encrypt secret material at rest from day one.

### 3.3 System RBAC Permission Extensions

Extend `Permission` and `SYSTEM_ROLES` in `libraries/server/src/domains/rbac/rbac.constants.ts` (idempotently applied via `RolesService.ensureSystemRoles()` on boot and `prisma/seed.ts`):

- Add `"org:billing:read"` and `"org:billing:manage"` to `OWNER` and `ADMIN`.
- `MEMBER` and `VIEWER` do **not** receive `org:billing:read` or `org:billing:manage`.

---

## 4. Interfaces, Contracts & Endpoints

Per `CONSTITUTION.md` Law #9, core domain services, controllers, and guards never branch on concrete provider names (`if (provider === "s3")` or `if (provider === "resend")`). Every infrastructure pillar exposes a strict TypeScript interface + manager registry under `libraries/server/src/providers/`.

### 4.1 Encryption (`libraries/server/src/providers/encryption/`)

```ts
export type EncryptionProviderId = "local" | "aws-kms";

export interface EncryptionProvider {
  readonly id: EncryptionProviderId;
  encrypt(plaintext: string, aad?: string): Promise<string>;
  decrypt(ciphertext: string, aad?: string): Promise<string>;
  verifyHealth(): Promise<void>;
}
```

- **Envelope Format:** `enc:v1:<keyId>:<base64>`
  - `<keyId>` matches `/^[a-zA-Z0-9_-]{1,64}$/` (never contains `:`).
  - Additional Authenticated Data (`AAD`): Both providers bind UTF-8 `"enc:v1:" + keyId + ":" + (aad ?? "")` as GCM authenticated data (and KMS `EncryptionContext: { scope: aad ?? "default", keyId }` on `aws-kms`), preventing `<keyId>` header tampering and cross-tenant/cross-column ciphertext transplant attacks (e.g., passing `aad = "org:" + organizationId + ":signing-key"`).
- **Adapters & Registry:**
  - `LocalAesGcmProvider` (`id: "local"`):
    - Uses Node `crypto` `aes-256-gcm` with 32-byte key(s), random 12-byte IV (`crypto.randomBytes(12)`), and 16-byte authentication tag.
    - Binary payload encoded in `<base64>`: `0x01 (1B version) || iv (12B) || authTag (16B) || ciphertext`.
    - Keyring resolution: Active encryption key ID defaults to `ENCRYPTION_LOCAL_KEY_ID || "default"` backed by `ENCRYPTION_LOCAL_KEY` (64 hex chars = 32 bytes). Optional `ENCRYPTION_LOCAL_KEYS` (`"k1:<64hex>,k2:<64hex>"`) loads additional historical/rotated keys into an in-memory `Map<string, Buffer>`. `encrypt()` always uses the active `keyId`; `decrypt()` resolves `<keyId>` from the keyring map and throws if unknown or if auth-tag/AAD verification fails.
  - `AwsKmsProvider` (`id: "aws-kms"`):
    - Uses `@aws-sdk/client-kms` envelope encryption (`GenerateDataKeyCommand` with `KeySpec: "AES_256"`) so secrets of any size work without AWS KMS's 4 KB direct plaintext ceiling.
    - Encrypts plaintext locally using AES-256-GCM with the ephemeral 32-byte data key, zeroes the plaintext data key buffer (`fill(0)`) in a `finally` block, and encodes `0x01 (1B version) || uint16BE(encryptedDataKey.byteLength) || encryptedDataKey || iv (12B) || authTag (16B) || ciphertext` as `<base64>`.
    - `<keyId>` defaults to `AWS_KMS_KEY_ALIAS` (if set, matching `/^[a-zA-Z0-9_-]{1,64}$/`) or `"kms"`. On `decrypt()`, calls KMS `DecryptCommand` with `CiphertextBlob: encryptedDataKey`, `KeyId: AWS_KMS_KEY_ID`, and matching `EncryptionContext`, zeroes the recovered plaintext data key in `finally`, and verifies the GCM auth tag.
  - `EncryptionProviderManager`: Selects active `EncryptionProvider` from `ENCRYPTION_PROVIDER` (`default: "local"`).
  - `EncryptionService` (`implements OnModuleInit`):
    - `onModuleInit()` invokes `provider.verifyHealth()`:
      - `LocalAesGcmProvider.verifyHealth()` validates all keyring entries (32-byte non-zero buffers) and executes an in-memory round-trip encrypt + decrypt + tamper-rejection self-test directly on the provider (succeeds even when `ENCRYPTION_READ_ONLY="true"`, while failing fast on missing/malformed keys).
      - `AwsKmsProvider.verifyHealth()` validates `AWS_KMS_KEY_ID` and `AWS_REGION` configuration and client initialization.
    - `encrypt(plaintext: string, aad?: string)`:
      1. If `ENCRYPTION_READ_ONLY === "true"`, throws `ServiceUnavailableException` (`503`) before touching the provider.
      2. If `plaintext.startsWith("enc:v1:")`, throws `BadRequestException` (`400`) to block double-encryption and ciphertext-oracle injection.
      3. Delegates to active `EncryptionProvider.encrypt(plaintext, aad)`.
    - `decrypt(ciphertext: string, aad?: string)`: Validates strict `enc:v1:<keyId>:<base64>` structure and delegates to active `EncryptionProvider.decrypt(ciphertext, aad)`. Works normally when `ENCRYPTION_READ_ONLY === "true"`.
    - `isEncrypted(value: string): boolean`: Pure helper checking the `enc:v1:<keyId>:<base64>` envelope shape.

### 4.2 Storage (`libraries/server/src/providers/storage/` & `apps/backend/src/api/storage/`)

```ts
export type StorageProviderId = "local" | "s3";

export interface StorageUploadInput {
  key: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
}

export interface StorageObjectMetadata {
  key: string;
  sizeBytes: number;
  contentType: string;
  etag?: string;
}

export interface StorageObjectData {
  body: Buffer;
  contentType: string;
  sizeBytes: number;
  cacheControl?: string;
}

export interface StorageGetUrlOptions {
  expiresInSeconds?: number; // default 900 (15m) for signed URLs
  signed?: boolean;          // force signed URL even if public URL is available
}

export interface StorageProvider {
  readonly id: StorageProviderId;
  upload(input: StorageUploadInput): Promise<StorageObjectMetadata>;
  get(key: string): Promise<StorageObjectData>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  getUrl(key: string, options?: StorageGetUrlOptions): Promise<string>;
}
```

- **Canonical Key & SVG Validation (enforced centrally in `StorageService` before any provider call):**
  - **Key Canonicalization:** Rejects empty strings, null bytes (`\0`), control characters (`<= 0x1f`, `0x7f`), leading/trailing slashes, backslashes (`\`), empty segments (`//`), `.` or `..` segments, and URL-encoded traversal sequences (`%2e`, `%2f`, `%5c`, case-insensitive) with `BadRequestException`. Valid keys match POSIX relative segments `/^[a-zA-Z0-9!_.*'()-]+(?:\/[a-zA-Z0-9!_.*'()-]+)*$/`.
  - **Strict Validate-and-Reject SVG Guard (zero byte mutation):** Triggered whenever `contentType` includes `image/svg+xml` (case-insensitive), `key` ends with `.svg` (case-insensitive), **or** the first 4 KB of UTF-8 text (ignoring BOM, XML declaration, and HTML/XML comments) contains `<svg` (preventing MIME-spoofing bypasses). Throws `BadRequestException` without modifying `body` if the payload contains any of:
    1. `<script` elements
    2. `<foreignObject`, `<iframe`, `<object`, `<embed`, or `<applet` elements
    3. Inline event handler attributes (`/\bon[a-z0-9_-]+\s*=/i`)
    4. Dangerous URI schemes (`javascript:`, `vbscript:`, `data:text/html`, `data:application/javascript`, `data:image/svg+xml` containing script/handlers) in `href`, `xlink:href`, `src`, `action`, `formaction`, or CSS `url(...)`
    5. XML DTD / External Entity declarations (`<!DOCTYPE`, `<!ENTITY`)
- **Adapters & Registry:**
  - `LocalStorageProvider` (`id: "local"`):
    - Root directory: `path.resolve(process.env.UPLOAD_DIRECTORY || "./uploads")`.
    - Path & Symlink Containment: Resolves `target = path.resolve(root, normalizedKey)`, asserts `target.startsWith(root + path.sep)` (throwing `BadRequestException` otherwise), verifies parent/target `fs.realpath` stays strictly inside `fs.realpath(root)` (blocking symlink escapes), and stores companion metadata (`contentType`, `cacheControl`) in a sidecar `<target>.meta.json` (while rejecting any caller key ending in `.meta.json`).
    - `getUrl(key, options)`:
      - If `normalizedKey.startsWith("public/")` and `options?.signed !== true`: returns `${API_BASE_URL}/storage/${encodePathSegments(normalizedKey)}`.
      - Otherwise (all non-`public/` keys, such as future CSV rosters): generates an expiring HMAC-SHA256 URL `${API_BASE_URL}/storage/${encodePathSegments(normalizedKey)}?expires=${expiresUnix}&sig=${sigHex}`, keyed via `crypto.hkdfSync("sha256", JWT_SECRET, "credify-storage-url", "local-storage-v1", 32)` over `"${normalizedKey}:${expiresUnix}"` (`default expiresInSeconds = 900`).
  - `S3StorageProvider` (`id: "s3"`):
    - Uses `@aws-sdk/client-s3` (`PutObjectCommand`, `GetObjectCommand`, `HeadObjectCommand`, `DeleteObjectCommand`) and `@aws-sdk/s3-request-presigner` (`getSignedUrl`).
    - Supports AWS S3, Cloudflare R2, and MinIO via `S3_BUCKET`, `S3_REGION`, optional `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE === "true"`, and explicit `(S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)` when configured (falling back to the AWS SDK ambient IAM/IRSA/ECS credential chain when omitted on AWS S3).
    - `getUrl(key, options)`: If `normalizedKey.startsWith("public/")`, `S3_PUBLIC_URL` is configured, and `options?.signed !== true`, returns `${S3_PUBLIC_URL}/${encodePathSegments(normalizedKey)}`; otherwise returns a presigned `GetObjectCommand` URL (`expiresIn: options?.expiresInSeconds ?? 900`).
  - `StorageProviderManager`: Selects active `StorageProvider` from `STORAGE_PROVIDER` (`default: "local"`).
- **Local Asset Read Endpoint (`apps/backend/src/api/storage/storage.controller.ts`):**

| Method | Path | Guards | Query | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/storage/*key` | Public (ACL enforced by prefix / HMAC) | `expires?`, `sig?` | Active only when `STORAGE_PROVIDER=local` (`404` when `STORAGE_PROVIDER=s3`). Canonicalizes `key` (`400` on traversal/invalid key). Serves `public/*` directly; for non-`public/*` keys, requires valid unexpired `expires` + `crypto.timingSafeEqual` `sig` (`403 Forbidden` if missing, expired, or invalid). Returns `404` if object does not exist. Always sets `Content-Security-Policy: default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: cross-origin`, and `Cache-Control` (`public, max-age=31536000, immutable` for `public/*` unless overridden; `private, no-store` for signed non-`public/*` URLs). |

### 4.3 Email (`libraries/server/src/providers/mail/`)

```ts
export type EmailProviderId = "console" | "nodemailer" | "resend" | "ses";

export interface EmailAttachment {
  filename: string;
  content: Buffer | Uint8Array;
  contentType: string;
}

export interface SendEmailInput {
  to: string | string[];
  subject: string;
  html: string;
  text: string;
  fromName?: string;
  fromAddress?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
}

export interface ResolvedEmailMessage extends SendEmailInput {
  to: string[];
  fromName: string;
  fromAddress: string;
}

export interface EmailDeliveryResult {
  provider: EmailProviderId;
  messageId: string;
}

export interface EmailProvider {
  readonly id: EmailProviderId;
  send(message: ResolvedEmailMessage): Promise<EmailDeliveryResult>;
}
```

- **Adapters & Registry:**
  - `ConsoleEmailProvider` (`id: "console"`): Structured JSON NestJS `Logger` output with `{ event: "email.sent", provider: "console", messageId, to, from, subject, textPreview }` (never dumps attachment binary buffers into logs).
  - `NodemailerSmtpProvider` (`id: "nodemailer"`): Uses `nodemailer.createTransport` (`SMTP_HOST`, `Number(SMTP_PORT || 587)`, `secure: SMTP_SECURE === "true"`, optional `auth: { user: SMTP_USER, pass: SMTP_PASS }`).
  - `ResendEmailProvider` (`id: "resend"`): Zero-SDK native Node 24 `fetch("https://api.resend.com/emails")` (`POST`, `Authorization: Bearer ${RESEND_API_KEY}`, `AbortSignal.timeout(10_000)`), encoding attachments as base64 per Resend REST schema and throwing descriptive errors on non-2xx responses (without echoing `RESEND_API_KEY`).
  - `AwsSesV2DkimProvider` (`id: "ses"`): Uses `@aws-sdk/client-sesv2` (`SendEmailCommand`, region `AWS_SES_REGION || AWS_REGION`), sending `Simple` HTML+text messages when no attachments/custom MIME headers are present and RFC 5322 `Raw` MIME messages when attachments or custom headers are supplied (extensible for `F009` per-org DKIM identities without altering `EmailProvider`).
  - `EmailProviderManager`: Selects active `EmailProvider` from `EMAIL_PROVIDER` (`default: "console"`).
  - `EmailService` (`implements AuthMailerPort`):
    - Resolves `fromName = input.fromName ?? EMAIL_FROM_NAME ?? "Credify"` and `fromAddress = input.fromAddress ?? EMAIL_FROM_ADDRESS ?? "credentials@example.com"`, strips CR/LF characters from header/subject/address fields to prevent SMTP header injection, and dispatches via `EmailProviderManager`.
    - Implements `AuthMailerPort` (`sendPasswordResetEmail`, `sendOrgInviteEmail`) with clean HTML-escaped + plain-text dual-part templates.
    - **DI Wiring (`ServerModule`):** Replaces `ConsoleAuthMailer` binding on `AUTH_MAILER_PORT` with `{ provide: AUTH_MAILER_PORT, useExisting: EmailService }`.

### 4.4 Billing, Plan Quotas & Webhooks (`libraries/server/src/providers/billing/`, `domains/billing/`, `apps/backend/src/api/billing/` & `webhooks/`)

```ts
export type BillingProviderId = "self-host" | "stripe";
export type PlanTierKey = "FREE" | "STARTER" | "GROWTH" | "SCALE";
export type PaidPlanTierKey = Exclude<PlanTierKey, "FREE">;
export type PlanLimitKey = "credentials" | "workspaces" | "members" | "templates";

export type PlanLimitsMap = Record<PlanLimitKey, number | null>; // null = unlimited
export type PlanUsageMap = Record<PlanLimitKey, number>;

export interface BillingCheckoutInput {
  organizationId: string;
  organizationName: string;
  stripeCustomerId: string | null;
  planTier: PaidPlanTierKey;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingPortalInput {
  stripeCustomerId: string;
  returnUrl: string;
}

export interface VerifiedBillingWebhookEvent {
  id: string;
  type: string;
  dataObject: Record<string, unknown>;
}

export interface BillingProvider {
  readonly id: BillingProviderId;
  isBillingEnabled(): boolean;
  getBaseLimits(planTier: PlanTierKey): PlanLimitsMap;
  getPlanCatalog(): BillingPlanCatalogItemDto[];
  resolvePlanTierFromPriceId(priceId: string): PaidPlanTierKey | null;
  createCheckoutSession(input: BillingCheckoutInput): Promise<{ sessionId: string; checkoutUrl: string }>;
  createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }>;
  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent;
}
```

- **Runtime Plan Catalog & Quota Matrix (`CONSTITUTION.md` Law #3):**
  - When `BILLING_ENABLED !== "true"` (`UnlimitedSelfHostProvider`): `isBillingEnabled() === false`; every `PlanLimitKey` returns `null` (unlimited), `getPlanCatalog()` returns `[]`, and zero database reads occur inside `PlanGateGuard`.
  - When `BILLING_ENABLED === "true"` (`StripeMeteredProvider`): plan labels, summaries, optional display `priceLabel`, and per-tier `limits` across all 4 `PlanTier` enum slots (`FREE`, `STARTER`, `GROWTH`, `SCALE`) are loaded strictly from operator-provided runtime configuration (`BILLING_PLANS_JSON` or `BILLING_PLANS_FILE`, mutually exclusive, validated by `parseBillingPlansJson()` in `@credify/helpers`). No commercial SaaS prices or hardcoded quotas are embedded in the open-source codebase. Effective credential caps add `extraCredits` to any non-`null` base credential limit.

- **`@RequiresPlanLimit(key, countSelector?)` & `PlanGateGuard` (`apps/backend/src/common/guards/plan-gate.guard.ts`):**
  - Decorator signature: `RequiresPlanLimit(key: PlanLimitKey, countSelector?: (req: AuthenticatedRequest) => number)`.
  - If `!billingService.isBillingEnabled()`, returns `true` immediately.
  - Evaluates `requestedDelta = countSelector ? countSelector(req) : 1`. Rejects non-integer or `requestedDelta < 1` with `400 Bad Request`.
  - Evaluates `currentUsage + requestedDelta <= effectiveLimit` for `req.orgContext.organization.id`. When exceeded, throws `HttpException` with status **`402 Payment Required`**:
    ```json
    {
      "statusCode": 402,
      "code": "PLAN_LIMIT_EXCEEDED",
      "message": "Organization plan limit exceeded for credentials.",
      "metric": "credentials",
      "planTier": "FREE",
      "currentUsage": 0,
      "requestedDelta": 300,
      "effectiveLimit": 100
    }
    ```
- **Atomic Quota Reservation & Integration with `F002` Flows (Zero Raw SQL per Law #4):**
  - **`BillingService.reserveCredentialsQuota(tx, organizationId, count)`** (and `reserveTemplatesQuota`): When `BILLING_ENABLED === "true"`, reads `ORGANIZATION_BILLING_SELECT` and executes an atomic conditional Prisma `tx.organization.updateMany({ where: { id: organizationId, deletedAt: null, periodCredentialsIssued: { lte: effectiveLimit - count } }, data: { periodCredentialsIssued: { increment: count } } })`. If `count === 0` rows match, throws `PlanLimitExceededException` (`402`) before any credential rows are created, eliminating concurrent batch TOCTOU races without raw SQL.
  - **Wired onto `F002` Endpoints & Services:**
    - `POST /api/workspaces`: Guarded by `@RequiresPlanLimit("workspaces")` + `PlanGateGuard`, and `WorkspacesService.createWorkspace()` locks the parent `Organization` row inside `$transaction` (via Prisma `tx.organization.update` touch) before counting active workspaces (`deletedAt: null`) so concurrent requests cannot exceed the configured `workspaces` limit.
    - `POST /api/orgs/current/invites`: Guarded by `@RequiresPlanLimit("members")` + `PlanGateGuard`, and `OrgInvitesService.createInvite()` locks the parent `Organization` row inside `$transaction` and verifies `activeOrgMembers + pendingUnexpiredOrgInvites + 1 <= effectiveLimit`. Accepting an already-pending unexpired invite (`POST /api/orgs/invites/accept`, register/OAuth with `inviteToken`) converts 1 pending invite into 1 `OrgMember` (net delta `0`), while Generic OIDC JIT auto-join enforces the `members` cap when `BILLING_ENABLED === "true"`.
- **Billing & Stripe Webhook Endpoints:**

| Method | Path | Guards / Permissions | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/orgs/current/billing` | `JwtAuthGuard` + `OrgContextGuard` + `org:billing:read` (`OWNER\|ADMIN`) | `x-credify-org` | `200` `{ billingEnabled, mode: "self-hosted" \| "cloud", planTier, extraCredits, hasBillingCustomer, hasActiveSubscription, billingPeriodStart, billingPeriodEnd, limits, usage, availablePlans }`. Never exposes `stripeCustomerId`, `stripeSubscriptionId`, or raw `stripePriceId`. |
| `POST` | `/api/orgs/current/billing/checkout` | `JwtAuthGuard` + `OrgContextGuard` + `org:billing:manage` (`OWNER\|ADMIN`) | `x-credify-org` | Body: `{ planTier: "STARTER" \| "GROWTH" \| "SCALE", successPath?, cancelPath? }` (`/`-relative paths only; defaults to `/billing?checkout=success` and `/billing?checkout=cancel`). `201 { sessionId, checkoutUrl }` when `BILLING_ENABLED="true"`; `400` when `BILLING_ENABLED !== "true"`. Attaches `client_reference_id: organizationId` and `metadata: { organizationId, planTier }` on session & subscription. |
| `POST` | `/api/orgs/current/billing/portal` | `JwtAuthGuard` + `OrgContextGuard` + `org:billing:manage` (`OWNER\|ADMIN`) | `x-credify-org` | Body: `{ returnPath? }` (`/`-relative path only; defaults to `/billing`). `201 { portalUrl }` when `BILLING_ENABLED="true"` and org has `stripeCustomerId`; `400` otherwise. |
| `POST` | `/api/webhooks/stripe` | Public (rawBody HMAC verification) | `stripe-signature` | Strict no-throw handler (`CONSTITUTION.md` Law #8); see Section 5.4 for exact status and idempotency state machine. |

### 4.5 Environment Variables & `ConfigurationChecker` Updates (`@credify/helpers`)

Add optional `ENCRYPTION_LOCAL_KEY_ID="default"` and `ENCRYPTION_LOCAL_KEYS=""` to `.env.example`, provide a synthetic test `ENCRYPTION_LOCAL_KEY` in `.github/workflows/ci.yml` (`integration-and-obv3`) and E2E test bootstrap helpers, and tighten `ConfigurationChecker`:

- **Encryption:**
  - `ENCRYPTION_PROVIDER=local` (default): `ENCRYPTION_LOCAL_KEY` is upgraded from `warning` to **`error`** when empty/missing; must match `/^[0-9a-fA-F]{64}$/` and must not be all-zeros (`/^0{64}$/`) or a known placeholder. Validate optional `ENCRYPTION_LOCAL_KEY_ID` (`/^[a-zA-Z0-9_-]{1,64}$/`), optional `ENCRYPTION_LOCAL_KEYS` (comma-separated `<keyId>:<64hex>` entries with unique `keyId`s and non-zero 64-hex keys), and optional `ENCRYPTION_READ_ONLY` (`"true" | "false"`).
  - `ENCRYPTION_PROVIDER=aws-kms`: require `AWS_KMS_KEY_ID` and `AWS_REGION`.
- **Storage:**
  - `STORAGE_PROVIDER=s3`: require `S3_BUCKET` and `S3_REGION`; enforce credential-pair completeness on `(S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY)`; require both keys (`error`) when `S3_ENDPOINT` is set (Cloudflare R2 / MinIO, validated as `http://`/`https://` without trailing slash), and emit a `warning` (ambient IAM role used) when both static keys are omitted without `S3_ENDPOINT`. Validate optional `S3_PUBLIC_URL` (`http://`/`https://`, no trailing slash).
- **Email:**
  - When `EMAIL_PROVIDER !== "console"`: require valid `EMAIL_FROM_ADDRESS`.
  - `EMAIL_PROVIDER=nodemailer`: require `SMTP_HOST`, valid integer `SMTP_PORT` (`1`–`65535`), and paired `(SMTP_USER, SMTP_PASS)` if either is set.
  - `EMAIL_PROVIDER=resend`: require `RESEND_API_KEY`.
  - `EMAIL_PROVIDER=ses`: require `AWS_SES_REGION` or `AWS_REGION`.
- **Billing:**
  - When `BILLING_ENABLED === "true"`: require `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, and `STRIPE_PRICE_SCALE` (and verify the 3 price IDs are distinct).

---

## 5. Security, Multi-Tenancy & Edge Cases

### 5.1 Ciphertext Integrity, AAD Binding & Key Rotation
- `EncryptionService.encrypt()` rejects any input starting with `enc:v1:` (`400 Bad Request`) so callers cannot accidentally double-encrypt secrets or use `encrypt()` to forge envelopes.
- Binding `"enc:v1:" + keyId + ":" + (aad ?? "")` as GCM AAD ensures modifying `<keyId>`, swapping ciphertexts across organizations (`aad` mismatch), or flipping a single bit in `<base64>` causes `decrypt()` to fail closed without leaking plaintext or key material in error messages.
- When `ENCRYPTION_READ_ONLY === "true"`, `encrypt()` returns `503 ServiceUnavailableException` while `decrypt()` continues servicing reads across all keys in `ENCRYPTION_LOCAL_KEYS`.

### 5.2 Local Storage Traversal, Symlink & XSS Sandboxing
- `LocalStorageProvider` blocks `..`, `.`, null bytes, backslashes, URL-encoded traversal sequences, and symlinks pointing outside `UPLOAD_DIRECTORY`.
- `GET /api/storage/*` never serves private (non-`public/*`) keys without a valid, unexpired constant-time verified HMAC signature, and always attaches `Content-Security-Policy: default-src 'none'; ... sandbox` + `X-Content-Type-Options: nosniff` so even user-supplied assets cannot execute scripts in the origin context.
- SVG inspection sniffs both `contentType` and leading payload bytes, rejecting `<script>`, event handlers, dangerous URIs, `<foreignObject>`, and `<!DOCTYPE`/`<!ENTITY` XXE payloads without altering valid SVG bytes.

### 5.3 Open-Redirect & Header-Injection Defenses
- `POST /api/orgs/current/billing/checkout` and `POST /api/orgs/current/billing/portal` validate `successPath`, `cancelPath`, and `returnPath` using the same strict `/` relative-path rule as `F002` (must start with `/`, must not start with `//` or contain `\`), constructing full URLs exclusively against `FRONTEND_URL`.
- `EmailService` strips `\r` and `\n` from `subject`, `fromName`, `fromAddress`, `replyTo`, and recipient addresses, and HTML-escapes dynamic interpolation fields in auth templates.

### 5.4 Stripe Webhook No-Throw State Machine (`CONSTITUTION.md` Law #8)
`POST /api/webhooks/stripe` wraps its entire lifecycle in a top-level `try/catch` and never allows unhandled exceptions to escape:
1. **`BILLING_ENABLED !== "true"`:** Returns `200 { received: false, ignored: "billing_disabled" }`.
2. **Missing `rawBody` or Invalid `stripe-signature`:** Returns `400 { received: false, error: "Invalid Stripe webhook signature." }` without inserting a `BillingWebhookEvent` row (prevents unauthenticated DB write amplification).
3. **Idempotent Deduplication:** Looks up `BillingWebhookEvent` by `stripeEventId`. If `status` is `"PROCESSED"` or `"IGNORED"`, returns `200 { received: true, duplicate: true }`. If missing or `"FAILED"` (retry), marks `status = "PROCESSING"` and runs domain updates inside a single `prisma.$transaction`:
   - `checkout.session.completed`: Links `stripeCustomerId` (and `stripeSubscriptionId` + `planTier` for subscription checkouts); for one-time top-up payments (`mode === "payment"`) carrying positive integer `metadata.extraCredits`, atomically increments `extraCredits`.
   - `customer.subscription.created` / `customer.subscription.updated`: Resolves org via `metadata.organizationId` or `stripeCustomerId`, maps subscription price ID (`STRIPE_PRICE_STARTER | GROWTH | SCALE`, fallback `metadata.planTier`) to `planTier`, updates `stripeSubscriptionId`, `billingPeriodStart`, and `billingPeriodEnd` (or downgrades to `FREE` if subscription status becomes `canceled` / `unpaid`).
   - `customer.subscription.deleted`: Non-destructively downgrades `planTier = "FREE"` and clears `stripeSubscriptionId`, `billingPeriodStart`, and `billingPeriodEnd` **without** soft-deleting or revoking existing workspaces, members, templates, or credentials.
   - `invoice.paid`: On billing cycle renewal (`billing_reason === "subscription_cycle"` or advancing period start), deducts only prior-period overage above the base tier from `extraCredits` (`Math.max(0, extraCredits - Math.max(0, periodCredentialsIssued - baseTierLimit))`), resets `periodCredentialsIssued = 0`, and updates period timestamps.
   - `invoice.payment_failed`: Logs structured warning and marks `"PROCESSED"`.
   - Unhandled Stripe event types: Marks `status = "IGNORED"` and returns `200 { received: true, status: "ignored" }`.
4. **Permanent Domain Mismatch vs. Transient Failure:**
   - Unresolvable/deleted target `Organization`: Persists `BillingWebhookEvent` with `status = "FAILED"` + sanitized `errorMessage` and returns `200 { received: true, status: "failed" }` (prevents infinite Stripe retry storms).
   - Transient database/runtime error: Catches error, logs structured context, best-effort updates `BillingWebhookEvent` to `status = "FAILED"` + sanitized `errorMessage`, and returns controlled JSON `500 { received: true, status: "failed", retryable: true }` so Stripe retries with backoff.

### 5.5 Zero Secrets in VCS & Secret-Scanner Hygiene (`CONSTITUTION.md` Law #10)
- `.env.example`, `docker-compose*.yml`, CI configs, and all unit/E2E tests must **never** contain literals matching `sk_live_*`, `sk_test_*`, `whsec_*`, `re_*`, or PEM private key blocks (`secret-guard.sh` and `gitleaks` CI enforce this). Tests use clearly synthetic values (e.g., `"stripe-unit-secret-key"`, `"stripe-unit-webhook-secret"`, `"resend-unit-api-key"`).

---

## 6. Acceptance Criteria

- `AC-1`: `EncryptionService` round-trips secrets under `LocalAesGcmProvider` (`enc:v1:<keyId>:<base64>`) and mocked `AwsKmsProvider` envelope encryption with optional `AAD`, supports multi-key rotation via `ENCRYPTION_LOCAL_KEYS`, fails fast in `onModuleInit()` on missing/invalid keys, rejects `enc:v1:` double-encryption (`400`) and wrong `keyId`/AAD/tampered ciphertext, and rejects `encrypt()` with `503` when `ENCRYPTION_READ_ONLY="true"` while keeping `decrypt()` active.
- `AC-2`: `StorageService` works across `LocalStorageProvider` and `S3StorageProvider` (AWS S3 / R2 / MinIO), blocks `../../etc/passwd`, null bytes, backslashes, URL-encoded traversal, and symlink escapes with `BadRequestException`, and strictly rejects SVGs containing `<script>`, `on*` handlers, `javascript:`/`data:text/html` URIs, `<foreignObject>`, or `<!DOCTYPE`/`<!ENTITY` XXE (including MIME-spoofed SVGs) without mutating valid SVG bytes.
- `AC-3`: In `local` storage mode, `GET /api/storage/public/*` serves public objects with `Content-Security-Policy: ... sandbox` and `X-Content-Type-Options: nosniff`, while non-`public/*` objects return `403 Forbidden` unless requested with a valid, unexpired HMAC-SHA256 query signature generated by `LocalStorageProvider.getUrl()`.
- `AC-4`: `EmailService` dispatches through `ConsoleEmailProvider`, `NodemailerSmtpProvider`, `ResendEmailProvider` (native `fetch`), and `AwsSesV2DkimProvider` (`@aws-sdk/client-sesv2`) with zero provider `if` branches in domain services, replaces `ConsoleAuthMailer` on `AUTH_MAILER_PORT` for password-reset and org-invite flows, and prevents header/HTML injection.
- `AC-5`: When `BILLING_ENABLED !== "true"`, `UnlimitedSelfHostProvider` and `PlanGateGuard` permit unlimited credentials, workspaces, members, and templates with zero plan gates, `GET /api/orgs/current/billing` reports `billingEnabled: false` and `null` limits, and Checkout/Portal endpoints return `400 Bad Request`.
- `AC-6`: When `BILLING_ENABLED="true"`, `StripeMeteredProvider` enforces the runtime-configured `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE` limits per tier — rejecting over-limit batches with `402 Payment Required` (`PLAN_LIMIT_EXCEEDED`) before creating rows, enforcing workspace/invite caps atomically on `POST /api/workspaces` and `POST /api/orgs/current/invites`, supporting `null` (unlimited) limits on paid tiers, and adding `extraCredits` to non-`null` credential caps.
- `AC-7`: `POST /api/webhooks/stripe` verifies `rawBody` signatures (`400` on invalid/missing signature without DB writes), processes `checkout.session.completed`, `customer.subscription.*`, and `invoice.paid` (rolling over unused `extraCredits` and resetting `periodCredentialsIssued`) idempotently via `BillingWebhookEvent`, downgrades canceled subscriptions to `FREE` without deleting/revoking data, and never throws unhandled exceptions.
- `AC-8`: `GET /api/orgs/current/billing`, `POST /api/orgs/current/billing/checkout`, and `POST /api/orgs/current/billing/portal` enforce `x-credify-org` tenant isolation (`403` for non-members or `MEMBER`/`VIEWER` roles lacking `org:billing:*`), validate relative redirect paths, and omit raw `stripeCustomerId`/`stripeSubscriptionId`/`stripePriceId` via explicit `select` projections and DTO mapping.
- `AC-9`: `ConfigurationChecker` validates required `ENCRYPTION_LOCAL_KEY` / keyring, S3, Email, `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`, and Stripe `STRIPE_PRICE_*` settings; Prisma migration (`f003_pluggable_infra_and_billing`), `pnpm run verify`, and live-stack `pnpm run test:e2e` (PostgreSQL 18.7 + Redis 8 per `ADR-007`) pass with zero errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm turbo run test --filter=@credify/backend
pnpm run verify
pnpm run db:migrate:deploy
pnpm run db:seed
pnpm run config:check
pnpm run test:e2e
```
