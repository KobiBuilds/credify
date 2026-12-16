<div align="center">
  <h1>Credify</h1>
  <p><strong>Open-source, self-hostable digital credentials &amp; Open Badges 3.0 platform — cryptographic trust, zero vendor lock-in.</strong></p>

  <p>
    <a href="https://github.com/KobiBuilds/credify/actions/workflows/ci.yml"><img src="https://github.com/KobiBuilds/credify/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/Core%20License-AGPL--3.0-blue.svg" alt="Core License AGPL-3.0" /></a>
    <a href="./sdks/sdk/LICENSE"><img src="https://img.shields.io/badge/SDKs%20%26%20Widgets-MIT-green.svg" alt="SDK License MIT" /></a>
    <img src="https://img.shields.io/badge/Node.js-24%20LTS-339933.svg" alt="Node.js 24 LTS" />
    <img src="https://img.shields.io/badge/Standard-Open%20Badges%203.0%20%2F%20W3C%20VC-6366f1.svg" alt="Open Badges 3.0" />
  </p>
</div>

---

## Why Credify?

Credify is a modern, self-hostable digital credentials platform built around **W3C Verifiable Credentials**, **1EdTech Open Badges 3.0**, and **100% open-source feature parity**:

- **Self-Sovereign Cryptography (`did:web`, Ed25519 & `ecdsa-sd-2023`):** Sign credentials with `eddsa-rdfc-2022` or selective disclosure `ecdsa-sd-2023`, anchor issuer identities to your own domain (`/.well-known/did.json`), revoke via W3C Bitstring Status Lists (never `404`), and bake assertions into PNG, SVG, and PDF files.
- **Deterministic Zero-Chromium Rendering:** Import Figma/SVG layouts or author JSX templates with `@credify/react-certificate`, rendered deterministically via `satori` + `@resvg/resvg-js` + `pdf-lib` with bundled Unicode/RTL/CJK Noto fonts.
- **White-Label Out of the Box:** Custom verification domains (`certs.yourorg.com` via Caddy On-Demand TLS or Cloudflare for SaaS), custom SMTP / Resend / AWS SESv2 DKIM email delivery, OIDC/SAML SSO, login-free recipient portals (`/c/[id]`), optional Learner Backpack (`/backpack`), and Apple/Google Wallet passes.
- **Developer, LMS & Agentic Ready:** Idempotent B2B REST API (`/api/v1/*` with `Idempotency-Key` & `?dry_run=true`), Open Badges 3.0 Host OAuth API (`/ims/ob/v3p0/*`), fuzzy CSV/XLSX roster preflight, native LTI 1.3 LMS connector (Canvas, Moodle, Open edX), Streamable HTTP MCP server, MIT SDKs, and Badgr/Certifier/Credly migration CLI.
- **Pluggable Infrastructure & Zero Artificial Gates:** Swap local AES-256-GCM / AWS KMS / GCP Cloud KMS encryption, Local / S3 / R2 / MinIO / GCS object storage, and console / SMTP / Resend / SES email without code forks. All features run unrestricted by default (`BILLING_ENABLED=false`), with optional Stripe metering configurable via runtime JSON (`BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`).

---

## Architecture & Tech Stack

See [`specs/ARCHITECTURE.md`](./specs/ARCHITECTURE.md) for the full topology diagram, workspace graph, and provider interfaces.

- **Monorepo:** `pnpm 12` workspaces + `Turborepo` (`apps/*`, `libraries/*`, `sdks/*`)
- **Backend & Workers:** `NestJS 12` (Pure ESM) + `Temporal` (`apps/orchestrator`, PostgreSQL-backed — no Elasticsearch required)
- **Database & Cache:** `Prisma 7` (`prisma.config.ts` + `@prisma/adapter-pg`) + `PostgreSQL 18.7` + `Redis 8`
- **Frontend:** `Next.js 16` (App Router) + `Tailwind CSS v4` + `SWR` + runtime SSR `VariableContext`

---

## Quick Start — Self-Hosted Docker (1 Minute)

Run Credify on any Linux/macOS/Windows host with Docker Compose using the standalone all-in-one container (`ghcr.io/kobibuilds/credify:latest` — `linux/amd64` & `linux/arm64`, zero host bind-mounts required):

```bash
# 1. Download the standalone Compose file and self-host environment template
curl -fsSLO https://raw.githubusercontent.com/KobiBuilds/credify/main/docker-compose.selfhost.yml
curl -fsSL https://raw.githubusercontent.com/KobiBuilds/credify/main/.env.selfhost.example -o .env

# 2. Generate required random secrets and populate .env
#    Set POSTGRES_PASSWORD, JWT_SECRET, and ENCRYPTION_LOCAL_KEY (each 64 hex chars):
openssl rand -hex 32
openssl rand -hex 32
openssl rand -hex 32

# 3. Start PostgreSQL 18.7, Redis 8, Temporal, and Credify
docker compose -f docker-compose.selfhost.yml up -d

# 4. Verify health and open the app
curl -fsS http://localhost:5000/api/health
```

Open **`http://localhost:5000`** to register your first organization and issue a credential. For HTTPS production deployments behind a reverse proxy, update `MAIN_URL`, `FRONTEND_URL`, and `API_BASE_URL` in `.env` to your public `https://` origin.

### 1-Click & Multi-Container Deploy Templates

| Deployment Target | Template | Notes |
| :--- | :--- | :--- |
| **All-in-One Docker** | [`docker-compose.selfhost.yml`](./docker-compose.selfhost.yml) + [`.env.selfhost.example`](./.env.selfhost.example) | Single app container (`:5000`) + Postgres 18.7 + Redis 8 + Temporal |
| **Multi-Container Production (Caddy TLS)** | [`docker-compose.production.yml`](./docker-compose.production.yml) + [`var/docker/Caddyfile`](./var/docker/Caddyfile) | Split `backend`, `orchestrator`, `frontend`, automatic Let's Encrypt & On-Demand TLS + daily Postgres backups |
| **Coolify** | [`deploy/coolify/docker-compose.yml`](./deploy/coolify/docker-compose.yml) | Self-contained Compose stack (zero bind-mounts) |
| **Portainer** | [`deploy/portainer/stack.yml`](./deploy/portainer/stack.yml) | Self-contained Portainer Stack YAML |
| **Railway** | [`deploy/railway/railway.json`](./deploy/railway/railway.json) + [`deploy/railway/README.md`](./deploy/railway/README.md) | Dockerfile build + managed Postgres/Redis/Temporal guide |

---

## Quick Start — Local Development

### Prerequisites

- **Node.js `24 LTS`**
- **`pnpm 12.22.0`** (`corepack enable && corepack prepare pnpm@12.22.0 --activate`, or `npm i -g pnpm@12.22.0`)
- **Docker** (with Docker Compose v2)

### Setup & Run

```bash
# 1. Clone and create your local .env
git clone https://github.com/KobiBuilds/credify.git
cd credify
cp .env.example .env

# 2. Generate a 64-character hex ENCRYPTION_LOCAL_KEY and JWT_SECRET, and paste them into .env
openssl rand -hex 32
openssl rand -hex 32

# 3. Start local PostgreSQL 18.7, Redis 8, Temporal & Temporal UI (all bound to 127.0.0.1)
docker compose up -d

# 4. Install dependencies, generate Prisma 7 client, migrate & seed system roles
pnpm install
pnpm run db:generate
pnpm run db:migrate
pnpm run db:seed

# 5. Validate configuration and start all services in watch mode
pnpm run config:check
pnpm run dev
```

Once running:

- **Frontend (Next.js 16):** `http://localhost:3000`
- **Backend API (NestJS 12):** `http://localhost:4000/api/health`
- **Orchestrator Health (Temporal Worker):** `http://localhost:4100/health`
- **Temporal Web UI:** `http://localhost:8233`

Run the full verification gate before opening a PR:

```bash
pnpm run verify
```

---

## MIT Public SDKs & Embeddable Widgets (`sdks/*`)

All packages under `sdks/*` are **MIT-licensed** with zero AGPL runtime dependencies:

| Package | Description | License |
| :--- | :--- | :--- |
| [`@credify/sdk`](./sdks/sdk/) | TypeScript client for `/api/v1/*`, webhook HMAC verification, and `CertifierCompatClient` shim | `MIT` |
| [`@credify/cli`](./sdks/cli/) | CLI for JSX template preview/push and Badgr, Certifier, and Credly migrations | `MIT` |
| [`@credify/react-verify`](./sdks/react-verify/) | Embeddable React credential verification widget (`did:web` + Open Badges 3.0) | `MIT` |
| [`@credify/react-certificate`](./sdks/react-certificate/) | Code-first JSX & Tailwind certificate template primitives | `MIT` |

---

## Community, Contributing & Security

- **Questions & Ideas:** [GitHub Discussions](https://github.com/KobiBuilds/credify/discussions) (see [`SUPPORT.md`](./SUPPORT.md))
- **Contributing:** Read [`CONTRIBUTING.md`](./CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md), and the engineering roadmap in [`specs/ROADMAP.md`](./specs/ROADMAP.md)
- **Architecture & Specs:** Start with [`specs/CONSTITUTION.md`](./specs/CONSTITUTION.md) and [`specs/ARCHITECTURE.md`](./specs/ARCHITECTURE.md)
- **Security:** Please report vulnerabilities privately per [`SECURITY.md`](./SECURITY.md)

## Licensing

- **Core Platform (`apps/`, `libraries/`, `var/`):** [GNU Affero General Public License v3.0 (AGPL-3.0)](./LICENSE)
- **Public SDKs, CLI & Embeddable Widgets (`sdks/*`):** [MIT License](./sdks/sdk/LICENSE)
