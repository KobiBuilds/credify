---
name: new-domain-module
description: Scaffolds a new backend domain module following Credify's three-layer pattern across libraries/server and apps/backend. Use when adding a new database-backed entity or API resource.
---
# New Domain Module Checklist

1. Confirm the active `approved` spec under `specs/features/` covers the new domain entity.
2. In `libraries/server/src/`:
   - Add Prisma model + named SQL migration via the `prisma-migration-safe` skill.
   - Create `dtos/<domain>/*.dto.ts` using `class-validator` decorators with explicit error messages. Share pure zero-dependency response/contract interfaces in `@credify/helpers` when consumed by `apps/frontend` or `apps/orchestrator` (`ADR-008`).
   - Create `database/repositories/<domain>.repository.ts` wrapping `PrismaService`. Use explicit `select` projections on all secret-bearing models (`pnpm run repo:check` enforces Law #4) and filter `deletedAt: null` cleanly.
   - Create `domains/<domain>/<domain>.service.ts` implementing multi-tenant `organizationId` enforcement (`@Injectable()`). Never read `process.env.*_PROVIDER` inside domain services (Law #9).
   - Export repository and service from `libraries/server/src/server.module.ts` and `src/index.ts` (never re-export internal secret-bearing credential/Stripe-ID types from `src/index.ts`).
3. In `apps/backend/src/api/`:
   - Create a thin `<domain>.controller.ts` using `@UseGuards(...)`, `@GetOrgId()`, and typed DTOs. Delegate immediately to the service in `@credify/server` — ESLint blocks importing `PrismaService` or `*Repository` in controllers. *(OpenAPI `@ApiTags`/`@ApiOperation` decorators are introduced on `/api/v1/*` in `F008` per `ADR-008`.)*
4. Add Vitest unit tests (`<domain>.service.spec.ts` and controller spec) testing tenant isolation and validation, plus co-located live-stack integration/E2E coverage (`libraries/server/test/integration/*.int.spec.ts` or `apps/backend/test/e2e/*.e2e.spec.ts`) per `ADR-007`.
5. Verify with `pnpm run verify` and `pnpm run test:e2e`.
