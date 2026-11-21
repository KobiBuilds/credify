---
name: spec-implement
description: >-
  Executes an approved FXXX feature specification end-to-end across schema,
  libraries/server, apps/backend, apps/orchestrator, apps/frontend, and sdks.
  Use when implementing an approved spec from specs/features/.
---

# Spec Implementation Workflow

1. Open the target `specs/features/FXXX-*.md` and verify its frontmatter has `status: approved` (or `in-progress`). If `draft` or `planned`, stop and run `spec-author` first.
2. Check [`specs/CONSTITUTION.md`](../../../specs/CONSTITUTION.md) and verify all `depends_on` specs are already `verified`.
3. Update `status: in-progress` in the spec file and `specs/ROADMAP.md`.
4. Implement in strict vertical slice order:
   1. **Schema & Migrations** (`libraries/server/src/database/prisma/schema.prisma`, run `prisma migrate dev` + `pnpm run db:generate`).
   2. **Shared Core (`libraries/server` & `libraries/helpers`)**: DTOs → Repository (with explicit `select`) → Service → Provider adapters + Vitest unit specs.
   3. **Workers (`apps/orchestrator`)**: Versioned workflow (`.v1.ts`) + DI activity class (storage keys only, zero binaries).
   4. **HTTP Transport (`apps/backend`)**: Thin controller with guards/versioning/Swagger decorators + tests.
   5. **Frontend / SDKs (`apps/frontend`, `libraries/react-shared`, `sdks/*`)**: Native UI primitives, SWR hooks, `useVariables()`, and MIT SDK exports.
5. Execute every command in the spec's `Verification Plan` and confirm every `AC-*` criterion passes, adding co-located live integration/E2E coverage (`libraries/server/test/integration/*.int.spec.ts` or `apps/backend/test/e2e/*.e2e.spec.ts`) whenever the feature touches Prisma schema/migrations, Redis, HTTP endpoints, or workers (see `specs/adrs/ADR-007-qa-automation-and-e2e-testing.md`).
6. Run `pnpm run verify` (`lint`, `typecheck`, `test`, `build`) and, when applicable, `pnpm run test:e2e` against a `*_test` PostgreSQL 18.7 + Redis 8 stack. Keep the spec and `specs/ROADMAP.md` at `status: in-progress` while opening the PR; promote to `status: verified` only after independent `spec-review` (Mode B) and QA verification pass.
