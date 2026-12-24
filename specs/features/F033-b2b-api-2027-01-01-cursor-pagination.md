---
id: F033
title: B2B API 2027-01-01 — Keyset Cursor Pagination Across /v1/*, MIT SDKs, CLI & MCP
milestone: M8
wedge: W3
license_zone: AGPL-3.0 + MIT
status: verified
depends_on: [F031, F032]
---

# F033 — B2B API `2027-01-01`: Keyset Cursor Pagination Across `/v1/*`, `@credify/sdk`, `@credify/cli`, MCP & OpenAPI

## 1. Objective & Market Link

Finalize the public `v1.0.0` developer contract before external B2B, SDK, CLI, and MCP consumers integrate (`Wedge #3`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), `CONSTITUTION.md` Laws #2 & #4):

1. **API Version Baseline `2027-01-01`:**
   - Bump `CREDIFY_API_VERSION` and `SUPPORTED_CREDIFY_API_VERSIONS` in place (`libraries/helpers/src/contracts/b2b.contracts.ts`) from the pre-launch `2026-11-01` date to `2027-01-01` (dropping `2026-11-01` cleanly since zero external tenants exist), updating `ApiKey.apiVersion` default, `CredifyVersionInterceptor`, Swagger header docs, OpenAPI metadata, `@credify/sdk`, `@credify/cli`, and `tests/load/batch-issuance.k6.js`.
2. **Consistent Opaque Keyset Cursor Pagination Across All Dynamic `/v1/*` List Endpoints:**
   - Replace offset pagination (`page` / `total`) on all 10 dynamic `/v1/*` list routes with deterministic keyset cursor pagination (`cursor`, `limit` → `{ data, nextCursor, hasMore }`), leveraging the monotonic big-endian UUIDv7 primary keys introduced in `F031` for $O(\log n)$ index seeks with zero row drift or duplication during concurrent batch issuance.
   - Emit RFC 8288 `Link: <...>; rel="next"` response headers when `hasMore === true` and expose `Link` in both cookie-free and credentialed CORS headers.
   - Decouple internal dashboard UI hooks (`useCredentials`, `useBatches`, `useRosterRows`) from `/v1/*` by adding internal offset-paginated dashboard routes (`GET /api/batches`, `GET /api/rosters/:id/rows`, and `isTest` filtering on `GET /api/credentials`) so all admin `DataTable` pages retain `Page X of Y` & total counts cleanly.
3. **End-to-End SDK, CLI, MCP, OpenAPI & Load-Test Parity:**
   - Update MIT-licensed `@credify/sdk` (including ergonomic `AsyncGenerator` `iterate()` helpers and `CertifierCompatClient` compatibility), `@credify/cli`, the real 6 paginated MCP server list tools, `specs/openapi/v1.openapi.json`, and `tests/load/batch-issuance.k6.js` in lockstep.

---

## 2. Explicit Non-Goals

- Retaining deprecated `page` query fallback on `/v1/*` endpoints (pre-launch clean break per `ADR-010`).
- Paginating the bounded static Starter Gallery catalog `GET /api/v1/designs/starters` (8 built-in items; stays `{ items }` unchanged) or static MCP resource URIs (`credify://designs`, `credify://achievements`, which remain bounded `{ items }` snapshots).
- Converting internal dashboard UI `DataTable` views to cursor-only pagination.
- Changing OB 3.0 Host OAuth API (`/ims/ob/v3p0/*`) pagination (follows 1EdTech's `limit`/`offset` spec strictly).
- Introducing GraphQL or arbitrary multi-column dynamic sorting on `/v1/*`.

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (named migration `f033_api_key_version_2027_01_01_and_cursor_indexes`).

1. **`ApiKey`** (`api_keys`):
   - Update default value: `apiVersion String @default("2027-01-01") @map("api_version")`.
2. **Composite Keyset Indexes (Leading with `organizationId` for Multi-Tenant Locality):**
   - Replace/add covering composite indexes aligned with `(createdAt DESC, id DESC)` keyset queries:
     - `issued_credentials`: `@@index([organizationId, workspaceId, deletedAt, createdAt, id])`
     - `achievements`: `@@index([organizationId, workspaceId, deletedAt, createdAt, id])`
     - `design_templates`: `@@index([organizationId, workspaceId, deletedAt, createdAt, id])`
     - `issuance_batches`: `@@index([organizationId, workspaceId, createdAt, id])`
     - `issued_endorsements`: `@@index([organizationId, workspaceId, deletedAt, createdAt, id])`
     - `webhook_endpoints`: `@@index([organizationId, workspaceId, deletedAt, createdAt, id])`
     - `webhook_deliveries`: `@@index([webhookEndpointId, createdAt, id])` AND `@@index([organizationId, workspaceId, createdAt, id])` (for workspace-wide MCP `list_webhook_deliveries`)
     - `async_jobs`: `@@index([organizationId, workspaceId, createdAt, id])`
     - `audit_logs`: `@@index([organizationId, createdAt, id])` AND `@@index([organizationId, workspaceId, createdAt, id])` (for workspace-scoped API-key audit queries)
3. **Explicit `select` Projections (`Law #4`):** All cursor-paginated queries on sensitive models continue using explicit `select` projections and zero raw SQL.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Cursor Codec, API Version & Contracts (`@credify/helpers`)

- Update `CREDIFY_API_VERSION = "2027-01-01"` and `SUPPORTED_CREDIFY_API_VERSIONS: readonly string[] = ["2027-01-01"]` in place inside `libraries/helpers/src/contracts/b2b.contracts.ts` (avoiding duplicate symbol collisions and preserving `.includes(headerVersion)` compatibility).
- Add `libraries/helpers/src/contracts/pagination.contracts.ts` and `libraries/helpers/src/utils/cursor.util.ts`:
  ```ts
  export interface CursorPaginatedResponseDto<T> {
    data: T[];
    nextCursor: string | null;
    hasMore: boolean;
  }

  export interface RosterRowsCursorPaginatedResponseDto<T> extends CursorPaginatedResponseDto<T> {
    preflightId: string;
  }
  ```
- **Pure Cursor Codec:**
  - Descending entity cursor (`encodeKeysetCursor` / `decodeKeysetCursor(raw, expectedPrefix)`): encodes `{ v: 1, t: isoTimestamp, id: prefixedId }` as unpadded URL-safe `base64url` JSON. Decode strictly rejects strings `> 256` chars, invalid base64url/JSON, `v !== 1`, invalid ISO timestamp, or `!isPrefixedId(id, expectedPrefix)` with `400 INVALID_CURSOR`.
  - Ascending roster row cursor (`encodeRowIndexCursor` / `decodeRowIndexCursor(raw)`): encodes `{ v: 1, r: rowIndex }` where `r` is a non-negative integer (`Number.isSafeInteger(r) && r >= 0`, explicitly allowing `r === 0` for 0-based rows!).
- **Keyset Query Algorithms (Fetch-`limit + 1`):**
  - Descending entity lists: order by `[{ createdAt: "desc" }, { id: "desc" }]` with `take: limit + 1` and predicate `OR: [{ createdAt: { lt: cursorDate } }, { createdAt: cursorDate, id: { lt: cursorId } }]`.
  - Ascending roster rows (`GET /api/v1/rosters/:id/rows`): filter `row.rowIndex > cursor.r` (`r >= 0`) ordered by `rowIndex ASC`, taking `limit + 1`.
- **RFC 8288 `Link` Header Format:**
  - When `hasMore === true`, emit `Link: <${apiOrigin}/api/v1/<path>?${validatedQueryParams}>; rel="next"` where `apiOrigin = new URL(API_BASE_URL).origin` (never appending `/api/v1` onto `API_BASE_URL` directly since `API_BASE_URL` already includes `/api`, and never trusting `Host`) and `validatedQueryParams` preserves validated filter query parameters (`status`, `q`, `isTest`, `achievementId`, `type`, `limit`, etc.) via `URLSearchParams`, replacing `cursor` with `nextCursor`.
- **CORS & Version Interceptor:**
  - Add `"Link"` to `CREDENTIALED_CORS_EXPOSED_HEADERS` in `apps/backend/src/app.bootstrap.ts` (matching `COOKIE_FREE_CORS_EXPOSED_HEADERS`).
  - Update `CredifyVersionInterceptor` to also validate `req.apiKey?.apiVersion` against `SUPPORTED_CREDIFY_API_VERSIONS` (falling back safely to `CREDIFY_API_VERSION` if an unrecognized stored key version is encountered).

### 4.2 Covered `/v1/*` List Endpoints & Per-Route Cursor Prefix Table

All 10 dynamic `/v1/*` list routes adopt dedicated `V1*CursorQueryDto` subclasses extending `CursorQueryDto` (`cursor?: string`, `limit?: number` min `1`, max `100`, strictly omitting `page` so `forbidNonWhitelisted` rejects `page` with `400`, while keeping internal dashboard `List*QueryDto` classes offset-paginated):

| Endpoint | Default `limit` | Sort Order | Expected Cursor Type / Prefix |
| :--- | :---: | :--- | :--- |
| `GET /api/v1/credentials` | `25` | `(createdAt DESC, id DESC)` | Entity `crd` |
| `GET /api/v1/achievements` | `25` | `(createdAt DESC, id DESC)` | Entity `ach` |
| `GET /api/v1/designs` | `25` | `(createdAt DESC, id DESC)` | Entity `dsn` |
| `GET /api/v1/batches` | `25` | `(createdAt DESC, id DESC)` | Entity `bat` |
| `GET /api/v1/endorsements` | `25` | `(createdAt DESC, id DESC)` | Entity `end` |
| `GET /api/v1/webhooks` | `25` | `(createdAt DESC, id DESC)` | Entity `whk` |
| `GET /api/v1/webhooks/:id/deliveries` | `25` | `(createdAt DESC, id DESC)` | Entity `whd` |
| `GET /api/v1/jobs` | `25` | `(createdAt DESC, id DESC)` | Entity `job` |
| `GET /api/v1/audit-logs` | `25` | `(createdAt DESC, id DESC)` | Entity `aud` |
| `GET /api/v1/rosters/:id/rows` | `50` | `rowIndex ASC` (`>= 0`) | Non-negative integer `r` (`{ preflightId, data, nextCursor, hasMore }`) |

*(Explicitly exempt: `GET /api/v1/designs/starters` returns the static 8-item starter catalog `{ items }`.)*

### 4.3 Internal Dashboard Offset Endpoints & `@credify/react-shared` Hooks

To keep `/issued`, `/credentials/[id]`, and `/batch` working cleanly with `Page X of Y` tables without calling `/v1/*` with `page`:
- Add `isTest?: "true" | "false"` query filter to internal `GET /api/credentials` (`CredentialsController`, keeping `{ items, total, page, limit }`).
- Add internal dashboard routes (`JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`):
  - `GET /api/batches` (`@RequireWorkspacePermissions("workspace:credentials:read")`, returns offset-paginated `{ items, total, page, limit }`).
  - `GET /api/rosters/:id/rows` (`@RequireWorkspacePermissions("workspace:credentials:read")`, returns offset-paginated `{ preflightId, items, total, page, limit }`).
- Repoint `useCredentials` (`libraries/react-shared/src/hooks/credentials.hooks.ts`) and `useBatches` / `useRosterRows` (`rosters.hooks.ts`) to those internal dashboard routes.

### 4.4 MCP Server List Tools (`libraries/server/src/domains/mcp/mcp-server.service.ts`)

Update the exact **6 paginated MCP list tools** to accept optional `cursor?: string` and `limit?: number` (default `20`, max `100`) and return `{ data, nextCursor, hasMore }`:
1. `list_credentials` (`crd`)
2. `list_achievements` (`ach`)
3. `list_designs` (`dsn`)
4. `list_endorsements` (`end`)
5. `list_webhook_deliveries` (`whd`, workspace-scoped using `@@index([organizationId, workspaceId, createdAt, id])`)
6. `list_jobs` (`job`)

*(Static MCP resource URIs `credify://designs` and `credify://achievements` remain bounded `{ items }` snapshots.)*

### 4.5 OpenAPI, MIT SDK / CLI (`sdks/*`, `Law #2`) & Load-Test Script Parity

- Regenerate `specs/openapi/v1.openapi.json` (`info.version = "2027-01-01"`) and update all Swagger `@ApiHeader` default descriptions (`v1-credentials.controller.ts`, `v1-endorsements.controller.ts`, etc.) to `2027-01-01`.
- Update `@credify/sdk` (zero AGPL imports, Law #2):
  - Default `Credify-Version: 2027-01-01` in `sdks/sdk/src/client.ts`.
  - Typed `CursorPaginatedResponse<T>` (`{ data, nextCursor, hasMore }`) on every resource client list method.
  - Generic `iterateCursor<T>(fetcher)` and `.iterate(params)` `AsyncGenerator<T>` helpers.
  - `CertifierCompatClient.credentials.list` AND `CertifierCompatClient.designs.list` (`sdks/sdk/src/compat/certifier.ts`): accept optional `cursor` AND preserve backward-compatible `page` (`1..20`) emulation internally by walking `nextCursor` pages so existing Certifier shim consumers continue working without hitting `400`!
- Update `@credify/cli`: send `Credify-Version: 2027-01-01` and update `sdks/cli/src/migrate-command.ts` multi-page loops from `page` to `cursor`/`nextCursor`.
- Update `tests/load/batch-issuance.k6.js`: read `payload.data` (instead of `payload.items`) from `GET /api/v1/jobs?type=BATCH_ISSUANCE&limit=20` and send `Credify-Version: 2027-01-01`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant Scoping:** Every keyset predicate is strictly intersected with `organizationId` and `workspaceId` (`AND: [{ organizationId, workspaceId, ...filters }, keysetPredicate]`) — a cursor from another tenant can never leak rows.
- **Prefix & Tamper Validation:** Decoding validates the exact per-route entity prefix from Section 4.2; cross-entity or malformed cursors fail closed with `400 INVALID_CURSOR`.
- **Link Header Injection Safety:** Reconstructs URLs exclusively from configured `API_BASE_URL` and server-validated `URLSearchParams`.
- **Zero Drift Under Concurrent Writes:** Issuing new credentials between cursor pages never causes duplicates or skipped rows.

---

## 6. Acceptance Criteria

- `AC-1`: `CREDIFY_API_VERSION` is `"2027-01-01"` in `b2b.contracts.ts`, OpenAPI, `@credify/sdk`, `@credify/cli`, and `tests/load/batch-issuance.k6.js`; sending `Credify-Version: 2026-11-01` returns `400 UNSUPPORTED_API_VERSION`; omitting it echoes `Credify-Version: 2027-01-01`.
- `AC-2`: All 10 dynamic `/v1/*` list routes return `{ data, nextCursor, hasMore }` (plus `preflightId` on `/v1/rosters/:id/rows`) with `Link: <...>; rel="next"` exposed via CORS when `hasMore === true`, reject `page=<n>` with `400`, and reject malformed/wrong-prefix cursors (while accepting `r === 0` on roster rows) with `400 INVALID_CURSOR`; `GET /api/v1/designs/starters` continues returning `{ items }`.
- `AC-3`: Walking all pages of `GET /api/v1/credentials?limit=5` while concurrently issuing new credentials yields every existing record exactly once with zero duplicates or skips.
- `AC-4`: Internal dashboard routes (`GET /api/credentials?isTest=...`, `GET /api/batches`, `GET /api/rosters/:id/rows`) return `{ items, total, page, limit }`, and `/issued`, `/credentials/[id]`, and `/batch` pass Playwright browser E2E with zero `400` errors.
- `AC-5`: All 6 real MCP list tools (`list_credentials`, `list_achievements`, `list_designs`, `list_endorsements`, `list_webhook_deliveries`, `list_jobs`) accept `cursor` and return `{ data, nextCursor, hasMore }`.
- `AC-6`: `specs/openapi/v1.openapi.json`, `@credify/sdk` (`iterate()` + `CertifierCompatClient` compatibility), `@credify/cli` (`migrate-command.ts`), and `tests/load/batch-issuance.k6.js` pass all unit/E2E tests with zero AGPL imports in `sdks/*`.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm --filter @credify/sdk test
pnpm --filter @credify/cli test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
