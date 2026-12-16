# Credify Engineering Constitution

> These **10 laws are non-negotiable**. Every ADR, Feature Spec, Plan, and Pull Request must uphold them.

## 1. Spec-First Development
No feature code may be implemented without an `approved` specification under `specs/features/FXXX-*.md` with explicit Acceptance Criteria (`AC-*`) and a runnable Verification Plan.

## 2. Strict Dual-License Boundary (`AGPL-3.0` vs. `MIT`)
- Core server, orchestrator, backend, frontend, and `libraries/*` are licensed under **AGPL-3.0**.
- Public packages under `sdks/*` (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate`) are licensed under **MIT** and each carries its own `MIT` `LICENSE` file.
- Code under `sdks/*` must **never** import from `apps/*` or `libraries/server/*`. ESLint (`no-restricted-imports`) and CI enforce this boundary mechanically.

## 3. Zero-Fork Self-Hosted Parity
Every product feature works identically whether billing is disabled (self-hosted default) or enabled (`BILLING_ENABLED="true"`). When `BILLING_ENABLED !== "true"` (or Stripe is not configured), all plan limits and quota gates are completely bypassed. Paid billing tiers (`STARTER`, `GROWTH`, `SCALE`) unlock **all features** (CNAME white-labeling, custom SMTP/DKIM, OIDC/SAML SSO, MCP, unlimited workspaces) and scale solely by operator-configured runtime plan quotas and issuance volume.

## 4. Three-Layer Backend & Explicit `select` Projections
- Backend requests follow `DTO → Controller → Service → Repository`. Controllers stay thin HTTP/auth adapters; business logic and Prisma access live in `libraries/server`.
- Never execute raw SQL queries for domain logic; use Prisma 7 (`prisma.config.ts` + `@prisma/adapter-pg`) with versioned migrations (`prisma migrate deploy`, never `db push` in production).
- Repositories reading or updating secret-bearing models (`User`, `OrganizationKey`, `ApiKey`, `WebhookEndpoint`, `SmtpConfig`) must use explicit `select` projections and never return raw unprojected rows to controllers. Secrets at rest use `EncryptionService`.

## 5. Decoupled Revocation vs. Soft-Delete
Revoking a credential sets `status = "REVOKED"`, `revokedAt`, `revocationReason`, and flips its index in the W3C Bitstring Status List. Revocation must **never** set `deletedAt`. Public verification endpoints and JSON-LD resolvers must continue serving revoked credentials with an explicit `"REVOKED"` status rather than returning `404`.

## 6. Deterministic Zero-Chromium Rendering
Production credential rendering (PDF, PNG, SVG, OpenGraph) must never spawn headless Chrome/Puppeteer/Playwright. All rendering uses deterministic `satori` + `@resvg/resvg-js` + `pdf-lib` + bundled Unicode/RTL/CJK Noto fonts with `<AutoShrinkText>` bounding-box fitting.

## 7. Temporal Determinism & Zero-Binary Payloads
- Workflows in `apps/orchestrator` must remain deterministic. Deployed workflow files and activity parameter signatures are **immutable**: breaking changes require a versioned workflow file (e.g., `issue-credential.v2.ts`) and a new activity.
- Never pass binary buffers or Base64 PDF/PNG/SVG payloads through Temporal workflow arguments or activity return values. Render activities write directly to `StorageService` and return only storage keys/metadata.

## 8. Webhook No-Throw Discipline
Inbound external webhooks (Stripe billing events, LMS LTI callbacks) must never propagate unhandled exceptions. Handlers catch, log, and record partial/failed processing cleanly so billing or issuance state is never left half-applied.

## 9. Interface-First Pluggable Adapters
Core domain services must never branch on specific providers or credential formats (e.g., `if (provider === "canvas")` or `if (standard === "obv3")`). Credential standards, encryption, storage, email delivery, custom domains, authentication, wallets, LMS connectors, and billing each expose a strict TypeScript interface + manager registry.

## 10. Security Hygiene & Native UI Discipline
- **Zero Secrets in VCS:** `.env.example` and `docker-compose*.yml` contain only empty values or obvious placeholders; never embed fallback signing secrets in source code. `StorageService` local reads/writes must canonicalize paths and reject traversal outside the configured upload root.
- **Native UI Only (`libraries/react-shared`):** Frontend uses Next.js 16, Tailwind CSS v4, `SWR` (one hook per endpoint, compliant with `rules-of-hooks`), SSR `VariableContext` (no direct `process.env.NEXT_PUBLIC_*` in client components), and **zero third-party UI widget libraries**. All UI primitives are owned in `libraries/react-shared`.
