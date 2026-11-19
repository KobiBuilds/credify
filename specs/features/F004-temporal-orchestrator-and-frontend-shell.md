---
id: F004
title: Dedicated Temporal Orchestrator (DI Workers, Postgres 18) & Frontend App Shell (Tailwind v4, SWR, VariableContext)
milestone: M0
wedge: Core
license_zone: AGPL-3.0
status: draft
depends_on: [F003]
---

# F004 — Dedicated `apps/orchestrator` & `apps/frontend` App Shell

## 1. Objective & Market Link
Wire the two runtime pillars of Postiz's production architecture into Credify v2:
1. Extract Temporal execution from the HTTP API into `apps/orchestrator` with full NestJS 12 DI, rate-limited task queues (`main`, `render`, `email`, `webhooks`), and PostgreSQL-backed Temporal visibility (no Elasticsearch).
2. Build the `apps/frontend` authenticated dashboard shell on Next.js 16 + Tailwind CSS v4 + SWR + owned native UI components (`libraries/react-shared`), driven by SSR `VariableContext`.

## 2. Explicit Non-Goals
- Actual credential signing/rendering activities (`F005`–`F007`).
- Custom CNAME tenant middleware (`F009`).

## 3. Data Model & Migrations
None (uses `F002`–`F003` tables).

## 4. Interfaces, Contracts & Endpoints
- **`libraries/server/src/temporal/`**:
  - `TemporalModule.register({ isWorkers, workflowsPath, activityClasses })` supporting `TEMPORAL_ADDRESS`, `TEMPORAL_NAMESPACE`, `TEMPORAL_TLS`, `TEMPORAL_API_KEY`.
  - Task queues: `main` (workflows), `render` (bounded CPU concurrency), `email` (maxTaskQueueActivitiesPerSecond rate limit), `webhooks` (exponential retry).
- **`apps/orchestrator`**:
  - Boots NestJS 12 standalone worker context + `GET /health` probe; zero direct `new PrismaClient()` calls inside activities.
- **`libraries/react-shared`**:
  - Native UI components (`Button`, `Input`, `Select`, `Dialog`, `Toast`, `Badge`, `DataTable`), `apiFetch` wrapper injecting `x-credify-org` & `Credify-Version`, and strict 1-endpoint-per-hook SWR wrappers.
- **`apps/frontend`**:
  - Authenticated `(dashboard)` layout with org/workspace switcher, theme toggle (light/dark), and navigation shell (`Templates`, `Credentials`, `Batch Issue`, `Domains`, `Webhooks`, `API Keys`, `Team`, `Billing`).

## 5. Security, Multi-Tenancy & Edge Cases
- `apps/backend` imports `TemporalModule.register({ isWorkers: false })` so HTTP pods never run worker threads.
- Frontend never reads `process.env.NEXT_PUBLIC_*` inside client components (always `useVariables()`).

## 6. Acceptance Criteria
- `AC-1`: `apps/orchestrator` connects to Temporal using Postgres 18 persistence (`init-temporal-db.sh`) and completes a smoke ping workflow using DI-injected `PrismaService`.
- `AC-2`: `apps/backend` starts workflows via `TemporalClientService` without starting any worker pool.
- `AC-3`: `apps/frontend` renders login, org onboarding, and dashboard shell using zero third-party UI component libraries and passing `VariableContext` from SSR.

## 7. Verification Plan
```bash
docker compose up -d postgres redis temporal-db-init temporal
pnpm run verify
```
