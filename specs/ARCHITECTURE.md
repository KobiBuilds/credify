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
        Proxy["Caddy On-Demand TLS (Self-Host) / Cloudflare for SaaS (Cloud)"]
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
        S3[("StorageService\n(Hardened Local / S3 / Cloudflare R2)")]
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

| Domain | Interface | Planned Adapters |
| :--- | :--- | :--- |
| **Credential Standards** | `CredentialStandardProvider` | `OpenBadgesV3Provider` (default), future `ClrV2Provider`, `W3cVcJwtProvider`, `EuEbsiProvider` |
| **Encryption** | `EncryptionProvider` | `LocalAesGcmProvider`, `AwsKmsProvider`, `GcpKmsProvider` (`F020`) |
| **Storage** | `StorageProvider` | `LocalStorageProvider` (canonicalized traversal-safe), `S3StorageProvider` (AWS / R2 / MinIO), `GcsStorageProvider` (`F020`) |
| **Email** | `EmailProvider` | `ConsoleEmailProvider`, `NodemailerSmtpProvider`, `ResendEmailProvider`, `AwsSesV2DkimProvider` |
| **Authentication** | `AuthProvider` | `LocalScryptProvider`, `GoogleOidcProvider`, `GitHubOAuthProvider`, `GenericOidcProvider` |
| **Custom Domains** | `DomainProvider` | `CaddyOnDemandProvider` (self-host), `CloudflareSaasProvider` (Cloud) |
| **Wallets & Sharing** | `WalletProvider` | `LinkedInDeepLinkProvider`, `ApplePassKitProvider`, `GoogleWalletProvider` |
| **LMS Connectors** | `LmsProvider` | `Lti13Provider` (Canvas, Moodle, Open edX) |
| **Billing** | `BillingProvider` | `UnlimitedSelfHostProvider` (`!BILLING_ENABLED`), `StripeMeteredProvider` |

## 4. Credential Envelope & Verification Lifecycle

- `IssuedCredential` stores a **standard-agnostic envelope**: `standardType`, `signedPayloadJson`, `proofSummaryJson`, `status` (`PENDING | PROCESSING | ACTIVE | REVOKED | EXPIRED | FAILED`), `statusListId`, `statusListIndex`, `idempotencyKey`, `isDryRun`, and object storage keys (`pdfKey`, `pngKey`, `svgKey`, `ogImageKey`).
- Signing keys are stored per-organization in `OrganizationKey` encrypted via `EncryptionService` (`enc:v1:<keyId>:<payload>`) and exposed via `/.well-known/did.json` (`did:web`).
- Revocation updates the credential's `status` + flips its bit in `StatusList` without touching `deletedAt`.
