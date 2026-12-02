# Credify Pre-Production Security Audit Charter

> **Reference:** `F024` (DevSecOps), `CONSTITUTION.md` (Laws #2, #4, #5, #6, #7, #10), and `ADR-009`.
>
> Complete and sign off every control below before onboarding production tenants or promoting major security-sensitive releases.

---

## 1. Multi-Tenant Isolation & IDOR Matrix

Verify every authenticated surface enforces strict `organizationId` and `workspaceId` scoping (both unit/E2E tests and live negative probes):

- [ ] **REST Admin API (`/api/*`):** Supplying a valid session cookie for Org A with `x-credify-org: <Org B UUID>` returns `403` across `/orgs/current`, `/templates`, `/credentials`, `/batches`, `/jobs`, `/webhooks`, `/api-keys`, `/domains`, `/orgs/current/audit-logs`, and `/orgs/current/privacy/dsar`.
- [ ] **Cross-Org Resource ID Probe:** Passing a known `credentialId`, `templateId`, `batchId`, `jobId`, `webhookId`, or `dsarExportId` belonging to Org B while authenticated to Org A returns `404` or `403` without leaking record metadata.
- [ ] **Public B2B API (`/api/v1/*`):** API keys bound to Org A / Workspace A1 cannot read or mutate Org B or Workspace A2 resources, and scope checks reject missing scopes (`credentials:write`, `audit:read`, `jobs:read`, etc.).
- [ ] **Anti-Escalation Controls:** Non-`OWNER` users cannot mint API keys or OAuth tokens containing privileged scopes they do not hold, cannot assign `OWNER` roles, and cannot remove or demote the last active `OWNER`.
- [ ] **MCP Endpoints (`/api/mcp`):** Streamable HTTP tool calls respect both tenant isolation and granted OAuth/API-key scopes (`get_workspace_context`, `list_jobs`, `issue_credential`, etc.).
- [ ] **Object Storage Paths (GCS / S3 / Local):** Signed URLs and storage keys include tenant-scoped prefixes and cannot traverse directories (`..`) or fetch another tenant's baked assets or DSAR export bundles.

---

## 2. Cloud KMS IAM Separation & Ed25519 Key Custody

- [ ] **Zero Static Service Account Keys:** Production GCP workloads authenticate exclusively via Attached VM Service Accounts / Workload Identity Federation — zero JSON key files exist on disk, in Secret Manager, or in GitHub Secrets.
- [ ] **Least-Privilege KMS IAM:**
  - Runtime SA (`credify-runtime-<env>`) holds strictly `roles/cloudkms.cryptoKeyEncrypterDecrypter` scoped to the environment's `credify-envelope` key (no admin, no destroy, no IAM mutation).
  - DR SA (`credify-dr-<env>`) holds strictly `roles/cloudkms.cryptoKeyDecrypter` (`ENCRYPTION_READ_ONLY=true`) and read-only backup bucket access during restore drills.
- [ ] **Key Destruction Protection:** KMS CryptoKeys enforce `destroy_scheduled_duration = "2592000s"` (30 days) and `prevent_destroy = true`.
- [ ] **Envelope Encryption & Explicit `select`:** Ed25519 private keys, webhook signing secrets, OIDC client secrets, and DSAR bundles are encrypted at rest via `EncryptionService`; all Prisma queries on sensitive models use explicit `select` projections enforced by `pnpm run repo:check`.
- [ ] **Fail-Closed Startup:** `ENCRYPTION_PROVIDER=gcp-kms` fails fast on missing `GCP_KMS_KEY_NAME` or broken KMS connectivity (`config:check` + `/api/health/ready`).

---

## 3. XSS, Rendering, JSON-LD & SSRF Defenses

- [ ] **SVG / HTML / PDF Rendering (`Law #6`):** Template rendering uses Satori + Resvg + `pdf-lib` (zero headless Chromium in runtime `src/**`). Dynamic user inputs cannot inject executable `<script>`, `javascript:` URLs, or `on*` event handlers into SVG/HTML output.
- [ ] **Frontend XSS Posture:** Zero unguarded `dangerouslySetInnerHTML` sinks exist outside the static `THEME_INIT_SCRIPT` constant in `apps/frontend/src/app/layout.tsx` (enforced by `.semgrep/credify-rules.yml`).
- [ ] **OBv3 JSON-LD Offline Contexts:** Verification resolves pinned local JSON-LD contexts offline without making arbitrary outbound fetches to attacker-controlled `@context` URLs.
- [ ] **Webhook & Custom Domain SSRF:** Outbound webhook delivery and `did:web` HTTP fetches enforce DNS/IP validation blocking private RFC1918, loopback (`127.0.0.0/8`, `::1`), link-local (`169.254.169.254` GCP metadata!), and non-HTTPS targets in production (`ALLOW_PRIVATE_WEBHOOK_TARGETS=false`, `ALLOW_HTTP_DID_WEB=false`).
- [ ] **SMTP / Email Header Injection:** Recipient names, subjects, and custom reply-to headers strip CR/LF control characters before dispatch.

---

## 4. OAuth 2.1 (MCP), LTI 1.3 & Public Surface Hardening

- [ ] **MCP OAuth 2.1:** Discovery endpoints (`/.well-known/oauth-protected-resource`, `/.well-known/oauth-authorization-server`) advertise accurate HTTPS origins; PKCE `S256` challenge verification is mandatory; Dynamic Client Registration validates redirect URI schemes and rejects `javascript:` / wildcard redirects.
- [ ] **LTI 1.3 JWKS & Nonce Replay:** LTI launches verify RS256 signatures against platform JWKS, enforce `nonce` single-use replay protection, and validate `iss`/`aud`/`exp` claims.
- [ ] **Defense-in-Depth HTTP Headers:** Backend and Frontend emit `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `X-Frame-Options` / `frame-ancestors`, and suppress `X-Powered-By`.
- [ ] **Public Rate Limiting:** Public verification, portal, auth, and magic-link endpoints enforce Redis-backed rate limits with trusted proxy IP resolution (`TRUST_PROXY`) preventing `X-Forwarded-For` spoofing.
- [ ] **GDPR / Law #5 Compliance:** Learner erasure removes PII while preserving immutable OBv3 verification status (`VALID` / `REVOKED` — never `404`); DSAR export bundles are encrypted at rest and automatically purged after 7 days by `MaintenanceCleanupService`.

---

## 5. Cloud Network Perimeter, Secrets & Container Supply Chain

- [ ] **Zero Open Inbound VM Ports:** Stage 1 GCE VMs carry no public external IP addresses; firewall rules allow strictly IAP SSH (`35.235.240.0/20`) and outbound egress via Cloud NAT; public HTTPS terminates at Cloudflare Edge → outbound-only `cloudflared` tunnel → internal HTTP-only Caddy.
- [ ] **Internal Metrics Isolation:** Prometheus `/metrics` endpoints bind strictly to loopback / internal `METRICS_PORT` (`127.0.0.1`) and are never routed through Caddy or exposed externally.
- [ ] **Non-Root Hardened Containers:** All production images (`credify-backend`, `credify-orchestrator`, `credify-frontend`, `credify-commands`) run as non-root `USER node` with `HEALTHCHECK` configured and zero build-time secrets baked into layers.
- [ ] **Supply-Chain Verification:** Release images are pulled exclusively by immutable `@sha256` digest, accompanied by CycloneDX SBOMs and keyless Cosign Sigstore signatures verified prior to deployment.
- [ ] **Automated SAST / SCA / DAST Clean:** Trivy (`fs`, `config`, `image`), Semgrep (`p/typescript`, `p/nodejs`, `p/owasp-top-ten`, `.semgrep/credify-rules.yml`), Gitleaks, CodeQL, SonarCloud quality gate, and OWASP ZAP API scan report zero unmitigated `CRITICAL` or `ERROR` findings.
