# Contributing to Credify

Thank you for your interest in contributing to **Credify**!

Credify is an open-source digital credentials platform built around **Spec-Driven Development (SDD)** and a strict **dual-license boundary**:

- **`apps/` & `libraries/`** are licensed under **AGPL-3.0** (see [LICENSE](./LICENSE)).
- **`sdks/`** are licensed under **MIT** (each package under `sdks/*` carries its own `LICENSE`).

## Contributor License Agreement (CLA)

Before we merge contributions into `KobiBuilds/credify`, contributors agree to our Fiduciary Contributor License Agreement so the project can remain free and open source while sustainably offering Credify Cloud:

- Individual contributors: [ICLA.md](./ICLA.md)
- Organizations / entities: [CCLA.md](./CCLA.md)

## Spec-Driven Workflow

1. **Check the roadmap**: Review [`specs/ROADMAP.md`](./specs/ROADMAP.md) and [`specs/CONSTITUTION.md`](./specs/CONSTITUTION.md).
2. **Draft or reference a spec**: Every new feature or architectural change requires an `approved` spec in `specs/features/FXXX-*.md` before implementation PRs are merged. (Small bug fixes, docs, and typos do not need a new feature spec.)
3. **Create a branch from `main`**:
   ```bash
   git checkout -b feat/FXXX-short-description
   ```
4. **Verify locally**:
   ```bash
   pnpm install
   pnpm run db:generate
   pnpm run verify
   # When touching DB, Redis, HTTP endpoints, or workers, also run live E2E against a *_test DB:
   pnpm run test:e2e
   ```
5. **Open a Pull Request**: Fill out every section of [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md), including concrete numbered steps under `# QA`. Keep feature specs at `status: in-progress` until independent `spec-review` (Mode B) and QA verification pass.

## License Boundary Rule

Code inside `sdks/*` (`MIT`) must **never** import from `apps/*` or `libraries/server/*` (`AGPL-3.0`). ESLint and CI enforce this boundary automatically.
