# Credify Feature Roadmap (`F001` – `F053`)

> Status lifecycle: `planned` → `draft` → `approved` → `in-progress` → `verified`

## Milestone 0 — COSS Spine & Architecture Foundation

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F001](./features/F001-monorepo-ci-and-config-checker.md) | Monorepo (`pnpm 12`, Turbo, Pure ESM, Vitest), Dual License, CI/CD & `ConfigurationChecker` | Core | `AGPL-3.0` + `MIT` | — | `verified` |
| [F002](./features/F002-tenancy-auth-oidc-and-rbac.md) | Tenancy (`Organization`, `Workspace`, `Role`), Pure-ESM Auth (`scrypt`/`jose`/`openid-client`) & `DISABLE_REGISTRATION` | Core / W2 | `AGPL-3.0` | `F001` | `verified` |
| [F003](./features/F003-pluggable-infra-and-selfhost-mode.md) | Pluggable `EncryptionService`, `StorageService`, `EmailService`, & Zero-Gate Self-Host `BillingService` | Core / W1 | `AGPL-3.0` | `F002` | `verified` |
| [F004](./features/F004-temporal-orchestrator-and-frontend-shell.md) | Dedicated `apps/orchestrator` (Temporal DI Workers, PG 18, No ES) & `apps/frontend` Shell (`Tailwind v4`, `SWR`, `VariableContext`) | Core | `AGPL-3.0` | `F003` | `verified` |

## Milestone 1 — Cryptographic Core, Real Rendering & Developer API

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F005](./features/F005-multi-standard-obv3-did-web-and-byok.md) | Multi-Standard `CredentialStandardManager` + `OpenBadgesV3Provider` (`did:web`, `/.well-known/did.json`, Encrypted Keys, BYOK) | W1 / W3 | `AGPL-3.0` | `F003` | `verified` |
| [F006](./features/F006-bitstring-revocation-live-patch-and-verifier.md) | W3C Bitstring Status List Revocation (Decoupled from `deletedAt`), Live `PATCH` Post-Issuance Updates, & Public Verifier API | W1 / W2 | `AGPL-3.0` | `F005` | `verified` |
| [F007](./features/F007-zero-chromium-renderer-overlay-and-baking.md) | Deterministic Zero-Chromium Renderer (`satori` + `@resvg/resvg-js` + `pdf-lib`), Figma/SVG Import + Lightweight Browser Field Overlay, & Baking | W2 / W3 | `AGPL-3.0` | `F004`, `F005`, `F006` | `verified` |
| [F008](./features/F008-idempotent-b2b-api-keys-and-webhooks.md) | Idempotent B2B API (`Credify-Version`, `Idempotency-Key`, `?dry_run=true`, Scoped Keys, Batch Quota Guard) & Replayable Webhooks | W2 / W3 | `AGPL-3.0` | `F004`, `F006`, `F007` | `verified` |

## Milestone 2 — Zero-Tax White-Label & High-Velocity Operations (MVP Launch)

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F009](./features/F009-white-label-domains-and-org-email.md) | Zero-Tax White-Labeling: `DomainProvider` (Caddy On-Demand TLS + Cloudflare for SaaS) + Per-Org SMTP / SESv2 DKIM Wizard | W2 | `AGPL-3.0` | `F003`, `F008` | `verified` |
| [F010](./features/F010-fuzzy-roster-preflight-and-batch-studio.md) | Fuzzy CSV/XLSX Roster Preflight (`POST /v1/rosters/preflight`, `chrono-node`, Levenshtein headers, Overflow Previews) & Batch Studio UI | W2 | `AGPL-3.0` | `F007`, `F008` | `verified` |
| [F011](./features/F011-login-free-white-label-recipient-portal.md) | Login-Free White-Label Recipient Portal (`/c/[id]`, Host-Aware SSR OpenGraph, 1-Click LinkedIn, Multi-Format Downloads, Proof Drawer) | W1 / W2 | `AGPL-3.0` | `F006`, `F007`, `F009` | `verified` |
| [F012](./features/F012-privacy-analytics-and-learner-backpack.md) | Privacy-Respecting Engagement Analytics (Views, Claims, Downloads, Shares) & Optional Learner Backpack (`/p/[username]`) | W2 | `AGPL-3.0` | `F011` | `verified` |

## Milestone 3 — Agentic Surface, Migrations, Wallets & Self-Host Distribution

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F013](./features/F013-production-mcp-server-and-oauth2-dcr.md) | Production MCP Server (Streamable HTTP + SSE, API Key + OAuth2 DCR for Claude / ChatGPT / Cursor) | W3 | `AGPL-3.0` | `F008`, `F010`, `F012` | `verified` |
| [F014](./features/F014-mit-sdks-react-verify-and-certificate.md) | MIT Public Ecosystem: `@credify/sdk` (+ `CertifierCompatClient` shim), `@credify/react-verify`, `@credify/react-certificate` | W3 | `AGPL-3.0` + `MIT` | `F007`, `F008`, `F011` | `verified` |
| [F015](./features/F015-migration-cli-and-redirect-maps.md) | 1-Click Migration CLI (`@credify/cli migrate` for Badgr/Canvas JSON, Certifier API/CSV, Credly CSV + Redirect Map Generator) | W1 | `AGPL-3.0` + `MIT` | `F008`, `F014` | `verified` |
| [F016](./features/F016-lti-13-lms-connector.md) | Native LTI 1.3 LMS Connector (Canvas, Moodle, Open edX Auto-Issuance) | W1 | `AGPL-3.0` | `F008`, `F011` | `verified` |
| [F017](./features/F017-apple-and-google-wallet-passes.md) | Digital Wallet Passes (Apple `.pkpass` & Google Wallet JWT) | W1 / Core | `AGPL-3.0` | `F007`, `F011`, `F012` | `verified` |
| [F018](./features/F018-allinone-container-and-cloud-metering.md) | All-in-One Multi-Arch Self-Host Container (Coolify/Railway/Portainer) & Optional Stripe Metering | Core / OSS | `AGPL-3.0` | `F003`, `F009`, `F011`, `F013` | `verified` |

## Milestone 4 — Production Readiness, KMS/Object Storage, Observability, Governance & 4-Pillar QA

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F019](./features/F019-production-runtime-hardening-probes-and-flags.md) | Production Runtime Hardening (Multi-Stage Non-Root Dockerfiles, `/health/live` & `/health/ready`, Graceful `SIGTERM`, Security Headers, Public Rate Limits & Runtime Feature Flags) | Core / Ops | `AGPL-3.0` | `F018` | `verified` |
| [F020](./features/F020-gcp-native-kms-and-gcs-storage-providers.md) | GCP-Native Pluggable Infrastructure (`GcpKmsProvider` Cloud KMS Envelope Encryption & `GcsStorageProvider` Keyless GCS Storage) | Core / OSS | `AGPL-3.0` | `F003`, `F019` | `verified` |
| [F021](./features/F021-otel-structured-logging-metrics-and-sentry.md) | Observability Spine: OpenTelemetry Tracing & Temporal Interceptors, Structured JSON Logging, Internal Prometheus `/metrics` & Optional Sentry SDK | Core / Ops | `AGPL-3.0` | `F019` | `verified` |
| [F022](./features/F022-async-jobs-center-and-data-hygiene-cron.md) | Unified User Async Jobs Center (`/jobs`, Workspace `AsyncJob` Ledger, SSE/SWR Live Progress, Retry/Cancel/Replay, `/v1/jobs` + MCP) & Scheduled Data-Hygiene Cleanup Cron | W2 / W3 | `AGPL-3.0` + `MIT` | `F004`, `F010`, `F016`, `F021` | `verified` |
| [F023](./features/F023-audit-log-and-gdpr-dsar.md) | Enterprise Governance: Immutable Tenant `AuditLog` (`/audit-logs` + `/v1/audit-logs`) & GDPR DSAR Export / OBv3-Safe Erasure Workflows | W2 / Ops | `AGPL-3.0` + `MIT` | `F002`, `F006`, `F022` | `verified` |
| [F024](./features/F024-4-pillar-qa-and-devsecops-platform.md) | 4-Pillar QA & DevSecOps Platform (`test:e2e:live`, `qa:seed`, Agentic QA Runner, Human UAT Playbook, `k6` Load/Soak, Visual/Golden Diffs, Trivy/Semgrep/Cosign/SonarCloud/ZAP) | Core / Ops | `AGPL-3.0` + `MIT` | `F019`, `F020`, `F021`, `F022`, `F023` | `verified` |

## Milestone 5 — Open Badges 3.0 Full Standard Conformance & Certification Readiness

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F025](./features/F025-obv3-core-conformance-baking-and-validator-gate.md) | Open Badges 3.0 Core Conformance (`v1.4.5`), Spec-Compliant PNG/SVG Baking (`openbadgecredential`, CDATA), Web Resource (`§5.2`), JSON-LD Safe Mode & `vc.1ed.tech` Verification Gate | W1 / Core | `AGPL-3.0` | `F005`, `F006`, `F007`, `F011`, `F024` | `verified` |
| [F026](./features/F026-obv3-lifecycle-refresh-and-verifier-parity.md) | Open Badges 3.0 Lifecycle Refresh (`awardedDate`, `validFrom`, `1EdTechCredentialRefresh`), `credentialSchema` & Full `§9.1`/`§9.3` Verifier Parity (`did:key`, `did:jwk`, `VC-JWT`, Not-Yet-Valid, Suspension, Recipient Match) | W1 / Core | `AGPL-3.0` + `MIT` | `F025` | `verified` |
| [F027](./features/F027-obv3-rich-data-model-https-achievements-and-endorsements.md) | Open Badges 3.0 Rich Data Model & TrustEd Credentials Profile (`alignment`, `credits`, `achievementType`, `result`, HTTPS `achievement.id`) & `§9.2` `EndorsementCredential` Verification, Issuance & Attachment | W1 / W3 | `AGPL-3.0` + `MIT` | `F026` | `verified` |
| [F028](./features/F028-obv3-host-oauth-api-and-ecdsa-sd-2023.md) | Open Badges 3.0 Host / Wallet OAuth 2.0 REST API (`/ims/ob/v3p0/*`) & W3C `ecdsa-sd-2023` Selective Disclosure Cryptosuite | W1 / W3 | `AGPL-3.0` + `MIT` | `F027` | `verified` |

## Milestone 6 — Operational Diagnostics & Supportability

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F029](./features/F029-diagnostic-observability-and-support-reference-ux.md) | Diagnostic Observability Correlation, Error Reference IDs & Configurable Support Link | Core / Cloud | `AGPL-3.0` | `F021`, `F022`, `F023` | `verified` |

## Milestone 7 — Credentials + Designs Separation & Curated Starter Gallery

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F030](./features/F030-credentials-designs-and-starter-gallery.md) | Credentials + Designs Separation, Dual-Artifact Rendering, Curated Starter Gallery & Comfort-First UX | W2 / W3 | `AGPL-3.0` + `MIT` | `F007`, `F008`, `F010`, `F011`, `F012`, `F013`, `F014`, `F015`, `F016`, `F017`, `F022`, `F023`, `F024`, `F025`, `F027`, `F028` | `verified` |

## Milestone 8 — Pre-Launch `v1.0.0` Hardening, Universal Quotas, Flexible Monetization & Growth Engine

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F031](./features/F031-v1-spine-prefixed-ids-did-handles-and-clean-reset.md) | Pre-Launch `v1.0` Spine: Prefixed UUIDv7 IDs (`crd_`), Short `publicCode`, Immutable DID Handles, Soft-Delete Indexes, Design Snapshots, Retention Sweeps & Temporal `v1` / Migration Reset | Core | `AGPL-3.0` + `MIT` | `F030` | `verified` |
| [F032](./features/F032-obv3-scheduled-valid-from-and-opt-in-suspension.md) | OBv3 Lifecycle Completeness: Scheduled `validFrom` & Opt-In `SUSPENDED` Bitstring Status Lists | W1 / Core | `AGPL-3.0` + `MIT` | `F026`, `F031` | `verified` |
| [F033](./features/F033-b2b-api-2027-01-01-cursor-pagination.md) | B2B API `2027-01-01`: Keyset Cursor Pagination Across `/v1/*`, `@credify/sdk`, `@credify/cli`, MCP & OpenAPI | W3 | `AGPL-3.0` + `MIT` | `F031`, `F032` | `verified` |
| [F034](./features/F034-experiment-ready-flexible-billing-engine.md) | Experiment-Ready Billing Engine (`planKey`, `visibility`, Multi-Interval Prices, Promo Codes, Credit Packs, Cloud Entitlements, `grace_buffer`, Org Overrides & `/billing` UI) | Cloud / W2 | `AGPL-3.0` | `F031`, `F033` | `verified` |
| [F035](./features/F035-universal-resource-quotas-and-abuse-safety-engine.md) | Universal Resource Quota & Anti-Abuse Safety Engine (25 Org Quotas, Atomic `storageUsedBytes`, Multi-Org Cap, Test-Issuance Guard, Public Caps, Downgrade Policy, `402`/`429` & Operator Kill-Switch) | Core / Cloud | `AGPL-3.0` + `MIT` | `F034` | `verified` |
| [F036](./features/F036-trust-email-verification-turnstile-and-deliverability.md) | Day-1 Trust, Email Verification Soft-Gate, Reserved Slugs, Domain-Verified Badges, Cloudflare Turnstile & Bounce/Complaint Deliverability Spine | Core / W2 | `AGPL-3.0` | `F031`, `F035` | `verified` |
| [F037](./features/F037-plg-activation-dashboard-try-playground-and-nocode-hub.md) | PLG Acquisition Funnel: Clickable Portal Attribution, 60-Second Activation Dashboard, Public `/try` Starter Playground & `/integrations` No-Code Hub | W2 / Cloud | `AGPL-3.0` | `F031`, `F033`, `F034`, `F035`, `F036` | `verified` |

## Milestone 9 — Post-RC Account Ergonomics & Personal Security

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F038](./features/F038-account-menu-profile-and-session-management.md) | Account Menu Dropdown, Inline Appearance Switcher & Personal `/account` Page (Profile, Avatar, Password & Active Sessions) | Core / UX | `AGPL-3.0` | `F002`, `F003`, `F004`, `F031`, `F036` | `verified` |

## Milestone 10 — Pre-Launch `v1.0.0` Protocol Seams, B2B API/Runtime Reliability & Day-1 UX Polish

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F039](./features/F039-protocol-signer-seams-domain-anchoring-and-crypto-integrity.md) | Protocol & Signer Seams (`CredentialSigner`, `enc:v2:`, Polymorphic Envelope/Key Schema), Hybrid Custom-Domain DID Anchoring, Crypto/Privacy Integrity & Clean `v1.0.0` Schema Baseline | Core / W1 | `AGPL-3.0` | `F005`, `F006`, `F009`, `F023`, `F026`, `F028`, `F031`, `F032` | `verified` |
| [F040](./features/F040-b2b-v1-openapi31-mcp-and-runtime-workflow-reliability.md) | B2B API `2027-01-01` Contract Fixes (`/v1/credentials/dry-run`, 5 MB Batch, Strict OpenAPI 3.1.0, Dual-Key Webhook Rotation), MCP Prefixed-ID Parity & Pre-Freeze Workflow/Runtime Reliability | W3 / Core | `AGPL-3.0` + `MIT` | `F008`, `F013`, `F014`, `F018`, `F022`, `F033`, `F035`, `F037`, `F039` | `verified` |
| [F041](./features/F041-day1-ux-design-studio-resend-email-and-billing-polish.md) | Day-1 UX Polish: Resend Claim Email, Issued Detail Drawer, Design Studio Overlay Upload & OFL Fonts, Funnel/Billing Honesty & Sidebar/Brand Kit IA | W2 / Cloud | `AGPL-3.0` + `MIT` | `F007`, `F009`, `F010`, `F011`, `F030`, `F034`, `F037`, `F038`, `F039`, `F040` | `verified` |

## Milestone 11 — Horizontal Scalability Readiness & Runtime Performance Hardening

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F042](./features/F042-horizontal-scalability-verifier-cache-and-worker-isolation.md) | Horizontal Scalability Readiness: Verifier Content-Addressed Cache, Portal Edge Caching, Shared Redis Pooling, Orchestrator Task-Queue Isolation & Batch Enqueue Streamlining | Core / Cloud | `AGPL-3.0` | `F008`, `F011`, `F013`, `F019`, `F022`, `F026`, `F031`, `F032`, `F035`, `F039`, `F040` | `verified` |

## Milestone 12 — Pre-Launch `v1.0.0` Core Extensibility Seams & Snapshot Integrity

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F043](./features/F043-prelaunch-core-seams-and-extensibility.md) | Pre-Launch `v1.0.0` Core Extensibility Seams: Workspace Overrides, Multi-Page Artifacts, Privacy Cache Safety, Permission-First RBAC, Day-1 Telemetry & Snapshot Integrity Fixes | Core / W2 / W3 | `AGPL-3.0` + `MIT` | `F002`, `F007`, `F008`, `F009`, `F011`, `F012`, `F014`, `F022`, `F023`, `F030`, `F031`, `F035`, `F036`, `F039`, `F040`, `F041`, `F042` | `verified` |

## Milestone 13 — Pre-Promo Zero-Migration Design Studio v2 & Day-1 UX Polish

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| [F044](./features/F044-design-studio-v2-wysiwyg-signatures-and-starters.md) | Design Studio v2: Pixel-Accurate Local WYSIWYG, Free Signature Studio, Canvas Ergonomics, Human Date Formats & 24 Categorized Starters | W2 / Cloud | `AGPL-3.0` + `MIT` | `F007`, `F030`, `F037`, `F041`, `F043` | `in-progress` |
| [F045](./features/F045-day1-ops-analytics-and-portal-ux-polish.md) | Day-1 Ops, Analytics & Portal UX Polish: Batch Pagination Fix, `EmailDelivery` & Engagement Drawer, Interactive Analytics Funnel, Clone Actions, `⌘K` & Verification Story | W2 / Cloud | `AGPL-3.0` | `F010`, `F011`, `F012`, `F030`, `F041`, `F043` | `in-progress` |

## Milestone 14 — Post-`v1.0.0` PLG & Viral Growth Loop

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `F046` | Automated Lifecycle Reminders, Shared `CredentialOtpChallenge`, OTP-Gated Recipient Typo Corrections & Visual Email Templates | W2 / Cloud | `AGPL-3.0` | `F040`, `F041`, `F043`, `F045` | `planned` |
| `F047` | Multilingual Public Portal & Claim Emails (23 Languages + Arabic/Hebrew RTL), Guided Email Signatures, `<iframe>` Embeds, Custom Enroll CTA & Promoter Analytics | W2 / Cloud | `AGPL-3.0` | `F041`, `F043`, `F045` | `planned` |

## Milestone 15 — Post-`v1.0.0` Self-Service Acquisition, Discovery & Higher-Ed Depth

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `F048` | Un-Signed `CredentialDraft` Staging, Inline Manual Smart Table, 3-Tab Pre-Issuance Preview & Native Turnstile QR Claim Forms (`/f/[code]`) | W2 / W3 | `AGPL-3.0` + `MIT` | `F010`, `F036`, `F043`, `F045` | `planned` |
| `F049` | Public Issuer Profile Pages (`/org/<slug>`, Custom-Domain `/`) & Global Issuer Directory | W2 / Cloud | `AGPL-3.0` | `F009`, `F037`, `F043`, `F047` | `planned` |
| `F050` | Multi-Page Credentials (3–10 Docs), Per-Page Email-OTP Privacy, Dynamic Remote Images, Custom Org Font Uploads (`org_font:*`) & Opt-In Bulk Design Propagation | W1 / W2 | `AGPL-3.0` + `MIT` | `F043`, `F044`, `F046` | `planned` |

## Milestone 16 — Post-`v1.0.0` Enterprise Governance, Bulk Ops & Stackable Pathways

| Spec | Title | Wedge | License Zone | Depends On | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `F051` | Multi-Brand Workspace Settings UI & Sub-Caps, Custom RBAC & Achievement Scoping, Selectable `DataTable`, Bulk Ops & Async ZIP Exports + `/recipients` Directory | W2 / Ops | `AGPL-3.0` | `F022`, `F023`, `F043`, `F045` | `planned` |
| `F052` | Enterprise Auth Hardening: TOTP MFA (`UserMfaFactor` + JWT `amr`) & Per-Org SAML 2.0 / Multi-Tenant OIDC SSO (`OrgSsoConnection`) | W2 / Cloud | `AGPL-3.0` | `F002`, `F043`, `F051` | `planned` |
| `F053` | Stackable Credential Pathways (DAGs, Auto-Capstone via Temporal, Backpack Progress Graphs) & 1EdTech CLR v2 Alignment | W1 / W2 | `AGPL-3.0` + `MIT` | `F028`, `F039`, `F043`, `F049` | `planned` |
