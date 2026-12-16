---
id: F016
title: Native LTI 1.3 LMS Connector (Canvas, Moodle, Open edX Auto-Issuance)
milestone: M3
wedge: W1
license_zone: AGPL-3.0
status: verified
depends_on: [F008, F011]
---

# F016 — Native LTI 1.3 LMS Connector (Canvas, Moodle, Open edX Auto-Issuance)

> **Implementation Sequencing Note:** `F016` builds on `verified` specs `F008` (`B2bCredentialsService`, `WebhooksService`) and `F011` (`PortalUrlService` white-label `/c/[id]` resolution). Both upstream dependencies are already `verified`.

## 1. Objective & Market Link

Capture universities, continuing-education divisions, and corporate academies running **Canvas, Moodle, and Open edX (`Wedge #1`)** with a standards-native **1EdTech LTI 1.3 + LTI Advantage (Deep Linking 2.0 & Assignment and Grade Services `AGS` 2.0)** connector and a Law #8 no-throw completion webhook receiver — eliminating brittle Zapier glue and vendor-specific LMS plugins:

- **Interface-First `LmsProvider` + Universal `Lti13Provider` (`CONSTITUTION.md` Law #9):** Implement `LmsProvider` + `LmsProviderManager` in `libraries/server/src/providers/lms/` with `Lti13Provider` (`jose` RS256 JWKS signing/verification + `SsrfSafeHttpClient` outbound platform JWKS and AGS `Result[]` JSON-array reads), working identically across Canvas (including Canvas Cloud split-origin deployments), Moodle (including query-parameterized lineitem URLs), and Open edX with **zero** `if (lms === "canvas")` branches in core domain services.
- **Iframe-Resilient LTI 1.3 OIDC + Deep Linking 2.0 + AGS Grade Gate:** Support tenant-isolated OIDC Third-Party Initiated Login (`/api/lti/registrations/:registrationId/login` + fallback `/api/lti/login` forwarding `login_hint` & `lti_message_hint`), Redis-backed single-use `state` & `used-nonce` validation (working reliably inside cross-site LMS iframes where browsers block third-party `SameSite=Lax` cookies), **1EdTech LTI Deep Linking 2.0** (`LtiDeepLinkingRequest` echoing `deep_linking_settings.data` into a signed `LtiDeepLinkingResponse` posted as `name="JWT"`), and **Learner Auto-Issuance** (`LtiResourceLinkRequest` verifying optional AGS score `>= minimumScorePct`, atomically locking `(ruleId, lmsUserSub)` once, and redirecting `303` to `${portalUrl}?embed=1`).
- **Law #8 No-Throw Inbound LMS Completion Webhooks (`POST /api/lms/webhooks/:ruleId`):** Expose Credify's normalized, timestamp-bound HMAC-SHA256 completion webhook contract (`X-Credify-Lms-Signature: t=<unix>,v1=<hmac>` over `${timestamp}.${rawBody}`) for Moodle outgoing completion plugins, Open edX completion hooks, and Canvas Live Events forwarders — catching, logging, and recording all partial/failed outcomes in `LmsIssuanceEvent` without ever propagating unhandled exceptions (`CONSTITUTION.md` Law #8).

---

## 2. Explicit Non-Goals

- Legacy LTI 1.0 / 1.1 OAuth 1.0a shared-secret launches (deprecated by 1EdTech; LTI 1.3 OIDC + RS256 JWT is supported natively by Canvas, Moodle 3.10+, and Open edX).
- Proprietary LMS-specific REST crawlers or cron jobs polling Canvas/Moodle course rosters.
- Syncing Credify credentials *back* into LMS gradebooks as numeric grades (`AGS` 2.0 is consumed strictly read-only to verify optional `minimumScorePct` completion thresholds; Credify never overwrites student grades).
- Allowing LTI Learner launches to mutate templates, registrations, or other learners' credentials.

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f016_lti13_lms_connector`).

### 3.1 Prisma Models, Enums & Partial Indexes

1. **Enums**
   - `enum LmsTriggerSource { LTI_LAUNCH WEBHOOK @@map("lms_trigger_source") }`
   - `enum LmsIssuanceStatus { PROCESSING ISSUED SKIPPED_SCORE FAILED @@map("lms_issuance_status") }`

2. **`LmsRegistration`** (`@@map("lms_registrations")`) — Workspace-Scoped LTI 1.3 Tool ↔ Platform Registration
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `provider String @default("lti-1.3")` — registered `LmsProvider.id`
   - `name String` — human label (e.g., `"Stanford Canvas Production"`, 1–120 chars)
   - `issuer String` — LMS Platform `iss` URL (e.g., `"https://canvas.instructure.com"`)
   - `clientId String @map("client_id")` — OAuth2/OIDC `client_id` assigned by the LMS platform
   - `deploymentId String? @map("deployment_id")` — optional LTI `deployment_id` (if initially `null`, atomically pinned on the first cryptographically verified platform `id_token` launch regardless of LTI role via `updateMany WHERE id = reg.id AND deployment_id IS NULL`, then strictly matched on all subsequent launches!)
   - `authLoginUrl String @map("auth_login_url")` — Platform OIDC authorization endpoint (`https://`, or `http://` loopback when `ALLOW_PRIVATE_WEBHOOK_TARGETS === "true"`)
   - `authTokenUrl String @map("auth_token_url")` — Platform OAuth2 token endpoint for AGS client-credentials grant
   - `jwksUrl String @map("jwks_url")` — Platform public JWKS endpoint (fetched via `SsrfSafeHttpClient`)
   - `platformInstanceOrigin String? @map("platform_instance_origin")` — optional institution LMS origin (e.g. `"https://stanford.instructure.com"` on Canvas Cloud where `issuer` is `https://canvas.instructure.com` and `authTokenUrl` is `https://sso.canvaslms.com`, allowing `agsLineItemUrl` origin pinning to succeed on split-origin LMS clouds!)
   - `toolKeyKid String @map("tool_key_kid")` — UUID/key-id published in Credify's LTI JWKS
   - `toolPublicKeyJwkJson Json @map("tool_public_key_jwk_json")` — RS256 public JWK (`kty: "RSA"`, `alg: "RS256"`, `use: "sig"`, `kid`)
   - `encryptedToolPrivateKey String @map("encrypted_tool_private_key")` — PKCS#8 RSA-2048 private key encrypted at rest via `EncryptionService` with AES-GCM AAD `"org:${organizationId}:lms-registration:${id}"`
   - `isActive Boolean @default(true) @map("is_active")`
   - `lastLaunchedAt DateTime? @map("last_launched_at")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`, `workspace Workspace`, `courseRules LmsCourseRule[]`, `issuanceEvents LmsIssuanceEvent[]`
   - Indexes & Workspace-Scoped Partial Unique Constraint (in migration SQL — preventing cross-tenant `(issuer, clientId)` squatting in multi-tenant deployments!):
     - `@@index([organizationId, workspaceId, deletedAt])`
     - `@@index([issuer, clientId, deletedAt])`
     - `CREATE UNIQUE INDEX lms_registrations_active_workspace_platform_uidx ON lms_registrations (workspace_id, issuer, client_id, COALESCE(deployment_id, '')) WHERE deleted_at IS NULL;`

3. **`LmsCourseRule`** (`@@map("lms_course_rules")`) — Course / Resource Link Auto-Issuance Mapping
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `registrationId String @map("registration_id")` (FK → `LmsRegistration.id`, `onDelete: Cascade`)
   - `templateId String @map("template_id")` (FK → `CredentialTemplate.id`, `onDelete: Restrict`)
   - `contextId String @map("context_id")` — LTI `https://purl.imsglobal.org/spec/lti/claim/context` `.id` (or external LMS course ID; 1–255 chars)
   - `contextTitle String? @map("context_title")` — course title (1–255 chars)
   - `resourceLinkId String? @map("resource_link_id")` — optional LTI `resource_link.id` when bound to a specific module item (`null` matches course-wide completion webhooks or Deep-Linked items carrying `custom.credify_rule_id`)
   - `minimumScorePct Int? @map("minimum_score_pct")` — optional integer `0..100`; when set, requires learner's normalized score percentage `>= minimumScorePct`
   - `agsLineItemUrl String? @map("ags_line_item_url")` — optional LTI Advantage AGS lineitem URL for server-to-server grade verification
   - `isTest Boolean @default(false) @map("is_test")`
   - `sendRecipientEmail Boolean @default(true) @map("send_recipient_email")`
   - `encryptedWebhookSecret String @map("encrypted_webhook_secret")` — 32-byte hex HMAC secret encrypted via `EncryptionService` with AES-GCM AAD `"org:${organizationId}:lms-rule:${id}"`
   - `isActive Boolean @default(true) @map("is_active")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`, `workspace Workspace`, `registration LmsRegistration`, `template CredentialTemplate`, `issuanceEvents LmsIssuanceEvent[]`
   - Indexes:
     - `@@index([organizationId, workspaceId, deletedAt])`
     - `@@index([registrationId, contextId, resourceLinkId, deletedAt])`

4. **`LmsIssuanceEvent`** (`@@map("lms_issuance_events")`) — Concurrency Lock, Idempotency & Law #8 Audit Ledger
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `registrationId String @map("registration_id")` (FK → `LmsRegistration.id`, `onDelete: Cascade`)
   - `ruleId String @map("rule_id")` (FK → `LmsCourseRule.id`, `onDelete: Cascade`)
   - `triggerSource LmsTriggerSource @map("trigger_source")`
   - `externalEventId String @map("external_event_id")` — LTI JWT `jti`/`nonce` or inbound webhook `eventId`
   - `lmsUserSub String @map("lms_user_sub")` — LMS learner stable subject ID (`sub` or external learner ID)
   - `recipientEmail String @map("recipient_email")`
   - `recipientName String @map("recipient_name")`
   - `status LmsIssuanceStatus`
   - `scorePct Float? @map("score_pct")`
   - `credentialId String? @map("credential_id")` (FK → `IssuedCredential.id`, `onDelete: SetNull`)
   - `errorMessage String? @map("error_message")` — sanitized failure reason (max 500 chars)
   - `processedAt DateTime? @map("processed_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Constraints & Indexes:
     - `@@unique([ruleId, lmsUserSub])` — guarantees at-most-once credential issuance per learner per course rule across concurrent double-clicks and webhook retries!
     - `@@index([organizationId, workspaceId, createdAt])`
     - `@@index([ruleId, externalEventId])`

5. **Inverse Relations & RBAC Permissions**
   - Add `lmsRegistrations`, `lmsCourseRules`, `lmsIssuanceEvents` inverse relations to `Organization`, `Workspace`, `CredentialTemplate`, and `IssuedCredential`.
   - Add `"workspace:integrations:read"` (granted to `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`) and `"workspace:integrations:manage"` (granted to `OWNER`, `ADMIN`) to `Permission` and `SYSTEM_ROLES` in `libraries/server/src/domains/rbac/rbac.constants.ts` (and idempotent `seed.ts` role upsert).

### 3.2 Mechanical Prisma `select` Guardrails (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`)

- Add `"lmsRegistration"`, `"lmsCourseRule"`, and `"lmsIssuanceEvent"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
- `LMS_REGISTRATION_PUBLIC_SELECT` strictly omits `encryptedToolPrivateKey`; `LMS_COURSE_RULE_PUBLIC_SELECT` strictly omits `encryptedWebhookSecret` (raw webhook secret is returned **once** on rule creation or explicit secret rotation).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Pluggable `LmsProvider` Interface (`libraries/server/src/providers/lms/`, Law #9)

```ts
export type LmsProviderId = "lti-1.3";

export interface LmsProvider {
  readonly id: LmsProviderId;
  generateRegistrationKeypair(): Promise<{
    kid: string;
    publicKeyJwk: Record<string, unknown>;
    privateKeyPem: string;
  }>;
  buildOidcAuthRedirectUrl(input: LtiOidcLoginInput): Promise<{ redirectUrl: string }>;
  verifyLaunchAssertion(input: LtiVerifyLaunchInput): Promise<VerifiedLmsLaunchClaims>;
  signDeepLinkingResponse(input: LtiDeepLinkSignInput): Promise<{ jwt: string }>;
  fetchLearnerScorePct(input: LmsScoreFetchInput): Promise<number | null>;
  verifyCompletionWebhook(input: LmsWebhookVerifyInput): VerifiedLmsCompletionPayload;
}
```

- **`Lti13Provider` (`lti13.provider.ts`):**
  - **1EdTech OIDC Redirect (`buildOidcAuthRedirectUrl`):** Requires `login_hint` (`400` if missing), forwards optional `lti_message_hint` **unchanged** (required by Canvas, Moodle, and Open edX!), and appends `scope=openid`, `response_type=id_token`, `response_mode=form_post`, `prompt=none`, `client_id: registration.clientId`, `redirect_uri: targetLinkUri`, `state`, and `nonce` onto `new URL(registration.authLoginUrl)`.
  - **1EdTech Launch JWT Verification (`verifyLaunchAssertion`):** Fetches `registration.jwksUrl` via `SsrfSafeHttpClient` (with 5-minute keyset cache), verifies RS256 signature + `iss === registration.issuer` + `aud` containing `registration.clientId` via `jose` `jwtVerify`, enforces OIDC Core §3.1.3.7 **`azp === registration.clientId` whenever `Array.isArray(aud) && aud.length > 1`**, verifies `claims.nonce === expectedNonce` and `claims["https://purl.imsglobal.org/spec/lti/claim/target_link_uri"] === expectedTargetLinkUri`, and normalizes `message_type` (`"LtiResourceLinkRequest" | "LtiDeepLinkingRequest"`), `version === "1.3.0"`, `deployment_id`, `roles`, `context`, `resource_link`, `custom`, `deep_linking_settings` (including opaque `deep_linking_settings.data`), `endpoint` AGS claim, `sub`, `name` (`given_name`/`family_name` fallback), and `email`.
  - **1EdTech Deep Linking 2.0 Response Signing (`signDeepLinkingResponse`):** Validates `deep_link_return_url` is `https:` (or `http:` when `ALLOW_PRIVATE_WEBHOOK_TARGETS === "true"`), echoes `deep_linking_settings.data` verbatim under `https://purl.imsglobal.org/spec/lti-dl/claim/data` whenever present on the launch request, and signs an RS256 JWT with protected header `{ alg: "RS256", typ: "JWT", kid: registration.toolKeyKid }` and claims **`iss: registration.clientId`, `aud: registration.issuer`** (swapped relative to inbound launch!), `deployment_id`, `nonce: randomHex(16)`, `iat`, `exp: iat + 300`, `https://purl.imsglobal.org/spec/lti/claim/message_type: "LtiDeepLinkingResponse"`, `https://purl.imsglobal.org/spec/lti/claim/version: "1.3.0"`, and `https://purl.imsglobal.org/spec/lti-dl/claim/content_items`.
  - **1EdTech AGS 2.0 Score Read (`fetchLearnerScorePct`):**
    - Validates `lineItemUrl` origin against the allowlist of trusted registration origins (`issuer`, `authTokenUrl`, `authLoginUrl`, `jwksUrl`, `registration.platformInstanceOrigin`, or admin-configured `rule.agsLineItemUrl` origin — supporting Canvas Cloud `<school>.instructure.com` split origins while blocking arbitrary SSRF targets!).
    - Signs an RFC 7523 `client_assertion` (`RS256`, `kid: registration.toolKeyKid`, `iss: clientId`, `sub: clientId`, `aud: authTokenUrl`, `jti`) to obtain an `access_token` (`scope: https://purl.imsglobal.org/spec/lti-ags/scope/result.readonly`).
    - Constructs the results URL via `const url = new URL(lineItemUrl); url.pathname = url.pathname.replace(/\/+$/, "") + "/results"; url.searchParams.set("user_id", lmsUserSub);` (preserving Moodle `?type_id=...` query parameters cleanly!), fetches via **`ssrfSafeHttpClient.requestText(...)`** with `Accept: application/vnd.ims.lis.v2.resultcontainer+json, application/json` (because `SsrfSafeHttpClient.fetchJson` rejects top-level JSON arrays, whereas AGS 2.0 §3.3 returns a JSON **`Result[]` array**!), parses the JSON array, returns `null` if empty or `resultScore == null`, defaults omitted `resultMaximum` to `1`, guards `resultMaximum > 0` (`null` if `<= 0`), and returns `(resultScore / resultMaximum) * 100`.
  - **Timestamp-Bound Webhook HMAC (`verifyCompletionWebhook`):** Verifies `X-Credify-Lms-Signature: t=<unixSeconds>,v1=<hexHmacSha256>` by checking `|nowSeconds - t| <= 300` and computing **`HMAC-SHA256(webhookSecret, "${t}.${rawBody}")`** with length-checked `timingSafeEqual` (matching `F008` `signWebhookPayload` so `t` cannot be tampered to replay captured bodies!).

### 4.2 Shared Contracts (`libraries/helpers/src/contracts/lms.contracts.ts`)

Exported via `@credify/helpers`:
- `LmsRegistrationDto`: includes copyable tool URLs preferring tenant-isolated per-registration routes (`oidcLoginUrl: "${API_BASE_URL}/lti/registrations/${id}/login"`, `launchUrl: "${API_BASE_URL}/lti/launch"`, `deepLinkUrl: "${API_BASE_URL}/lti/deep-link"`, `jwksUrl: "${API_BASE_URL}/lti/registrations/${id}/jwks.json"`).
- `LmsCourseRuleDto`, `CreateLmsCourseRuleResponseDto` (`{ rule, webhookUrl, webhookSecret }`), `LmsIssuanceEventDto`, and `LtiDeepLinkSessionDto`.

### 4.3 Backend Endpoints (`apps/backend/src/api/lms/` & `api/lti/`)

**Important `ValidationPipe` Bypass Rule (Law #8):** Canvas, Moodle, and Open edX send vendor-specific query/form fields (`lti_storage_target`, `canvas_region`, `utf8`, etc.) on `/api/lti/*` and webhooks. `LtiController` (`login`, `launch`, `deepLink`) and `LmsWebhooksController` read `@Req() req` (`req.query` / `req.body` as `Record<string, unknown>` + `req.rawBody`, mirroring `StripeWebhookController`) **without** `@Query() dto` / `@Body() dto` `class-validator` decorators so the global `ValidationPipe({ forbidNonWhitelisted: true })` never throws `400` ahead of Law #8 `try/catch` handlers! All HTML status/error cards returned by `LtiController` escape dynamic strings via `escapeHtml` and set `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`, `X-Content-Type-Options: nosniff`, and `Cache-Control: no-store`.

1. **Public Tool JWKS (`LtiWellKnownController` & `LtiController`)**
   - `GET /api/lti/registrations/:registrationId/jwks.json` — canonical per-registration public JWKS (`200 { keys: [jwk] }`, `404` if inactive/deleted).
   - `GET /.well-known/lti-jwks.json` — aggregates active keys (`deletedAt: null, isActive: true, organization: { deletedAt: null }, workspace: { deletedAt: null }`, bounded `take: 500`, `Cache-Control: public, max-age=300`).
2. **LTI 1.3 OIDC Login & Single-Use Nonce/State (`LtiController` at `/api/lti`)**
   - `GET/POST /api/lti/registrations/:registrationId/login` (canonical tenant-isolated login URL; works even when `client_id` is omitted by Moodle/Open edX!) & fallback `GET/POST /api/lti/login` (fails closed unless **exactly one** active registration matches `(iss, client_id?, lti_deployment_id?)`):
     - Validates `target_link_uri` matches `${API_BASE_URL}/lti/launch` or `${API_BASE_URL}/lti/deep-link` and `login_hint` is non-empty.
     - Stores `{ registrationId, nonce, targetLinkUri }` ONLY in Redis key **`credify:lti:state:<state>`** (TTL `600s`; with bounded in-memory fallback when `NODE_ENV === "test" && !FORCE_REDIS_IN_TESTS` + `OnModuleDestroy`) and returns `302` redirect to `Lti13Provider.buildOidcAuthRedirectUrl(...)`.
   - `POST /api/lti/launch` & `POST /api/lti/deep-link` (`application/x-www-form-urlencoded`, **Law #8 No-Throw Discipline**):
     - Atomically consumes `credify:lti:state:<state>` (`GETDEL`), verifies `id_token` via `Lti13Provider.verifyLaunchAssertion` (matching `claims.nonce === stored.nonce` and `target_link_uri`), and atomically sets **`SET credify:lti:used-nonce:<registrationId>:<nonce> "1" NX EX 600`** (plus `jti` if present; rejecting if `NX` fails!) to guarantee replay immunity.
     - Atomically pins `LmsRegistration.deploymentId` if `null` (`updateMany WHERE id = reg.id AND deployment_id IS NULL`), or verifies exact `deploymentId` match.
     - **Dynamic `message_type` Dispatch (Moodle/Open edX send `LtiDeepLinkingRequest` to `/api/lti/launch`!):** Both `/api/lti/launch` and `/api/lti/deep-link` dispatch on verified `claims.messageType`:
     - **When `claims.messageType === "LtiDeepLinkingRequest"` (or Instructor launching unconfigured link):**
       - Requires standard LTI `Instructor`, `Administrator`, or `ContentDeveloper` role (Learners see a sanitized HTML card).
       - Mints a 15-minute HKDF-isolated JWT (`credify-lti-deep-link`, `aud: "credify-lti"`, preserving `deepLinkingSettings.deepLinkReturnUrl` and `deepLinkingSettings.data`) and redirects `303` to `${FRONTEND_URL}/lti/deep-link#session=<jwt>`.
     - **When `claims.messageType === "LtiResourceLinkRequest"` (Learner Auto-Issuance):**
       - Resolves active `LmsCourseRule` (checking both `rule` and `registration` have `isActive: true, deletedAt: null`).
       - Checks `minimumScorePct` via `Lti13Provider.fetchLearnerScorePct(...)` when configured; if `< minimumScorePct`, upserts `LmsIssuanceEvent` (`status: "SKIPPED_SCORE"`) and renders a clean HTML progress card.
       - **Atomic `(ruleId, lmsUserSub)` Concurrency Lock:** Creates `LmsIssuanceEvent` (`status: "PROCESSING"`) or atomically promotes an existing row via `updateMany` where `status IN ("SKIPPED_SCORE", "FAILED")` (or stale `PROCESSING` with `updatedAt < now - 2 minutes`). If an existing row has `status === "ISSUED"` and `credentialId`, redirects immediately to that credential; if another request is actively `PROCESSING`, renders a clean `"Issuing your credential, please refresh in a moment"` card without double-issuing!
       - Calls `B2bCredentialsService.issueCredentialV1(...)`, updates `LmsIssuanceEvent` (`status: "ISSUED"`, `credentialId`), and responds **`303 See Other` to `${portalUrl}?embed=1`** (where `/c/[id]?embed=1` renders the verified credential alongside an `"Open Full Credential in New Tab"` `<a target="_blank" rel="noopener noreferrer">` button so LinkedIn/Backpack actions open cleanly outside cross-site iframe restrictions!).
3. **Deep Linking Completion API (`LtiController`)**
   - `GET /api/lti/deep-link/session` (`Authorization: Bearer <lti_deep_link_jwt>`) → returns workspace templates + existing course rules.
   - `POST /api/lti/deep-link/complete` (`Authorization: Bearer <lti_deep_link_jwt>`, `@Body() CompleteLtiDeepLinkDto`) → creates/updates `LmsCourseRule`, signs `LtiDeepLinkingResponse` (echoing `deep_linking_settings.data`), and returns `{ deepLinkReturnUrl, jwt }`.
4. **Law #8 Inbound LMS Completion Webhook (`LmsWebhooksController`)**
   - `POST /api/lms/webhooks/:ruleId` — untyped `@Req() req` (`req.rawBody`), `@AuthRateLimit({ bucket: "lms:webhook", limit: 300, windowSeconds: 60 })`.
   - **Strict Law #8 No-Throw Discipline:** Verifies both `rule` and `rule.registration` are active (`deletedAt: null, isActive: true`; `404` otherwise), verifies timestamp-bound `X-Credify-Lms-Signature` (`${t}.${rawBody}`, `400` on mismatch/replay), verifies `payload.contextId === rule.contextId` when `contextId` is provided (`400` on course mismatch), uses the same atomic `(ruleId, lmsUserSub)` `PROCESSING` lock as LTI launch (`200 { received: true, duplicate: true, credentialId }` if already `ISSUED`), and catches/persists any quota or validation failure into `LmsIssuanceEvent` without throwing unhandled exceptions.
5. **Issuer Dashboard Management API (`LmsIntegrationsController` at `/api/lms`)**
   - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard`.
   - `GET /api/lms/registrations`, `POST /api/lms/registrations`, `PATCH /api/lms/registrations/:id`, `DELETE /api/lms/registrations/:id` (soft-deletes registration **and cascades `deletedAt = now, isActive = false` onto all child `LmsCourseRule` rows in the same `$transaction`!**).
   - `GET /api/lms/rules`, `POST /api/lms/rules`, `PATCH /api/lms/rules/:id`, `POST /api/lms/rules/:id/rotate-secret`, `DELETE /api/lms/rules/:id`.
   - `GET /api/lms/events?ruleId=...&status=...&page=1&limit=25`.

### 4.4 Frontend LMS Setup, `apiFetch` Isolation & Deep Linking UI (`libraries/react-shared` & `apps/frontend`)

- **`apiFetch` Cookie-Refresh Exclusion (`libraries/react-shared/src/api/api-client.ts`):**
  - Exclude `/lti/` paths alongside `/learner/` from automatic issuer `POST /api/auth/refresh` retries (and pass `skipAuthRefresh: true` in `lms.hooks.ts`) so `useLtiDeepLinkSession` never triggers cookie refresh inside third-party LMS iframes!
- **Dashboard Page (`apps/frontend/src/app/(dashboard)/integrations/lms/page.tsx`):**
  - Add `"LMS (LTI 1.3)"` (`GraduationCap` icon) to `NAV_ITEMS` in `DashboardShell` (`404` on custom CNAME domains via `proxy.ts`), with tabs for **Platform Registrations** (copyable per-registration `oidcLoginUrl`, `launchUrl`, `deepLinkUrl`, `jwksUrl`, optional `platformInstanceOrigin`), **Course Auto-Issuance Rules** (template, `minimumScorePct`, copyable webhook URL & one-time HMAC secret `<Dialog>`), and **Issuance & Callback Log** (`DataTable`).
- **LTI Deep Linking Picker (`apps/frontend/src/app/(public)/lti/deep-link/page.tsx`):**
  - Reads `#session=<jwt>` on mount (stripping fragment via `history.replaceState`), lets instructor select a `CredentialTemplate` + optional `minimumScorePct`, validates `new URL(deepLinkReturnUrl).protocol` client-side (`https:` or local `http://localhost` / `http://127.0.0.1` defense-in-depth blocking `javascript:` form actions), and auto-submits `<form method="POST" action={deepLinkReturnUrl}><input type="hidden" name="JWT" value={jwt} /></form>` (exact uppercase `name="JWT"` per 1EdTech Deep Linking 2.0 §4.4.1!).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **SSRF & Split-Origin LMS Cloud Safety:** `Lti13Provider` fetches `jwksUrl`, `authTokenUrl`, and `agsLineItemUrl` exclusively through `SsrfSafeHttpClient`, validating `agsLineItemUrl` origin against `{ issuer, authTokenUrl, authLoginUrl, jwksUrl, platformInstanceOrigin, rule.agsLineItemUrl }` so Canvas Cloud (`<school>.instructure.com`) works cleanly while forged arbitrary third-party URLs are blocked.
- **Per-Registration Tenant Isolation & Replay Defense:** Per-registration `/api/lti/registrations/:id/login` and workspace-scoped `lms_registrations_active_workspace_platform_uidx` eliminate cross-tenant `(issuer, clientId)` squatting in multi-tenant deployments; single-use Redis `credify:lti:state:<state>` (`GETDEL`) + `credify:lti:used-nonce:<regId>:<nonce>` (`SET NX EX 600`) block all `id_token` replays.
- **AES-GCM AAD Secret Binding & Soft-Delete Cascade (Law #4):** `encryptedToolPrivateKey` and `encryptedWebhookSecret` bind `(organizationId, recordId)` via AES-GCM AAD (`EncryptionService`) and are strictly omitted from Prisma `select` DTO projections (`scripts/repo-check.mjs`). Soft-deleting a registration atomically deactivates and soft-deletes its `LmsCourseRule` children.

---

## 6. Acceptance Criteria

- `AC-1`: Creating an `LmsRegistration` generates an RS256 keypair encrypted with AES-GCM AAD via `EncryptionService`, exposes per-registration `oidcLoginUrl` and `jwksUrl`, scopes uniqueness per workspace (`lms_registrations_active_workspace_platform_uidx`), cascades soft-delete to child `LmsCourseRule`s, and passes `scripts/repo-check.mjs` explicit `select:` checks on `lmsRegistration`, `lmsCourseRule`, and `lmsIssuanceEvent` (Law #4).
- `AC-2`: LTI 1.3 OIDC Login (`/api/lti/registrations/:id/login` & `/api/lti/login` requiring `login_hint`, forwarding `lti_message_hint`, and tolerating extra vendor params without `ValidationPipe` `400` errors) + RS256 JWT Launch (`POST /api/lti/launch` checking `azp`, `target_link_uri`, single-use `state` `GETDEL` + `used-nonce` `SET NX`) works across Canvas, Moodle, and Open edX fixtures via `Lti13Provider` with zero provider `if` branches in `LmsConnectorService` (Law #9).
- `AC-3`: Instructor `LtiDeepLinkingRequest` (sent to either `/api/lti/deep-link` or `/api/lti/launch`) mints an HKDF-isolated `credify-lti-deep-link` token (`401` on `/api/orgs` & `/api/learner/backpack`, zero cookie refresh in `apiFetch`), echoes `deep_linking_settings.data` into an RS256 `LtiDeepLinkingResponse` JWT (`kid`, `iss: clientId`, `aud: issuer`), and auto-posts uppercase `name="JWT"`; Learner role attempting Deep Linking is rejected.
- `AC-4`: Learner `LtiResourceLinkRequest` parses 1EdTech AGS 2.0 `Result[]` JSON arrays via `SsrfSafeHttpClient.requestText` (preserving Moodle query params on `lineItemUrl` and honoring `platformInstanceOrigin` on Canvas Cloud), enforces `minimumScorePct` (`SKIPPED_SCORE` → `ISSUED`), serializes concurrent double-clicks via `PROCESSING` lock so **at most one** credential is issued per `(ruleId, lmsUserSub)`, pins initial `null` `deploymentId` on first verified launch, and redirects `303` to `${portalUrl}?embed=1`.
- `AC-5`: `POST /api/lms/webhooks/:ruleId` upholds Law #8 No-Throw Discipline: verifies timestamp-bound `X-Credify-Lms-Signature` over `${timestamp}.${rawBody}` (`400` on tampered `t` or body, `404` if rule/registration soft-deleted), deduplicates already-issued learners (`200 { duplicate: true }`), and respects Law #3 (`BILLING_ENABLED !== "true"` bypasses quota; `BILLING_ENABLED === "true"` records sanitized `FAILED` when Cloud quota is exhausted).
- `AC-6`: `/integrations/lms` and `/lti/deep-link` (`name="JWT"` form post) work end-to-end in Playwright Chromium E2E tests using strictly owned `libraries/react-shared` primitives (`ADR-006`, Law #10), and both return `404` on custom CNAME domains.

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

- **Unit Suites:** `Lti13Provider` (`login_hint`/`lti_message_hint` forwarding, multi-`aud` `azp` check, `state` `GETDEL` + `used-nonce` `SET NX` replay rejection, AGS `Result[]` JSON-array parsing via `requestText`, Moodle `?type_id=1` URL construction, `resultMaximum <= 0` guard, `platformInstanceOrigin` Canvas Cloud SSRF origin check, Deep Linking `data` echo + swapped `iss`/`aud`, `${t}.${rawBody}` webhook HMAC), `LmsConnectorService` (`PROCESSING` concurrency lock, `SKIPPED_SCORE` → `ISSUED` promotion, learner-first `deploymentId` pinning, soft-delete cascade, AES-GCM AAD, Law #8 no-throw webhook handling), and React tests for `/integrations/lms` and `/lti/deep-link` (`name="JWT"` + `skipAuthRefresh`).
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + Temporal worker + local mock LTI 1.3 LMS server (serving RS256 JWKS, OAuth2 token endpoint, and AGS `Result[]` JSON array on `?type_id=1` URL with extra LMS form params `lti_storage_target` / `utf8`):
  1. Create registration via `POST /api/lms/registrations` (`deploymentId: null`, `platformInstanceOrigin` set) → verify `/api/lti/registrations/:id/jwks.json` and `/.well-known/lti-jwks.json`.
  2. Run `/api/lti/registrations/:id/login` (`login_hint` + `lti_message_hint`) → post `LtiDeepLinkingRequest` (with `deep_linking_settings.data: "csrf-123"` and extra form param `utf8=✓`) to `POST /api/lti/launch` → verify `credify-lti-deep-link` token gets `401` on `/api/orgs` → complete `/api/lti/deep-link/complete` (`minimumScorePct: 80`) and verify returned `LtiDeepLinkingResponse` JWT echoes `data === "csrf-123"` and `iss === clientId`.
  3. Launch as Learner with mock AGS array `[{ resultScore: 0.65, resultMaximum: 1 }]` → assert `SKIPPED_SCORE`, `deploymentId` pinned, and `0` credentials issued → update mock AGS array to `[{ resultScore: 0.92, resultMaximum: 1 }]` and fire two concurrent launches → assert `303` redirect to `${portalUrl}?embed=1` and **exactly `1`** `IssuedCredential` created; replay captured `id_token` → rejected!
  4. Send signed `POST /api/lms/webhooks/:ruleId` (`${t}.${rawBody}` valid → `200` + `ISSUED`; tampered `t` with same signature → `400`; soft-delete registration via `DELETE /api/lms/registrations/:id` → assert subsequent webhook returns `404`).
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Log in as issuer → visit `/integrations/lms` → create an LTI 1.3 registration → navigate to `/lti/deep-link#session=...`, select a template + `80%` threshold, click submit, and assert the posted `<form>` submits hidden input `name="JWT"` → verify event log on `/integrations/lms`.
