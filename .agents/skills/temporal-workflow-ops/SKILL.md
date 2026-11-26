---
name: temporal-workflow-ops
description: Creates or versions durable Temporal workflows and NestJS DI activities in apps/orchestrator while enforcing determinism and zero-binary payload rules. Use when editing workflows, activities, or Temporal task queues.
---
# Temporal Workflow & Activity Rules

1. **Before editing existing workflows/activities:** Check `git status` and git history. If a workflow file (`*.v1.ts`) or activity parameter signature is already deployed on `main`, **never mutate it in place** — create `*.v2.ts` and a new activity method instead (`CONSTITUTION.md` Law #7).
2. **Workflow Determinism (`apps/orchestrator/src/workflows/`):**
   - Never import Node I/O, `fs`, `crypto`, `PrismaService`, `@credify/server`, runtime `@credify/helpers`, `process.env`, `Math.random()`, or `fetch()` in workflow files (mechanically enforced by `eslint.config.mjs`).
   - Use `@temporalio/workflow` (`proxyActivities`, `executeChild`, `uuid4`, `sleep`) and import activity or shared contract types strictly with `import type`.
3. **DI Activities (`apps/orchestrator/src/activities/`):**
   - Implement as NestJS `@Injectable()` classes registered in `apps/orchestrator/src/app.module.ts`.
   - Inject `@credify/server` services (`StorageService`, `EmailService`, `CredentialStandardManager`, repositories). Never construct `new PrismaClient()`.
   - Bind activity methods with `.bind(this.<activitiesInstance>)` when registering `Worker.create({ activities })` in `TemporalWorkerService` so NestJS DI `this` context is preserved.
4. **Zero-Binary Payloads:** Write rendered PDF/PNG/SVG buffers to `StorageService` inside the activity and pass only `{ pdfKey, pngKey, svgKey }` strings back to the workflow (`TemporalClientService` rejects binary views and `> 64 KB` inputs up front).
5. **Queue Routing & Rate Limits:** Route rendering to `render`, outbound email to rate-limited `email`, and outbound webhooks to `webhooks`.
6. **Verify:** Run `pnpm run verify`, `pnpm --filter @credify/orchestrator run test:e2e`, and `pnpm run temporal:ping` against a live PG 18.7 + Temporal stack.
