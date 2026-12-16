# Credify Pre-Production Security Audit Checklist

> **Reference:** `F024` (DevSecOps) and `CONSTITUTION.md` (Laws #2, #4, #5, #6, #7, #10).
>
> Complete and sign off every control below before onboarding production tenants or deploying major security-sensitive releases.

---

## 1. Multi-Tenant Isolation & IDOR Matrix

Verify every authenticated surface enforces strict `organizationId` and `workspaceId` scoping (both unit/E2E tests and live negative probes):

- [ ] **REST Admin API (`/api/*`):** Supplying a valid session cookie for Org A with `x-credify-org: <Org B UUID>` returns `403` across `/orgs/current`, `/templates`, `/credentials`, `/batches`, `/jobs`, `/webhooks`, `/api-keys`, `/domains`, `/orgs/current/audit-logs`, and `/orgs/current/privacy/dsar`.
- [ ] **Cross-Org Resource ID Probe:** Passing a known `credentialId`, `templateId`, `batchId`, `jobId`, `webhookId`, or `dsarExportId` belonging to Org B while authenticated to Org A returns `404` or `403` without leaking record metadata.
- [ ] **Public B2B API (`/api/v1/*`):** API keys bound to Org A / Workspace A1 cannot read or mutate Org B or Workspace A2 resources, and scope checks reject missing scopes (`credentials:write`, `audit:read`, `jobs:read`, etc.).
- [ ] **Anti-Escalation Controls:** Non-`OWNER` users cannot mint API keys or OAuth tokens containing privileged scopes they do not hold, cannot assign `OWNER` roles, and cannot remove or demote the last active `OWNER`.
- [ ] **MCP Endpoints (`/api/mcp`):** Streamable HTTP tool calls respect both tenant isolation and granted OAuth/API-key scopes (`get_workspace_context`, `list_jobs`, `issue_credential`, etc.).
- [ ] **Object Storage Paths (S3 / GCS / Local):** Signed URLs and storage keys include tenant-scoped prefixes and cannot traverse directories (`..`) or fetch another tenant's baked assets or DSAR export bundles.

---

## 2. Key Management & Ed25519 Key Custody

- [ ] **Strong Key Custody:** Production deployments use either a 32-byte random `ENCRYPTION_LOCAL_KEY` stored in a secret manager or a managed KMS provider (`ENCRYPTION_PROVIDER=aws-kms` or `gcp-kms`) with keyless workload identity / IAM roles (zero static key files committed to VCS or baked into container images).
- [ ] **Least-Privilege KMS IAM:** Runtime identities hold strictly encrypt/decrypt permissions scoped to the envelope encryption key (no admin or destroy privileges); backup/DR verification jobs use read-only decryption (`ENCRYPTION_READ_ONLY=true`).
- [ ] **Key Destruction Protection:** Managed KMS keys enforce a multi-day destruction grace window and deletion protection.
- [ ] **Envelope Encryption & Explicit `select`:** Ed25519 private keys, webhook signing secrets, OIDC client secrets, and DSAR bundles are encrypted at rest via `EncryptionService`; all Prisma queries on sensitive models use explicit `select` projections enforced by `pnpm run repo:check`.
- [ ] **Fail-Closed Startup:** `ENCRYPTION_PROVIDER=aws-kms` / `gcp-kms` fails fast on missing key configuration or broken KMS connectivity (`config:check` + `/api/health/ready`).

---

## 3. XSS, Rendering, JSON-LD & SSRF Defenses

- [ ] **SVG / HTML / PDF Rendering (`Law #6`):** Template rendering uses Satori + Resvg + `pdf-lib` (zero headless Chromium in runtime `src/**`). Dynamic user inputs cannot inject executable `<script>`, `javascript:` URLs, or `on*` event handlers into SVG/HTML output.
- [ ] **Frontend XSS Posture:** Zero unguarded `dangerouslySetInnerHTML` sinks exist outside the static `THEME_INIT_SCRIPT` constant in `apps/frontend/src/app/layout.tsx` (enforced by `.semgrep/credify-rules.yml`), and `apps/frontend/src/proxy.ts` emits per-request nonce CSP headers.
- [ ] **OBv3 JSON-LD Offline Contexts:** Verification resolves pinned local JSON-LD contexts offline without making arbitrary outbound fetches to attacker-controlled `@context` URLs.
- [ ] **Webhook & Custom Domain SSRF:** Outbound webhook delivery and `did:web` HTTP fetches enforce DNS/IP validation blocking private RFC1918, loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.169.254` cloud metadata), and non-HTTPS targets in production (`ALLOW_PRIVATE_WEBHOOK_TARGETS=false`, `ALLOW_HTTP_DID_WEB=false`).
- [ ] **SMTP / Email Header Injection:** Recipient names, subjects, and custom reply-to headers strip CR/LF control characters before dispatch.

---

## 4. OAuth 2.1 (MCP), LTI 1.3 & Public Surface Hardening

- [ ] **MCP OAuth 2.1:** Discovery endpoints (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`) advertise accurate HTTPS origins; PKCE `S256` challenge verification is mandatory; Dynamic Client Registration validates redirect URI schemes and rejects `javascript:` / wildcard redirects.
- [ ] **LTI 1.3 JWKS & Nonce Replay:** LTI launches verify RS256 signatures against platform JWKS, enforce `nonce` single-use replay protection, and validate `iss`/`aud`/`exp` claims.
- [ ] **Defense-in-Depth HTTP Headers:** Backend, Frontend, and edge proxies emit `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options` / `frame-ancestors`, and suppress `X-Powered-By` / `Server` tokens.
- [ ] **Public Rate Limiting & Proxy Trust:** Public verification, portal, auth, and magic-link endpoints enforce Redis-backed rate limits with an explicit numeric or CIDR `TRUST_PROXY` setting (never `TRUST_PROXY="true"`), and `/api/domains/caddy/ask` is blocked from public ingress with a strong `CADDY_ASK_SECRET`.
- [ ] **GDPR / Law #5 Compliance:** Learner erasure removes PII while preserving immutable OBv3 verification status (`VALID` / `REVOKED` — never `404`); DSAR export bundles are encrypted at rest and automatically purged after 7 days by `MaintenanceCleanupService`.

---

## 5. Network Perimeter, Secrets & Container Supply Chain

- [ ] **Minimal Network Exposure:** Database (`5432`), Redis (`6379`), Temporal (`7233`), internal API (`4000`), and orchestrator (`4100`) ports are bound to internal private networks only — never exposed publicly to `0.0.0.0/0`.
- [ ] **Internal Metrics Isolation:** Prometheus `/metrics` endpoints bind strictly to loopback / internal `METRICS_PORT` (`127.0.0.1`) and are never routed through public reverse proxies.
- [ ] **Non-Root Hardened Containers:** All official container images (`credify`, `credify-backend`, `credify-orchestrator`, `credify-frontend`, `credify-commands`) run as non-root users with `HEALTHCHECK` configured and zero build-time secrets baked into layers.
- [ ] **Supply-Chain Verification:** Production deployments pin images by immutable `@sha256` digest and verify accompanying CycloneDX SBOM attestations and keyless Cosign Sigstore signatures prior to rollout.
- [ ] **Automated SAST / SCA Clean:** Trivy (`fs`, `config`, `image`), Semgrep (`p/typescript`, `p/nodejs`, `p/owasp-top-ten`, `.semgrep/credify-rules.yml`), Gitleaks, CodeQL, and SonarCloud quality gates report zero unmitigated `CRITICAL` or `ERROR` findings.
