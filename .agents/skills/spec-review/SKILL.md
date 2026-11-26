---
name: spec-review
description: 'Performs strict read-only audits of Credify feature specifications in specs/features/FXXX-*.md before approval (Mode A) and reviews code implementations, git diffs, or GitHub PRs—including direct execution of automated verification and PR # QA checklists—against the target spec, specs/CONSTITUTION.md, specs/adrs/, and AGENTS.md (Mode B). Use when an independent reviewer or verifier model should audit a spec or PR without editing repository files.'
---
# Credify Spec, Implementation & QA Review Workflow

## 1. Strict Read-Only Rule

- **Do NOT edit** source, test, config, skill, or spec files during a review.
- **Do NOT push commits, merge PRs, or post GitHub comments/reviews** unless the user explicitly asks you to after seeing the report.
- Report findings, verification evidence, and concrete fixes only. Apply edits only if the user explicitly asks you to fix findings afterward.

## 2. Choose the Review Mode

### Mode A — Pre-Build Spec Review (`draft` → `approved` Gate)

Use when reviewing a feature spec before setting `status: approved`:

1. Read `AGENTS.md`, `specs/CONSTITUTION.md`, `specs/ROADMAP.md`, `specs/ARCHITECTURE.md`, relevant ADRs in `specs/adrs/` (including `ADR-007` and `ADR-008`), the target `specs/features/FXXX-*.md`, and affected existing modules in `libraries/*`, `apps/*`, or `sdks/*`.
2. Audit across six checks:
   - **Constitutional Laws (#1–#10) & ADR Alignment:** Verify compliance with Dual-License Boundary (`AGPL-3.0` vs `MIT`), Zero-Fork Self-Host Parity (`BILLING_ENABLED !== "true"`), Three-Layer Backend (`DTO → Controller → Service → Repository`) + Prisma 7 + explicit `select` projections + `EncryptionService`, Decoupled Revocation vs Soft-Delete (never set `deletedAt` on `REVOKED`), Zero-Chromium Production Rendering, Temporal Determinism & Zero-Binary Payloads, Webhook No-Throw Discipline, Interface-First Pluggable Adapters (zero provider `if` branches), Zero Secrets in VCS, and Native UI (`libraries/react-shared`, `SWR`, `VariableContext`, zero `process.env.NEXT_PUBLIC_*` in client components).
   - **Roadmap & Dependency Graph:** Confirm `id`, `milestone`, `wedge`, `license_zone`, and `depends_on` match `specs/ROADMAP.md` and every upstream dependency is already `verified` (or explicitly sequenced).
   - **Data Model & Security Completeness:** Confirm Prisma 7 `snake_case` mappings, constraints, indexes, encrypted fields at rest, explicit `select` omission of sensitive fields (`passwordHash`, `tokenHash`, private keys, webhook/SMTP secrets), and tenant isolation (`organizationId` + `deletedAt: null`).
   - **Interfaces, Contracts & Endpoints:** Confirm exact routes, HTTP methods, guards, tenant headers (`x-credify-org`, `x-credify-workspace`), DTO validation rules, status codes, provider TypeScript interfaces, shared `@credify/helpers` contracts (`ADR-008`), and Temporal workflow/activity signatures are unambiguous.
   - **Non-Goals Scope Discipline:** Confirm Section 2 explicitly names out-of-scope work to prevent drive-by refactors and cross-feature bleed.
   - **Binary Acceptance Criteria & Verification Plan:** Confirm Section 6 lists concrete, observable `AC-*` assertions and Section 7 lists runnable verification commands (including `pnpm run verify`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` whenever UI is touched per `ADR-007`/`ADR-008`).

### Mode B — Post-Build Implementation & PR QA Review (`git diff` / GitHub PR)

Use when reviewing code changes after an implementation turn or on an open Pull Request (mandated by `ADR-008` before promoting a spec to `verified`):

1. Read `AGENTS.md`, `specs/CONSTITUTION.md`, relevant ADRs in `specs/adrs/`, and the target `specs/features/FXXX-*.md`. If reviewing a GitHub PR, inspect its metadata, description (`# QA` checklist), and file list via `gh pr view <N>` / `gh pr diff <N>`.
2. Inspect the full diff (`git diff main...HEAD` and `git status -s`, or `gh pr diff <N>`) and read every added or modified file across `libraries/*`, `apps/*`, `sdks/*`, `scripts/*`, `.github/*`, and `specs/*`.
3. **Execute verification directly — never rely on author claims:**
   - Run `pnpm run db:generate` and `pnpm run verify` (`repo:check`, `lint`, `format:check`, `typecheck`, `test`, `build`).
   - Whenever the change touches Prisma schema/migrations, repositories, Redis, HTTP controllers/guards, or Temporal workers, run the live-stack suite against PostgreSQL 18.7 + Redis 8 + Temporal (`config:check`, `temporal:ping` when orchestrator/Temporal changed, and `pnpm run test:e2e` targeting a `*_test` database with isolated per-workspace schemas).
   - Whenever the change touches `apps/frontend` or `libraries/react-shared`, run `pnpm run test:e2e:browser` (Playwright Chromium).
   - Walk every numbered `# QA` step in the PR description (or Section 7 Verification Plan). Execute each runnable step against the real stack and record `PASS`, `FAIL`, `BLOCKED`, or `MANUAL` with concrete evidence (HTTP status codes, headers, row counts, exit codes).
4. Audit across six checks:
   - **Contract & `AC-*` Conformance:** Does shipped behavior match every Section 3–5 contract and every Section 6 `AC-*` criterion?
   - **Constitutional & ADR Invariants:** Verify MIT boundary (`sdks/*` never imports `apps/*` or `libraries/*`), Pure ESM `.js` relative imports (`NodeNext`), explicit `select` projections on secret-bearing models, zero raw SQL, thin controllers, zero provider-specific `if` branches in core services, decoupled revocation (`deletedAt` untouched), zero hardcoded secrets, zero `process.env.NEXT_PUBLIC_*` in client components, and immutable deployed Temporal signatures.
   - **Non-Goal & Scope Discipline:** Flag edits, refactors, schema columns, or extra features outside the spec's scope.
   - **Edge Cases, Multi-Tenancy & Migration Safety:** Verify `organizationId` / `workspaceId` + `deletedAt: null` filtering, cross-tenant `403` vs malformed header `400`, structural/rate-limit guards, named Prisma SQL migrations (never `db push`), and idempotent seeding.
   - **Test Strength & Live QA Coverage:** Distinguish mocked unit tests from live DB/Redis/HTTP/Temporal/Playwright E2E tests. Flag missing live E2E coverage for new endpoints/migrations/UI flows, weak assertions, or unrunnable `# QA` checklist items.
   - **Spec & Roadmap Status Hygiene:** Verify `specs/features/FXXX-*.md` frontmatter `status` and `specs/ROADMAP.md` match (`pnpm run repo:check`) and accurately reflect reality (`verified` only when every `AC-*`, `pnpm run verify`, and live QA check passes).

## 3. Required Output Format

Always present your review using this exact structure:

```markdown
## Review Verdict: APPROVE | APPROVE WITH NITS | REQUEST CHANGES

### Findings
- **[Blocker]** `path/to/file.ts:42` (or `FXXX §4`): <What violates the spec, CONSTITUTION.md, or ADR>
  - **Fix:** <Concrete change needed>
- **[Warning]** ...
- **[Nit]** ...

*(If none, write: "No findings.")*

### Verification Run
- `pnpm run db:generate` → <passed / failed>
- `pnpm run verify` → <passed (repo:check, lint, format:check, typecheck, N tests across M workspaces, build) / failed ...>
- `pnpm run test:e2e` → <passed N live tests against PG 18.7 + Redis 8 + Temporal / not applicable / skipped with reason>
- `pnpm run test:e2e:browser` → <passed N Playwright specs / not applicable / skipped with reason>

### PR QA Checklist Audit
*(Include in Mode B when reviewing a PR or runnable QA steps; omit in Mode A.)*
1. [PASS|FAIL|BLOCKED|MANUAL] <QA step summary> — <Observed command/HTTP evidence>
```
