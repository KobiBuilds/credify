# `apps/orchestrator` Rules

`apps/orchestrator` runs durable Temporal workflows and NestJS 12 DI-injected activity workers (`main`, `render`, `email`, `webhooks`).

## Mandatory Rules

1. **Temporal Determinism:** Code in `src/workflows/**` runs in Temporal's deterministic sandbox. Never import Node I/O, `fs`, `crypto.randomBytes`, `Date.now()`, or `@credify/server` DB clients inside workflow files—use Temporal SDK APIs (`uuid4`, `sleep`, `proxyActivities`).
2. **Immutable Deployed Workflows & Activities:** Never alter the deterministic control flow of a deployed workflow or modify existing activity parameter signatures in place. Create a new versioned workflow file (e.g., `issue-credential.v2.ts`) and new activity method instead.
3. **Full NestJS DI in Activities:** Activity classes in `src/activities/**` are standard NestJS `@Injectable()` providers injecting services from `@credify/server`. Never instantiate `new PrismaClient()` or `new ConfigService()` manually.
4. **Zero-Binary Temporal Payloads:** Never pass PDF, PNG, or SVG `Buffer`s or Base64 strings through workflow arguments or activity return values. Render activities must upload artifacts directly via `StorageService` and return only storage keys/URLs.
5. **Rate-Limited Task Queues:** Route email dispatch and burst PDF/SVG rendering to dedicated concurrency/rate-limited queues so 5,000-credential graduations cannot exhaust APIs or worker memory.
