# Credify System Architecture

> Living architectural map for Credify. Keep synchronized with `specs/adrs/` and `specs/features/`.

## 1. High-Level System Topology

```mermaid
flowchart TD
    subgraph External["Issuers, Earners, Agents & LMS"]
        Dash["Issuer Dashboard\n(Figma/SVG + Overlay, CSV Studio)"]
        APIUser["B2B REST API / @credify/sdk / @credify/cli"]
        Agent["AI Agents (Claude / ChatGPT / Cursor via MCP)"]
        LMS["LMS (Canvas / Moodle / Open edX via LTI 1.3)"]
        Earner["Earner / Verifier (Custom CNAME: certs.customer.com)"]
    end

    subgraph Edge["White-Label Edge (DomainProvider)"]
        Proxy["Caddy On-Demand TLS / Cloudflare for SaaS"]
    end

    subgraph RuntimeApps["AGPL-3.0 Runtime Apps"]
        FE["apps/frontend (Next.js 16 + Tailwind v4 + SSR VariableContext)"]
        BE["apps/backend (NestJS 12 ESM HTTP API + MCP + .well-known)"]
        ORCH["apps/orchestrator (NestJS 12 Temporal DI Workers)"]
        CMD["apps/commands (NestJS 12 Ops & Migration CLI)"]
    end

    subgraph SharedCore["AGPL-3.0 Shared Core (libraries/*)"]
        SRV["libraries/server\n(Prisma 7, Repositories, Domains, Providers, Rendering, OBv3)"]
        HELP["libraries/helpers (ConfigurationChecker, Pure Utils)"]
        UISHARED["libraries/react-shared (Native UI Kit, SWR Hooks, VariableContext)"]
    end

    subgraph Persistence["Stateful Infrastructure"]
        PG[("PostgreSQL 18.7\n(App DB + Temporal Persistence)")]
        REDIS[("Redis 8\n(Rate Limits, Idempotency, Host Cache)")]
        TEMP["Temporal Server (No Elasticsearch)"]
        S3[("StorageService\n(Hardened Local / S3 / R2 / GCS)")]
    end

    Dash --> Proxy
    Earner --> Proxy
    Proxy --> FE
    APIUser --> BE
    Agent --> BE
    LMS --> BE
    FE --> BE

    BE --> SRV
    ORCH --> SRV
    CMD --> SRV
    FE --> UISHARED
    BE --> TEMP
    TEMP --> ORCH

    SRV --> PG
    SRV --> REDIS
    SRV --> S3
```

## 2. Monorepo Workspace Graph

- **`apps/backend`** (`@credify/backend`) → depends on `@credify/server`, `@credify/helpers` (Temporal client-only; never runs worker loop in HTTP API).
- **`apps/orchestrator`** (`@credify/orchestrator`) → depends on `@credify/server`, `@credify/helpers` (Temporal workers with full NestJS DI and rate-limited queues: `main`, `render`, `email`, `webhooks`).
- **`apps/frontend`** (`@credify/frontend`) → depends on `@credify/react-shared`, `@credify/helpers` (never imports `@credify/server`).
- **`apps/commands`** (`@credify/commands`) → depends on `@credify/server`, `@credify/helpers`.
- **`sdks/*`** (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate`) → **MIT licensed**, zero imports from `apps/*` or `libraries/server`.

## 3. Pluggable Provider Interfaces (`libraries/server/src/providers/`)

| Domain | Interface | Supported Adapters |
| :--- | :--- | :--- |
| **Credential Standards** | `CredentialStandardProvider` | `OpenBadgesV3Provider` (default), extensible for `ClrV2Provider`, `W3cVcJwtProvider`, `EuEbsiProvider` |
| **Encryption** | `EncryptionProvider` | `LocalAesGcmProvider`, `AwsKmsProvider`, `GcpKmsProvider` (`F020`) |
| **Storage** | `StorageProvider` | `LocalStorageProvider` (canonicalized traversal-safe), `S3StorageProvider` (AWS / R2 / MinIO), `GcsStorageProvider` (`F020`) |
| **Email** | `EmailProvider` | `ConsoleEmailProvider`, `NodemailerSmtpProvider`, `ResendEmailProvider`, `AwsSesV2DkimProvider` |
| **Authentication** | `AuthProvider` | `LocalScryptProvider`, `GoogleOidcProvider`, `GitHubOAuthProvider`, `GenericOidcProvider` |
| **Custom Domains** | `DomainProvider` | `CaddyOnDemandProvider` (self-host default), `CloudflareSaasProvider` (Cloudflare for SaaS) |
| **Wallets & Sharing** | `WalletProvider` | `LinkedInDeepLinkProvider`, `ApplePassKitProvider`, `GoogleWalletProvider` |
| **LMS Connectors** | `LmsProvider` | `Lti13Provider` (Canvas, Moodle, Open edX) |
| **Billing** | `BillingProvider` | `UnlimitedSelfHostProvider` (`!BILLING_ENABLED`), `StripeMeteredProvider` (runtime-configured `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`) |

## 4. Credential Envelope & Verification Lifecycle

- **Credentials + Designs Model (`ADR-009`, `F030`, `F031`, `F032`):**
  - `DesignTemplate` stores pure reusable visual designs (`kind: CERTIFICATE | BADGE`, presets `A4_LANDSCAPE`, `A4_PORTRAIT`, `LETTER_LANDSCAPE`, `LETTER_PORTRAIT`, `BADGE_SQUARE`, `CUSTOM`, `transparentBg`, `starterKey`, `tintMode`, `accentColorHex`, and `elements` including `text`, `qr`, `image`, and `logo` for dynamic org logos). Eight built-in AGPL-3.0 starter artworks are bundled in `libraries/server/src/assets/starters/` and auto-tinted in-process via `StarterAssetService`.
  - `Achievement` stores reusable Open Badges 3.0 credential definitions (name, description, criteria narrative, skills/alignments, endorsements, default cryptosuite, `defaultStatusMode`, expiration, and email copy) linking zero, one, or both of `certificateDesignId` (`CERTIFICATE`) and `badgeDesignId` (`BADGE`).
- `IssuedCredential` stores a **standard-agnostic dual-artifact envelope**: prefixed UUIDv7 `id` (`crd_<26>`), compact 12-character public sharing identifier `publicCode` (`/c/<publicCode>`), `standardType`, `signedPayloadJson`, `proofSummaryJson`, `status` (`PENDING | PROCESSING | ACTIVE | SUSPENDED | REVOKED | EXPIRED | FAILED`), `statusMode` (`REVOCATION_ONLY` default | `SUSPENSION_ONLY` | `REVOCATION_AND_SUSPENSION`), `statusListId`/`statusListIndex` (revocation shard), `suspensionStatusListId`/`suspensionStatusListIndex` (opt-in reversible suspension shard), `validFrom` (scheduled activation timestamp, defaulting to `issuedAt`), `suspendedAt`/`suspensionReason`, `idempotencyKey`, `isDryRun`, optional `achievementId`, `certificateDesignId`, `badgeDesignId`, and 6 object storage keys (`certificatePdfKey`, `certificatePngKey`, `certificateSvgKey`, `badgePngKey`, `badgeSvgKey`, `ogImageKey`). Headless ad-hoc issuance without an `Achievement` remains first-class.
- Signing keys are stored per-organization in `OrganizationKey` encrypted via `EncryptionService` (`enc:v1:<keyId>:<payload>`) and exposed via immutable org-ID handles (`did:web:<host>:orgs:<orgId>`, `GET /orgs/:orgId/did.json`, `GET /orgs/:orgId/status-lists/:listId`, plus root `/.well-known/did.json` on custom domains).
- Revocation and reversible suspension update the credential's `status` and flip the corresponding bit in `StatusList` (`REVOCATION` monotonic `0 → 1`; `SUSPENSION` reversible `0 ↔ 1`) without touching `deletedAt`. Contained credentials (`REVOKED`, `SUSPENDED`, or `NOT_YET_VALID` when `now < validFrom`) return `409 CREDENTIAL_REVOKED | CREDENTIAL_SUSPENDED | CREDENTIAL_NOT_YET_VALID` for all Certificate/Badge previews, downloads, OpenGraph images, and wallet passes while preserving `GET /api/public/credentials/:idOrCode` and `POST /api/verify` (`200` with explicit status).

