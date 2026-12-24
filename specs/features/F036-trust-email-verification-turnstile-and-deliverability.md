---
id: F036
title: Day-1 Trust, Email Verification Soft-Gate, Reserved Slugs, Domain-Verified Badges, Cloudflare Turnstile & Bounce/Complaint Deliverability Spine
milestone: M8
wedge: Core / W2
license_zone: AGPL-3.0
status: verified
depends_on: [F031, F035]
---

# F036 — Day-1 Trust, Email Verification Soft-Gate, Reserved Slugs, Domain-Verified Badges, Cloudflare Turnstile & Deliverability Spine

## 1. Objective & Market Link

Protect Credify Cloud's sender reputation, public trust model, and signup funnel from Day-1 spam, impersonation, and bot abuse during aggressive user acquisition—without adding onboarding friction or breaking self-hosted independence (`Core` / `Wedge #2`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), `CONSTITUTION.md` Laws #3, #4, #8, #9, #10):

1. **Email Verification Soft-Gate (`POST /api/auth/verify-email`):**
   - Close the open gap where unverified password signups (`emailVerifiedAt: null`) can immediately blast outbound emails to arbitrary external recipients via the shared platform sender domain.
   - Keep signup friction near zero: unverified users can complete onboarding, browse starters, issue `isTest: true` credentials, create `TEST` API keys / MCP grants, and send a **live preview credential to their own signup email** (`5/hr` rate-limited), while sending live credentials, batches, roster dispatches, invites, `LIVE` API keys, `LIVE` MCP grants, or live-email LMS rules requires `emailVerifiedAt !== null`.
2. **Reserved Slug Blocklist & Domain-Verified Issuer Trust Badges:**
   - Block squatting on system routes and protected slugs (`admin`, `api`, `credify`, `verify`, `well-known`, etc. + operator-configurable `EXTRA_RESERVED_SLUGS`).
   - Award a visible **"Verified Domain (`acme.edu`)"** trust badge on `/c/<code>` automatically when an org has an active `CustomDomain` or verified SES/DKIM sender domain, **plus** offer a **free standalone DNS TXT verification check** (`_credify-org-verify.<domain>`) on `/domains` so even Free-tier organizations (`customDomains: 0`) can prove domain ownership. Unverified orgs display a neutral **"Self-Declared Issuer"** indicator.
3. **Optional Env-Gated Pluggable Bot Protection (Cloudflare Turnstile):**
   - Guard high-abuse public auth endpoints (`POST /api/auth/register`, `POST /api/auth/forgot-password`, and **`POST /api/learner/auth/magic-link`**) via a pluggable `CaptchaVerifierPort` (`NoopCaptchaProvider` + `CloudflareTurnstileProvider`, Law #9) when paired `TURNSTILE_SECRET_KEY` and `TURNSTILE_SITE_KEY` are configured, updating frontend CSP (`apps/frontend/src/proxy.ts`) strictly when `TURNSTILE_SITE_KEY` is set and bypassing with zero Cloudflare dependency when unset.
4. **Provider-Agnostic Deliverability Spine (`EmailSuppression` + Resend Svix / AWS SES SNS Webhooks + Velocity Ramp):**
   - Automatically suppress hard-bounced and spam-complained recipient addresses across **both** platform default mail and custom org SMTP/SES senders via a hashed `EmailSuppression` ledger fed by cryptographically verified inbound webhooks for **Resend (Svix HMAC)** and **AWS SES (SNS RSA + `text/plain` + `SubscriptionConfirmation`)**.
   - Enforce a new-organization daily outbound email velocity ramp synchronously at HTTP ingress (and non-retryably in Temporal workers) on Free Cloud accounts using the shared platform sender.

---

## 2. Explicit Non-Goals

- Requiring paid third-party identity/KYB checks (Stripe Identity, Dun & Bradstreet) for org verification in `v1.0.0`.
- Blocking dashboard login or onboarding prior to email verification (soft-gate preserves the 60-second Aha Moment).
- Sending outbound emails from unauthenticated `/try` playground routes (covered by [`F037`](./F037-plg-activation-dashboard-try-playground-and-nocode-hub.md)).
- Storing raw suppressed recipient email addresses in plaintext inside `EmailSuppression` (store normalized `sha256` `emailHash` + domain preview only).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (named migration `f036_trust_verification_and_email_suppression`).

### 3.1 New Models, Enums & Prefixed ID Registration

Extend `ENTITY_ID_PREFIXES` in `@credify/helpers` (`F031 §3.1`) with `EmailVerificationToken: "evt"` and `EmailSuppression: "sup"`.

1. **`EmailVerificationToken`** (`@@map("email_verification_tokens")`, prefix `evt_`):
   - `id String @id`
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `email String` (normalized target email being verified)
   - `tokenHash String @unique @map("token_hash")` (`sha256` hex of 32-byte CSPRNG raw token — raw token never stored!)
   - `expiresAt DateTime @map("expires_at")` (24 hours)
   - `usedAt DateTime? @map("used_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Indexes: `@@index([userId, createdAt])`, `@@index([expiresAt])`.
2. **`EmailSuppressionReason`** (`@@map("email_suppression_reason")`): `HARD_BOUNCE`, `COMPLAINT`, `MANUAL`.
3. **`EmailSuppression`** (`@@map("email_suppressions")`, prefix `sup_`):
   - `id String @id`
   - `emailHash String @unique @map("email_hash")` (`sha256` hex of `email.trim().toLowerCase()`)
   - `domainPreview String? @map("domain_preview")` (recipient domain only, e.g., `"example.edu"`, zero local-part PII)
   - `reason EmailSuppressionReason`
   - `provider String` (`"resend" | "ses" | "manual"`)
   - `sourceEventId String? @map("source_event_id")`
   - `diagnosticCode String? @map("diagnostic_code")` (sanitized SMTP/bounce code, max 200 chars)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `expiresAt DateTime? @map("expires_at")` (`null` = permanent until operator removal)
   - Indexes: `@@index([reason, createdAt])`, `@@index([expiresAt])`.
4. **`Organization`** (`organizations`) additions:
   - `verifiedDomain String? @map("verified_domain")`
   - `verifiedDomainSource String? @map("verified_domain_source")` (`"dns_txt" | "custom_domain" | "ses_dkim"`)
   - `domainVerifiedAt DateTime? @map("domain_verified_at")`
   - `pendingDomainVerificationHost String? @map("pending_domain_verification_host")`
   - `pendingDomainVerificationToken String? @map("pending_domain_verification_token")` (`credify-org-verify=<32-hex>`)
   - Add index `@@index([verifiedDomain])`.
5. **Sensitive Model & Select Projection Guardrails (`Law #4`):**
   - Register `"emailVerificationToken"` and `"emailSuppression"` in `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
   - Strictly exclude `pendingDomainVerificationToken` and `pendingDomainVerificationHost` from `ORGANIZATION_PUBLIC_SELECT` and `ORGANIZATION_PORTAL_SELECT` (only selected in internal/admin `OrgDomainVerificationController` verification queries).
   - Extend `MaintenanceCleanupService` to delete expired/used `EmailVerificationToken` rows (`> 7d`).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Reserved Slug Blocklist (`@credify/helpers`)

- Export `RESERVED_ORG_SLUGS: ReadonlySet<string>` and `isReservedOrgSlug(slug, extraRaw?)` in `libraries/helpers/src/utils/reserved-slugs.util.ts`:
  - Covers core routes (`admin`, `api`, `app`, `assets`, `auth`, `backpack`, `batch`, `billing`, `c`, `cdn`, `cloud`, `credify`, `credentials`, `dashboard`, `designs`, `did`, `docs`, `domains`, `health`, `help`, `ims`, `integrations`, `issued`, `jobs`, `legal`, `login`, `lti`, `mail`, `mcp`, `metrics`, `oauth`, `onboarding`, `org`, `orgs`, `p`, `portal`, `privacy`, `public`, `register`, `reset-password`, `root`, `security`, `settings`, `signin`, `signup`, `static`, `status`, `support`, `system`, `team`, `terms`, `try`, `v1`, `verify`, `verify-email`, `wallet`, `webhooks`, `well-known`, `workspaces`, `www`) plus optional comma-separated `EXTRA_RESERVED_SLUGS` env var (validated in `ConfigurationChecker` + `.env.example`).
  - Enforced in `OrganizationsService.createOrganization` and `updateOrganization` (`400 RESERVED_ORGANIZATION_SLUG`).

### 4.2 Standalone Domain Verification & Trust Badge

- **Dedicated Sibling Controller (`OrgDomainVerificationController`, `@Controller("orgs/current/domain-verification")`, `@UseGuards(JwtAuthGuard, OrgContextGuard, OrgRolesGuard)`):**
  - `GET /api/orgs/current/domain-verification` (`@RequireOrgPermissions("org:domains:read")`): returns `{ verifiedDomain, verifiedDomainSource, domainVerifiedAt, pendingDomain, txtHost, txtValue }` (accessible to org users even when `customDomains === 0`; returns `pendingDomain`, `txtHost`, and `txtValue` **strictly when the caller holds `"org:domains:manage"`**, omitting/nulling them for read-only callers).
  - `POST /api/orgs/current/domain-verification/init` (`@RequireOrgPermissions("org:domains:manage")`): body `{ domain: string }`. Validates via `normalizeAndValidateCustomDomainHostname(domain, { rejectPlatformHosts: true })`, rejects freemail domains (`gmail.com`, `yahoo.com`, `outlook.com`, `hotmail.com`, `icloud.com`, `proton.me`), and returns `{ domain, txtHost: "_credify-org-verify.<domain>", txtValue: "credify-org-verify=<token>" }` (distinct `_credify-org-verify.` host avoids collision with `CaddyOnDemandProvider`'s `_credify-verify.`).
  - `POST /api/orgs/current/domain-verification/verify` (`@RequireOrgPermissions("org:domains:manage")`, `@UseGuards(AuthRateLimitGuard)`, `@AuthRateLimit({ bucket: "orgs:domain-verify", limit: 10, windowSeconds: 60 })`): uses existing injected `DNS_LOOKUP_PORT` (`dns-lookup.port.ts`, Law #9) to check `_credify-org-verify.<domain>` TXT records (`chunks.join("") === pendingDomainVerificationToken`). On match, persists `verifiedDomain`, `verifiedDomainSource = "dns_txt"`, `domainVerifiedAt = now`, clears pending fields, and records `AuditLog` (`ORG_DOMAIN_VERIFIED: "org.domain_verified"` registered in `AUDIT_ACTIONS`).
- **Automatic Verification & Revocation Sync:**
  - When `DomainsService.verifyDomain` activates a `CustomDomain` or `OrgEmailService.verifySesDkim` verifies SES DKIM, automatically set `verifiedDomain` / `verifiedDomainSource` if unset.
  - When a backing `CustomDomain` is deleted (`DomainsService.deleteDomain`) or SES DKIM is cleared (`OrgEmailService.revertToDefault`), recompute `Organization.verifiedDomain` from remaining active verified custom domains / SES DKIM (clearing to `null` if none remain and `verifiedDomainSource !== "dns_txt"`).
- **Public Portal Contract & UI:**
  - Extend `PublicIssuerProfileDto` (`libraries/helpers/src/contracts/portal.contracts.ts`) with `isDomainVerified: boolean` and `verifiedDomain: string | null`.
  - `/c/<code>` (`RecipientPortalClient`) displays an emerald shield badge `"Verified Domain · acme.edu"` when `isDomainVerified === true`, or a neutral muted badge `"Self-Declared Issuer"` when `false`.
  - Host the free **"Organization Domain Verification (Trust Badge)"** wizard card on `/domains` (always usable regardless of `customDomains` quota!).

### 4.3 Email Verification Soft-Gate

- **Registration & Mailer (`AuthService` + `AuthMailerPort`):**
  - Add `sendEmailVerificationEmail(input: { to: string; name: string; verifyUrl: string; expiresInHours: number }): Promise<void>` to `AuthMailerPort` (implemented in `EmailService` and `ConsoleAuthMailer`).
  - `AuthService.register()` creates a 24h `EmailVerificationToken` (`evt_...`) and dispatches the verification email best-effort (never failing signup if mail send lags). Preserves existing `SEC-H1` invariant: invite-based password registration keeps `emailVerifiedAt: null`.
- **Endpoints (`AuthController`):**
  - `POST /api/auth/verify-email` (`AuthRateLimit 20/min`): body `{ token: string }`. Atomically verifies `user.deletedAt === null`, `user.suspendedAt === null`, and `user.email.toLowerCase() === token.email.toLowerCase()`, claims the token via `updateMany({ where: { id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } })`, and sets `User.emailVerifiedAt = now` inside `prisma.$transaction`.
  - `POST /api/auth/resend-verification` (`JwtAuthGuard`, `AuthRateLimit 3/15min`): invalidates prior unused tokens for `userId`, creates a fresh `EmailVerificationToken`, and dispatches email.
- **Complete Soft-Gate Enforcement (`EmailVerificationGateService`):**
  - Forward `actorUser` and `authKind` into `B2bCredentialsService` and `RosterPreflightService`, and enforce across **all 6 live-email vectors** when `user.emailVerifiedAt === null`:
    1. Live single credential (`CredentialsController`, `V1CredentialsController`) with `sendRecipientEmail !== false`: **allowed strictly when `recipientEmail.toLowerCase() === user.email.toLowerCase()`** (rate-limited `5/hr` per user in Redis so attackers cannot mail-bomb a victim's inbox!); external recipients return `403 EMAIL_VERIFICATION_REQUIRED`.
    2. Live batch issuance (`POST /api/v1/credentials/batch`) with **any** row having `sendRecipientEmail !== false` (including self-email rows, closing 500-row inbox-bombing bypasses; the `5/hr` self-email preview is strictly single-credential only) → `403 EMAIL_VERIFICATION_REQUIRED`.
    3. Live roster dispatch (`POST /api/v1/rosters/:id/dispatch`) with **any** row having `sendRecipientEmail !== false` (closing 5,000-row inbox-bombing bypasses) → `403 EMAIL_VERIFICATION_REQUIRED`.
    4. Organization member invites (`POST /api/orgs/current/invites`) → `403 EMAIL_VERIFICATION_REQUIRED`.
    5. Creating a **`LIVE` `ApiKey`** (`POST /api/api-keys`) or approving a **`LIVE` MCP OAuth grant** (`McpOAuthService.submitAuthorizeDecision`, `mode === "LIVE"`) → `403 EMAIL_VERIFICATION_REQUIRED` (`TEST` API keys and `TEST` MCP grants remain allowed unverified!).
    6. Creating/updating an `LmsCourseRule` (`LmsConnectorService.createCourseRule` / `updateCourseRule`, accepting optional `actorUser?: PublicUser` so LTI Deep Linking without a dashboard `actorUser` remains unaffected) evaluating the merged state `(dto.isTest ?? existing.isTest) === false && (dto.sendRecipientEmail ?? existing.sendRecipientEmail) !== false` → `403 EMAIL_VERIFICATION_REQUIRED`.
- **Frontend UI (`apps/frontend` + `libraries/react-shared`):**
  - Add `"/auth/verify-email"` to `SKIP_REFRESH_PATHS` in `libraries/react-shared/src/api/api-client.ts`.
  - Add `/verify-email?token=...` page and a non-blocking verification banner in `DashboardShell` whenever `user.emailVerifiedAt === null` with 1-click **"Resend verification email"**.

### 4.4 Optional Pluggable Bot Protection — Cloudflare Turnstile (`Law #3`, `Law #9`)

- **Pluggable Port (`libraries/server/src/providers/auth/captcha-verifier.port.ts`):**
  - `CaptchaVerifierPort.verify(token: string | undefined, remoteIp?: string): Promise<{ ok: boolean; reason?: string }>` implemented by `NoopCaptchaProvider` (default when `TURNSTILE_SECRET_KEY` is unset — zero Cloudflare calls) and `CloudflareTurnstileProvider` (calls `https://challenges.cloudflare.com/turnstile/v0/siteverify` with 5s timeout + `remoteip`, failing closed with `400 CAPTCHA_VERIFICATION_FAILED`).
- **Paired Config Validation (`ConfigurationChecker` + `.env.example`):**
  - Require `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` to be set **together** (fail fast if only one is set!), and validate all new `F036` env vars (`EXTRA_RESERVED_SLUGS`, `RESEND_WEBHOOK_SECRET`, `SES_SNS_TOPIC_ARN`, `NEW_ORG_EMAIL_RAMP_DAY1`, `NEW_ORG_EMAIL_RAMP_DAY7`) with placeholder entries in `.env.example`.
- **Protected Routes & Whitelisted DTO Fields:**
  - Add `@IsOptional() @IsString() @MaxLength(4096) captchaToken?: string` to `RegisterDto`, `ForgotPasswordDto`, and `RequestLearnerMagicLinkDto`.
  - Enforce `CaptchaVerifierPort.verify(dto.captchaToken, clientIp)` on `POST /api/auth/register`, `POST /api/auth/forgot-password`, and **`POST /api/learner/auth/magic-link`**.
- **Frontend CSP & Widget Mounting (`apps/frontend/src/proxy.ts`):**
  - Conditionally add `https://challenges.cloudflare.com` to `script-src`, `frame-src`, and `connect-src` **strictly when `TURNSTILE_SITE_KEY` is configured**, scoped to `/register`, `/forgot-password`, and `pathname === "/backpack" || pathname.startsWith("/backpack/")` (covering `/backpack/oauth/authorize`!). Mount the Turnstile widget in `/register`, `/forgot-password`, `/backpack`, and `apps/frontend/src/app/(public)/backpack/oauth/authorize/page.tsx`. When unset, preserve `frame-src 'none'` and zero Cloudflare domains (`Law #3`). Expose `turnstileSiteKey: string | null` via SSR `VariableContext`.

### 4.5 Deliverability Webhooks, Universal Suppression & New-Org Velocity Ramp

- **HTTP Bootstrap, Middleware & Maintenance Guard (`apps/backend`):**
  - Register route-scoped JSON/text parser ahead of default `express.json`:
    `app.use("/api/webhooks/mail/ses", express.json({ type: ["application/json", "text/plain"], limit: "256kb", verify: captureRawBody }))`.
  - Exempt `normalizedPath.startsWith("/api/webhooks/mail/")` in the CSRF origin-check middleware (`app.bootstrap.ts`), AND add `path.startsWith("/api/webhooks/mail/")` to `isNoThrowWebhookPath` in `apps/backend/src/common/guards/maintenance-mode.guard.ts` so maintenance mode returns structured non-throwing `503` JSON (`Law #8`).
  - `MailWebhooksController` uses `@UseGuards(AuthRateLimitGuard)` (`300/min` per IP) and `@Req() req: RawBodyRequest<Request>` (never a `@Body()` DTO class) so global `ValidationPipe({ forbidNonWhitelisted: true })` never rejects Resend or AWS SNS envelopes.
- **Inbound Signed Mail Webhooks (`MailWebhooksController`, No-Throw `Law #8`):**
  - `POST /api/webhooks/mail/resend`:
    - Fails closed (`503` / `401`) if `RESEND_WEBHOOK_SECRET` is unset.
    - Implements full Svix HMAC-SHA256 verification: strip `whsec_` prefix and base64-decode secret bytes; check `svix-timestamp` within `±300s`; compute HMAC-SHA256 over `${svix-id}.${svix-timestamp}.${rawBody}`; split space-separated `svix-signature` entries (`v1,<b64>`) for key rotation and constant-time compare each (`401` on failure).
    - Upserts `EmailSuppression` on `email.bounced` **only when permanent hard bounce** (`data.bounce?.type === "Permanent"`, ignoring transient soft bounces) and on `email.complained`.
  - `POST /api/webhooks/mail/ses`:
    - Fails closed (`503` / `401`) if `SES_SNS_TOPIC_ARN` is unset.
    - Parses SNS JSON envelope (`req.rawBody` / parsed body); validates `TopicArn === SES_SNS_TOPIC_ARN`; validates `SigningCertURL` strictly matches `^https://sns\.[a-z0-9-]+\.amazonaws\.com/[A-Za-z0-9_-]+\.pem$` (zero `..` path traversal!); fetches PEM cert via `SsrfSafeHttpClient.requestText(certUrl, { headers: { Accept: "application/x-pem-file, text/plain, */*" } })` with in-memory LRU cache; validates X.509 certificate validity window; verifies canonical string-to-sign (`Notification` vs `SubscriptionConfirmation`, including optional `Subject` only when present, `SignatureVersion: "1"` RSA-SHA1 or `"2"` RSA-SHA256, rejecting unknown versions) (`401` on failure).
    - Strictly **after** signature verification passes: on `Type === "SubscriptionConfirmation"`, validates `SubscribeURL` matches `^https://sns\.[a-z0-9-]+\.amazonaws\.com/` and confirms via `SsrfSafeHttpClient.requestText`; on `Type === "Notification"`, parses `Message` JSON and upserts `EmailSuppression` on `Bounce` (`bounceType === "Permanent"`) and `Complaint`.
- **Universal `EmailSuppression` Enforcement (`EmailService`):**
  - Check `EmailSuppressionRepository.findActiveByEmailHashes(hashes)` for **every address in `message.to: string[]`** inside a shared helper invoked by **both** `EmailService.send()` (including auth emails — appealable via `mail:suppression:remove`) and `EmailService.sendForOrganization()` (`CUSTOM_SMTP` & `SES_DKIM`).
  - **Partial Multi-Recipient Suppression:** Filter out suppressed addresses from `message.to`, emitting a structured `WARN` log + `credify_email_suppressed_total{reason,provider}` increment for each suppressed recipient. If unsuppressed recipients remain, send solely to those remaining recipients (`accepted: true`); if all recipients are suppressed, return `{ accepted: false, suppressed: true, suppressionReason, messageId: null }` cleanly without invoking the transport.
  - **Structured Log & Return Contract:** Every suppression `WARN` log emitted by `EmailService` MUST include `{ errorCode: "EMAIL_SUPPRESSED", reason, provider }` so `CredifyLoggerService` promotes top-level `jsonPayload.errorCode = "EMAIL_SUPPRESSED"`. Extend `EmailDeliveryResult` to `{ provider: EmailProviderId; messageId: string | null; accepted: boolean; suppressed?: boolean; suppressionReason?: EmailSuppressionReason }`, update all 4 `EmailProvider` implementations (`ConsoleEmailProvider`, `NodemailerSmtpProvider`, `ResendEmailProvider`, `AwsSesV2DkimProvider`) to return `accepted: true`, widen `B2bCredentialsService.sendCredentialEmail()` and `sendCredentialEmailV1` return types (`{ sent: boolean; suppressed?: boolean; suppressionReason?: EmailSuppressionReason; messageId?: string | null }`), and handle nullable `delivery.messageId` cleanly in `OrgEmailService.testSmtpConfig` (widening `TestOrgSmtpResponseDto.messageId` to `string | null` in `domains.contracts.ts`). On full suppression, `B2bCredentialsService.sendCredentialEmail()` records a clean suppressed `AsyncJob` event without throwing or triggering Temporal retries.
- **New-Org Daily Email Velocity Ramp:**
  - Applies when `BILLING_ENABLED === "true"`, org uses platform default mail (not `CUSTOM_SMTP`/`SES_DKIM`), org is on `defaultPlanKey`, and `org.verifiedDomain === null`:
    - Org age `< 24h`: max `NEW_ORG_EMAIL_RAMP_DAY1` (default `25`) unique hashed external recipients/day.
    - Org age `< 7d`: max `NEW_ORG_EMAIL_RAMP_DAY7` (default `100`) unique hashed external recipients/day.
  - Enforced **synchronously at HTTP ingress** (`issueCredentialV1`, `issueCredentialV1WithMeta`, `issueBatchV1`, `dispatchPreflight`, `createInvite`) using Redis hashed recipient set `org:<orgId>:email-ramp:<YYYY-MM-DD>` (zero raw email PII): check `projectedUniqueCount <= limit` **before** calling `SADD` (so rejected bursts never pollute the Redis set!), returning **`HTTP 429 EMAIL_VELOCITY_RAMP_EXCEEDED + Retry-After`**, incrementing `credify_quota_rejections_total{code="EMAIL_VELOCITY_RAMP_EXCEEDED",metric="emailVelocityRamp"}`, and emitting a structured `WARN` log with `{ errorCode: "EMAIL_VELOCITY_RAMP_EXCEEDED", metric: "emailVelocityRamp", httpStatus: 429, organizationId }`, PLUS a non-retryable guard inside `sendCredentialEmailV1` for async LMS/batch sends.
  - Lifted automatically upon domain verification, custom SMTP/SES activation, paid plan upgrade, or org age `>= 7d`.
- **Redaction Hardening (`redact.util.ts`):** Widen `whsec_` regex from `/\bwhsec_[A-Za-z0-9]+/g` to `/\bwhsec_[A-Za-z0-9+/=_-]+/g` so Svix Base64 webhook secrets are 100% redacted.
- **Operator CLI (`apps/commands`):** `mail:suppression:list` and `mail:suppression:remove <email>`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **No Raw Email PII in `EmailSuppression` or Redis Ramp Sets:** Only `sha256` hashes and domain previews are stored.
- **SNS & Svix Fail-Closed Cryptography:** Both mail webhook endpoints verify cryptographic signatures before any state write or `SubscribeURL` confirmation and fail closed when secrets/ARNs are unconfigured.
- **Self-Email Anti-Bombing Guard:** Unverified users' live self-preview bypass is strictly limited to single-credential issuance (`5/hr` per user in Redis) while live batches and rosters with `sendRecipientEmail !== false` are blocked outright, so registering a victim's email cannot be abused to spam them.
- **Zero Cloudflare Self-Host Coupling (`Law #3`):** Unsetting `TURNSTILE_*` removes all Cloudflare CSP directives, frontend scripts, and backend calls.

---

## 6. Acceptance Criteria

- `AC-1`: Creating or renaming an org to any reserved slug (`RESERVED_ORG_SLUGS` or `EXTRA_RESERVED_SLUGS`) fails with `400 RESERVED_ORGANIZATION_SLUG`.
- `AC-2`: Standalone `_credify-org-verify.<domain>` DNS TXT verification via `OrgDomainVerificationController` (`GET` gated on `org:domains:read` with pending token exposed only to `org:domains:manage`; `POST .../init` & `.../verify` gated on `org:domains:manage`, reusing `DNS_LOOKUP_PORT`) verifies Free-tier orgs; active `CustomDomain` and verified SES DKIM auto-populate and cleanly recompute `verifiedDomain` on removal; `/c/<code>` displays `"Verified Domain"` vs. `"Self-Declared Issuer"` accurately; `pendingDomainVerificationToken` is never exposed in public/portal selects.
- `AC-3`: Unverified password signups receive a best-effort verification email, can issue `isTest: true` credentials, `TEST` API keys / MCP grants, and single live self-preview emails (`5/hr`), while live external single emails, **any** live batch or roster dispatch with `sendRecipientEmail !== false`, invites, `LIVE` API keys, `LIVE` MCP OAuth grants, and dashboard live-email `LmsCourseRule` mutations fail with `403 EMAIL_VERIFICATION_REQUIRED` until atomic `POST /api/auth/verify-email` succeeds.
- `AC-4`: With paired `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY`, `POST /api/auth/register`, `POST /api/auth/forgot-password`, and `POST /api/learner/auth/magic-link` enforce `CaptchaVerifierPort` (`400 CAPTCHA_VERIFICATION_FAILED` on invalid token) and `proxy.ts` conditionally permits `https://challenges.cloudflare.com` on `/register`, `/forgot-password`, `/backpack`, and `/backpack/oauth/authorize`; when unset, all flows succeed with zero Cloudflare CSP entries or network calls; unpaired keys fail `ConfigurationChecker`.
- `AC-5`: `POST /api/webhooks/mail/resend` (Svix base64 HMAC, permanent bounces + complaints only) and `POST /api/webhooks/mail/ses` (`text/plain` + `application/json`, strict `SigningCertURL` + RSA verification + post-verify `SubscriptionConfirmation`) reject invalid signatures with `401` and upsert `EmailSuppression`; both `EmailService.send()` and `sendForOrganization()` skip suppressed recipients cleanly (filtering partial multi-recipient lists) without throwing/retrying, incrementing `credify_email_suppressed_total` and emitting `{ errorCode: "EMAIL_SUPPRESSED", reason, provider }` `WARN` logs.
- `AC-6`: New unverified Free Cloud orgs using platform mail hit `HTTP 429 EMAIL_VELOCITY_RAMP_EXCEEDED + Retry-After` at HTTP ingress past `NEW_ORG_EMAIL_RAMP_DAY1` (without polluting Redis on rejection), lifting automatically upon domain verification or paid upgrade; `redact.util.ts` redacts full Base64 `whsec_*` secrets.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/commands test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
