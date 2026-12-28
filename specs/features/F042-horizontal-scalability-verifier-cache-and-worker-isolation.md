---
id: F042
title: Horizontal Scalability Readiness — Verifier Content-Addressed Cache, Portal Edge Caching, Shared Redis Pooling, Orchestrator Task-Queue Isolation & Batch Enqueue Streamlining
milestone: M11
wedge: Core / Cloud
license_zone: AGPL-3.0
status: verified
depends_on: [F008, F011, F013, F019, F022, F026, F031, F032, F035, F039, F040]
---

# F042 — Horizontal Scalability Readiness: Verifier Content-Addressed Cache, Portal Edge Caching, Shared Redis Pooling, Orchestrator Task-Queue Isolation & Batch Enqueue Streamlining

## 1. Objective & Market Link

Eliminate the verified single-pod CPU, event-loop, connection fan-out, and worker-coupling bottlenecks observed under live concurrent k6 stress testing (`1,080` requests, `0.00%` errors, `backend` pegged at `52.1%` CPU on ~10 RPS of `portal`/`verify`, Temporal replay stalled at `5.4s` alongside heavy rendering) so Credify scales horizontally and efficiently across multi-replica Kubernetes (GKE Autopilot / multi-host compute) while also running leanly on Stage 1 single-VM deployments:

1. **Bounded Content-Addressed L1 Verification Cache (`VerifierService`):** Memoize pure mathematical cryptographic proof verification results and verified decoded `BitstringStatusListCredential` bitstrings via a record-then-revalidate key-resolution proxy keyed by `sha256` of exact canonical signed bytes, cutting repeat `portal`/`verify` CPU (`jsonld.canonize`) by ~85–90% while preserving **`0 ms` revocation staleness** on `POST /api/verify`, `GET /api/public/credentials/:id`, and SSR portal renders, plus live temporal (`validFrom`/`validUntil`) and live key-revocation checks on every call.
2. **Public Portal HTTP Edge Caching (`PublicPortalController`):** Emit status-aware `Cache-Control` (`public, max-age=15, stale-while-revalidate=30` — bounded `<= 45s` edge staleness — for active valid live credentials; `public, max-age=5, must-revalidate` for contained/invalid/test credentials; eager `no-store` for `451` quarantined / `404` / error paths) plus deterministic weak `ETag` (`304 Not Modified`) and CORS `If-None-Match` / `ETag` support on `GET /api/public/portal/credentials/:id` (keeping `Vary: Host, X-Credify-Portal-Host`), while keeping `GET /api/public/portal/host-context` at `Cache-Control: private, max-age=15` with unconditional `Vary: Origin, Host, X-Credify-Portal-Host` so dynamic CORS never poisons shared CDN caches.
3. **Orchestrator Task-Queue Pool Isolation (`TEMPORAL_ENABLED_QUEUES`):** Allow `apps/orchestrator` to run any non-empty subset of `{main,render,email,webhooks}` (defaulting to all 4 for single-container Stage 1 & self-hosted parity) via a shared `@credify/helpers` parser (`parseTemporalEnabledQueues`) so Kubernetes can deploy independently scaled `render` (CPU/RAM-heavy Resvg/Sharp) vs `main,email,webhooks` worker Deployments, with queue-scoped `/health/ready` readiness (`enabledQueues`) and `main`-only Temporal Schedule registration.
4. **Shared `RedisClientService` (10 Connections/Pod → 2 Connections/Pod):** Consolidate the 10 per-pod `ioredis` connections duplicated across 8 services in `libraries/server` into a single NestJS singleton providing 1 eagerly-connecting shared command client and 1 shared multiplexed Pub/Sub subscriber client (with serialized ref-counted subscribe/unsubscribe, reconnect re-subscription, and single-owner `OnModuleDestroy` shutdown), preventing Redis connection exhaustion across horizontally scaled pods.
5. **Batch Enqueue Round-Trip Streamlining (`B2bCredentialsService` & `IssuanceBatchRepository`):** Streamline `issueBatchV1` (and `enqueuePreparedBatchV2`) by deterministically parallelizing independent preflight checks (`Promise.allSettled` with strict error precedence) and persisting deterministic `temporalWorkflowId` (`buildIssueBatchWorkflowId(batchId)`) upfront on `IssuanceBatchRepository.create` and `AsyncJobsService.createJob`, eliminating redundant post-dispatch DB update round-trips while preserving `F040` fail-closed dispatch cleanup.

---

## 2. Explicit Non-Goals

- Adding Prisma schema changes or database migrations (zero schema changes required).
- Caching decrypted private signing keys in RAM (private key zeroization in `GcpKmsProvider` and `createLocalPemCredentialSigner` remains strictly untouched).
- Introducing a Redis L2 verification cache or third-party external cache library (pure content-addressed L1 LRU is deterministic, zero-network-hop, and naturally consistent across all replicas).
- Adding PgBouncer, Kubernetes Helm charts, or Stage 2/3 Terraform modules inside public `KobiBuilds/credify` (infrastructure manifests belong exclusively in private infra repositories per `CONSTITUTION.md` and `ADR-009`).
- Changing any public REST or B2B `/api/v1/*` JSON response schema or OpenAPI 3.1 contract.

---

## 3. Data Model & Migrations

None. Reuses existing `IssuedCredential`, `StatusList`, `IssuanceBatch`, `AsyncJob`, and `Organization` tables with explicit Prisma `select` projections (`CONSTITUTION.md` Law #4). `IssuanceBatchRepository.create` extends its TypeScript input type to accept existing nullable column `temporalWorkflowId?: string | null`.

---

## 4. Interfaces, Contracts & Technical Design

### 4.1 Bounded Content-Addressed L1 Verification Cache (`VerifierService`)
- **Files:**
  - `libraries/server/src/domains/verifier/verification-lru-cache.util.ts` (new zero-dependency bounded TTL LRU cache + deterministic canonical JSON serializer helper `canonicalizeForCacheKey`)
  - `libraries/server/src/domains/credentials/bitstring.util.ts` (add buffer-backed `getBitstringStatusValueFromBuffer(bytes: Uint8Array, statusIndex: number, statusSize?: number): number`)
  - `libraries/server/src/domains/verifier/verifier.service.ts`
  - `libraries/helpers/src/configuration/configuration.checker.ts` & `.env.example`
- **Configuration (validated in `ConfigurationChecker` when non-empty; empty `""` treated identically to unset):**
  - `VERIFIER_CACHE_ENABLED`: `"true"` (default) or `"false"` — evaluated **dynamically per call** (`process.env.VERIFIER_CACHE_ENABLED?.trim() !== "false"`) so runtime/test toggles take effect immediately.
  - `VERIFIER_PROOF_CACHE_MAX`: positive integer `1..10000`, default `512` (read at cache initialization, overridable via test helper).
  - `VERIFIER_STATUS_LIST_CACHE_MAX`: positive integer `1..4096`, default `256`.
  - `VERIFIER_CACHE_TTL_MS`: positive integer `1000..3600000`, default `300000` (5 minutes).
- **`VerifyCredentialOptions` extension:** Add optional `skipCache?: boolean` (defaults to `false`).
- **Record-Then-Revalidate Proxy Pattern (Zero Law #9 Provider Duplication, Zero Duplicate Fetches on Miss):**
  - Both caches are keyed solely by deterministic canonical content hash (no pre-parsing of cryptosuite/JWS key headers inside `VerifierService`):
    1. **Proof Cache Key:** `sha256("proof\0" + provider.id + "\0" + canonicalInput)`, where `canonicalInput` is `canonicalizeForCacheKey(credential)` for JSON-LD objects or `credential.trim()` for compact VC-JWT strings.
    2. **Status-List Cache Key:** `sha256("stl\0" + input.statusListUrl + "\0" + input.expectedPurpose + "\0" + canonicalRawList)`.
  - **Per-call recording + memoized key-resolution proxy:**
    - On **cache miss**: wrap `resolvePublicKey` (which delegates to `VerificationKeyResolverService.resolvePublicKey`) in a per-call recording proxy capturing every `{ ref: VerificationKeyReference, vm: ResolvedVerificationMethod | null }` queried during `provider.verifyProof(...)` (or status-list signature verification). Cache the entry **only** when:
      - `signatureValid === true`,
      - at least 1 key was resolved (`recorded.length > 0`), and
      - every resolved `vm` is non-null and has `vm.revoked !== true`.
    - Compute `keyMaterialFingerprint = sha256(canonicalizeForCacheKey(recorded.map(r => ({ id: r.vm.id, controller: r.vm.controller, publicKeyMultibase: r.vm.publicKeyMultibase ?? null, publicKeyJwk: r.vm.publicKeyJwk ?? null, revoked: false }))))` and persist `{ recordedKeyRefs, keyMaterialFingerprint, ... }` in the LRU.
    - On **cache hit**: re-resolve each `ref` in `recordedKeyRefs` live via `resolvePublicKey(ref)` (preserving exact `verificationMethodId`, `issuerId`, `inlineJwk`, `expectedAlg`, and `timeoutMs`), memoizing those live results in a per-call lookup map. Verify every live `vm` is non-null and `vm.revoked !== true`, compute the live `keyMaterialFingerprint`, and accept the cache hit **if and only if** `liveFingerprint === cached.keyMaterialFingerprint`.
    - On fingerprint mismatch or revoked/missing live key: delete the stale LRU entry and fall through to full verification reusing the per-call memoized `resolvePublicKey` (zero duplicate HTTP/DB key fetches).
  - **Credential Proof Cache Details:**
    - Cached value stores immutable cryptographic proof metadata (`standardType`, `issuerDid`, `cryptosuite`, `verificationMethodId`, `proofFormat`, `checks`, `selectiveDisclosure`), **never** storing temporal flags (`expired`, `notYetValid`) or status-list outcomes.
    - On cache hit, return deep-cloned `checks` and `selectiveDisclosure` arrays/objects (preventing cross-call mutation), while **always** evaluating temporal windows (`validFrom`/`issuanceDate`/`validUntil`/`expirationDate`), status-list bits, recipient-identifier matching, and refresh checks live against current time/state.
    - `attemptSingleRefresh` (`verifier.service.ts`) uses the identical cached proof helper (respecting `options?.skipCache`).
  - **Status-List Signature & Decoded Bitstring Cache Details:**
    - Executed inside `resolveAndVerifyStatusList` after `resolveStatusListDocument(input.statusListUrl, input.fetchTimeoutMs)` returns `{ rawList, localStatusListId }`.
    - On miss: after verifying the status-list signature (VC-JWT, EdDSA, `ecdsa-rdfc-2019`, or dual fallback), checking `id`, `BitstringStatusListCredential` type, validity window, and `statusPurpose`, eagerly call `decodeBitstringToBuffer(encodedList)` **before** inserting into the LRU (failing closed on invalid multibase/corrupt gzip/gzip-bomb `>1 MB` without poisoning the cache).
    - Cached value: `{ decodedBitstring: Uint8Array, listStartMs: number | null, listEndMs: number | null, listStartRaw: string | null, listEndRaw: string | null, localStatusListId: string | null, recordedKeyRefs, keyMaterialFingerprint }`.
    - On hit (after live key-fingerprint revalidation): re-evaluate `listStartMs` (`now < listStartMs`, formatting error with `listStartRaw`) and `listEndMs` (`now >= listEndMs`, formatting error with `listEndRaw`) live against `Date.now()`, then read the bit at `statusListIndex` in `O(1)` via `getBitstringStatusValueFromBuffer(cached.decodedBitstring, statusListIndex, statusSize)`.
  - **Observability & Test Hooks:** Expose read-only `getVerificationCacheStats(): { proofHits: number; proofMisses: number; statusListHits: number; statusListMisses: number; proofSize: number; statusListSize: number }` and `clearVerificationCachesForTesting(): void` on `VerifierService` so unit/integration tests can deterministically verify cache hits, revocations, key rotations, and bounded eviction across all proof suites (`EdDSA`, `ecdsa-sd-2023`, `ecdsa-rdfc-2019`, `VC-JWT`).

### 4.2 Public Portal Edge Caching & CORS (`PublicPortalController`, `app.bootstrap.ts`)
- **Files:**
  - `apps/backend/src/api/portal/public-portal.controller.ts`
  - `apps/backend/src/app.bootstrap.ts`
- **`GET /api/public/portal/credentials/:id`:**
  - At handler entry (before `await`ing `publicPortalService`), set:
    - `res.vary("Host").vary("X-Credify-Portal-Host")`
    - `res.setHeader("Cache-Control", "no-store")` (fail-safe default covering `PortalQuarantinedException (451)`, `NotFoundException (404)`, `403`, and `5xx` errors handled by `ObservabilityExceptionFilter`).
  - After `result = await this.publicPortalService.getPortalCredential(id, effectiveHost)` resolves:
    - `PublicPortalCredentialDto` contains strictly deterministic public fields (no volatile per-request timestamps, no auth/cookie state, no expiring signed URLs).
    - Compute deterministic weak `ETag`: `W/"${sha256(JSON.stringify(result)).slice(0, 16)}"`.
    - Overwrite `Cache-Control` based on credential status + live verification:
      - If `result.credential.effectiveStatus === "ACTIVE" && result.verification.valid && !result.credential.isTest`: `public, max-age=15, stale-while-revalidate=30`
      - Otherwise (`REVOKED`, `SUSPENDED`, `NOT_YET_VALID`, `EXPIRED`, invalid verification, or `isTest`): `public, max-age=5, must-revalidate`
    - Always set `res.setHeader("ETag", etag)`.
    - If request `If-None-Match` header matches `etag` per RFC 9110 §13.1.2 (supporting comma-separated tags, weak comparison stripping `W/`, and `*`): set `res.status(HttpStatus.NOT_MODIFIED)` and return `undefined` (handler return type `Promise<PublicPortalCredentialDto | void>` with `@Res({ passthrough: true })`, preserving `ETag`, `Cache-Control`, and `Vary` headers per RFC 9110 §15.4.5).
- **CORS Update (`apps/backend/src/app.bootstrap.ts`):**
  - Add `"If-None-Match"` to `COOKIE_FREE_CORS_ALLOWED_HEADERS` and `"ETag"` to `COOKIE_FREE_CORS_EXPOSED_HEADERS` so cross-origin consumers (e.g., `@credify/react-verify`) can perform conditional `304` revalidation on `/api/public/portal/credentials/:id`.
- **`GET /api/public/portal/host-context`:**
  - Because `/api/public/portal/host-context` uses dynamic reflected CORS (`Access-Control-Allow-Origin` + `Access-Control-Allow-Credentials: true` for platform origins, not `isCookieFreePublicCorsPath`), it MUST NOT emit `Cache-Control: public`.
  - At handler entry: set `res.vary("Origin").vary("Host").vary("X-Credify-Portal-Host")` and `res.setHeader("Cache-Control", "no-store")`.
  - On `200 OK` resolution: overwrite with `res.setHeader("Cache-Control", "private, max-age=15")`.

### 4.3 Orchestrator Horizontal Task-Queue Pool Isolation (`TEMPORAL_ENABLED_QUEUES`)
- **Files:**
  - `libraries/helpers/src/configuration/temporal-queues.util.ts` (new pure shared parser `parseTemporalEnabledQueues(raw: string | undefined): TemporalQueueName[]`, exported from `@credify/helpers`)
  - `libraries/helpers/src/configuration/configuration.checker.ts` (validate `TEMPORAL_ENABLED_QUEUES` via `parseTemporalEnabledQueues`)
  - `apps/orchestrator/src/temporal-worker.service.ts`
  - `apps/orchestrator/src/health.controller.ts` & `apps/orchestrator/src/health.controller.spec.ts`
  - `.env.example`
- **Parsing & Fail-Closed Contract (`parseTemporalEnabledQueues`):**
  - Valid queue names: `["main", "render", "email", "webhooks"]`.
  - When `raw === undefined || raw.trim() === ""`: returns `["main", "render", "email", "webhooks"]`.
  - Splits on `,`, trims and lowercases each token; rejects any empty token (e.g., `"render,"`, `","`, `"main,,render"`) or unknown queue name (e.g., `"rendr"`, `"bogus"`) with a descriptive error; deduplicates preserving canonical order.
- **Worker Lifecycle & Health Snapshot:**
  - Parse `this.enabledQueues = parseTemporalEnabledQueues(process.env.TEMPORAL_ENABLED_QUEUES)` synchronously in `TemporalWorkerService`'s constructor so invalid config fails closed immediately at boot and `getHealthSnapshot()` reports accurate `"DISABLED"` states even prior to `onModuleInit()`.
  - Only load `resolveWorkflowOptions()` and OTel workflow exporter sink when `enabledQueues` includes `"main"`.
  - Create only enabled `Worker` instances; in the `if (this.shuttingDown)` guard immediately after `Promise.all(workerPromises)`, iterate only created workers (`createdEntries.map(([, w]) => w.shutdown())`).
  - `OrchestratorHealthSnapshot`:
    - Add `enabledQueues: TemporalTaskQueue[]`.
    - `queues: Record<TemporalTaskQueue, string>` preserves all 4 keys, reporting `"DISABLED"` for queues not in `enabledQueues`.
    - Readiness (`status: "ok"`): `connected === true` AND every queue in `enabledQueues` is `"RUNNING"` (and none of `enabledQueues` is `"FAILED"` or `"STOPPED"`).
  - Forward `enabledQueues: snapshot.enabledQueues` inside `temporal` in `apps/orchestrator/src/health.controller.ts` (`/health/ready`).
  - Register `ensureMaintenanceCleanupSchedule` and `ensureBillingMeterSchedules` **only when `enabledQueues` includes `"main"`**.

### 4.4 Shared `RedisClientService` (10 Connections/Pod → 2 Connections/Pod)
- **Files:**
  - `libraries/server/src/common/redis-client.service.ts` (new NestJS injectable singleton registered & exported from `ServerModule` and `libraries/server/src/index.ts`)
  - Consumers refactored to inject `@Optional() private readonly redisClientService?: RedisClientService`:
    1. `libraries/server/src/domains/auth/rate-limiter.service.ts`
    2. `libraries/server/src/domains/mail/email-velocity-ramp.service.ts`
    3. `libraries/server/src/domains/b2b/idempotency.service.ts`
    4. `libraries/server/src/domains/lms/lms-connector.service.ts`
    5. `libraries/server/src/domains/domains/domains-resolver.adapter.ts`
    6. `libraries/server/src/domains/analytics/analytics.service.ts`
    7. `libraries/server/src/domains/jobs/async-jobs.service.ts`
    8. `libraries/server/src/domains/mcp/mcp-session.service.ts`
- **Command Client Contract:**
  - `shouldUseRedis()`: returns `Boolean(process.env.REDIS_URL?.trim()) && !(process.env.NODE_ENV === "test" && process.env.FORCE_REDIS_IN_TESTS !== "true")`.
  - When `shouldUseRedis()` is true at construction, lazily creates the singleton command client (`new Redis(redisUrl, { lazyConnect: true, enableOfflineQueue: false, maxRetriesPerRequest: 1, connectTimeout: 3_000, retryStrategy })`) and immediately initiates a non-blocking `void client.connect().catch(() => undefined)` (deduplicated) so `client.status` reaches `"ready"` at boot without blocking startup — ensuring `RateLimiterService.checkHealth()` and `/api/health/ready` pass identically to pre-F042 behavior.
  - Exposes `isEnabled(): boolean`, `getCommandClient(): Redis | null`, `isCommandReady(): boolean`, and `publish(channel: string, message: string): Promise<boolean>` (returning `false` cleanly when not ready or on publish error so callers trigger local fallback).
  - All 8 consumers check `isCommandReady()` (or `client && client.status === "ready"`) before issuing commands and **never** call `.connect()`, `.quit()`, or `.disconnect()` on the shared client. `DomainsResolverAdapter` guards `get`/`set`/`del` on `client.status === "ready"` to avoid spurious `WARN` spam during connect/reconnect. `RateLimiterService.setRedisClientForTesting(...)` remains preserved for existing unit tests.
- **Multiplexed Pub/Sub Subscriber Contract:**
  - Single lazy dedicated subscriber client (`new Redis(redisUrl, { lazyConnect: true, enableOfflineQueue: true, maxRetriesPerRequest: null, connectTimeout: 3_000, retryStrategy })`) with a deduplicated `subConnectPromise` so concurrent `subscribe()` calls never trigger `"Redis is already connecting"`.
  - Channel namespaces remain strictly non-overlapping (`credify:jobs:ws:*`, `credify:jobs:org:*`, `mcp:sse:*`).
  - `subscribe(channel: string, listener: (message: string) => void): Promise<{ subscribed: boolean; unsubscribe: () => Promise<void> }>`:
    - Atomically registers `listener` in `channelListeners.get(channel)` and serializes per-channel `SUBSCRIBE`/`UNSUBSCRIBE` operations via a per-channel promise chain (`channelOpChains`) so rapid `subscribe` → `unsubscribe` → `subscribe` cannot drop or orphan an active Redis channel subscription.
    - On subscriber `"ready"` reconnect events, automatically re-subscribes all channels currently present in `channelListeners` with `set.size > 0` (Memorystore Redis HA failover resilience).
    - Isolates thrown exceptions per listener inside `"message"` dispatch.
  - `McpSessionService` aligns with `AsyncJobsService`: always attaches a local `memoryEmitter` listener alongside Redis subscription and emits locally only when `redisClientService.publish(...)` returns `false`, guaranteeing zero message loss during transient Redis reconnects.
- **Single-Owner Shutdown:** Only `RedisClientService.onModuleDestroy()` calls `quit()` (with `disconnect()` fallback) on the command and subscriber clients. Individual consumer `onModuleDestroy()` hooks clean up only their local maps/emitters/unsubscribe callbacks.

### 4.5 Batch Enqueue Streamlining (`B2bCredentialsService` & `IssuanceBatchRepository`)
- **Files:**
  - `libraries/server/src/temporal/temporal.contracts.ts` (export `buildIssueBatchWorkflowId(batchId: string): string` returning `\`issue-batch:${batchId}\``)
  - `libraries/server/src/temporal/temporal-client.service.ts` (reuse `buildIssueBatchWorkflowId(input.batchId)`)
  - `libraries/server/src/database/repositories/issuance-batch.repository.ts` (extend `create(...)` input with optional `temporalWorkflowId?: string | null`)
  - `libraries/server/src/domains/b2b/b2b-credentials.service.ts`
- **Deterministic Preflight Order in `issueBatchV1`:**
  1. `await this.runtimeFlagsService?.assertFeatureEnabled("batch_ingestion_enabled")` (5s in-memory cached kill-switch; fails fast with `503 FEATURE_DISABLED` without hitting Postgres when disabled).
  2. Synchronous `const isTest = this.resolveIsTestFlag(dto.isTest, apiKeyMode)` and `if (!Array.isArray(dto.items))` guard (prevents `TypeError` on missing/non-array `dto.items`).
  3. Parallelize independent read-only quota/concurrency checks via `Promise.allSettled([batchSizeCheck, concurrentBatchesCheck])` and re-throw the first rejection in strict deterministic precedence order (`batchSizeCheck` before `concurrentBatchesCheck`), preserving exact `400`/`402`/`429` contract precedence.
- **Upfront Deterministic `temporalWorkflowId` (`issueBatchV1` and `enqueuePreparedBatchV2`):**
  - Compute `const workflowId = buildIssueBatchWorkflowId(batchId)` before DB persistence and pass `temporalWorkflowId: workflowId` directly into `batchRepository.create(...)` and `asyncJobsService.createJob(...)`.
  - Remove the two sequential post-dispatch `batchRepository.setWorkflowId` and `asyncJobsService.setWorkflowId` `UPDATE` round-trips on the happy path in both `issueBatchV1` and `enqueuePreparedBatchV2`.
  - On Temporal dispatch failure: existing `F040` catch block marks both `IssuanceBatch` and `AsyncJob` as `FAILED`, deletes staged storage items, refunds quota, and throws `503 ServiceUnavailableException` (retaining the deterministic `temporalWorkflowId` on the terminal `FAILED` row is safe because `FAILED` jobs cannot be cancelled and retries allocate a fresh `bat_*` ID).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Cryptographic & Revocation Freshness Boundary:**
  - `POST /api/verify`, `GET /api/public/credentials/:id`, and SSR portal renders (`apps/frontend/src/lib/portal-ssr.ts` via `INTERNAL_API_URL`) maintain **`0 ms` revocation staleness** because every revocation/suspension mutates `StatusList.encodedList` + `proofValue`, generating a brand-new `sha256` cache key immediately on every pod.
  - External browser/CDN requests to `GET /api/public/portal/credentials/:id` for previously `ACTIVE` live credentials have a bounded **`<= 45s` (`15s` fresh + `30s` SWR)** edge freshness window (while contained/invalid/test credentials use `max-age=5, must-revalidate`, and `451` quarantined portals always emit `Cache-Control: no-store`).
- **Key Rotation & Revocation Safety:** Because the record-then-revalidate proxy resolves the live verification method(s) on every cache hit and verifies `!vm.revoked` + `liveFingerprint === keyMaterialFingerprint`, rotating or revoking an issuer key immediately invalidates cached proofs/status lists signed by the removed key.
- **Cross-Tenant & CORS Cache Isolation:**
  - `GET /api/public/portal/credentials/:id` is strictly cookie-free (`Access-Control-Allow-Origin: *`, zero user-private state) with `Vary: Host, X-Credify-Portal-Host`.
  - `GET /api/public/portal/host-context` keeps `Cache-Control: private, max-age=15` and `Vary: Origin, Host, X-Credify-Portal-Host` so reflected dynamic CORS headers can never poison shared CDN caches.
- **Zero Private Key Caching & Dual-License Boundary:** Private keys remain strictly uncached and zeroized after every sign (`GcpKmsProvider`, `createLocalPemCredentialSigner`). All changes live strictly in `AGPL-3.0` (`libraries/helpers`, `libraries/server`, `apps/backend`, `apps/orchestrator`) with zero `sdks/*` boundary violations and zero self-host paywalls.
- **Multi-Pool `temporal:ping` Operational Note:** `systemPingWorkflowV1` probes all 4 queues (`main`, `render`, `email`, `webhooks`). Under split Kubernetes worker pools (e.g., `TEMPORAL_ENABLED_QUEUES=main,email,webhooks` + `TEMPORAL_ENABLED_QUEUES=render`), `pnpm run temporal:ping` succeeds as long as the union of running worker Deployments covers all 4 queues.

---

## 6. Acceptance Criteria

- **AC-1 (Verifier L1 Cache, Zero Revocation Staleness & Key Revalidation):**
  - Calling `VerifierService.verifyCredential` twice on an identical valid OBv3 Data Integrity (`eddsa-rdfc-2022` / `ecdsa-sd-2023`) or VC-JWT credential hits both the proof cache and status-list cache on the 2nd call (`getVerificationCacheStats()` confirms `proofHits === 1`, `statusListHits === 1`, and `provider.verifyProof` invoked once).
  - Revoking or suspending the credential mutates `encodedList` + `proofValue`, causing an immediate status-list cache miss and returning `REVOKED` / `SUSPENDED` on the very next call (`0 ms` lag).
  - Temporal transitions (`validUntil` passed / `validFrom` in future) are evaluated live even on a proof cache hit.
  - Revoking or replacing the issuer's verification method causes live key-fingerprint revalidation to evict the stale cache entry and re-verify without duplicating key fetches.
  - Cache respects bounded LRU eviction, `VERIFIER_CACHE_ENABLED=false` (dynamic toggle), and `options.skipCache = true`, and never caches invalid proofs or corrupt/gzip-bomb bitstrings.
- **AC-2 (Public Portal CDN Headers, `ETag` / `304` & Safe CORS):**
  - `GET /api/public/portal/credentials/:id` returns `Cache-Control: public, max-age=15, stale-while-revalidate=30`, `Vary: Host, X-Credify-Portal-Host`, and weak `ETag` for `ACTIVE` valid live credentials; returns `Cache-Control: public, max-age=5, must-revalidate` for `REVOKED`/`SUSPENDED`/`NOT_YET_VALID`/`EXPIRED`/invalid/`isTest` credentials; returns `304 Not Modified` with matching headers and empty body when `If-None-Match` matches; returns `Cache-Control: no-store` on `451` quarantined / `404` responses.
  - `COOKIE_FREE_CORS_ALLOWED_HEADERS` includes `If-None-Match` and `COOKIE_FREE_CORS_EXPOSED_HEADERS` includes `ETag`.
  - `GET /api/public/portal/host-context` returns `Cache-Control: private, max-age=15` and `Vary: Origin, Host, X-Credify-Portal-Host` (and `no-store` on errors).
- **AC-3 (Orchestrator `TEMPORAL_ENABLED_QUEUES` Isolation):**
  - `TEMPORAL_ENABLED_QUEUES=render` starts only the `render` Temporal worker, skips workflow bundle/sink & schedule registration, and reports `status: "ok"`, `enabledQueues: ["render"]`, `queues.render === "RUNNING"`, and `main`/`email`/`webhooks === "DISABLED"` on `/health/ready`.
  - `TEMPORAL_ENABLED_QUEUES=main,email,webhooks` starts those 3 workers and registers schedules.
  - Unset/blank `TEMPORAL_ENABLED_QUEUES` starts all 4 workers (full backward compatibility).
  - Invalid values (e.g., `"bogus"`, `"render,"`, `","`) fail closed in both `ConfigurationChecker` and `TemporalWorkerService` constructor.
- **AC-4 (Shared `RedisClientService` Connection Budget & Pub/Sub Safety):**
  - All 8 Redis-consuming services use `RedisClientService` when injected (zero `new Redis(...)` calls outside `RedisClientService`).
  - At most 1 eagerly-connecting command client and 1 multiplexed subscriber client are created per process; `RateLimiterService.checkHealth()` / `/api/health/ready` remain green; concurrent/interleaved `subscribe`/`unsubscribe` serialize per channel without losing subscriptions; reconnect `"ready"` re-subscribes active channels; and only `RedisClientService.onModuleDestroy()` disconnects Redis.
- **AC-5 (`issueBatchV1` & `enqueuePreparedBatchV2` Streamlining):**
  - Both `issueBatchV1` and `enqueuePreparedBatchV2` persist `temporalWorkflowId = buildIssueBatchWorkflowId(batchId)` upfront (zero post-dispatch `setWorkflowId` DB updates on success), preserve deterministic preflight error precedence (`503 FEATURE_DISABLED` → `400` invalid `items` → `batchSize` → `concurrentBatches`), and preserve all `F040` fail-closed `503` cleanup & quota-refund guarantees.
- **AC-6 (Full Verification Gate):**
  - `pnpm run verify`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` pass with zero regressions and zero new warnings/errors.

---

## 7. Verification Plan

```bash
# 1. Targeted unit suites for all F042 modules
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test -- \
  src/common/redis-client.service.spec.ts \
  src/domains/auth/rate-limiter.service.spec.ts \
  src/domains/verifier/verifier-f026.spec.ts \
  src/domains/verifier/verifier-f042-cache.spec.ts \
  src/domains/b2b/f040-runtime-resilience.spec.ts \
  src/domains/b2b/b2b-f015-migration.spec.ts
pnpm --filter @credify/orchestrator test
pnpm --filter @credify/backend test

# 2. Full monorepo constitutional, lint, format, typecheck, unit & build gate
pnpm run verify

# 3. Live stack E2E verification (PostgreSQL 18.7 + Redis 8 + Temporal)
# Covers shared RedisClientService (/api/health/ready, rate limiting, SSE, MCP),
# public portal ETag/304/Cache-Control/451 quarantine/host-context CORS,
# verifier cache + live revocation freshness, and orchestrator worker isolation
pnpm run test:e2e

# 4. Playwright Chromium browser & WCAG E2E verification
pnpm run test:e2e:browser
```
