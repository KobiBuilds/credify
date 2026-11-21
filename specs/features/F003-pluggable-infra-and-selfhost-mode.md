---
id: F003
title: Pluggable Infrastructure Providers (Encryption, Storage, Email) & Zero-Fork Self-Host Billing Bypass
milestone: M0
wedge: Core
license_zone: AGPL-3.0
status: draft
depends_on: [F002]
---

# F003 — Pluggable Infra Providers & Zero-Fork Self-Host Billing

## 1. Objective & Market Link
Provide Credify's pluggable infrastructure spine (`EncryptionService`, `StorageService`, `EmailService`, and zero-gate self-hosted billing bypass) with hardened defaults:
- Encrypt per-org Ed25519 keys, SMTP credentials, and webhook secrets at rest (`local` AES-256-GCM or `aws-kms`).
- Prevent path traversal in `local` storage and support S3/Cloudflare R2/MinIO seamlessly.
- Allow self-hosters to use SMTP (`nodemailer`), AWS SES, or Resend instead of hardcoding Resend.
- Enforce **Zero-Fork Self-Hosted Parity** (`CONSTITUTION.md` Law #3) and evaluate full batch sizes against plan quotas before creating rows.

## 2. Explicit Non-Goals
- Per-tenant custom DKIM DNS wizard (`F009`).
- Active Hosted Credential metering rollup jobs (`F018`).

## 3. Data Model & Migrations
- `Organization` (extends `F002` model with billing fields): `stripeCustomerId`, `stripeSubscriptionId`, `planTier` (`FREE` | `STARTER` | `GROWTH` | `SCALE`, default `FREE`), `extraCredits` (default `0`), `billingPeriodStart`, `billingPeriodEnd`.
- `BillingWebhookEvent`: idempotency log (`stripeEventId @unique`, `type`, `status`, `errorMessage`).

## 4. Interfaces, Contracts & Endpoints
- `EncryptionService`: `enc:v1:<keyId>:<base64>` envelope format (`local` 32-byte key | `aws-kms`), `ENCRYPTION_READ_ONLY` migration mode, fail-fast `onModuleInit()` check.
- `StorageService`: `upload()`, `get()`, `exists()`, `delete()`, `getUrl()`; local driver resolves `path.resolve(root, key)` and verifies `resolved.startsWith(root + path.sep)`.
- `EmailService`: `console | nodemailer | resend | ses` — wires into `F002`'s `AUTH_MAILER_PORT` DI token to replace `ConsoleAuthMailer` for password reset and organization invite emails.
- `BillingService` + `PlanGateGuard` + `@RequiresPlanLimit(key, countSelector?)`:
  - Returns unlimited pass-through whenever `BILLING_ENABLED !== "true"`.
  - Evaluates `currentUsage + requestedDelta <= effectiveLimit` (fixing batch bypass).
- `POST /api/webhooks/stripe` strictly follows the no-throw rule (`CONSTITUTION.md` Law #8).

## 5. Security, Multi-Tenancy & Edge Cases
- Reject keys starting with `enc:v1:` on `encrypt()` (prevents ciphertext oracle injection).
- Strip `..` and null bytes in `StorageService.local`, and reject SVG uploads containing `<script>` or event handlers.
- Stripe webhook signature verification uses `rawBody` and never throws uncaught exceptions.

## 6. Acceptance Criteria
- `AC-1`: `EncryptionService` round-trips secrets under `local` mode and throws on wrong key ID or double-prefix injection.
- `AC-2`: `StorageService` local driver blocks `../../etc/passwd` traversal attempts with `BadRequestException`/`ForbiddenException`.
- `AC-3`: When `BILLING_ENABLED=false`, `PlanGateGuard` permits unlimited templates, workspaces, members, and credentials.
- `AC-4`: When `BILLING_ENABLED=true` on `FREE` (limit 250), a batch of 300 credentials is rejected before creating rows.

## 7. Verification Plan
```bash
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
```
