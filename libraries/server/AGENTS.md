# `libraries/server` Rules

This package is the single source of truth for domain logic, persistence, cryptography, rendering, and pluggable adapters shared by `apps/backend`, `apps/orchestrator`, and `apps/commands`.

## Mandatory Rules

1. **Layering:** Follow `DTO → Service → Repository`. Repositories encapsulate all Prisma queries; services orchestrate domain rules and providers.
2. **Prisma 7 Discipline:**
   - Schema lives in `src/database/prisma/schema.prisma` without `url`; datasource config lives in `prisma.config.ts` using `@prisma/adapter-pg`.
   - Always run `pnpm --filter @credify/server run db:generate` after schema edits. Never use `prisma db push` in production; create named migrations.
   - Never write raw SQL for business logic.
3. **Explicit `select` Projections on Sensitive Models:** Never return raw Prisma rows from `User`, `OrganizationKey`, `ApiKey`, `WebhookEndpoint`, or `SmtpConfig`. Always specify explicit `select` objects omitting hashes, private keys, and secrets.
4. **Encryption at Rest:** Wrap private signing keys, SMTP passwords, and external OAuth tokens with `EncryptionService` (`enc:v1:<keyId>:...`).
5. **Revocation vs. Soft-Delete:** Revoking a credential sets `status = "REVOKED"`, `revokedAt`, `revocationReason`, and updates the Bitstring Status List. Never set `deletedAt` on revocation.
6. **Zero-Chromium Rendering:** Render PDF/PNG/SVG deterministically with `satori`, `@resvg/resvg-js`, `pdf-lib`, and bundled Noto fonts. Never import Puppeteer/Playwright.
7. **Interface-First Providers:** Core services must call typed provider interfaces (`EncryptionProvider`, `StorageProvider`, `EmailProvider`, `CredentialStandardProvider`, `DomainProvider`, `AuthProvider`, `BillingProvider`, `WalletProvider`, `LmsProvider`). Never put provider-specific `if` branches in generic domain code.
8. **Webhook No-Throw Rule:** Handlers for Stripe or inbound LMS webhooks must catch, log, and persist failures instead of throwing uncaught exceptions.
