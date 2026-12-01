---
id: F024
title: 4-Pillar QA & DevSecOps Platform (Deployed-Env E2E, qa:seed, Agentic QA Runner, Human UAT Playbook, k6 Load/Soak, Visual/Golden Diffs & Security Pipeline)
milestone: M4
wedge: Core / Cloud
license_zone: AGPL-3.0 + MIT
status: in-progress
depends_on: [F019, F020, F021, F022, F023]
---

# F024 — 4-Pillar QA & DevSecOps Platform

> **Implementation Sequencing Note:** `F024` exercises `/health/ready` (`F019`), `/jobs` (`F022`), and `/audit-logs` + DSAR (`F023`). Implementation begins after `F019`–`F023` reach `verified`.

## 1. Objective & Market Link

Establish an end-to-end, continuous **Agentic + Human Testing and DevSecOps Platform** (`ADR-007`, `ADR-008`, `ADR-009`) directly inside `credify` so every future code change and every deployment to `dev`, `stage`, and `prod` is automatically verified against regressions, performance degradation, visual/rendering breakage, accessibility regressions, and security vulnerabilities:

- **Pillar 1 — Deployed-Environment Deterministic E2E (`pnpm run test:e2e:live`):** A standalone Playwright + API + `@credify/sdk` + MCP + OBv3 verification suite targeting real deployed URLs (`LIVE_FRONTEND_URL`, `LIVE_API_BASE_URL` — without spawning local servers) using an isolated synthetic QA tenant (`qa-synthetic-*`) with automatic post-run teardown and strict production safety guards.
- **Pillar 2 — Continuous Agentic Exploratory & Regression QA:** A dedicated workspace skill (`.agents/skills/live-qa-agent/SKILL.md`), structured scenario catalog (`specs/qa/AGENTIC-QA-SCENARIOS.md`), and reusable GitHub Actions workflow (`.github/workflows/live-qa.yml`) enabling AI QA agents to exercise deployed browser UI (desktop + mobile viewports, dark/light themes, axe-core accessibility, zero console/pageerror/5xx checks), REST APIs, MCP tools, and `@credify/cli`, producing machine-readable JSON + Markdown QA reports, screenshots, and Playwright traces.
- **Pillar 3 — Human UAT Playbooks & Deterministic `qa:seed` Generator:** One-command `pnpm --filter @credify/commands run qa:seed` (fail-closed in production unless `CREDIFY_QA_SEED_ALLOW="true"`) creating a rich multi-script showcase organization (Latin, Georgian, Arabic RTL, CJK templates; active/revoked/expired credentials; completed & partial batches; populated `/jobs` & `/audit-logs`) plus a versioned release UAT checklist (`specs/qa/HUMAN-UAT-CHECKLIST.md`).
- **Pillar 4 — Non-Functional Regression (`k6` Load/Soak + Visual & Rendered Golden Diffs):** Versioned `k6` load/soak scripts (`tests/load/*.k6.js`), deterministic Satori/Resvg 4-script structural SVG/PNG/PDF golden regression tests (`libraries/server/src/rendering/rendering-golden.spec.ts`), and Playwright visual/axe-core accessibility regression tests (`apps/frontend/test/e2e/visual-a11y.e2e.spec.ts`).
- **Automated DevSecOps & Supply-Chain Security Gate:** CI workflows running **Trivy** (`fs`, `config`, `image`), **Semgrep** (SAST with Credify custom rules), **SonarCloud** (PR quality gates + Vitest LCOV coverage via `@vitest/coverage-v8`), **Syft CycloneDX SBOM + keyless Cosign digest signing** on published container images, weekly/manual **OWASP ZAP** DAST (`specs/openapi/v1.openapi.json`) against `dev`, and a versioned pre-prod security audit charter (`specs/security/SECURITY-AUDIT-CHECKLIST.md`).

---

## 2. Explicit Non-Goals

- Provisioning private Credify Cloud GCP Terraform, Compute Engine VMs, Cloudflare Tunnels, or GCP Billing Budget alerts inside `credify` (those live in the private `credify-cloud-infra` repository per `ADR-009`).
- Integrating paid commercial CNAPP tools (e.g., Wiz CLI) inside open-source CI (left as an optional private-repo IAM hook per `ADR-009`).
- Running destructive mutation load tests or `qa:seed` against production hosts (explicitly blocked via fail-closed denylist and opt-in environment guards).
- Introducing headless Chromium into production credential rendering (`CONSTITUTION.md` Law #6 — Playwright runs strictly in dev/CI/QA test harnesses, never in runtime rendering services).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Pillar 1 — Deployed-Environment E2E Runner (`test:e2e:live`)

1. **Workspace Wiring & Playwright Config (`package.json`, `apps/frontend/package.json`, `apps/frontend/tsconfig.json`):**
   - Add `"test:e2e:live": "pnpm --filter @credify/frontend run test:e2e:live"` in root `package.json`.
   - Add `"@credify/sdk": "workspace:*"` and `"@axe-core/playwright"` to `apps/frontend/package.json` `devDependencies` (MIT → AGPL devDependency strictly respects `Law #2`).
   - Add `"playwright.live.config.ts"` to `apps/frontend/tsconfig.json` `include`.
   - Create `apps/frontend/playwright.live.config.ts` targeting `LIVE_FRONTEND_URL` & `LIVE_API_BASE_URL` with **zero `webServer` entries**, `retries: 1`, `trace: "retain-on-failure"`, `screenshot: "only-on-failure"`, and JSON + HTML reporters writing to `apps/frontend/test-results/live/`.
2. **Production Safety Guard (`apps/frontend/test/e2e/live/live-safety.util.ts`):**
   - Refuses to execute mutating tests unless `LIVE_FRONTEND_URL` and `LIVE_API_BASE_URL` are valid URLs AND either `CREDIFY_LIVE_QA_ALLOW_MUTATIONS === "true"` or hostname is loopback (`localhost` / `127.0.0.1`).
   - Rejects any host listed in `LIVE_PROD_HOST_DENYLIST` (comma-separated, failing closed before any HTTP request is issued!).
3. **12-Journey Live Suite (`apps/frontend/test/e2e/live/deployed-smoke.live.spec.ts`):**
   - Registers a uniquely suffixed synthetic user & org (`qa-synthetic-<epoch>-<rand>`) OR authenticates via pre-provisioned `LIVE_QA_EMAIL` / `LIVE_QA_PASSWORD` (when `DISABLE_REGISTRATION=true`), asserts zero browser `console.error`, `pageerror`, or unexpected `5xx` responses across all journeys, and executes deterministic cleanup in `afterAll` strictly via existing public/admin API endpoints (**revoke synthetic API keys, soft-delete synthetic webhook endpoints & templates, and revoke any remaining active synthetic credentials** — honoring `Law #5` no-delete semantics):
     1. `/api/health/live`, `/api/health/ready`, frontend `/api/health`, and security headers (`X-Content-Type-Options`, no `X-Powered-By`).
     2. Auth login/register + RBAC / negative cross-tenant isolation probe.
     3. Signing key status + live `/.well-known/did.json` & `/orgs/:slug/did.json` Ed25519 resolution.
     4. Template creation + deterministic SVG/PNG preview render.
     5. Active non-test credential issuance → OBv3 signature + baked PNG/PDF download + public `/c/[id]` SSR & OpenGraph metadata check + **Google Wallet link check on this active non-test credential prior to revocation** (gracefully skipping on `404` if Google Wallet is not configured on target env!).
     6. Live `PATCH` revision bump → Bitstring Status List revocation → public `POST /api/verify` returning `"REVOKED"` (never `404`, `Law #5`).
     7. Fuzzy CSV roster preflight → Batch Studio dispatch → `/jobs` Activity Center progress tracking & completion (`F022`).
     8. B2B `/api/v1/*` idempotency (`Idempotency-Key` replay, `?dry_run=true`) + `@credify/sdk` `CredifyClient` & `CertifierCompatClient` live contract verification (strictly via `@credify/sdk`'s public MIT package entrypoint, `Law #2`).
     9. Outbound webhook registration + replay (when `LIVE_WEBHOOK_ECHO_URL` is provided; otherwise verifies endpoint lifecycle & HMAC signing format).
     10. MCP OAuth 2.1 `.well-known` discovery + API-key Streamable HTTP tool execution (`get_workspace_context`, `list_jobs`).
     11. Public `/verify`, `/backpack` page + `POST /api/learner/auth/magic-link` `200` anti-enumeration check + optional `LIVE_QA_PUBLIC_USERNAME` `/p/[username]` profile check (plus nonexistent `/p/nonexistent-*` `404` probe — never assuming access to external email inboxes!).
     12. Admin `/audit-logs` trail verification + encrypted GDPR DSAR export & download check (`F023`).

### 4.2 Pillar 2 — Agentic Exploratory & Regression QA Harness

1. **Workspace Skill (`.agents/skills/live-qa-agent/SKILL.md`):**
   - Instructs QA agents (using browser + API + MCP + `@credify/cli`) on:
     - Charter derivation from `git diff` / target feature spec.
     - Required verification matrix: desktop (`1440x900`) & mobile (`390x844`), light & dark themes, keyboard navigation, zero console/hydration errors, zero unhandled 5xx responses, zero broken images, and axe-core accessibility assertions.
     - Strict machine-readable output report (`qa-report.json` + `qa-report.md`) classifying defects by severity (`P0`–`P3`) with reproduction steps, trace/screenshot paths, and expected vs. actual behavior.
2. **Golden Scenario Catalog (`specs/qa/AGENTIC-QA-SCENARIOS.md`):**
   - Enumerates persona-based charters (Org Owner, Member, Viewer, External Verifier, Learner, B2B SDK Developer, MCP AI Agent, LMS Student) so nightly and pre-release agentic QA runs are reproducible and non-overlapping.
3. **CI / Scheduled Live QA Workflow (`.github/workflows/live-qa.yml`):**
   - Triggered via `workflow_dispatch` (accepting `target_env`, `frontend_url`, `api_base_url`), `repository_dispatch` (`credify-deployed` from `credify-cloud-infra`), or nightly `schedule` (`cron: "0 3 * * *"` when `vars.DEV_FRONTEND_URL` is configured — cleanly skipped when unset so forks/PRs never fail!).
   - Executes `pnpm run test:e2e:live` + Playwright HTML/JSON/trace artifact upload.

### 4.3 Pillar 3 — Human UAT Playbook & `qa:seed` Operational Command

1. **`QaSeedService` (`libraries/server/src/domains/maintenance/qa-seed.service.ts`) & CLI (`apps/commands`):**
   - Add `"qa:seed": "pnpm run build && node dist/cli.js qa:seed"` to `apps/commands/package.json`.
   - Extend `apps/commands/src/cli.ts` with multi-argument flag parsing (`argv.slice(3)` supporting `--org-slug <slug>`) and `runQaSeed(...)` bootstrapping `ServerModule` via `NestFactory.createApplicationContext(ServerModule, { logger: ["error", "warn"] })` (always calling `await appCtx.close()` in `finally`).
   - **Fail-Closed Safety Guard (`ADR-007`):** Refuses to run when `NODE_ENV === "production"` unless `CREDIFY_QA_SEED_ALLOW === "true"` is explicitly set in the environment!
   - **System Roles Precondition:** Ensures `SYSTEM_ROLES` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) exist via idempotent upsert (`RolesService.ensureSystemRoles()` / `RoleRepository`) before seeding the demo org/user so `qa:seed` succeeds even on a freshly migrated database!
   - Idempotently seeds:
     - Demo admin user (`qa-admin@credify.demo`) with a **runtime-generated CSPRNG password** (or `QA_SEED_ADMIN_PASSWORD` env var — **zero hardcoded credentials in VCS**, `Law #10`!) printed once to stdout on first creation.
     - Showcase org (`credify-qa-demo`, or `--org-slug`) + default workspace + active Ed25519 signing key (`did:web`).
     - 4 multi-script certificate/badge templates (English Latin `NotoSans`, Georgian `NotoSansGeorgian`, Arabic RTL `NotoSansArabic`, CJK `NotoSansCJK`).
     - Representative credentials (`ACTIVE`, `REVOKED` with Bitstring bit flipped, `EXPIRED`, and `isTest: true`), 1 completed & 1 partial-failure `IssuanceBatch`, corresponding `AsyncJob` + `AsyncJobEvent` timelines (`F022`), and sample `AuditLog` entries (`F023`).
2. **Versioned Human UAT Release Playbook (`specs/qa/HUMAN-UAT-CHECKLIST.md`):**
   - Structured pre-`stage → prod` sign-off checklist covering human-only verification surfaces: multi-script PDF/PNG/SVG visual typography & overflow inspection, real email inbox rendering (Gmail/Apple Mail/Outlook), real Android device QR scan + LinkedIn + Google Wallet tap, custom CNAME white-label branding check, and Stripe Checkout test-card UX.

### 4.4 Pillar 4 — Non-Functional Regression (`k6` Load/Soak + Visual & Golden Diffs)

1. **`k6` Load & Soak Scripts (`tests/load/`) & ESLint Support:**
   - Add an `eslint.config.mjs` config block for `files: ["tests/load/**/*.k6.js"]` declaring `languageOptions: { globals: { __ENV: "readonly", __VU: "readonly", __ITER: "readonly", console: "readonly" } }` so `pnpm run lint` passes cleanly on k6 scripts!
   - `tests/load/public-portal-verify.k6.js`: fetches the signed OBv3 JSON-LD once inside `setup()` via `GET ${API_BASE_URL}/public/credentials/${CREDENTIAL_ID}`, then ramps concurrent VUs against `GET /api/public/portal/credentials/:id` and `POST /api/verify` (sending `{ credential }`), enforcing thresholds (`http_req_failed < 0.005`, `http_req_duration{endpoint:verify} p(95) < 300ms`, `http_req_duration{endpoint:portal} p(95) < 350ms`).
   - `tests/load/batch-issuance.k6.js`: dispatches configurable test-mode batches (`isTest: true`) and polls `/api/v1/jobs/:id` until terminal completion, validating render throughput and zero `5xx` errors under load.
   - `tests/load/README.md`: exact invocation instructions for `dev` (light profile) and `stage` (full profile), including `RATE_LIMIT_MULTIPLIER` coordination (`F019`).
2. **Deterministic 4-Script Rendered Artifact Golden Regression (`libraries/server/src/rendering/rendering-golden.spec.ts`):**
   - Complements existing `rendering-and-baking.spec.ts` inside standard `pnpm run test` (no Docker/network required): renders canonical Latin (`NotoSans`), Georgian (`NotoSansGeorgian`), Arabic RTL (`NotoSansArabic`), and CJK (`NotoSansCJK`) fixture templates through `CredentialRenderService` (`satori` + `@resvg/resvg-js` + `pdf-lib`), verifying structural SVG assertions (non-empty paths, exact `viewBox`, zero `<script>` / XSS vectors), exact PNG dimensions (`width × height`), valid `%PDF-` headers, and baked OBv3 extraction round-trip (avoiding fragile raw PDF byte-hash comparisons that vary on timestamps).
3. **Playwright Accessibility & Layout Regression (`apps/frontend/test/e2e/visual-a11y.e2e.spec.ts`):**
   - Runs inside `pnpm run test:e2e:browser`: authenticates as an `OWNER` user and issues a real credential to obtain an authentic `/c/<credentialId>` URL, then scans `/login`, `/verify`, `/c/<credentialId>`, `/` (dashboard overview), `/jobs`, and `/audit-logs` with `@axe-core/playwright` (`withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])`) across desktop (`1440x900`) and mobile (`390x844`) viewports (and light/dark theme toggle), asserting **0 critical or serious WCAG 2.1 AA violations**, zero horizontal overflow (`scrollWidth <= clientWidth`), and zero uncaught console/page errors!

### 4.5 Automated DevSecOps Workflows & Security Audit Gate

1. **Vitest Coverage & SonarCloud Wiring:**
   - Add `@vitest/coverage-v8` to root `package.json` `devDependencies` and configure LCOV coverage output aligned with `sonar-project.properties` (`sonar.javascript.lcov.reportPaths`).
2. **CI DevSecOps Workflow (`.github/workflows/security-devsecops.yml`):**
   - Runs on PRs to `main`, pushes to `main`, and weekly `schedule` (`cron: "0 4 * * 1"`), starting with a **`changes` (`docs_only`) detection job** matching `ci.yml` so docs/spec-only PRs skip heavy Docker builds, coverage runs, and Semgrep/Trivy image scans (`ADR-008` Decision #1!).
   - **Trivy SCA & IaC (`aquasecurity/trivy-action`):** scans `pnpm-lock.yaml` (`fs`) and `apps/*/Dockerfile`, `var/docker/Dockerfile.allinone`, `docker-compose*.yml` (`config`) failing on `CRITICAL` unignored fixable vulnerabilities. Uploads SARIF to GitHub Code Scanning **only when** `github.event.repository.private == false && (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)` (matching `codeql.yml`), uploading SARIF as a workflow artifact otherwise!
   - **Trivy Container Image Scan:** builds `backend`, `orchestrator`, `frontend`, and `commands` images when `docs_only != 'true'` and scans them for `CRITICAL` OS/app CVEs.
   - **Semgrep SAST:** runs `p/typescript`, `p/nodejs`, `p/owasp-top-ten`, and repo-local custom rules (`.semgrep/credify-rules.yml` checking SSRF sinks, unvalidated redirects, raw SQL, and dynamic `dangerouslySetInnerHTML` — explicitly allowing the static `THEME_INIT_SCRIPT` constant in `apps/frontend/src/app/layout.tsx` so CI has zero false positives!), failing on `ERROR` severity.
   - **SonarCloud (`SonarSource/sonarqube-scan-action`):** job-level guard excludes Dependabot/fork PRs (`github.event_name != 'pull_request' || (github.actor != 'dependabot[bot]' && github.event.pull_request.head.repo.full_name == github.repository)` — never referencing `secrets.*` in job-level `if:`!), then uses a step-level check (`env: SONAR_TOKEN: ${{ secrets.SONAR_TOKEN }}`, skipping cleanly if empty) before running Vitest LCOV coverage and scanning.
   - **OWASP ZAP DAST (Manual / Weekly against `dev`):** runs `zaproxy/action-api-scan` targeting `vars.DEV_API_BASE_URL` with `specs/openapi/v1.openapi.json` strictly when `vars.DEV_API_BASE_URL` is configured (uploading HTML/Markdown report artifact; never targeting prod).
3. **Container Supply-Chain Attestation (`.github/workflows/release-containers.yml`):**
   - Add `permissions: { contents: read, packages: write, id-token: write, attestations: write }`, add `id: build` to `docker/build-push-action@v7`, generate CycloneDX SBOM via `anchore/sbom-action` against the pushed immutable digest `${{ env.IMAGE_PREFIX }}/${{ matrix.name }}@${{ steps.build.outputs.digest }}`, and sign the immutable digest keylessly via `sigstore/cosign-installer` + `cosign sign --yes "${{ env.IMAGE_PREFIX }}/${{ matrix.name }}@${{ steps.build.outputs.digest }}"`.
4. **Security Audit Charter (`specs/security/SECURITY-AUDIT-CHECKLIST.md`):**
   - Versioned pre-prod security sign-off charter covering: multi-tenant IDOR matrix across all REST/v1/MCP/GCS endpoints, Cloud KMS IAM separation & Ed25519 key custody, SVG/JSON-LD XSS & webhook/SMTP SSRF, OAuth 2.1 DCR/PKCE & LTI 1.3 JWKS validation, Cloudflare Tunnel / IAP zero-inbound-port verification, and non-root container hardening.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **MIT License Boundary (`Law #2`):** `test:e2e:live` imports `@credify/sdk` strictly from its public workspace package entrypoint (`apps/frontend` `devDependencies` → `@credify/sdk`) and never introduces AGPL imports into `sdks/*`. All new QA/coverage `devDependencies` (`@axe-core/playwright`, `@vitest/coverage-v8`) stay strictly outside `sdks/*`.
- **Zero Secrets in VCS (`Law #10`):** `qa:seed`, `playwright.live.config.ts`, `tests/load/*.k6.js`, `live-qa.yml`, and `security-devsecops.yml` contain zero hardcoded passwords, API keys, or real domain credentials (passing Gitleaks cleanly).
- **Production Safety Fail-Closed Guards:** Both `test:e2e:live` and `qa:seed` refuse to mutate production targets unless explicitly authorized via opt-in flags and reject any host matching `LIVE_PROD_HOST_DENYLIST`.
- **Fork & Private-Repo CI Resilience:** SonarCloud, Trivy SARIF upload, Live QA, and OWASP ZAP jobs respect GitHub Actions fork/private-repo permission constraints (`ADR-008` + `ci.yml` / `codeql.yml` patterns).

---

## 6. Acceptance Criteria

- `AC-1`: `pnpm run test:e2e:live` (`apps/frontend/playwright.live.config.ts`, `@credify/sdk` devDependency, included in `apps/frontend/tsconfig.json`) executes all 12 deployed-environment journeys cleanly against a running stack (with active-credential Google Wallet check prior to revocation and non-inbox-dependent Learner Backpack checks), enforces `LIVE_PROD_HOST_DENYLIST` / `CREDIFY_LIVE_QA_ALLOW_MUTATIONS` fail-closed guards, and cleans up synthetic artifacts strictly via existing API endpoints in `afterAll`.
- `AC-2`: `.agents/skills/live-qa-agent/SKILL.md`, `specs/qa/AGENTIC-QA-SCENARIOS.md`, and `.github/workflows/live-qa.yml` exist, follow workspace skill frontmatter conventions, and validate cleanly.
- `AC-3`: `pnpm --filter @credify/commands run qa:seed [--org-slug ...]` (`apps/commands/package.json` script + `ServerModule` bootstrap + `argv.slice(3)` parser) fails closed when `NODE_ENV=production` without `CREDIFY_QA_SEED_ALLOW=true`, idempotently ensures `SYSTEM_ROLES` and seeds the 4-script demo org (active/revoked/expired credentials, batches, `/jobs`, `/audit-logs`) with zero hardcoded passwords; `specs/qa/HUMAN-UAT-CHECKLIST.md` covers all human release checks.
- `AC-4`: `libraries/server/src/rendering/rendering-golden.spec.ts` passes deterministically for Latin, Georgian, Arabic RTL, and CJK renders (structural SVG assertions, PNG dimensions, `%PDF-` validity, baked OBv3 round-trip) inside `pnpm run test`.
- `AC-5`: `apps/frontend/test/e2e/visual-a11y.e2e.spec.ts` runs inside `pnpm run test:e2e:browser` (authenticating as `OWNER` and issuing a real `/c/<credentialId>` credential) and asserts 0 critical/serious `@axe-core/playwright` WCAG 2.1 AA violations, zero horizontal overflow across `1440x900` and `390x844`, and zero uncaught console/page errors across key auth, public portal, `/jobs`, and `/audit-logs` pages.
- `AC-6`: `tests/load/public-portal-verify.k6.js` (fetching `{ credential }` in `setup()` for `POST /api/verify`) and `tests/load/batch-issuance.k6.js` pass `pnpm run lint` (via `eslint.config.mjs` k6 globals) with explicit SLO thresholds and `tests/load/README.md`.
- `AC-7`: `@vitest/coverage-v8`, `.github/workflows/security-devsecops.yml` (with `docs_only` fast-path, step-level `SONAR_TOKEN` guard, conditional SARIF upload, Trivy, Semgrep, OWASP ZAP), `.semgrep/credify-rules.yml` (zero false positives on `layout.tsx` `THEME_INIT_SCRIPT`), `sonar-project.properties`, updated `.github/workflows/release-containers.yml` (immutable `@digest` CycloneDX SBOM + keyless Cosign signing), and `specs/security/SECURITY-AUDIT-CHECKLIST.md` pass `pnpm run verify` and handle fork/private-repo constraints cleanly.

---

## 7. Verification Plan

```bash
# Unit, 4-script rendering golden & qa:seed CLI tests
pnpm --filter @credify/server test
pnpm --filter @credify/commands test

# Full static, ESLint (incl. k6 globals & MIT boundary), format, repo:check, unit & build gate
pnpm run verify

# Live-stack E2E tests (including qa:seed idempotency & production fail-closed guard test)
pnpm run test:e2e

# Live browser E2E (including visual-a11y.e2e.spec.ts with @axe-core/playwright)
pnpm run test:e2e:browser

# Deployed-env E2E suite smoke-verified against local built stack (simulating live deployment)
LIVE_FRONTEND_URL="http://localhost:3000" \
LIVE_API_BASE_URL="http://localhost:4000/api" \
CREDIFY_LIVE_QA_ALLOW_MUTATIONS="true" \
pnpm run test:e2e:live
```
