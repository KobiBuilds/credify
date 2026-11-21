---
id: FXXX
title: Short Descriptive Feature Title
milestone: M0
wedge: Core # Core | W1 | W2 | W3 | Cloud
license_zone: AGPL-3.0 # AGPL-3.0 | MIT | AGPL-3.0 + MIT
status: draft # planned | draft | approved | in-progress | verified
depends_on: []
---

# FXXX — Title

## 1. Objective & Market Link
Why this feature exists, which market research gap or core architectural pattern it implements, and what concrete user/operator outcome it unlocks.

## 2. Explicit Non-Goals
List everything intentionally deferred out of this spec to keep execution tight and predictable.

## 3. Data Model & Migrations
- Exact Prisma 7 models, fields, constraints, indexes, and enum changes (or `None`).
- Explicitly note which fields are encrypted at rest and which must be omitted via repository `select` projections.

## 4. Interfaces, Contracts & Endpoints
- Backend routes (`method`, `path`, guards, headers, status codes, DTO fields).
- Provider TypeScript interfaces or Temporal workflow/activity contracts.
- Frontend routes, SWR hooks, and UI surfaces.

## 5. Security, Multi-Tenancy & Edge Cases
- Tenant isolation checks (`organizationId` scoping).
- Rate limiting, idempotency, secret redaction, input sanitization, and failure handling.

## 6. Acceptance Criteria
- `AC-1`: Concrete, observable, binary assertion.
- `AC-2`: ...

## 7. Verification Plan
Exact commands and assertions that must pass before marking this spec `verified` (include `pnpm run test:e2e` whenever touching Prisma schema/migrations, Redis, HTTP endpoints, or workers per `ADR-007`):
```bash
pnpm --filter ... test
pnpm run verify
pnpm run test:e2e
```
