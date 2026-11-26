---
name: prisma-migration-safe
description: Guides safe Prisma 7 schema modifications, driver adapter configuration, named SQL migrations, and client regeneration in libraries/server. Use whenever editing schema.prisma or running database migrations.
---
# Safe Prisma 7 Migration Workflow

1. Edit `libraries/server/src/database/prisma/schema.prisma`. Remember Prisma 7 rules:
   - `datasource db` only declares `provider = "postgresql"` (no `url`); connection settings live in `libraries/server/prisma.config.ts` and `PrismaService` forwards `?schema=` into `@prisma/adapter-pg`.
   - `generator client` uses `provider = "prisma-client"` with explicit `output`.
2. **Never use `prisma db push`** (blocked by `safety-gate.sh` and `CONSTITUTION.md` Law #4) and **never run `migrate reset` without explicit user consent**.
3. Create a named migration in development:
   ```bash
   pnpm --filter @credify/server run db:migrate -- --name <descriptive_snake_case_name>
   ```
4. Explicitly regenerate the Prisma 7 client (Prisma 7 no longer auto-generates on migrate):
   ```bash
   pnpm run db:generate
   ```
5. Inspect the generated SQL under `libraries/server/src/database/prisma/migrations/` for destructive `DROP COLUMN` / `DROP TABLE` statements or unindexed foreign keys on high-volume tables (`issued_credentials`, `webhook_deliveries`, `credential_events`).
6. Audit all repository `select` projections for newly added secret/credential fields (`User`, `RefreshToken`, `PasswordResetToken`, `OrgInvite`, `Organization` billing IDs, `OrganizationKey`, `ApiKey`, `WebhookEndpoint`, `SmtpConfig`) — `pnpm run repo:check` enforces explicit `select` mechanically.
7. Run `pnpm run verify` and live-stack `pnpm run test:e2e` (which deploys migrations and seeds into isolated per-workspace schemas per `ADR-008`).
