# Credify Workspace Instructions

Credify is an open-source digital credentials platform (`AGPL-3.0` core + `MIT` SDKs) built with `pnpm 12`, `Turborepo`, `Node.js 24 LTS`, Pure ESM TypeScript (`module: NodeNext`), `NestJS 12`, `Prisma 7`, `PostgreSQL 18.7`, `Redis 8`, `Temporal`, and `Next.js 16` + `Tailwind CSS v4`.

## Non-Negotiable Workflow & Laws

1. **Read [`specs/CONSTITUTION.md`](./specs/CONSTITUTION.md) and [`specs/ROADMAP.md`](./specs/ROADMAP.md)** before implementing features. No feature code may be added without an `approved` spec under `specs/features/FXXX-*.md`.
2. **Dual-License Boundary:** `apps/*` and `libraries/*` are `AGPL-3.0`; `sdks/*` are `MIT`. Never import `apps/*` or `libraries/server/*` from `sdks/*`.
3. **Pure ESM Imports:** Relative TypeScript imports inside `libraries/*` and `apps/{backend,orchestrator,commands}` must use explicit `.js` extensions (`NodeNext`).
4. **Zero-Fork Self-Host Parity:** Product features never gate behind paywalls when `BILLING_ENABLED !== "true"`.
5. **No Secrets in VCS:** Never commit real/test keys in `.env.example`, Compose files, or tests.

## Essential Commands

```bash
bash .agents/setup-env.sh # Bootstrap Node 24, native pnpm, Docker PG 18.7/Redis 8/Temporal & .env
pnpm install              # Install all workspace packages (syncs lefthook git hooks locally)
pnpm run db:generate      # Generate Prisma 7 client (no live DB required)
pnpm run db:migrate       # Create/apply Prisma migration in dev
pnpm run repo:check       # AST Prisma select check, dual-license metadata, ROADMAP↔spec sync
pnpm run lint             # ESLint across monorepo (MIT boundary, thin controllers, zero raw SQL, sandbox)
pnpm run format:check     # Prettier formatting verification across code & config files
pnpm run typecheck        # Strict TypeScript check across all workspaces
pnpm run test             # Vitest unit suite across all workspaces (no live DB required)
pnpm run test:e2e         # Parallel workspace-isolated live E2E tests (PG 18.7 + Redis 8 + Temporal)
pnpm run test:e2e:browser # Playwright Chromium E2E suite against live backend + Next.js frontend
pnpm run build            # Build libraries, apps (incl. Next.js & workflow bundle), and MIT SDKs
pnpm run verify           # Full gate: repo:check + lint + format:check + turbo(typecheck, test, build)
pnpm run config:check     # Validate runtime environment via ConfigurationChecker
```

## Monorepo Map

- `apps/backend` — Thin NestJS 12 HTTP API, Public v1, `.well-known`, MCP (Temporal client-only)
- `apps/orchestrator` — Dedicated NestJS 12 Temporal worker service (DI activities)
- `apps/frontend` — Next.js 16 App Router + Tailwind v4 + SWR + SSR `VariableContext`
- `apps/commands` — NestJS 12 operational & migration CLI (`config:check`, importers)
- `libraries/server` — Shared Prisma 7 repositories, domain services, providers, rendering, OBv3
- `libraries/helpers` — Pure zero-framework utilities & `ConfigurationChecker`
- `libraries/react-shared` — Owned native UI primitives (zero third-party UI kits), SWR & `VariableContext`
- `sdks/*` — MIT-licensed public packages (`@credify/sdk`, `@credify/cli`, `@credify/react-verify`, `@credify/react-certificate`)
