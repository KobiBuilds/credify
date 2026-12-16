# Contributing to Credify

Thank you for your interest in contributing to **Credify**!

Credify is an open-source digital credentials platform with a clear **dual-license boundary**:

- **`apps/` & `libraries/`** are licensed under **AGPL-3.0** (see [`LICENSE`](./LICENSE)).
- **`sdks/`** are licensed under **MIT** (each package under `sdks/*` carries its own `LICENSE`).

All contributors are expected to uphold our [`CODE_OF_CONDUCT.md`](./CODE_OF_CONDUCT.md).

## Getting Started

1. Browse open issues labeled [`good first issue`](https://github.com/KobiBuilds/credify/issues?q=is%3Aopen+label%3A%22good+first+issue%22) or [`help wanted`](https://github.com/KobiBuilds/credify/issues?q=is%3Aopen+label%3A%22help+wanted%22), or start a thread in [GitHub Discussions](https://github.com/KobiBuilds/credify/discussions).
2. Follow the **Local Development Quick Start** in [`README.md`](./README.md#quick-start--local-development) to start PostgreSQL 18.7, Redis 8, and Temporal locally.
3. Read [`specs/CONSTITUTION.md`](./specs/CONSTITUTION.md) to understand the codebase's core engineering invariants (explicit Prisma `select` projections, Pure ESM `.js` relative imports, zero raw SQL, zero-fork self-host parity, and owned native React UI primitives).

## Contributor License Agreement (CLA)

Before a Pull Request is merged into `KobiBuilds/credify`, contributors confirm acceptance of our Contributor License Agreement so the project can remain sustainably open source:

- **Individual contributors:** [`ICLA.md`](./ICLA.md)
- **Organizations / corporate contributors:** [`CCLA.md`](./CCLA.md)

**How to accept:** Simply review [`ICLA.md`](./ICLA.md) (or [`CCLA.md`](./CCLA.md) if contributing on behalf of an organization) and check the **Contributor License Agreement** checkbox in the Pull Request template when opening your PR.

## Pull Request Workflow

1. **Small bug fixes, docs, and SDK improvements** do **not** require a formal specification — open an issue or PR directly!
2. **Large new features or architectural changes:** Open a GitHub Discussion or draft a spec under `specs/features/` before writing extensive implementation code; maintainers handle spec review and roadmap status promotion during PR review.
3. **Create a branch from `main`:**
   ```bash
   git checkout -b fix/short-description
   ```
4. **Verify locally before pushing:**
   ```bash
   pnpm install
   pnpm run db:generate
   pnpm run verify
   ```
   When touching database queries, Redis, HTTP endpoints, or Temporal workers, also run:
   ```bash
   pnpm run test:e2e
   ```
   When touching `apps/frontend` or `libraries/react-shared`, also run:
   ```bash
   ALLOW_PRIVATE_WEBHOOK_TARGETS=true ALLOW_HTTP_DID_WEB=true pnpm run test:e2e:browser
   ```
5. **Open a Pull Request:** Fill out [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md), include clear verification steps under `# QA`, and check the CLA confirmation box.

## License Boundary Rule

Code inside `sdks/*` (`MIT`) must **never** import from `apps/*` or `libraries/*` (`AGPL-3.0`). ESLint (`eslint.config.mjs`), `pnpm run repo:check`, and CI enforce this boundary automatically.
