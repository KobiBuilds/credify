---
id: ADR-008
title: Development Process Automation, Mechanical Constitutional Guardrails & Parallel E2E Isolation
status: accepted
date: 2026-11-26
---

# ADR-008 — Development Process Automation, Mechanical Guardrails & Parallel E2E Isolation

## Context

Completing Milestone 0 (`F001`–`F004`) established Credify's core architecture, but a pre-Milestone-1 review of both the codebase and engineering workflow identified structural friction and governance gaps that would compound rapidly across Milestone 1 (`F005`–`F008`) and beyond:

1. **Unenforced Constitutional Laws:** `eslint.config.mjs` enforced the `sdks/*` MIT boundary against `@credify/server` and `apps/*` but missed AGPL-3.0 packages `@credify/react-shared` and `@credify/helpers`; thin controller layering, raw SQL bans, provider-env bans inside domain services, sensitive Prisma `select` projections, MIT `LICENSE` metadata, `ROADMAP.md` ↔ spec frontmatter sync, and code formatting relied on manual review.
2. **Ineffective Agent Hooks & Stale Skills:** `.agents/hooks.json` matched legacy tool names (`write_file|edit_file`) instead of Antigravity's actual mutation tools (`write_to_file|replace_file_content|multi_replace_file_content`), leaving `secret-guard.sh` inert; several `.agents/skills/*` referenced uninstalled `@nestjs/swagger` decorators or lagged behind `F004` Playwright/Temporal QA gates.
3. **E2E Concurrency Hazards & Test Speed:** `turbo run test:e2e` ran `@credify/server`, `@credify/backend`, and `@credify/orchestrator` concurrently against the same `credify_test` `public` schema and Redis DB `0` while `beforeEach` hooks issued `TRUNCATE` and `FLUSHDB`. Meanwhile, `RateLimiterService` skipped Redis in `NODE_ENV=test` because `FORCE_REDIS_IN_TESTS` was unset in CI, `db:generate` ran uncached 3–4 times per `pnpm run verify`, and JSDOM recreated environments per test file.
4. **PR Status Churn & CI Gaps:** Opening feature PRs at `status: in-progress` and pushing a follow-up commit to flip `status: verified` re-triggered full Docker/Temporal/Playwright CI for a 2-line markdown diff; `compat-canary.yml` failed weekly on missing `ENCRYPTION_LOCAL_KEY`; and `release-sdks.yml` invoked Changesets without `.changeset/config.json`.
5. **Local & Cloud-VM Developer Ergonomics:** `apps/backend` and `apps/orchestrator` `"dev"` scripts only ran `tsc --watch` without booting the Node servers, `.env.example` Postgres password drifted from `docker-compose.yml`, and cross-package DTO types were manually duplicated across `@credify/server`, `@credify/orchestrator`, and `@credify/react-shared`.

## Decision

1. **Mandatory Independent Read-Only `spec-review` Subagent Gates:**
   - **Pre-Build Gate (Mode A):** Every new `FXXX` feature spec must pass an independent read-only `spec-review` (Mode A) audit before promotion from `draft` to `approved`.
   - **Pre-PR Gate (Mode B):** Every feature implementation branch must pass an independent read-only `spec-review` (Mode B) audit—including direct execution of `pnpm run verify`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` (when UI is touched)—before finalizing the PR, allowing `status: verified` to land cleanly in the feature PR without a second CI cycle.
   - **Docs/Specs CI Fast-Path:** `.github/workflows/ci.yml` detects docs/specs-only commits and skips heavy Docker/Temporal/Playwright jobs while still running `secret-scan` and fast repository/lint checks.

2. **Mechanical Constitutional Enforcement (`eslint.config.mjs` + `scripts/repo-check.mjs` + `lefthook.yml`):**
   - Extend `eslint.config.mjs` to enforce:
     - Complete MIT boundary in `sdks/**` (blocking `@credify/react-shared`, `@credify/helpers`, `**/libraries/**`, and `**/apps/**`).
     - Thin controllers in `apps/backend/src/**/*.controller.ts` (blocking `PrismaService` and `*Repository` imports).
     - Zero raw SQL (`$queryRaw`, `$queryRawUnsafe`, `$executeRaw`, `$executeRawUnsafe`) across runtime `apps/*/src/**` and `libraries/*/src/**`.
     - Interface-first domain services (`libraries/server/src/domains/**` cannot read `process.env.*_PROVIDER`).
     - Stricter Temporal workflow determinism (`apps/orchestrator/src/workflows/**/*.ts` blocks runtime `@credify/helpers`, value imports of `../activities/**`, `process.env`, `Math.random`, and `fetch`).
     - `@typescript-eslint/no-explicit-any: "error"` across runtime `src/**` files.
   - Add `scripts/repo-check.mjs` (`pnpm run repo:check`) using the TypeScript AST to enforce:
     - Explicit `select:` projections on returning Prisma queries targeting secret-bearing models (`user`, `refreshToken`, `passwordResetToken`, `orgInvite`, `organizationKey`, `apiKey`, `webhookEndpoint`, `smtpConfig`).
     - Dual-license hygiene (`"license": "MIT"` + `LICENSE` file in every `sdks/*` package; `"license": "AGPL-3.0"` in `apps/*` and `libraries/*`).
     - Exact status parity between `specs/ROADMAP.md` and `specs/features/F*.md` YAML frontmatter.
     - Node.js major version alignment across `.nvmrc`, `package.json`, and Dockerfiles.
   - Enforce `pnpm run format:check` (`prettier --check` on code/config files) and `pnpm run repo:check` inside `pnpm run verify`, backed by lightweight `lefthook.yml` `pre-commit`/`pre-push` hooks.

3. **Hybrid Cross-Package Contract Strategy:**
   - Share pure, zero-runtime-dependency AGPL contract types and constants (`SLUG_REGEX`, `CREDIFY_API_VERSION`, Temporal queue/ping interfaces, and dashboard DTO response interfaces) in `@credify/helpers`, consumed directly by `@credify/server`, `@credify/orchestrator`, and `@credify/react-shared` with zero codegen overhead.
   - Introduce `@nestjs/swagger` OpenAPI generation and `openapi-typescript` in `F008` specifically for the public `/api/v1/*` surface so MIT-licensed `@credify/sdk` stays strictly synced without importing AGPL packages.

4. **Parallel E2E Schema & Redis Isolation + Build Speedups:**
   - `PrismaService` and `seed.ts` forward the `?schema=` query parameter from `DATABASE_URL` into `PrismaPg({ connectionString }, { schema })`.
   - `scripts/e2e-prepare-schema.mjs` assigns each workspace its own PostgreSQL schema and Redis DB index inside the `*_test` database (`@credify/server` → `e2e_server` / Redis DB `1`, `@credify/backend` → `e2e_backend` / Redis DB `2`, `@credify/orchestrator` → `e2e_orchestrator` / Redis DB `3`), runs `prisma migrate deploy` + `seed` per isolated schema, and enables `FORCE_REDIS_IN_TESTS="true"` by default so live Redis rate-limiting is exercised on every E2E run without cross-workspace `TRUNCATE`/`FLUSHDB` races.
   - Cache `db:generate` inputs/outputs in `turbo.json`, run a single `turbo run typecheck test build` graph inside `pnpm run verify`, and configure `pool: "vmThreads"` in JSDOM Vitest configs.

5. **Docker-First Dev Setup & Blocking Agent Hooks:**
   - Provide `.agents/environment.json` and `.agents/setup-env.sh` activating Node 24 LTS + native `pnpm@12.22.0`, starting Docker Compose (PostgreSQL 18.7 + Redis 8 + PG-backed Temporal) whenever Docker is available (falling back to local user-space daemons only when Docker is absent), auto-provisioning `credify` and `credify_test`, and migrating/seeding.
   - Provide `scripts/dev-watch.mjs` so `pnpm run dev` compiles and runs `:3000`, `:4000`, and `:4100` concurrently.
   - Upgrade `.agents/hooks.json` so `credify-secret-guard` executes as a blocking `PreToolUse` check on actual file-write tools, expand `safety-gate.sh`, update `session-context.sh` to highlight the next ready `planned` spec, fix `.agents/skills/*`, and initialize `.changeset/config.json`.

## Alternatives Considered

- **Serializing `turbo run test:e2e --concurrency=1`:** Simpler short-term, but linearly slows down CI as Milestone 1–3 E2E suites expand. Schema + Redis DB isolation keeps parallel execution deterministic.
- **Installing `@nestjs/swagger` + codegen in Milestone 0:** Adds premature codegen complexity before the public `/api/v1/*` contract exists in `F008`. Sharing pure types in `@credify/helpers` solves internal AGPL drift immediately while preserving MIT isolation.
- **Native-only PostgreSQL 16 + SQLite Temporal in `setup-env.sh`:** Diverges from `ADR-002` (PG 18.7) and `ADR-005` (PG-backed Temporal) and risks hiding production parity bugs.

## Consequences

- Architectural laws in `CONSTITUTION.md` (#2, #4, #6, #7, #9, #10) are mechanically enforced on every local `verify` and CI run rather than relying solely on human/agent memory.
- `pnpm run test:e2e` executes safely in parallel with real Redis rate-limiter coverage (`FORCE_REDIS_IN_TESTS="true"`).
- `pnpm run verify` runs faster via cached `db:generate`, a unified Turborepo task graph, and `vmThreads` JSDOM pools.
- Docs/spec-only PRs finish CI in seconds while code PRs retain full PostgreSQL 18.7 + Redis 8 + Temporal + Playwright verification.
