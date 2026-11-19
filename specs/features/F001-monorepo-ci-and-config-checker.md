---
id: F001
title: Monorepo Skeleton, Dual License Boundary, GitHub CI/CD, Antigravity Setup & ConfigurationChecker
milestone: M0
wedge: Core
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: []
---

# F001 — Monorepo Skeleton, Dual License, CI/CD & `ConfigurationChecker`

## 1. Objective & Market Link
Establish Credify v2's greenfield COSS engineering spine modeled on `postiz-app` while fixing the Credify PoC's pre-OSS hygiene issues:
- Enforces the `AGPL-3.0` (`apps/`, `libraries/`) vs. `MIT` (`sdks/`) boundary from commit #1 (`ADR-001`).
- Boots on Pure ESM (`pnpm 12`, `NestJS 12`, `Prisma 7`, `Vitest 5`, `Next.js 16`, `Tailwind CSS v4`, `PostgreSQL 18.7`, `Redis 8`) (`ADR-002`).
- Ships Postiz's startup `ConfigurationChecker` so self-hosters get immediate plain-English diagnostics for invalid URLs, DB/Redis strings, weak `JWT_SECRET`, or missing Cloud billing keys.
- Sets up Antigravity hierarchical `AGENTS.md` rules, `.agents/skills/`, `.agents/hooks.json`, and GitHub CI/CD workflows (`ci.yml`, `compat-canary.yml`, `release-containers.yml`, `release-sdks.yml`, `codeql.yml`).

## 2. Explicit Non-Goals
- Domain business logic for auth, tenancy, encryption, storage, email, Stripe checkout, or Open Badges signing (`F002`–`F005`).
- Temporal worker execution loops (`F004` — only the runnable `apps/orchestrator` DI shell & health endpoint belong in `F001`).
- Custom domain CNAME routing or certificate canvas design (`F007`, `F009`).

## 3. Data Model & Migrations
Minimal Prisma 7 schema in `libraries/server/src/database/prisma/schema.prisma` (`prisma.config.ts`, `provider = "prisma-client"`, `@prisma/adapter-pg`):
- `SystemMeta`: `key String @id`, `value String`, `updatedAt DateTime @updatedAt`, `@@map("system_meta")`.
- No secrets stored; verifies clean `prisma generate` without requiring a live DB connection.

## 4. Interfaces, Contracts & Endpoints
- **`@credify/helpers`**:
  - `ConfigurationChecker` (`check(env)`, `hasErrors()`, `hasWarnings()`, `getIssues()`, `assertValid()`): validates `DATABASE_URL` (`postgresql://` or `postgres://`), `REDIS_URL` (`redis://` or `rediss://`), `JWT_SECRET` (non-empty, >= 32 chars, rejects placeholder strings), `MAIN_URL` / `FRONTEND_URL` / `API_BASE_URL` (valid URLs without trailing slash), `STORAGE_PROVIDER` (`local` | `s3`), `ENCRYPTION_PROVIDER` (`local` | `aws-kms`), `EMAIL_PROVIDER` (`console` | `nodemailer` | `resend` | `ses`), and `BILLING_ENABLED=true` → requires `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`.
- **`@credify/server`**:
  - `PrismaService` wrapping generated Prisma 7 client with `@prisma/adapter-pg`.
- **`@credify/react-shared`**:
  - `VariableContextComponent`, `useVariables()`, `loadVars()` for SSR runtime config injection.
  - Native `<Button />` component (Tailwind v4, zero third-party UI libraries).
- **`apps/backend`**:
  - `GET /api/health` → `200 { status: "ok", service: "credify-backend", version }`.
  - Runs `ConfigurationChecker` on boot in `main.ts` and sets `keepAliveTimeout` > 900s.
- **`apps/orchestrator`**:
  - `GET /health` → `200 { status: "ok", service: "credify-orchestrator", version }`.
- **`apps/commands`**:
  - `config:check` CLI validating active environment via `ConfigurationChecker`.
- **`apps/frontend`**:
  - SSR `layout.tsx` (`force-dynamic`) injecting runtime env into `<VariableContextComponent>` and Tailwind v4 landing shell.
- **`sdks/` (MIT)**:
  - `@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate` dual ESM/CJS/DTS bundles via `tsup`.

## 5. Security, Multi-Tenancy & Edge Cases
- `.env.example` and all `docker-compose*.yml` files contain **zero** real or test API keys (`gitleaks` CI enforces).
- ESLint flat config (`eslint.config.mjs`) fails the build if any file under `sdks/**` imports from `apps/**`, `libraries/server/**`, or `@credify/server`.
- `ConfigurationChecker` explicitly flags placeholder `JWT_SECRET` values so production deploys cannot boot with sample secrets unnoticed.

## 6. Acceptance Criteria
- `AC-1`: `pnpm install` resolves cleanly with `pnpm@12.22.0` across all workspaces (`apps/*`, `libraries/*`, `sdks/*`).
- `AC-2`: `pnpm run db:generate` generates the Prisma 7 Rust-free client in `libraries/server/src/database/generated/prisma` without a running Postgres server.
- `AC-3`: `pnpm run lint` passes with 0 errors and enforces the `sdks/*` MIT license import boundary.
- `AC-4`: `pnpm run typecheck` passes with `strict: true` and `NodeNext` ESM across every workspace package.
- `AC-5`: `pnpm run test` runs Vitest across workspaces (`ConfigurationChecker`, `HealthController`, `@credify/sdk`) with 100% pass.
- `AC-6`: `pnpm run build` cleanly builds `libraries/*`, `apps/*` (including `next build`), and `sdks/*` (`tsup` ESM/CJS/DTS).
- `AC-7`: Antigravity hooks (`safety-gate.sh`, `secret-guard.sh`, `session-context.sh`) execute cleanly and enforce safety checks.

## 7. Verification Plan
```bash
pnpm install
pnpm run db:generate
pnpm run verify
pnpm run config:check || true
```
