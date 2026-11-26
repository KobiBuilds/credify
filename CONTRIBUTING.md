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
   # When touching DB, Redis, HTTP endpoints, or Temporal workers, run isolated live E2E against *_test:
   pnpm run test:e2e
   # When touching apps/frontend or libraries/react-shared, run Playwright browser E2E:
   pnpm run test:e2e:browser
   ```
5. **Open a Pull Request**: Fill out every section of [`.github/PULL_REQUEST_TEMPLATE.md`](./.github/PULL_REQUEST_TEMPLATE.md), including concrete numbered steps under `# QA`. Per [`ADR-008`](./specs/adrs/ADR-008-dev-process-and-mechanical-guardrails.md), complete an independent `spec-review` (Mode B) pass before promoting feature specs and `specs/ROADMAP.md` to `status: verified`.

## License Boundary Rule

Code inside `sdks/*` (`MIT`) must **never** import from `apps/*` or `libraries/*` (`AGPL-3.0`). ESLint (`eslint.config.mjs`), `pnpm run repo:check`, and CI enforce this boundary automatically.
