# Changelog

All notable changes to **Credify** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security

- Hardened OAuth/OIDC account linking (fail-closed `409 Conflict` on unverified local accounts), strict XML allowlist SVG sanitization with attachment disposition, hardened `did:web` authority/controller resolution, atomic single-use refresh/password-reset rotation, streaming ZIP/XLSX bomb protection, strict LTI 1.3 user matching, and rotated OBv3 OAuth token rejection.
- Enforced per-request 128-bit cryptographic nonce CSP and route-aware `frame-ancestors` in `apps/frontend/src/proxy.ts`, fail-closed `TRUST_PROXY` & custom-domain host resolution, strict credentialed CORS + cookie-mutation CSRF validation, atomic Redis Lua rate limiting, internal-only `X-Credify-Portal-Host`, and hardened `var/docker/nginx.conf` & `var/docker/Caddyfile`.
- Hardened all 5 container images to non-root users (`node` / `www`), pinned `pm2@7.1.4`, pruned dev dependencies/package managers from runtime layers, and SHA-pinned 100% of third-party GitHub Actions workflows.

### Added

- Externalized optional metered billing plan catalogs into runtime configuration (`BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`) served dynamically via `GET /api/orgs/current/billing` (`availablePlans`), keeping zero hardcoded pricing or quotas in source.
- Added standalone `.env.selfhost.example`, vendor-neutral multi-container `docker-compose.production.yml`, `/ims/ob/v3p0/` proxy routes in Nginx & Caddy, automatic repo-root `.env` loading, and `ORCHESTRATOR_PORT` support for local development.
- Added `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `CHANGELOG.md`, and Release Drafter automation.

### Fixed

- Removed host file bind-mount from `docker-compose.selfhost.yml` so standalone self-hosted Docker deployments start without cloning the repository.
- Fixed backend/orchestrator local dev `PORT=4000` collision during `pnpm run dev`.

## [0.5.1] - 2026-12-15

### Security & Dependencies

- Resolved 37 CodeQL alerts, upgraded `nodemailer` to `10.6.2`, replaced `exceljs` with `read-excel-file`, migrated OpenTelemetry to SDK v2, and cleared all `pnpm audit` advisories.

### Added

- Published signed multi-arch (`linux/amd64`, `linux/arm64`) GHCR container images with CycloneDX SBOM attestations and keyless Cosign Sigstore signatures.

## [0.5.0] - 2026-12-14

### Added

- Full Open Badges 3.0 conformance (`v1.4.5`): PNG/SVG spec-compliant baking, Web Resource serving, JSON-LD `safe: true` canonicalization, lifecycle refresh & `VC-JWT` / `did:key` / `did:jwk` verification, rich TrustEd Credentials data model + `EndorsementCredential`s, OBv3 Host OAuth 2.0 API (`/ims/ob/v3p0/*`), and W3C `ecdsa-sd-2023` selective disclosure.
- Production hardening, GCP Cloud KMS & keyless GCS providers, OpenTelemetry/Prometheus/Sentry observability, unified Async Jobs Center (`/jobs`), immutable Audit Logs + GDPR DSAR export/erasure, and 4-Pillar QA & DevSecOps suite.
