---
name: spec-implement
description: Executes an approved FXXX feature specification end-to-end across schema, libraries/server, apps/backend, apps/orchestrator, apps/frontend, and sdks. Use when implementing an approved spec from specs/features/.
---
# Spec Implementation Workflow

1. Open the target `specs/features/FXXX-*.md` and verify its frontmatter has `status: approved` (or `in-progress`). If `draft` or `planned`, stop and run `spec-author` (including Mode A review) first.
2. Check [`specs/CONSTITUTION.md`](../../../specs/CONSTITUTION.md) and verify all `depends_on` specs are already `verified`.
3. Update `status: in-progress` in both the spec file and `specs/ROADMAP.md`.
4. Implement in strict vertical slice order:
   1. **Schema & Migrations** (`libraries/server/src/database/prisma/schema.prisma`, run `prisma migrate dev` + `pnpm run db:generate`).
   2. **Shared Contracts & Core (`libraries/helpers` & `libraries/server`)**: Pure AGPL contract types/constants in `@credify/helpers` (`ADR-008`) → DTOs → Repository (with explicit `select`) → Service → Provider adapters + Vitest unit specs.
   3. **Workers (`apps/orchestrator`)**: Versioned workflow (`.v1.ts`) + DI activity class (storage keys only, zero binaries, `.bind()` registration).
   4. **HTTP Transport (`apps/backend`)**: Thin controller with guards/versioning/DTO validation + tests (never import `PrismaService` or repositories).
   5. **Frontend / SDKs (`apps/frontend`, `libraries/react-shared`, `sdks/*`)**: Follow `frontend-ui-surface` skill for native UI primitives, SWR hooks, `useVariables()`, RBAC/self-host parity, and MIT SDK exports.
5. Execute every command in the spec's `Verification Plan` and confirm every `AC-*` criterion passes, adding co-located live integration/E2E coverage (`libraries/server/test/integration/*.int.spec.ts`, `apps/backend/test/e2e/*.e2e.spec.ts`, `apps/orchestrator/test/e2e/*.e2e.spec.ts`, and `apps/frontend/test/e2e/*.e2e.spec.ts` when UI is touched) per `ADR-007` and `ADR-008`.
6. Run `pnpm run verify` (`repo:check`, `lint`, `format:check`, `typecheck`, `test`, `build`), `pnpm run test:e2e` (isolated per-workspace schemas + live Redis), and `pnpm run test:e2e:browser` (when frontend/shared UI changed).
7. **Mandatory Independent Pre-PR Gate (`ADR-008`):** Invoke an independent read-only `spec-review` (**Mode B**) subagent against the branch diff. Once it returns `APPROVE` (or all findings are resolved and re-verified), promote the spec and `specs/ROADMAP.md` to `status: verified` cleanly before opening/finalizing the PR.
