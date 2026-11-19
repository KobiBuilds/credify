<div align="center">
  <h1>Credify</h1>
  <p><strong>Open-source, self-hostable digital credentials &amp; Open Badges 3.0 platform — zero branding taxes, zero lock-in.</strong></p>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/Core%20License-AGPL--3.0-blue.svg" alt="Core License AGPL-3.0" /></a>
    <a href="./sdks/sdk/LICENSE"><img src="https://img.shields.io/badge/SDKs%20%26%20Widgets-MIT-green.svg" alt="SDK License MIT" /></a>
    <img src="https://img.shields.io/badge/Standard-Open%20Badges%203.0%20%2F%20W3C%20VC-6366f1.svg" alt="Open Badges 3.0" />
  </p>
</div>

---

## Why Credify?

Legacy digital credential vendors lock institutions into steep annual minimums, charge branding removal taxes for custom domains, trap learners behind forced registration walls, and fail on messy rosters or non-Latin typography.

Credify combines **Postiz-style commercial open-source (COSS)** parity with **W3C Verifiable Credentials & Open Badges 3.0**:

- **Self-Sovereign Cryptography (`did:web` + Ed25519):** Every credential is signed with `eddsa-rdfc-2022` and anchored to your domain (`/.well-known/did.json`) with W3C Bitstring revocation and baked PNG/SVG/PDF assertions.
- **Deterministic Zero-Chromium Rendering:** Figma/SVG import + lightweight field overlay + `@credify/react-certificate` rendered via `satori` + `@resvg/resvg-js` + `pdf-lib` with full RTL/CJK/Unicode font shaping.
- **Zero-Tax White-Labeling:** Custom verification CNAMEs (`certs.yourorg.com`), custom SMTP/DKIM, OIDC/SAML SSO, and zero vendor watermarks included across paid Cloud tiers and unlimited in self-hosted mode.
- **Developer & Agentic First:** Idempotent REST API (`Idempotency-Key`, `?dry_run=true`), live post-issuance `PATCH` updates, fuzzy CSV/XLSX preflight, MCP server, MIT SDKs, and 1-click Badgr/Certifier/Credly migration CLI.

---

## Architecture & Tech Stack

- **Monorepo:** `pnpm 12` workspaces + `Turborepo` (`apps/*`, `libraries/*`, `sdks/*`)
- **Backend & Workers:** `NestJS 12` (Pure ESM) + `Temporal` (`apps/orchestrator` with DI workers, backed by Postgres)
- **Database & Cache:** `Prisma 7` (`prisma.config.ts` + `@prisma/adapter-pg`) + `PostgreSQL 18.7` + `Redis 8`
- **Frontend:** `Next.js 16` (App Router) + `Tailwind CSS v4` + `SWR` + runtime `VariableContext`

---

## Credify Cloud vs. Self-Hosted (Open Source)

Both editions run from the same codebase with **zero artificial feature gates**:

| Capability / Tier | Self-Hosted (`AGPL-3.0`) | Cloud Free (`$0`) | Cloud Starter (`$29/mo`) | Cloud Growth (`$49/mo`) | Cloud Scale (`$99/mo`) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Annual Issuance** | Unlimited | 250 / yr | 2,500 / yr | 10,000 / yr | 50,000 / yr |
| **Active Hosted Credentials** | Unlimited | 250 | 5,000 | 25,000 | 150,000 |
| **Overages** | None | Upgrade | `$10 / 1k` | `$10 / 1k` | `$10 / 1k` |
| **Custom CNAME & Zero Watermark** | Included | Credify subdomain *(anti-phishing)* | **Included** | **Included** | **Included** |
| **Custom SMTP / Managed DKIM** | BYO SMTP / SES | Managed default | **Included** | **Included** + priority pool | **Included** + dedicated pool |
| **OIDC / SAML SSO & Workspaces** | Included | Included | **Included** | **Included** | **Included** |
| **REST API, MCP Server & Webhooks** | Included | Included | **Included** | **Included** | **Included** |
| **Apple / Google Wallet Passes** | BYO PassKit / Issuer certs | — | **Managed Cloud** | **Managed Cloud** | **Managed Cloud** |
| **Key Management** | Local AES-256-GCM / KMS | Managed Ed25519 | Managed Ed25519 | Managed Ed25519 | Managed + **BYOK KMS** |

---

## Quick Start (Local Development)

```bash
# 1. Start PostgreSQL 18.7, Redis 8, and Temporal (no Elasticsearch required)
cp .env.example .env
docker compose up -d

# 2. Install workspace dependencies and generate Prisma 7 client
pnpm install
pnpm run db:generate

# 3. Validate environment & run full verification suite
pnpm run verify
```

## Quick Start (Self-Hosted Docker)

```bash
cp .env.example .env
# Edit JWT_SECRET, ENCRYPTION_LOCAL_KEY, MAIN_URL, FRONTEND_URL, API_BASE_URL
docker compose -f docker-compose.selfhost.yml up -d
```

---

## Spec-Driven Development

All architecture invariants, ADRs, and feature specifications live in [`specs/`](./specs/ROADMAP.md).
Start by reading [`specs/CONSTITUTION.md`](./specs/CONSTITUTION.md) and [`AGENTS.md`](./AGENTS.md).

## Licensing

- **Core Platform (`apps/`, `libraries/`, `var/`):** [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)
- **Public SDKs, CLI & Embeddable Widgets (`sdks/*`):** [MIT License](./sdks/sdk/LICENSE)
