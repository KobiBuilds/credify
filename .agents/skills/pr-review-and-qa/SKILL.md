---
name: pr-review-and-qa
description: >-
  Audits completed changes against Credify's CONSTITUTION.md, runs full
  monorepo verification, and prepares a structured PR summary with runnable
  numbered QA steps. Use before finalizing a branch or opening a Pull Request.
---

# PR Review & QA Preparation Workflow

1. Inspect `git diff main...HEAD` (or `git status` + `git diff`) and audit against [`specs/CONSTITUTION.md`](../../../specs/CONSTITUTION.md) and [`specs/adrs/ADR-007-qa-automation-and-e2e-testing.md`](../../../specs/adrs/ADR-007-qa-automation-and-e2e-testing.md):
   - Spec status is `in-progress` under `specs/features/` and `specs/ROADMAP.md` (promoted to `verified` only after independent `spec-review` Mode B and QA pass).
   - Zero imports from `apps/*` or `libraries/server/*` inside `sdks/*`.
   - Repositories return explicit `select` projections on sensitive tables; no raw Prisma secret rows in controllers.
   - `REVOKED` credentials do not set `deletedAt`.
   - Zero hardcoded secrets, fallback signing keys, or raw `process.env.NEXT_PUBLIC_*` in client components.
   - Deployed Temporal workflow/activity signatures were not mutated in place.
2. Run the full monorepo verification suite (and live-stack E2E suite whenever DB, Redis, HTTP, or worker behavior changed):
   ```bash
   pnpm run verify
   pnpm run test:e2e   # against a *_test Postgres 18.7 + Redis 8 stack
   ```
3. Format the PR description matching [`.github/PULL_REQUEST_TEMPLATE.md`](../../../.github/PULL_REQUEST_TEMPLATE.md):
   - Concrete summary under `# What kind of change does this PR introduce?` naming area, files, and what intentionally stayed unchanged.
   - Link the `FXXX` spec under `# Spec Reference`.
   - Provide real, runnable, numbered checkbox steps (`1. [ ] ...`) under `# QA` (never `TBD`, `N/A`, or fenced code blocks), referencing `pnpm run verify`, `pnpm run test:e2e`, and any live smoke/manual checks for independent verification via `spec-review` Mode B.
