---
id: ADR-007
title: Live-Stack QA Automation, Co-Located E2E Suites & Independent Spec Review
status: accepted
date: 2026-11-21
---

# ADR-007 — Live-Stack QA Automation & Independent Spec Review

## Context

Credify's baseline CI (`verify` job) runs fast, database-free unit and mocked Supertest specs (`pnpm run test`), while `integration-and-obv3` previously only ran `prisma migrate deploy` and `config:check` against live PostgreSQL 18.7 and Redis 8. As a result, real SQL constraints, Prisma 7 transactions, idempotent `db:seed`, Redis-backed rate limiting, NestJS `AppModule` dependency wiring, and live HTTP flows had to be verified manually from each PR's `# QA` checklist.

Additionally, Credify's Spec-Driven Development (SDD) workflow had author-side skills (`spec-author`, `spec-implement`, `pr-review-and-qa`) but no independent, strict read-only audit skill to gate `draft → approved` spec promotion and `in-progress → verified` implementation review.

## Decision

1. **Two-Layer Automated Test Pyramid (`pnpm run test` vs. `pnpm run test:e2e`):**
   - **Layer 1 (`pnpm run test`, part of `pnpm run verify`):** Fast, DB-free unit and mocked controller tests (`src/**/*.spec.ts`) that run everywhere without Docker or external services.
   - **Layer 2 (`pnpm run test:e2e`, wired into CI `integration-and-obv3`):** Co-located live-stack integration and E2E suites using dedicated `vitest.e2e.config.ts` configs:
     - `libraries/server/test/integration/*.int.spec.ts` — exercises real PostgreSQL 18.7 (`PrismaService`, migrations, seeding, repositories) and Redis 8.
     - `apps/backend/test/e2e/*.e2e.spec.ts` — boots the real NestJS `AppModule` on an ephemeral `127.0.0.1:0` port against real PostgreSQL 18.7 and Redis 8 and executes real HTTP requests.
2. **Destructive Test Reset Safety Guard:**
   - Every E2E/integration helper that truncates PostgreSQL tables or flushes a Redis database must validate that the target PostgreSQL database name ends with `_test` (for example, `credify_test`) **or** that `CREDIFY_E2E_ALLOW_RESET="true"` is explicitly set. Running `test:e2e` against a developer's default `credify` database must fail closed before modifying data.
3. **CI Pipeline Enforcement (`.github/workflows/ci.yml`):**
   - The `integration-and-obv3` job runs `db:migrate:deploy`, `db:seed` (when `libraries/server/src/database/prisma/seed.ts` exists), `config:check`, and `pnpm run test:e2e` against `postgres:18.7-alpine` (`credify_test`) and `redis:8-alpine`.
4. **Milestone Expansion Path (`F003`–`F018`):**
   - **M0 (`F001`–`F003`):** Live PostgreSQL 18.7 + Redis 8 integration/E2E suites for tenancy, auth/RBAC, storage, encryption, email adapters, and self-host billing bypass.
   - **M0 (`F004+`):** Add Temporal worker E2E (`apps/orchestrator/test/e2e/`) and Playwright browser E2E (`apps/frontend/test/e2e/`). Note: `CONSTITUTION.md` Law #6 forbids headless Chromium in **production credential rendering**; using Playwright solely as a dev/CI browser test runner for frontend UI E2E does not violate Law #6.
   - **M1+ (`F005`–`F018`):** Extend `integration-and-obv3` with OBv3 cryptographic/baking round-trip E2E, Bitstring Status List revocation E2E, replayable webhook E2E, MCP transport E2E, and MIT SDK contract suites.
5. **Independent Read-Only Review & Status Hygiene (`.agents/skills/spec-review/SKILL.md`):**
   - Separate author preparation (`pr-review-and-qa`) from independent read-only auditing (`spec-review`).
   - **Mode A (Pre-Build Spec Review):** Audits `draft` specs against `CONSTITUTION.md`, `ROADMAP.md`, `specs/adrs/`, and affected workspaces before promotion to `approved`.
   - **Mode B (Post-Build Implementation & PR QA Review):** Audits `git diff` / PR changes against the spec and Constitution, directly runs `pnpm run verify` and `pnpm run test:e2e`, and executes/audits every numbered `# QA` step in the PR body.
   - Keep the existing 5-state spec lifecycle (`planned → draft → approved → in-progress → verified`): `spec-implement` holds specs at `in-progress` while open for review and promotes to `verified` only after `spec-review` Mode B and automated QA pass.

## Alternatives Considered

- **Single root `tests/e2e` workspace:** Rejected because importing `AppModule` and workspace internals across package boundaries creates awkward dependency graphs compared to co-located `test/e2e/` directories invoked uniformly via `turbo run test:e2e`.
- **Unstructured shell `curl` smoke scripts only:** Rejected because ad-hoc scripts lack Vitest assertions, TypeScript typechecking, deterministic DB/Redis cleanup, and per-feature growth across `F003`–`F018`.
- **Docker Compose full-container E2E from Day 1:** Deferred to `F018` container release verification; booting compiled NestJS directly against Compose/CI service containers (`postgres`, `redis`, later `temporal`) gives faster feedback and full stack traces.
- **Adding a 6th `in-review` roadmap status:** Rejected to keep `specs/ROADMAP.md` and spec frontmatter simple; holding `in-progress` until `spec-review` Mode B passes achieves the same gate with zero schema churn.

## Consequences

- `pnpm run verify` remains fast and zero-infra for everyday development and agent loops.
- `pnpm run test:e2e` becomes a first-class root and Turbo task enforced on every PR in CI.
- `apps/backend/tsconfig.json` and `libraries/server/tsconfig.json` typecheck `test/**/*.ts`, while `tsconfig.build.json` continues compiling only `src/**/*.ts` (excluding specs) into `dist/`.
- Every future feature spec (`F003`–`F018`) touching persistence, Redis, HTTP endpoints, Temporal, or UI must include live `test:e2e` coverage in Section 7 (`Verification Plan`).
