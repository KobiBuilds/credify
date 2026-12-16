---
name: live-qa-agent
description: Autonomous deployed-environment exploratory & regression QA skill for Credify. Exercises live browser UI (desktop 1440x900 & mobile 390x844, light/dark themes, keyboard navigation, axe-core WCAG 2.1 AA), REST APIs, MCP tools, and @credify/cli against a deployed Credify environment and emits structured qa-report.json and qa-report.md artifacts.
---
# Credify Live QA Agent Skill

Use this skill when executing autonomous exploratory or post-deployment regression QA against a non-production Credify deployment (staging, test environment, or a local built stack simulating deployment).

## 1. Mandatory Production Safety Guardrails

1. **NEVER** run mutating exploratory journeys against a production hostname (enforce via `LIVE_PROD_HOST_DENYLIST`) unless explicitly running a read-only public smoke probe.
2. Require explicit `LIVE_FRONTEND_URL` and `LIVE_API_BASE_URL` target URLs plus `CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true` for any mutating run outside `localhost` / `127.0.0.1`.
3. Never hardcode real credentials, tokens, or personal emails in reports or commits (`CONSTITUTION.md` Law #10). Use synthetic tenants prefixed with `qa-synthetic-<epoch>-<rand>` or pre-provisioned environment variables (`LIVE_QA_EMAIL` / `LIVE_QA_PASSWORD`).
4. Always clean up synthetic artifacts at the end of a run strictly via API calls (revoke synthetic API keys, soft-delete synthetic webhooks/templates, revoke active synthetic credentials — honoring Law #5 no-delete semantics).

## 2. Charter Derivation Protocol

Before opening a browser or calling endpoints:
1. Inspect the triggering context:
   - Recent `git diff` / PR summary / commit range, OR
   - Target `specs/features/FXXX-*.md` acceptance criteria, OR
   - Persona charters in [`specs/qa/AGENTIC-QA-SCENARIOS.md`](../../../specs/qa/AGENTIC-QA-SCENARIOS.md).
2. List the explicit journeys, role boundaries (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`, `External Verifier`, `Learner`, `B2B SDK`, `MCP Agent`, `LMS Student`), and negative security probes (cross-tenant IDOR, privilege escalation, SSRF/XSS rejection, rate limits) in scope.

## 3. Required Verification Matrix

Every live QA pass MUST cover ALL of the following surfaces and assertions:

1. **Deterministic Baseline First:** Run `pnpm run test:e2e:live` against `LIVE_FRONTEND_URL` and `LIVE_API_BASE_URL` and capture its Playwright JSON + trace outputs.
2. **Browser Viewports & Themes:**
   - Desktop viewport: `1440x900` (Light and Dark theme toggle, verifying `html[data-theme]` persistence across reload).
   - Mobile viewport: `390x844` (zero horizontal overflow: `document.documentElement.scrollWidth <= document.documentElement.clientWidth`).
3. **Accessibility & Keyboard Navigation:**
   - Run `@axe-core/playwright` (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) on visited auth, public, and dashboard routes: **0 critical or serious violations**.
   - Verify keyboard-only `Tab` / `Enter` / `Escape` navigation on login forms, primary navigation, and modal `<dialog>` flows.
4. **Runtime Health & Visual Integrity:**
   - Zero browser `console.error` messages.
   - Zero uncaught `pageerror` or React hydration mismatch warnings.
   - Zero unexpected HTTP `5xx` responses across all network requests.
   - Zero broken images (`img.complete && img.naturalWidth > 0` for visible `<img>` elements, including rendered credential previews and QR codes).
   - Verify security headers on API responses (`x-content-type-options: nosniff`, absence of `x-powered-by`).
5. **API, SDK, MCP & CLI Surfaces:**
   - Public `/api/v1/*` idempotency (`Idempotency-Key` replay), `?dry_run=true`, pagination, and `@credify/sdk` / `@credify/cli` commands.
   - MCP `.well-known/oauth-protected-resource` + Streamable HTTP tool invocation (`get_workspace_context`, `list_jobs`).
   - Async jobs lifecycle (`/jobs`, SSE stream updates, `/api/v1/jobs/:id`) and governance audit logs (`/audit-logs`, DSAR export).

## 4. Defect Classification & Report Output Schema

Emit BOTH `qa-report.json` and `qa-report.md` in the designated artifact/output directory (default `apps/frontend/test-results/live/`):

- **`P0` (Blocker):** Auth/RBAC bypass, cross-tenant data leak, broken issuance/verification, data corruption, unhandled `5xx`, or broken health probes.
- **`P1` (High):** Core workflow failure (batch dispatch, webhooks, MCP, DSAR, `/jobs`), WCAG 2.1 AA critical/serious violation, or mobile overflow blocking primary actions.
- **`P2` (Medium):** Non-blocking UI polish issue, console error on secondary action, or slow response exceeding p95 budget.
- **`P3` (Low):** Minor visual alignment, copy typo, or UX friction.

### Required `qa-report.json` Shape

```json
{
  "targetEnv": "staging | test | local",
  "frontendUrl": "https://your-credify.example.com",
  "apiBaseUrl": "https://your-credify.example.com/api",
  "executedAt": "2026-01-01T00:00:00.000Z",
  "verdict": "PASS | FAIL",
  "chartersExecuted": ["OWNER-01", "VERIFIER-01"],
  "summary": { "p0": 0, "p1": 0, "p2": 0, "p3": 0 },
  "defects": [
    {
      "id": "QA-001",
      "severity": "P0 | P1 | P2 | P3",
      "persona": "Org Owner",
      "surface": "Browser (mobile 390x844, dark)",
      "routeOrEndpoint": "/jobs",
      "title": "Short defect title",
      "reproductionSteps": ["Step 1", "Step 2"],
      "expected": "Expected behavior",
      "actual": "Observed behavior",
      "evidence": ["screenshots/qa-001.png", "trace.zip"]
    }
  ]
}
```

`qa-report.md` MUST summarize the verdict, environment, matrix coverage table (Desktop/Mobile × Light/Dark × API/MCP/CLI), defect list grouped by `P0`–`P3`, and confirmation that synthetic QA tenant cleanup succeeded.
