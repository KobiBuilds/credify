# Changelog

All notable changes to **Credify** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.5.2] - 2026-12-17

### Security

- Hardened OAuth/OIDC account linking (fail-closed `409 Conflict` on unverified local accounts), strict XML allowlist SVG sanitization with attachment disposition, hardened `did:web` authority/controller resolution, atomic single-use refresh/password-reset rotation, streaming ZIP/XLSX bomb protection, strict LTI 1.3 user matching, and rotated OBv3 OAuth token rejection.
- Enforced per-request 128-bit cryptographic nonce CSP and route-aware `frame-ancestors` in `apps/frontend/src/proxy.ts`, fail-closed `TRUST_PROXY` & custom-domain host resolution, strict credentialed CORS + cookie-mutation CSRF validation, atomic Redis Lua rate limiting, internal-only `X-Credify-Portal-Host`, and hardened `var/docker/nginx.conf` & `var/docker/Caddyfile`.
- Hardened all 5 container images to non-root users (`node` / `www`), pinned `pm2@7.1.4`, pruned dev dependencies/package managers from runtime layers, and SHA-pinned 100% of third-party GitHub Actions workflows.
- Hardened MCP `/api/mcp` & `/api/mcp/messages` (JSON-RPC batch cap `<= 20`, up-front weighted `RateLimiterService` `INCRBY` accounting, `class-validator` DTO validation across tools, `return await` idempotency error capture, and 5xx error sanitization), `SsrfSafeHttpClient` absolute wall-clock deadlines across DNS + streaming body transfer, role-aware production boot fail-fast (`ConfigurationChecker` `serviceRole: "backend" | "orchestrator"`), unconditional `?token=`/`?claim=` log redaction, and production console mailer redaction.
- Hardened `NodemailerSmtpProvider` (`formatFromHeader` CRLF/NUL/`<>` sanitization, STARTTLS `requireTLS` enforcement on public relays, `disableFileAccess`/`disableUrlAccess`, and transport cleanup), LTI 1.3 deep-linking (single-use `jti`, `deep_link_return_url` origin pinning, sanitized 401 HTML & webhook errors), `AuthRateLimitGuard` coverage on OAuth & Stripe webhooks, GDPR-erased credential rejection in Apple PassKit, and strict Stripe `payment_status` + `async_payment_succeeded`/`failed` handling.
- Centralized frontend external URL sanitization & safe navigation helpers (`apps/frontend/src/lib/navigation.ts`, preserving `cursor:`/`claude:` desktop MCP OAuth callbacks), removed the unauthenticated Server Action from `/portal-home` in favor of a validated client lookup form, and hardened MIT SDKs (`@credify/cli` stdin secret flags, argv/code-execution warnings, `0600` state files, streaming `fflate.Unzip` ZIP-bomb guard, strict `$`/`#`/`\`/`~` redirect validation; `@credify/react-verify` unknown-status fallback & hydration-safe `matchMedia`; `@credify/sdk` non-localhost plaintext HTTP warning).

### Added

- Externalized optional metered billing plan catalogs into runtime configuration (`BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`) served dynamically via `GET /api/orgs/current/billing` (`availablePlans`), keeping zero hardcoded pricing or quotas in source.
- Added standalone `.env.selfhost.example`, vendor-neutral multi-container `docker-compose.production.yml`, `/ims/ob/v3p0/` proxy routes in Nginx & Caddy, automatic repo-root `.env` loading, and `ORCHESTRATOR_PORT` support for local development.
- Added `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `CHANGELOG.md`, Release Drafter automation, MIT SDK READMEs, and automated npm publishing via `.github/workflows/release-sdks.yml`.

### Fixed

- Removed host file bind-mount from `docker-compose.selfhost.yml` so standalone self-hosted Docker deployments start without cloning the repository.
- Fixed backend/orchestrator local dev `PORT=4000` collision during `pnpm run dev`.
- Fixed automatic React JSX runtime exports and dual ESM/CJS packaging across `@credify/sdk`, `@credify/cli`, `@credify/react-verify`, and `@credify/react-certificate`.

## [0.5.1] - 2026-12-15

### Security & Dependencies

- Resolved 37 CodeQL alerts, upgraded `nodemailer` to `10.6.2`, replaced `exceljs` with `read-excel-file`, migrated OpenTelemetry to SDK v2, and cleared all `pnpm audit` advisories.

### Added

- Published signed multi-arch (`linux/amd64`, `linux/arm64`) GHCR container images with CycloneDX SBOM attestations and keyless Cosign Sigstore signatures.

## [0.5.0] - 2026-12-14

### Added

- Full Open Badges 3.0 conformance (`v1.4.5`): PNG/SVG spec-compliant baking, Web Resource serving, JSON-LD `safe: true` canonicalization, lifecycle refresh & `VC-JWT` / `did:key` / `did:jwk` verification, rich TrustEd Credentials data model + `EndorsementCredential`s, OBv3 Host OAuth 2.0 API (`/ims/ob/v3p0/*`), and W3C `ecdsa-sd-2023` selective disclosure.
- Production hardening, GCP Cloud KMS & keyless GCS providers, OpenTelemetry/Prometheus/Sentry observability, unified Async Jobs Center (`/jobs`), immutable Audit Logs + GDPR DSAR export/erasure, and 4-Pillar QA & DevSecOps suite.
