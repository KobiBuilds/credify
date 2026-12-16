---
id: F013
title: Production MCP Server (Streamable HTTP + SSE, API Key + OAuth2 DCR for Claude / ChatGPT / Cursor)
milestone: M3
wedge: W3
license_zone: AGPL-3.0
status: verified
depends_on: [F008, F010, F012]
---

# F013 — Production MCP Server (Streamable HTTP + SSE, API Key + OAuth2 DCR for Claude / ChatGPT / Cursor)

> **Implementation Sequencing Note:** `F013` builds on `verified` specs `F008` (`ApiKeysService`, `B2bCredentialsService`, `IdempotencyService`, `WebhooksService`), `F010` (`RosterPreflightService`), and `F012` (`AnalyticsService`). All three upstream dependencies are already `verified`.

## 1. Objective & Market Link

Unlock Credify's **Agentic Surface (`Wedge #3`)** by turning every self-hosted and Cloud Credify deployment into a first-class, standards-compliant **Model Context Protocol (MCP)** server (`2025-03-26` / `2025-06-18` Streamable HTTP + backwards-compatible `2024-11-05` HTTP+SSE) that connects directly to Claude Desktop, Claude.ai Connectors, ChatGPT Connectors, Cursor, Windsurf, and custom agent runtimes:

- **Dual Authentication Modes (Headless API Key + Remote OAuth 2.1 DCR):** Support immediate headless `Authorization: Bearer cred_live_* | cred_test_*` authentication for IDE/CI agents (`Cursor`, `Claude Code`) **and** full **OAuth 2.1 Authorization Code + PKCE (`S256`) + Dynamic Client Registration (RFC 7591) + Protected Resource Metadata (RFC 9728 / RFC 8414)** so remote web/desktop AI clients authenticate through an interactive Credify consent screen (`/oauth/authorize`) explicitly bound to **one `Organization` + one `Workspace` + one `ApiKeyMode` (`TEST` or `LIVE`) + granular scopes**.
- **Multi-Replica Transport Parity (Streamable HTTP + Multiplexed Redis-Bridged SSE):** Serve MCP Streamable HTTP (`POST /api/mcp`, `GET /api/mcp`, `DELETE /api/mcp`) alongside legacy HTTP+SSE (`GET /api/mcp/sse` + `POST /api/mcp/messages?sessionId=...`) backed by multiplexed Redis pub/sub session routing (`ioredis`) so multi-replica Cloud deployments never drop cross-pod JSON-RPC responses or SSE notifications.
- **Safe, Quota-Respecting Agent Tooling:** Expose structured MCP tools, resources, and prompts across templates, single/dry-run credential issuance, roster preflight & batch dispatch, public verification, webhooks, and privacy-respecting analytics — annotated with MCP tool hints (`readOnlyHint`, `destructiveHint`, `idempotentHint`), `dryRun` previews, `TEST`-mode sandbox isolation, and atomic `BillingService` quota checks (100% bypassed when `BILLING_ENABLED !== "true"` per `CONSTITUTION.md` Law #3).

---

## 2. Explicit Non-Goals

- Building an embedded LLM chat assistant or prompt-playground inside the Credify dashboard (Credify exposes an MCP *server* consumed by external AI clients, not an internal LLM wrapper; zero OpenAI/Anthropic API keys are added to Credify).
- Stdio-only local subprocess MCP server packaging inside `@credify/cli` (`F013` implements remote/HTTP + SSE server transports in `apps/backend`; IDE clients connect directly via Streamable HTTP/SSE URL or `mcp-remote`).
- Cross-workspace or multi-org wildcard OAuth tokens (every OAuth authorization grant and MCP session is strictly pinned to a single `(organizationId, workspaceId, mode)` tuple at consent time to prevent cross-tenant agent confusion).
- Bypassing `F010` preflight validation for large bulk rosters: direct `issue_credentials_batch` via MCP is capped at `100` items per call; rosters larger than `100` rows (up to `5,000` rows) must go through `preflight_roster_csv` → human/agent review → `dispatch_roster_preflight`.
- Supporting implicit OAuth grants, `plain` PKCE challenges (`S256` is strictly required), or unauthenticated MCP tool execution.

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f013_mcp_oauth2_dcr_and_sessions`).

### 3.1 Prisma Models, Indexes & Relations

1. **`McpOAuthClient`** (`@@map("mcp_oauth_clients")`) — RFC 7591 Dynamically Registered OAuth 2.1 Clients
   - `id String @id @default(uuid())` — internal primary key
   - `clientId String @unique @map("client_id")` — external OAuth `client_id` (`mcp_cid_<32hex>`, sole FK target for codes and tokens)
   - `clientSecretHash String? @map("client_secret_hash")` — SHA-256 hex digest when `tokenEndpointAuthMethod !== "none"`; `null` for public PKCE clients (standard for Claude/Cursor DCR)
   - `clientName String @map("client_name")` — sanitized display name (1–120 chars)
   - `clientUri String? @map("client_uri")` — validated `https://` URL (or `http://localhost` in dev)
   - `logoUri String? @map("logo_uri")` — validated `https://` URL (never auto-rendered via raw `<img>` without scheme validation; consent UI renders text badge + verified callback hostname to prevent phishing)
   - `redirectUris String[] @map("redirect_uris")` — non-empty array of strictly validated redirect URIs (`https://`, loopback `http://127.0.0.1[:port]/*` / `http://localhost[:port]/*`, or allowlisted native callback schemes `cursor://` / `claude://`; wildcard `*`, fragments `#`, and `javascript:`/`data:` schemes rejected with `400 invalid_redirect_uri`)
   - `grantTypes String[] @map("grant_types")` — subset of `["authorization_code", "refresh_token"]`
   - `responseTypes String[] @map("response_types")` — `["code"]`
   - `tokenEndpointAuthMethod String @default("none") @map("token_endpoint_auth_method")` — `"none" | "client_secret_post" | "client_secret_basic"`
   - `scope String?` — space-delimited requested default scopes (subset of `ALL_API_KEY_SCOPES`)
   - `registrationIpHash String? @map("registration_ip_hash")` — ephemeral salted hash for DCR abuse auditing (never raw IP)
   - `revokedAt DateTime? @map("revoked_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `authorizationCodes McpOAuthAuthorizationCode[]`, `tokens McpOAuthToken[]`
   - Indexes: `@@index([createdAt])`, `@@index([revokedAt])`

2. **`McpOAuthAuthorizationCode`** (`@@map("mcp_oauth_authorization_codes")`) — Single-Use PKCE Authorization Codes
   - `id String @id @default(uuid())`
   - `codeHash String @unique @map("code_hash")` — SHA-256 hex digest of `32`-byte random authorization code (`mcp_code_<48hex>`)
   - `clientId String @map("client_id")` (FK → `McpOAuthClient.clientId`, `onDelete: Cascade`)
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `mode ApiKeyMode @default(TEST)` — issuer-selected `TEST` or `LIVE` mode at consent time (defaults in UI to `TEST` for safe sandbox onboarding)
   - `scopes String[]` — granted `ApiKeyScope[]` (intersected with user's effective RBAC permissions in that workspace at consent time)
   - `redirectUri String @map("redirect_uri")` — exact redirect URI from `/authorize`
   - `codeChallenge String @map("code_challenge")` — RFC 7636 BASE64URL-encoded SHA-256 challenge (43–128 chars)
   - `codeChallengeMethod String @default("S256") @map("code_challenge_method")` — strictly `"S256"`
   - `resource String?` — optional RFC 8707 resource indicator (`${API_BASE_URL}/mcp`)
   - `tokenFamilyId String? @map("token_family_id")` — populated atomically inside the `POST /api/oauth/token` Prisma transaction when exchanging the code for its initial `McpOAuthToken`, enabling deterministic revocation of that exact `familyId` if the consumed authorization code is ever replayed (RFC 6749 §4.1.2 / §10.5)!
   - `expiresAt DateTime @map("expires_at")` — `5 minutes` from creation
   - `usedAt DateTime? @map("used_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Relations: `client McpOAuthClient`, `user User`, `organization Organization`, `workspace Workspace`
   - Indexes: `@@index([clientId, createdAt])`, `@@index([userId, organizationId])`, `@@index([tokenFamilyId])`, `@@index([expiresAt])`

3. **`McpOAuthToken`** (`@@map("mcp_oauth_tokens")`) — Workspace-Scoped Access & Rotating Refresh Token Pairs
   - `id String @id @default(uuid())`
   - `familyId String @map("family_id")` — token rotation family UUID (replay of a rotated refresh token or replayed authorization code revokes the entire `familyId` immediately, matching `F002`'s refresh-token reuse detection)
   - `clientId String @map("client_id")` (FK → `McpOAuthClient.clientId`, `onDelete: Cascade`)
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `mode ApiKeyMode`
   - `scopes String[]`
   - `accessTokenPrefix String @map("access_token_prefix")` — display prefix (`cred_mcp_live_xxxx` or `cred_mcp_test_xxxx`)
   - `accessTokenHash String @unique @map("access_token_hash")` — SHA-256 hex digest of raw access token (`cred_mcp_live_<48hex>` / `cred_mcp_test_<48hex>`)
   - `refreshTokenHash String @unique @map("refresh_token_hash")` — SHA-256 hex digest of raw refresh token (`cred_mcpr_<48hex>`)
   - `accessExpiresAt DateTime @map("access_expires_at")` — `1 hour` from issuance
   - `refreshExpiresAt DateTime @map("refresh_expires_at")` — `30 days` from issuance
   - `lastUsedAt DateTime? @map("last_used_at")`
   - `revokedAt DateTime? @map("revoked_at")`
   - `replacedByTokenId String? @map("replaced_by_token_id")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `client McpOAuthClient`, `user User`, `organization Organization`, `workspace Workspace`
   - Indexes:
     - `@@index([organizationId, workspaceId, revokedAt, replacedByTokenId])`
     - `@@index([userId, revokedAt])`
     - `@@index([familyId])`
     - `@@index([refreshExpiresAt])`

4. **Inverse Relations on Existing Models**
   - Add `mcpOAuthCodes McpOAuthAuthorizationCode[]` and `mcpOAuthTokens McpOAuthToken[]` to `User`, `Organization`, and `Workspace`.

### 3.2 Mechanical Prisma `select` Guardrails (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`)

- Add `"mcpOAuthClient"`, `"mcpOAuthAuthorizationCode"`, and `"mcpOAuthToken"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
- Public/issuer DTO projections (`MCP_OAUTH_CLIENT_PUBLIC_SELECT`, `MCP_OAUTH_GRANT_ISSUER_SELECT`) **strictly omit** `clientSecretHash`, `registrationIpHash`, `codeHash`, `codeChallenge`, `tokenFamilyId`, `accessTokenHash`, and `refreshTokenHash`. Raw tokens (`access_token`, `refresh_token`, `client_secret`) are returned **once** at creation/exchange time and never stored in plaintext.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Unified Scope Vocabulary & Shared Contracts (`libraries/helpers/src/contracts/`)

Exported from `@credify/helpers` (`ADR-008` Hybrid Contract Strategy):

- **Unified `ApiKeyScope` (`b2b.contracts.ts` & `api-keys.service.ts`):**
  - Extend `ApiKeyScope` and `ALL_API_KEY_SCOPES` (coordinated cleanly with `F014`) with `"rosters:write"` (mapped in `API_KEY_SCOPE_TO_PERMISSION` to `"workspace:credentials:write"`), `"analytics:read"` (mapped to `"workspace:analytics:read"`), and `"templates:manage"` (mapped to `"workspace:templates:manage"`).
  - **Backwards-Compatible Roster Scope Parity:** Both `V1RostersController` (`/api/v1/rosters/*`) and MCP roster tools (`preflight_roster_csv`, `dispatch_roster_preflight`) accept `"rosters:write"` **or** `"credentials:write"` (`ScopesGuard` OR-set or superset expansion) so existing `F010` API keys minted with `"credentials:write"` continue working identically across REST and MCP!
- **Shared MCP Contracts (`mcp.contracts.ts`):**
  - `McpOAuthClientSummaryDto`: `{ clientId: string, clientName: string, clientUri: string | null, redirectUris: string[] }`
  - `McpAuthorizeContextDto`: `{ client: McpOAuthClientSummaryDto, requestedScopes: ApiKeyScope[], redirectUri: string, state: string | null, codeChallenge: string, codeChallengeMethod: "S256", resource: string | null, eligibleTargets: Array<{ organizationId: string, organizationName: string, organizationSlug: string, workspaces: Array<{ workspaceId: string, workspaceName: string, workspaceSlug: string, allowedScopes: ApiKeyScope[] }> }> }`
  - `McpConnectedGrantDto`: `{ id: string, familyId: string, clientId: string, clientName: string, clientUri: string | null, organizationId: string, workspaceId: string, userId: string, userEmail: string, mode: ApiKeyModeValue, scopes: ApiKeyScope[], accessTokenPrefix: string, lastUsedAt: string | null, accessExpiresAt: string, refreshExpiresAt: string, createdAt: string }`

### 4.2 Well-Known OAuth 2.1 Discovery, DCR & Token Endpoints (`apps/backend`)

Note: `/.well-known/{*path}` is already excluded from the `/api` global prefix in `apps/backend/src/app.bootstrap.ts`. Let `<API_ORIGIN> = new URL(API_BASE_URL).origin` (e.g. `http://localhost:4000` in dev/CI, `https://api.example.com` in split-origin deployments, or `http://localhost:5000` in all-in-one self-host).

1. **`GET /.well-known/oauth-protected-resource` & `GET /.well-known/oauth-protected-resource/api/mcp`** (`McpWellKnownController`)
   - Unauthenticated, cookie-free wildcard CORS (`Access-Control-Allow-Origin: *`), rate limit `120 req / 60s`.
   - Returns RFC 9728 JSON using `<API_ORIGIN>` for `authorization_servers` (matching `issuer` on `/.well-known/oauth-authorization-server` byte-for-byte so split-origin deployments never hit Next.js `404` or RFC 8414 §3.3 issuer mismatch!):
     ```json
     {
       "resource": "<API_BASE_URL>/mcp",
       "authorization_servers": ["<API_ORIGIN>"],
       "scopes_supported": ["credentials:read", "credentials:write", "credentials:revoke", "templates:read", "templates:manage", "rosters:write", "webhooks:read", "webhooks:manage", "analytics:read"],
       "bearer_methods_supported": ["header"]
     }
     ```
2. **`GET /.well-known/oauth-authorization-server`** (`McpWellKnownController`)
   - Unauthenticated, cookie-free wildcard CORS (`*`), rate limit `120 req / 60s`.
   - Returns RFC 8414 metadata:
     - `issuer`: `<API_ORIGIN>`
     - `authorization_endpoint`: `${FRONTEND_URL}/oauth/authorize`
     - `token_endpoint`: `${API_BASE_URL}/oauth/token`
     - `registration_endpoint`: `${API_BASE_URL}/oauth/register`
     - `revocation_endpoint`: `${API_BASE_URL}/oauth/revoke`
     - `response_types_supported`: `["code"]`
     - `grant_types_supported`: `["authorization_code", "refresh_token"]`
     - `code_challenge_methods_supported`: `["S256"]`
     - `token_endpoint_auth_methods_supported`: `["none", "client_secret_post", "client_secret_basic"]`
     - `scopes_supported`: `ALL_API_KEY_SCOPES`
3. **RFC 6749 / RFC 7591 Validation & Error Formatting on `/api/oauth/{register,token,revoke}`**
   - Override the global `forbidNonWhitelisted: true` pipe on `POST /api/oauth/register`, `POST /api/oauth/token`, and `POST /api/oauth/revoke` with `@UsePipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: false, transform: true }))` so unknown RFC 7591 client metadata fields (`software_id`, `software_version`, `contacts`, `jwks_uri`, etc.) sent by Claude/ChatGPT/Cursor are ignored per RFC 7591 §2 instead of rejected!
   - Apply `@UseFilters(OAuthProtocolExceptionFilter)` formatting protocol errors as `{ error: string, error_description: string }` (`Cache-Control: no-store`, `Pragma: no-cache`), including `401` + `WWW-Authenticate: Basic realm="credify-oauth"` when `client_secret_basic` fails (`invalid_client`).
4. **`POST /api/oauth/register`** (`McpOAuthController` — RFC 7591 DCR)
   - Unauthenticated, cookie-free CORS `*`, `@UseGuards(AuthRateLimitGuard)` (`15 req / 60s per IP`).
   - Validates `client_name`, `redirect_uris` (non-empty; `https://` required except `http://localhost[:port]/*` / `http://127.0.0.1[:port]/*` or `cursor://` / `claude://` native callback URIs without wildcards/fragments), `grant_types`, `token_endpoint_auth_method`.
   - Returns `201 Created` with RFC 7591 client registration payload (`client_id`, optional `client_secret` + `client_secret_expires_at: 0` when confidential auth method requested, `redirect_uris`, `grant_types`, `response_types`, `token_endpoint_auth_method`).
5. **`GET /api/oauth/authorize/context`** & **`POST /api/oauth/authorize/decision`** (`McpOAuthController`)
   - `@UseGuards(JwtAuthGuard)` (issuer user authenticated via first-party session on `FRONTEND_URL`).
   - `GET /api/oauth/authorize/context?client_id=...&redirect_uri=...&response_type=code&code_challenge=...&code_challenge_method=S256&scope=...&state=...&resource=...`
     - Validates `client_id` (active, non-revoked), exact `redirect_uri` match against `McpOAuthClient.redirectUris`, `response_type === "code"`, `code_challenge_method === "S256"`, valid PKCE `code_challenge` (`^[A-Za-z0-9_-]{43,128}$`). Invalid `client_id` or `redirect_uri` throws `400` so the UI displays a static error and **never** redirects to an untrusted URI.
     - Computes `eligibleTargets` via `OrganizationsService` + `WorkspacesService.resolveWorkspaceContext` (evaluating per-workspace role overrides!), intersecting requested scopes with `req.user`'s effective workspace permissions.
   - `POST /api/oauth/authorize/decision`
     - Body (`AuthorizeDecisionDto`): `{ clientId, redirectUri, state?: string, codeChallenge, codeChallengeMethod: "S256", resource?: string, decision: "approve" | "deny", organizationId?: UUID, workspaceId?: UUID, mode?: "TEST" | "LIVE", scopes?: ApiKeyScope[] }`.
     - `decision === "deny"` → `{ redirectTo: "<redirectUri>?error=access_denied&state=..." }`.
     - `decision === "approve"` → re-verifies live `(organizationId, workspaceId)` membership & permissions via `WorkspacesService.resolveWorkspaceContext` (`403` on scope escalation!), creates single-use `McpOAuthAuthorizationCode` (5-minute TTL), and returns `200 { redirectTo: "<redirectUri>?code=<rawCode>&state=..." }`.
6. **`POST /api/oauth/token`** (`McpOAuthController` — `application/x-www-form-urlencoded` & `application/json`)
   - Unauthenticated (client auth via PKCE `code_verifier` + optional `Authorization: Basic` or body `client_secret`), cookie-free CORS `*`, `@UseGuards(AuthRateLimitGuard)` (`60 req / 60s per IP`), `Cache-Control: no-store`.
   - Extracts `(clientId, clientSecret)` from `Authorization: Basic <base64(urlDecodedId:urlDecodedSecret)>` when present (allowing `client_id` to be omitted from the POST body per RFC 6749 §2.3.1, and rejecting conflicting Basic + body `client_id` with `400 invalid_request`).
   - `grant_type=authorization_code`:
     - Looks up `McpOAuthAuthorizationCode` by `codeHash`. If `usedAt !== null` (authorization code replay!), immediately revokes all `McpOAuthToken` rows where `familyId === code.tokenFamilyId` (`revokedAt = now`) and returns `400 { error: "invalid_grant", error_description: "Authorization code has already been used." }`.
     - Inside a Prisma `$transaction`: atomically claims `updateMany({ where: { id: code.id, usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now, tokenFamilyId: newFamilyId } })` (`0` rows → `invalid_grant`), verifies `client_id`, exact `redirect_uri`, confidential `client_secret` (`timingSafeEqual`), RFC 7636 PKCE `BASE64URL(SHA256(code_verifier)) === codeChallenge` (`timingSafeEqual`), and live `OrganizationsService.getOrganizationContext` + `WorkspacesService.resolveWorkspaceContext` membership, then inserts `McpOAuthToken` (`familyId: newFamilyId`) and returns `200 { access_token, token_type: "Bearer", expires_in: 3600, refresh_token, scope }`.
   - `grant_type=refresh_token`:
     - Looks up `McpOAuthToken` by `refreshTokenHash`. If `replacedByTokenId !== null` (reuse of rotated refresh token!), immediately revokes the entire `familyId` and returns `400 { error: "invalid_grant" }`.
     - Re-verifies `User`, `Organization`, `Workspace` active status and live `WorkspacesService.resolveWorkspaceContext` membership/permissions (intersecting `token.scopes` with current workspace permissions if downgraded; rejecting with `invalid_grant` if removed from the org or workspace or if `0` scopes remain!).
     - Atomically rotates to a new `McpOAuthToken` row in the same `familyId` (setting `replacedByTokenId` on the predecessor) and returns `200`.
7. **`POST /api/oauth/revoke`** (`McpOAuthController` — RFC 7009)
   - Supports both `Authorization: Basic` and body `client_id`, revokes matching `familyId` (verifying `token.clientId === clientId`), and returns `200 {}` per RFC 7009.
8. **Issuer Connected MCP Agents Management (`/api/mcp/grants` in `McpGrantsController`)**
   - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`.
   - `GET /api/mcp/grants` (`@RequireWorkspacePermissions("workspace:api-keys:read")`) → queries active head tokens only (`where: { organizationId, workspaceId, revokedAt: null, replacedByTokenId: null, refreshExpiresAt: { gt: now } }`) so rotated predecessor tokens never appear as duplicate grants → `200 { items: McpConnectedGrantDto[] }`.
   - `DELETE /api/mcp/grants/:familyId` (`@RequireWorkspacePermissions("workspace:api-keys:manage")`) → revokes all tokens in `familyId` within `(organizationId, workspaceId)` and deletes active Redis MCP sessions for `oauth:<familyId>` → `200 { revoked: true }`.

### 4.3 MCP Transport & Protocol Surface (`McpTransportController`, `McpSessionService` & `McpServerService`)

Implemented as a typed Pure-ESM JSON-RPC 2.0 MCP protocol engine in `libraries/server/src/domains/mcp/` supporting protocol versions `"2025-06-18"`, `"2025-03-26"`, and `"2024-11-05"` (using unknown-property-tolerant JSON-RPC validation so client `_meta` and `capabilities` extensions never fail `forbidNonWhitelisted`):

1. **Authentication Guard (`McpAuthGuard`)**
   - Inspects `Authorization: Bearer <token>`:
     - `cred_live_*` / `cred_test_*` → authenticates via `ApiKeysService.authenticateBearerToken(token)`.
     - `cred_mcp_live_*` / `cred_mcp_test_*` → authenticates via `McpOAuthService.authenticateAccessToken(token)` — verifying `revokedAt: null`, `replacedByTokenId: null`, `accessExpiresAt > now`, and delegating to `OrganizationsService.getOrganizationContext` + `WorkspacesService.resolveWorkspaceContext` (intersecting `token.scopes` with live `workspaceContext.permissions`, so removing a member from a workspace or downgrading their workspace role to `VIEWER` takes effect on active access tokens immediately!).
     - Missing/invalid/expired token → returns `401 Unauthorized` with RFC 9728 header:
       `WWW-Authenticate: Bearer resource_metadata="<API_ORIGIN>/.well-known/oauth-protected-resource", scope="credentials:read templates:read"`
2. **Multiplexed Redis Session & Pub/Sub Service (`McpSessionService`)**
   - Stores session metadata in Redis `mcp:session:<sessionId>` (24h sliding TTL): `{ organizationId, workspaceId, mode, principalKey: "apikey:<id>" | "oauth:<familyId>" }`.
   - Multiplexes all `mcp:sse:<sessionId>` pub/sub deliveries over **one shared `ioredis` subscriber connection** per backend process (cleaned up in `OnModuleDestroy`, with an in-memory `EventEmitter` fallback when `NODE_ENV === "test" && !FORCE_REDIS_IN_TESTS`, matching `AnalyticsService` and `IdempotencyService`) so opening 500 concurrent SSE streams never exhausts Redis connection limits!
3. **Streamable HTTP Endpoint (`/api/mcp`)**
   - Route-scoped `express.json({ limit: "10mb", verify: captureRawBody })` mounted on `/api/mcp` and `/api/mcp/messages` in `app.bootstrap.ts` ahead of the default `100kb` JSON parser so up-to-5,000-row CSV payloads in `preflight_roster_csv` succeed without `413` errors.
   - `POST /api/mcp`:
     - On `initialize`: allocates `Mcp-Session-Id: mcp_sess_<uuid>` in `McpSessionService` bound to `(organizationId, workspaceId, mode, principalKey)` and returns `Mcp-Session-Id` header.
     - Notification-only JSON-RPC payloads (e.g. `notifications/initialized` without `id`) return **`202 Accepted` with empty body** per MCP Streamable HTTP spec.
     - Requests supplying an explicit `Mcp-Session-Id` verify principal/workspace ownership (`403` on cross-principal mismatch, `404` if unknown/expired); stateless requests omitting `Mcp-Session-Id` on `tools/list` or `tools/call` execute cleanly per-request.
     - Returns `200 application/json` (or `text/event-stream` with `X-Accel-Buffering: no`, `Cache-Control: no-cache, no-transform` when streaming).
   - `GET /api/mcp`: Opens optional server-to-client SSE stream for a valid owned `Mcp-Session-Id` (`X-Accel-Buffering: no`).
   - `DELETE /api/mcp`: Terminates owned `Mcp-Session-Id` → `204 No Content`.
4. **Backwards-Compatible HTTP+SSE Endpoints (`/api/mcp/sse` & `/api/mcp/messages`)**
   - `GET /api/mcp/sse`: `@UseGuards(McpAuthGuard)` → allocates `sessionId` in `McpSessionService`, registers listener on the multiplexed Redis subscriber for `mcp:sse:<sessionId>`, emits `event: endpoint\ndata: /api/mcp/messages?sessionId=<sessionId>\n\n`, and sends 15-second `: keepalive` comments (`X-Accel-Buffering: no`).
   - `POST /api/mcp/messages?sessionId=<id>`: `@UseGuards(McpAuthGuard)` → verifies `(organizationId, workspaceId, mode, principalKey)` matches session owner (`403` on mismatch, `404` if unknown/expired), executes JSON-RPC via `McpServerService`, publishes JSON-RPC response onto `mcp:sse:<sessionId>`, and returns `202 Accepted`.

### 4.4 MCP Tools, Resources & Prompts Catalog (`McpServerService` & `WebhooksService` Extension)

- **`WebhooksService` Workspace-Wide Delivery Extension (`libraries/server/src/domains/b2b/webhooks.service.ts`):**
  - Add `WebhooksService.listWorkspaceDeliveries(organizationId, workspaceId, query: { page?: number; limit?: number; endpointId?: string; status?: WebhookDeliveryStatusValue; eventType?: WebhookEventType; isTest?: boolean })` backed by `WebhookDeliveryRepository.listInWorkspace(...)` (using existing `@@index([workspaceId, status, createdAt])`).
  - Update `WebhooksService.replayDelivery(organizationId, workspaceId, deliveryId, expectedIsTest?: boolean)` to enforce `delivery.isTest === expectedIsTest` (`404` on mismatch) whenever called from a mode-locked API key or MCP token so `TEST` tokens can **never** inspect `payloadJson` of or replay `LIVE` webhook deliveries!
- **Service-Layer Idempotency on Mutating MCP Tools:** Whenever `idempotencyKey` (`1–128` URL-safe chars) is passed to `issue_credential`, `revoke_credential`, `issue_credentials_batch`, or `dispatch_roster_preflight`, `McpServerService` wraps execution in `IdempotencyService` (`lookupReadOnly` → `acquireInFlightLock` → `commitResponse` / `rollbackInFlight` keyed by `(workspaceId, "POST", "MCP:" + toolName, idempotencyKey)`).

| Tool Name | Required Scope | Annotations (`readOnlyHint` / `destructiveHint` / `idempotentHint`) | Behavior & Guardrails |
| :--- | :--- | :--- | :--- |
| `get_workspace_context` | *(any valid MCP token)* | `readOnlyHint: true` | Returns `{ organization, workspace, mode, grantedScopes, activeDidUri }`. |
| `list_templates` | `templates:read` | `readOnlyHint: true` | Lists active workspace `CredentialTemplateDto[]` including `{{snake_case}}` merge-tag bindings (`elements`). |
| `get_template` | `templates:read` | `readOnlyHint: true` | Fetches a single workspace template by `templateId` (`UUID`). |
| `list_credentials` | `credentials:read` | `readOnlyHint: true` | Paginated search (`page`, `limit <= 100`, `status`, `search` mapped to `ListCredentialsQueryDto.q`) filtered strictly to `isTest === (mode === "TEST")`. |
| `get_credential` | `credentials:read` | `readOnlyHint: true` | Fetches `IssuedCredentialDto` + `portalUrl` via `B2bCredentialsService.getCredentialV1` (enforcing `mode`). |
| `issue_credential` | `credentials:write` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true` | Supports `dryRun?: boolean` (calls `B2bCredentialsService.dryRunCredential` with zero DB writes/quota when `true`), optional `idempotencyKey` (`IdempotencyService`), `templateId`, `recipientName`, `recipientEmail`, `achievementName`, `achievementDescription`, `expiresAt`, `customFields`, `sendRecipientEmail`. |
| `update_credential` | `credentials:write` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true` | Live-patches an active credential (`B2bCredentialsService.patchCredentialV1`, enforcing `mode`). |
| `revoke_credential` | `credentials:revoke` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true` | Revokes a credential with mandatory `reason` (1–500 chars) via W3C Bitstring Status List (`deletedAt` untouched per Law #5). |
| `issue_credentials_batch` | `credentials:write` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true` | Enqueues async batch issuance for **1–100 items** (`>100` rejected with structured guidance to `preflight_roster_csv`). Enforces upfront atomic quota check (`BillingService`). |
| `get_batch_status` | `credentials:read` | `readOnlyHint: true` | Returns `IssuanceBatchDto` (`totalCount`, `processedCount`, `failedCount`, `errors`) scoped to `mode`. |
| `preflight_roster_csv` | `rosters:write` or `credentials:write` | `readOnlyHint: false`, `destructiveHint: false` | Runs `F010` fuzzy CSV preflight (`csvText` up to `10 MB`, `templateId`, `fileName`) returning header mappings, `chrono-node` date normalizations, validation errors, and rendering overflow warnings without issuing. |
| `dispatch_roster_preflight` | `rosters:write` or `credentials:write` | `readOnlyHint: false`, `destructiveHint: true`, `idempotentHint: true` | Dispatches a staged `preflightId` (`skipInvalidRows`, `deduplicateEmails`, `sendRecipientEmail`) matching `mode`. |
| `verify_credential` | `credentials:read` | `readOnlyHint: true` | Accepts `credentialJson` directly or loads `signedPayloadJson` via `B2bCredentialsService.getCredentialV1(orgId, workspaceId, credentialId, mode)`, then runs `VerifierService.verifyJsonCredential`. |
| `get_analytics_overview` | `analytics:read` | `readOnlyHint: true` | Returns `F012` privacy-respecting workspace KPI summary (`from`, `to`, optional `templateId`; aggregates live `isTest: false` engagement metrics). |
| `list_webhook_deliveries` | `webhooks:read` | `readOnlyHint: true` | Calls `WebhooksService.listWorkspaceDeliveries` (`status`, `eventType`, `endpointId`, `isTest: mode === "TEST"`). |
| `replay_webhook_delivery` | `webhooks:manage` | `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true` | Calls `WebhooksService.replayDelivery(orgId, workspaceId, deliveryId, mode === "TEST")`. |

- **MCP Resources (`resources/list`, `resources/templates/list`, `resources/read`):**
  - `credify://workspace/info`, `credify://templates`, `credify://templates/{templateId}` (`templates:read`), `credify://credentials/{credentialId}` (`credentials:read`, mode-filtered).
- **MCP Prompts (`prompts/list`, `prompts/get`):**
  - `issue-cohort-safely` and `audit-credential-verification`.

### 4.5 Frontend OAuth Consent & Connected Agents UI (`libraries/react-shared` & `apps/frontend`)

- **SWR Hooks (`libraries/react-shared/src/hooks/mcp.hooks.ts`):**
  - `useMcpAuthorizeContext(queryString)` → `GET /api/oauth/authorize/context?...`
  - `useMcpGrants(orgId, workspaceId)` → `GET /api/mcp/grants`
  - Mutations: `submitMcpAuthorizeDecision(...)`, `revokeMcpGrant(orgId, workspaceId, familyId)`.
- **OAuth 2.1 Consent Screen (`apps/frontend/src/app/(auth)/oauth/authorize/page.tsx`):**
  - Served strictly on platform host `FRONTEND_URL` (automatically `404` on custom CNAME domains via `apps/frontend/src/proxy.ts`).
  - If unauthenticated, redirects to **`/login?returnTo=${encodeURIComponent(fullAuthorizePathAndQuery)}`** validated via `sanitizeClientReturnTo` (`apps/frontend/src/lib/navigation.ts`, matching `LoginPage` and OAuth SSO `returnTo` handling!).
  - Renders client name, verified callback domain badge, **Organization `<Select>`**, **Workspace `<Select>`**, **Environment Mode toggle (`TEST Sandbox` selected by default vs. `LIVE Production`)**, granular **Scope checkboxes** (disabled when the user's effective workspace role lacks that permission), and `Approve` / `Deny` `<Button>` primitives (`libraries/react-shared`).
- **Developer API Keys & MCP Page Enhancement (`apps/frontend/src/app/(dashboard)/api-keys/page.tsx`):**
  - Adds a **"Connected AI Agents (MCP)"** card with the copyable MCP Server URL (`${useVariables().apiBaseUrl}/mcp`), a 1-click JSON config snippet for Claude Desktop / Cursor (`mcpServers`), and a `DataTable` of active OAuth 2.1 grants with `Revoke` `<Button>`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Path-Dispatched Cookie-Free CORS & DNS Rebinding Guard (`app.bootstrap.ts` & `McpOriginGuard`):**
  - Refactor CORS mounting in `apps/backend/src/app.bootstrap.ts` into a **path-dispatched wrapper**: requests matching `/.well-known/oauth-*`, `/api/oauth/{register,token,revoke}`, and `/api/mcp*` (as well as `F014`'s public read/verify routes) are handled exclusively by a cookie-free CORS middleware (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, POST, DELETE, OPTIONS`, `Access-Control-Allow-Headers: Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID`, `Access-Control-Expose-Headers: Mcp-Session-Id, WWW-Authenticate`, **`Access-Control-Allow-Credentials` strictly omitted**, `OPTIONS` returning `204` immediately) and **skip** the cookie-bearing `enableCors({ credentials: true })` middleware completely!
  - `McpOriginGuard` on `/api/mcp*` permits requests **without** an `Origin` header (standard for CLI/IDE MCP clients such as `Cursor`, `Claude Code`, and `mcp-remote`) and valid external `https://` `Origin` headers (`https://claude.ai`, `https://chatgpt.com`), while rejecting syntactically invalid `Origin` headers (`403`) and unrecognized/DNS-rebinding `Host` headers (`!isPlatformHost(...)` in production).
- **Strict Tenant, Mode & Principal Session Pinning:** Presenting a token for Workspace B or a different `ApiKey`/`familyId` alongside a `Mcp-Session-Id` / SSE `sessionId` created for Principal A immediately returns `403 Forbidden`. `TEST`-mode tokens are hermetically isolated from `LIVE` credentials, batches, rosters, and webhook deliveries.
- **Immediate Workspace Role Downgrade & Member Removal Enforcement:** `McpOAuthService.authenticateAccessToken` and `grant_type=refresh_token` resolve live `WorkspacesService.resolveWorkspaceContext` permissions on every call — removing a user from a workspace or downgrading their workspace role to `VIEWER` immediately revokes write scopes on active `cred_mcp_*` access and refresh tokens!
- **Rate Limiting:** `AuthRateLimitGuard` protects `/api/oauth/register` (`15/min`), `/api/oauth/token` (`60/min`), and `/api/mcp*` (`180/min` per token/IP) via Redis.

---

## 6. Acceptance Criteria

- `AC-1`: `GET /.well-known/oauth-protected-resource` (`authorization_servers: [<API_ORIGIN>]`) and `GET /.well-known/oauth-authorization-server` (`issuer: <API_ORIGIN>`) return consistent RFC 9728 / RFC 8414 metadata with cookie-free `Access-Control-Allow-Origin: *` (and zero `Access-Control-Allow-Credentials` header); unauthenticated requests to `POST /api/mcp` or `GET /api/mcp/sse` return `401` with `WWW-Authenticate: Bearer resource_metadata="<API_ORIGIN>/.well-known/oauth-protected-resource"`.
- `AC-2`: `POST /api/oauth/register` accepts extra RFC 7591 client metadata (`software_id`, `contacts`) without `400` errors while rejecting wildcard/fragment/non-loopback `http://` redirect URIs (`400 { error: "invalid_redirect_uri" }`); `/oauth/authorize` → `POST /api/oauth/token` (supporting PKCE `S256`, `none`, `client_secret_post`, and `Authorization: Basic` `client_secret_basic`) mints workspace-and-mode-bound `cred_mcp_test_*` / `cred_mcp_live_*` tokens; replaying a consumed authorization code revokes only its linked `tokenFamilyId`, and replaying a rotated refresh token revokes its `familyId` (`400 { error: "invalid_grant" }`); `GET /api/mcp/grants` returns only active unreplaced head grants (`replacedByTokenId: null`).
- `AC-3`: Privilege escalation is blocked across both org and workspace RBAC layers: a workspace `VIEWER` cannot approve `credentials:write` on `/oauth/authorize/decision` (`403`), downgrading a user's workspace role from `MEMBER` to `VIEWER` immediately blocks `issue_credential` on their active `cred_mcp_*` access token, and removing a user from a workspace/org invalidates their access and refresh tokens (`401` / `400 invalid_grant`).
- `AC-4`: Streamable HTTP (`POST /api/mcp` returning `202` on notifications and `200` on RPC calls, `GET /api/mcp`, `DELETE /api/mcp`) and multiplexed Redis-bridged HTTP+SSE (`GET /api/mcp/sse` + `POST /api/mcp/messages?sessionId=...`) work end-to-end with both `cred_live_*`/`cred_test_*` API keys and `cred_mcp_*` OAuth tokens (including headless CLI requests without an `Origin` header), enforcing principal/workspace session binding (`403` on cross-token `sessionId` reuse).
- `AC-5`: MCP tools enforce granular scopes (`rosters:write` or `credentials:write` on roster tools; `403` / `isError: true` on missing `credentials:revoke`), honor `dryRun: true` and `idempotencyKey` (`IdempotencyService`), accept multi-megabyte CSV rosters up to `10 MB` on `preflight_roster_csv`, cap `issue_credentials_batch` at `100` items, isolate `TEST` tokens from `LIVE` `WebhookDelivery` reads/replays, and leave `deletedAt === null` on `revoke_credential` (Law #5).
- `AC-6`: `scripts/repo-check.mjs` enforces explicit `select:` projections on `mcpOAuthClient`, `mcpOAuthAuthorizationCode`, and `mcpOAuthToken` (Law #4), and `BILLING_ENABLED !== "true"` bypasses all quota checks on MCP issuance tools while `BILLING_ENABLED === "true"` enforces `PlanLimitExceededException` cleanly on `LIVE` tokens (Law #3).
- `AC-7`: Visiting `/oauth/authorize?...` while signed out redirects via `/login?returnTo=...` back to the consent screen after sign-in; `/oauth/authorize` and `/api-keys` Connected AI Agents work end-to-end in Playwright Chromium E2E tests using strictly owned `libraries/react-shared` primitives (`ADR-006`, Law #10), while `/oauth/authorize` returns `404` on custom CNAME domains.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```

- **Unit Suites:** `McpOAuthService` (RFC 7591 unknown-field tolerance & redirect URI validation, PKCE `S256`, `client_secret_basic` extraction, `tokenFamilyId` targeted auth-code replay revocation, refresh family rotation & reuse detection, `replacedByTokenId: null` grant listing, live `WorkspacesService.resolveWorkspaceContext` role downgrade & member removal), `McpSessionService` (shared `ioredis` subscriber multiplexing + memory fallback), `McpServerService` (JSON-RPC 2.0 `initialize`, `202` `notifications/initialized`, `tools/call` with `IdempotencyService`, `search` → `q` mapping, `TEST` vs `LIVE` webhook delivery isolation, `>100` batch cap, `dryRun: true`), `McpOriginGuard` (headless no-`Origin` allowed, `https://claude.ai` allowed, invalid `Origin` rejected), and React unit tests for `/oauth/authorize` (`returnTo` redirect) and `/api-keys` MCP grant table.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + Temporal worker:
  1. Unauthenticated `POST /api/mcp` → `401` + `WWW-Authenticate` `<API_ORIGIN>` discovery check → `OPTIONS` & `GET /.well-known/oauth-*` verifying `Access-Control-Allow-Origin: *` and absence of `Access-Control-Allow-Credentials`.
  2. `POST /api/oauth/register` (including unknown `software_id` field) → `/api/oauth/authorize/context` → `/api/oauth/authorize/decision` (`VIEWER` escalation `403`; `OWNER` approval `200`) → `POST /api/oauth/token` → rotate refresh token → assert `GET /api/mcp/grants` shows `1` active grant → replay consumed auth code on a second grant and verify only that second grant's `tokenFamilyId` is revoked while the first grant stays active!
  3. Streamable HTTP `POST /api/mcp` (`initialize` → `notifications/initialized` `202` → `list_templates` → `issue_credential(dryRun: true)` → `issue_credential(dryRun: false, idempotencyKey)` → `verify_credential` → `>150KB` `preflight_roster_csv` → `list_webhook_deliveries` verifying `TEST`/`LIVE` isolation → `revoke_credential` verifying `status === "REVOKED"` & `deletedAt === null`) + downgrade user workspace role to `VIEWER` and verify next `issue_credential` call is rejected!
  4. Legacy SSE `GET /api/mcp/sse` + `POST /api/mcp/messages?sessionId=...` round-trip over real multiplexed Redis pub/sub → revoke grant via `DELETE /api/mcp/grants/:familyId` → assert subsequent `POST /api/mcp` returns `401`.
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Register an MCP OAuth client → visit `/oauth/authorize?...` while logged out → verify redirect to `/login?returnTo=...` → sign in and verify automatic return to `/oauth/authorize?...` → select workspace, `TEST` mode, and scopes → click Approve and verify callback `?code=...&state=...` → exchange code and run an MCP tool call → visit `/api-keys`, verify the connected agent appears in the Connected AI Agents table, and click Revoke.
