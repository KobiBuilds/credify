---
name: pr-review-and-qa
description: Audits completed changes against Credify's CONSTITUTION.md, runs full monorepo verification, and prepares a structured PR summary with runnable numbered QA steps. Use before finalizing a branch or opening a Pull Request.
---
# PR Review & QA Preparation Workflow

1. Inspect `git diff main...HEAD` (or `git status` + `git diff`) and audit against [`specs/CONSTITUTION.md`](../../../specs/CONSTITUTION.md), [`specs/adrs/ADR-007-qa-automation-and-e2e-testing.md`](../../../specs/adrs/ADR-007-qa-automation-and-e2e-testing.md), and [`specs/adrs/ADR-008-dev-process-and-mechanical-guardrails.md`](../../../specs/adrs/ADR-008-dev-process-and-mechanical-guardrails.md):
   - Zero imports from `apps/*` or `libraries/*` inside `sdks/*`.
   - Repositories return explicit `select` projections on sensitive tables; no raw Prisma secret rows in controllers.
   - `REVOKED` credentials do not set `deletedAt`.
   - Zero hardcoded secrets, fallback signing keys, or raw `process.env.NEXT_PUBLIC_*` in client components.
   - Deployed Temporal workflow/activity signatures were not mutated in place.
2. Run the full monorepo verification suite (and live-stack E2E / Playwright browser E2E suites whenever DB, Redis, HTTP, Temporal workers, or UI changed):
   ```bash
   pnpm run verify
   pnpm run test:e2e          # isolated per-workspace schemas against *_test PG 18.7 + Redis 8 + Temporal
   pnpm run test:e2e:browser  # when apps/frontend or libraries/react-shared changed
   ```
3. **Mandatory Independent Mode B Review (`ADR-008`):** Run an independent read-only `spec-review` (Mode B) subagent against `git diff main...HEAD`. Once all findings are resolved and verified, promote the feature spec and `specs/ROADMAP.md` to `status: verified` so the PR merges cleanly without follow-up CI churn.
4. Format the PR description matching [`.github/PULL_REQUEST_TEMPLATE.md`](../../../.github/PULL_REQUEST_TEMPLATE.md):
   - Concrete summary under `# What kind of change does this PR introduce?` naming area, files, and what intentionally stayed unchanged.
   - Link the `FXXX` spec (or `ADR-XXX`) under `# Spec Reference`.
   - Provide real, runnable, numbered checkbox steps (`1. [ ] ...`) under `# QA` (never `TBD`, `N/A`, or fenced code blocks), referencing `pnpm run verify`, `pnpm run test:e2e`, `pnpm run test:e2e:browser` (if applicable), and any live smoke checks.
