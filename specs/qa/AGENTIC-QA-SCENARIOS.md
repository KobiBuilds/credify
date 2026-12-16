# Credify Agentic QA Scenario Catalog

> **Reference:** `F024` (Pillar 2), `ADR-007` (4-Pillar QA Architecture), and `.agents/skills/live-qa-agent/SKILL.md`.
>
> Each scenario charter is scoped to a concrete persona so scheduled, post-deploy, and pre-release agentic QA runs against any staging or self-hosted Credify deployment are reproducible, comprehensive, and non-overlapping.

---

## Persona Charter Matrix

| Charter ID | Persona | Primary Surfaces | Key Assertions |
| --- | --- | --- | --- |
| `OWNER-01` | **Org Owner** | `/register`, `/onboarding`, `/settings`, `/templates`, `/credentials`, `/batches`, `/jobs`, `/audit-logs`, `/billing` | Org/workspace bootstrap, Ed25519 key rotation & `did:web` resolution, template preview render, credential issue/patch/revoke, CSV batch dispatch & `/jobs` SSE completion, `/audit-logs` trail + GDPR DSAR export, self-host/metered billing parity. |
| `OWNER-02` | **Org Owner (RBAC & Governance)** | `/team`, `/api-keys`, `/audit-logs`, `/api/orgs/current/privacy/dsar` | Invite creation, role change guards (last-`OWNER` protection), scoped API key creation (anti-escalation rejection), encrypted DSAR export download, Law #5 erasure preserves `VALID`/`REVOKED` public verification. |
| `MEMBER-01` | **Org Member** | `/`, `/templates`, `/credentials`, `/batches`, `/jobs` | Can create templates, issue credentials, dispatch batches, and inspect own workspace jobs; MUST NOT access `/billing`, rotate org signing keys, export DSAR bundles, or manage team roles (`403`). |
| `VIEWER-01` | **Org Viewer** | `/`, `/credentials`, `/jobs`, `/audit-logs` | Read-only visibility across workspaces; all mutating endpoints (`POST /credentials`, `POST /templates`, `POST /api-keys`, `POST /webhooks`, `POST /orgs/current/keys/rotate`) return `403`. |
| `VERIFIER-01` | **External Verifier** | `/verify`, `/c/[id]`, `POST /api/verify`, `/.well-known/did.json`, `/orgs/:slug/did.json` | Offline Ed25519 + OBv3 JSON-LD verification returns `VALID` for active credentials, `REVOKED` (never `404`) after Bitstring Status List revocation, detects tampered payloads, verifies baked PNG/SVG/PDF uploads, and validates OpenGraph tags + QR link. |
| `LEARNER-01` | **Learner / Earner** | `/backpack`, `/p/[username]`, `/c/[id]`, `POST /api/learner/auth/magic-link` | `/backpack` renders cleanly on desktop & mobile (`390x844`), magic-link request returns uniform `200` anti-enumeration response, active non-test credential exposes Google/Apple Wallet links (when configured) and social share URLs, unknown `/p/nonexistent-*` returns `404`. |
| `SDK-01` | **B2B SDK & CLI Developer** | `/api/v1/*`, `@credify/sdk`, `@credify/cli`, `/api/v1/jobs`, `/api/v1/audit-logs` | `CredifyClient` & `CertifierCompatClient` dry-run issuance, `Idempotency-Key` replay returns identical credential ID without duplicate issuance, webhook HMAC-SHA256 signature verification & replay, cursor pagination on `/api/v1/audit-logs` and `/api/v1/jobs`. |
| `MCP-01` | **MCP AI Agent** | `/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`, `/api/mcp` | OAuth 2.1 metadata discovery, PKCE + DCR client registration validation, API-key Streamable HTTP tool calls (`get_workspace_context`, `list_templates`, `list_jobs`, `get_job`), scope enforcement preventing escalation beyond granted scopes. |
| `LMS-01` | **LMS Student / Instructor** | `/api/lti/*`, `/integrations`, `/credentials` | LTI 1.3 OIDC login initiation & JWKS signature verification error handling, integration config lifecycle, idempotent automated credential issuance upon completion event without leaking cross-tenant secrets. |

---

## Non-Functional & Cross-Cutting Assertions (Every Charter)

1. **Responsive Viewports:** Execute primary UI routes at `1440x900` (Desktop) and `390x844` (Mobile) verifying zero horizontal overflow (`scrollWidth <= clientWidth`).
2. **Theme Parity:** Toggle Light ↔ Dark theme (`html[data-theme]`) and verify persistence across full page reload plus WCAG 2.1 AA contrast compliance (`@axe-core/playwright` — 0 critical/serious violations).
3. **Runtime Hygiene:** Assert zero `console.error`, zero uncaught `pageerror`, zero React hydration mismatch warnings, zero broken `<img>` tags, and zero unexpected `5xx` responses.
4. **Security & Isolation Probes:**
   - Cross-tenant header spoofing (`x-credify-org` pointing to another org UUID) MUST return `403` / `404`.
   - Security headers (`X-Content-Type-Options: nosniff`, no `X-Powered-By`) MUST be present on API responses.
   - Public rate limiting headers (`Retry-After` / `429`) MUST trigger cleanly under burst probes without crashing health endpoints.
5. **Deterministic Teardown:** Every charter run using a synthetic tenant (`qa-synthetic-*`) MUST revoke created API keys, soft-delete synthetic templates/webhooks, and revoke remaining active synthetic credentials via API upon completion.
