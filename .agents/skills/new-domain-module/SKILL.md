---
name: new-domain-module
description: >-
  Scaffolds a new backend domain module following Credify's Postiz-inspired
  three-layer pattern across libraries/server and apps/backend. Use when adding
  a new database-backed entity or API resource.
---

# New Domain Module Checklist

1. Confirm the active spec under `specs/features/` covers the new domain entity.
2. In `libraries/server/src/`:
   - Add Prisma model + migration via `prisma-migration-safe` skill.
   - Create `dtos/<domain>/*.dto.ts` using `class-validator` decorators with explicit error messages.
   - Create `database/repositories/<domain>.repository.ts` wrapping `PrismaService`. Use explicit `select` objects on any sensitive columns and filter `deletedAt: null` cleanly.
   - Create `domains/<domain>/<domain>.service.ts` implementing multi-tenant `organizationId` enforcement (`@Injectable()`).
   - Export repository and service from `libraries/server/src/server.module.ts` and `src/index.ts`.
3. In `apps/backend/src/api/` (and/or `public-api/v1/`):
   - Create a thin `<domain>.controller.ts` using `@UseGuards(...)`, `@GetOrgId()`, `@ApiTags()`, and `@ApiOperation()`. Delegate immediately to the service in `@credify/server`.
4. Add Vitest unit tests (`<domain>.service.spec.ts` and controller spec) testing tenant isolation and validation.
5. Verify with `pnpm run lint && pnpm run typecheck && pnpm run test`.
