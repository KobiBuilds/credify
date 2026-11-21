---
id: F002
title: Multi-Tenant Organizations, Workspaces, RBAC & Pure-ESM Auth (Local, Google, GitHub, Generic OIDC)
milestone: M0
wedge: Core
license_zone: AGPL-3.0
status: verified
depends_on: [F001]
---

# F002 — Tenancy, Pure-ESM Auth, OIDC SSO & RBAC

## 1. Objective & Market Link

Provide Credify's multi-tenant organization/workspace isolation, role-based access control, and enterprise-ready authentication **without** Credly/Certifier's \$249/mo–\$10k/yr SSO cliff (`Wedge #2`) and with strict self-hosted lockdown (`DISABLE_REGISTRATION=true`).

- **Zero-Tax SSO (`CONSTITUTION.md` Law #3):** Local auth, Google OAuth/OIDC, GitHub OAuth, and Generic OIDC (`Authentik`, `Keycloak`, `Okta`, `Microsoft Entra ID`) ship unlocked for all self-hosted and Cloud deployments.
- **Pure-ESM Cryptography & Protocols (`ADR-002`):** Uses Node built-in `crypto.scrypt` + `crypto.timingSafeEqual`, `jose` (HS256 JWTs), and `openid-client` (v6 Pure-ESM PKCE) to eliminate legacy CJS `passport`/`bcrypt` native-addon build failures on Node 24 LTS and NestJS 12.
- **Strict Tenant Isolation:** Every organization and workspace query explicitly filters by authenticated membership and `deletedAt: null`, rejecting cross-tenant access with `403 Forbidden`.

---

## 2. Explicit Non-Goals

- Per-tenant SAML 2.0 XML metadata UI (planned extension inside `AuthProviderManager` after Generic OIDC).
- Organization billing fields (`planTier`, `extraCredits`, `stripeCustomerId`, `stripeSubscriptionId`) and plan quota gating — all billing schema columns and `PlanGateGuard` live strictly in `F003`.
- Production email providers (`nodemailer`, `resend`, `ses`) — `F002` defines `AuthMailerPort` + `ConsoleAuthMailer`; `F003` wires `EmailService` into `AUTH_MAILER_PORT`.
- Mandatory email verification gate before local login (nullable `emailVerifiedAt` is persisted and populated on verified OAuth/OIDC logins; optional verification-link enforcement is deferred).
- Storing external OAuth provider access/refresh tokens (`OAuthIdentity` stores identity linkage metadata only, avoiding unnecessary secret storage and eliminating any dependency on `F003`'s `EncryptionService`).
- Frontend auth/onboarding UI pages and SWR hooks (`F004`).
- Learner public portfolio `/p/[username]` (`F012`).
- Scoped B2B API keys `cred_live_`/`cred_test_` and `CombinedAuthGuard` (`F008`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f002_tenancy_auth_rbac`). All primary keys use `@id @default(uuid())`, and all database tables/columns map to `snake_case`.

### 3.1 Prisma Models

1. **`Role`** (`@@map("roles")`)
   - `id String @id @default(uuid())`
   - `key String @unique` — system keys: `"OWNER"`, `"ADMIN"`, `"MEMBER"`, `"VIEWER"` (extensible string key for future custom roles)
   - `displayName String @map("display_name")`
   - `description String?`
   - `permissions String[]` — typed permission identifiers (see Section 3.3)
   - `isSystem Boolean @default(false) @map("is_system")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - **Seeding:** Idempotently seeded via `prisma/seed.ts` **and** `RolesService.ensureSystemRoles()` on module boot (`upsert` by `key`) so fresh deployments and tests always have the 4 system roles present.

2. **`User`** (`@@map("users")`)
   - `id String @id @default(uuid())`
   - `email String @unique` — always normalized via `email.trim().toLowerCase()`
   - `name String`
   - `avatarUrl String? @map("avatar_url")`
   - `passwordHash String? @map("password_hash")` — nullable for OAuth/OIDC-only users; format `scrypt:v1:<N>:<r>:<p>:<saltB64>:<hashB64>`
   - `emailVerifiedAt DateTime? @map("email_verified_at")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - **Explicit `select` Projection (`CONSTITUTION.md` Law #4):** `USER_PUBLIC_SELECT` selects `{ id, email, name, avatarUrl, emailVerifiedAt, createdAt, updatedAt }` and **never** includes `passwordHash`. Only the private repository method `findAuthCredentialsByEmail()` reads `passwordHash`, and its return value never leaves `AuthService`.

3. **`OAuthIdentity`** (`@@map("oauth_identities")`)
   - `id String @id @default(uuid())`
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `provider String` (`"google" | "github" | "generic-oidc"`)
   - `providerAccountId String @map("provider_account_id")`
   - `email String?`
   - `displayName String? @map("display_name")`
   - `avatarUrl String? @map("avatar_url")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Constraints & indexes: `@@unique([provider, providerAccountId])`, `@@index([userId])`
   - **No external provider tokens stored.**

4. **`RefreshToken`** (`@@map("refresh_tokens")`)
   - `id String @id @default(uuid())`
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `familyId String @map("family_id")` — UUID linking a refresh rotation chain for reuse detection
   - `tokenHash String @unique @map("token_hash")` — SHA-256 hex digest of raw 32-byte base64url refresh token
   - `expiresAt DateTime @map("expires_at")`
   - `revokedAt DateTime? @map("revoked_at")`
   - `replacedByTokenId String? @map("replaced_by_token_id")`
   - `userAgent String? @map("user_agent")`
   - `ipAddress String? @map("ip_address")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Indexes: `@@index([userId])`, `@@index([familyId])`, `@@index([expiresAt])`
   - **Explicit `select` Projection:** `tokenHash` is never returned to controllers or serialized into HTTP responses.

5. **`PasswordResetToken`** (`@@map("password_reset_tokens")`)
   - `id String @id @default(uuid())`
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `tokenHash String @unique @map("token_hash")` — SHA-256 hex digest of raw 32-byte base64url token
   - `expiresAt DateTime @map("expires_at")` (1 hour TTL)
   - `usedAt DateTime? @map("used_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Indexes: `@@index([userId])`, `@@index([expiresAt])`
   - **Explicit `select` Projection:** `tokenHash` is never returned to controllers.

6. **`Organization`** (`@@map("organizations")`)
   - `id String @id @default(uuid())`
   - `name String`
   - `slug String @unique` — lowercase slug matching `/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/` (3–63 chars)
   - `logoUrl String? @map("logo_url")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Indexes: `@@index([deletedAt])`
   - *Note:* Billing columns (`planTier`, `extraCredits`, Stripe IDs) are added exclusively in `F003`.

7. **`OrgMember`** (`@@map("org_members")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `roleId String @map("role_id")` (FK → `Role.id`, `onDelete: Restrict`)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Constraints & indexes: `@@unique([organizationId, userId])`, `@@index([userId])`, `@@index([organizationId, roleId])`

8. **`Workspace`** (`@@map("workspaces")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `name String`
   - `slug String` — lowercase slug matching `/^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])$/`
   - `isDefault Boolean @default(false) @map("is_default")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Constraints & indexes: `@@unique([organizationId, slug])`, `@@index([organizationId, deletedAt])`

9. **`WorkspaceMember`** (`@@map("workspace_members")`)
   - `id String @id @default(uuid())`
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `userId String @map("user_id")` (FK → `User.id`, `onDelete: Cascade`)
   - `roleId String? @map("role_id")` (FK → `Role.id`, `onDelete: Restrict`; when `null`, inherits the user's `OrgMember` role)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Constraints & indexes: `@@unique([workspaceId, userId])`, `@@index([userId])`

10. **`OrgInvite`** (`@@map("org_invites")`)
    - `id String @id @default(uuid())`
    - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
    - `workspaceId String? @map("workspace_id")` (FK → `Workspace.id`, `onDelete: SetNull`; optional target workspace)
    - `email String` (normalized lowercase)
    - `roleId String @map("role_id")` (FK → `Role.id`, `onDelete: Restrict`)
    - `tokenHash String @unique @map("token_hash")` — SHA-256 hex digest of raw 32-byte base64url invite token
    - `invitedByUserId String @map("invited_by_user_id")` (FK → `User.id`, `onDelete: Cascade`)
    - `expiresAt DateTime @map("expires_at")` (default 7 days)
    - `acceptedAt DateTime? @map("accepted_at")`
    - `revokedAt DateTime? @map("revoked_at")`
    - `createdAt DateTime @default(now()) @map("created_at")`
    - Indexes: `@@index([organizationId, email])`, `@@index([expiresAt])`
    - **Explicit `select` Projection:** `ORG_INVITE_PUBLIC_SELECT` always omits `tokenHash`.

### 3.2 Encrypted Fields at Rest

None in `F002`. Passwords use one-way salted `scrypt`; refresh/reset/invite tokens store one-way SHA-256 hashes; ephemeral OAuth PKCE transactions use a short-lived AES-256-GCM encrypted `httpOnly` cookie (`oauth_tx`) keyed via HKDF derived from `JWT_SECRET` (not persisted to Postgres).

### 3.3 System Roles & Permission Inheritance

| System Role | Default Permissions | Workspace Access Rule |
| :--- | :--- | :--- |
| `OWNER` | `org:read`, `org:update`, `org:delete`, `org:members:read`, `org:members:manage`, `org:invites:manage`, `workspace:create`, `workspace:read`, `workspace:update`, `workspace:delete`, `workspace:members:manage` | Implicitly inherits full access to **all** workspaces in the organization without requiring a `WorkspaceMember` row. |
| `ADMIN` | `org:read`, `org:update`, `org:members:read`, `org:members:manage`, `org:invites:manage`, `workspace:create`, `workspace:read`, `workspace:update`, `workspace:delete`, `workspace:members:manage` | Implicitly inherits full access to **all** workspaces in the organization without requiring a `WorkspaceMember` row. Cannot promote to/demote/remove `OWNER` or delete the org. |
| `MEMBER` | `org:read`, `org:members:read`, `workspace:read` | Accesses **only** workspaces where they have a `WorkspaceMember` row. Effective workspace role = `workspaceMember.role?.key ?? orgMember.role.key`. |
| `VIEWER` | `org:read`, `workspace:read` | Accesses **only** workspaces where they have a `WorkspaceMember` row (read-only unless elevated via `workspaceMember.roleId`). |

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Pluggable Interfaces (`libraries/server/src/providers/auth/`)

Per `CONSTITUTION.md` Law #9, `AuthService` never branches on provider names (`if (provider === "google")`). All auth flows dispatch through typed interfaces:

```ts
export type AuthProviderId = "local" | "google" | "github" | "generic-oidc";

export interface OAuthAuthorizationRequest {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
}

export interface OAuthCallbackParams {
  callbackUrl: URL;
  expectedState: string;
  codeVerifier: string;
  expectedNonce: string;
  redirectUri: string;
}

export interface ExternalUserProfile {
  provider: Exclude<AuthProviderId, "local">;
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl?: string;
}

export interface AuthProvider {
  readonly id: AuthProviderId;
  readonly displayName: string;
  readonly kind: "credentials" | "oauth";
  isEnabled(): boolean;
  createAuthorizationUrl?(req: OAuthAuthorizationRequest): Promise<string>;
  exchangeCallback?(params: OAuthCallbackParams): Promise<ExternalUserProfile>;
}
```

- **`AuthProviderManager`:** DI registry of `LocalScryptProvider`, `GoogleOidcProvider`, `GitHubOAuthProvider`, and `GenericOidcProvider` (built on `openid-client` v6 PKCE). Exposes `listEnabledProviders()`, `getProvider(id)`, and `getOAuthProvider(id)`.
- **`AuthMailerPort` (`AUTH_MAILER_PORT` DI token):**
  ```ts
  export interface AuthMailerPort {
    sendPasswordResetEmail(input: {
      to: string;
      recipientName: string;
      resetUrl: string;
      expiresAt: Date;
    }): Promise<void>;

    sendOrgInviteEmail(input: {
      to: string;
      organizationName: string;
      invitedByName: string;
      roleName: string;
      inviteUrl: string;
      expiresAt: Date;
    }): Promise<void>;
  }
  ```
  - Default `F002` implementation: `ConsoleAuthMailer` (structured NestJS `Logger` output in dev/test; zero SMTP dependency). `F003` replaces the binding with `EmailService` without modifying `AuthService` or `OrgInviteService`.

### 4.2 Environment Variables & `ConfigurationChecker` Updates (`@credify/helpers`)

Existing `.env.example` variables used by `F002`:
- `JWT_SECRET`, `FRONTEND_URL`, `API_BASE_URL`, `REDIS_URL`, `DISABLE_REGISTRATION`
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`
- `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`
- `GENERIC_OIDC_ENABLED`, `GENERIC_OIDC_DISPLAY_NAME`, `GENERIC_OIDC_ISSUER_URL`, `GENERIC_OIDC_CLIENT_ID`, `GENERIC_OIDC_CLIENT_SECRET`

Additional optional Generic OIDC JIT variables (added to `.env.example` & `ConfigurationChecker`):
- `GENERIC_OIDC_DEFAULT_ORG_SLUG` (optional string; if omitted and exactly 1 active org exists, Generic OIDC JIT joins that sole org; set `"none"` to disable auto-join)
- `GENERIC_OIDC_DEFAULT_ROLE` (optional `"MEMBER" | "VIEWER"`, defaults to `"MEMBER"`)

**`ConfigurationChecker` extensions in `@credify/helpers`:**
- When `GENERIC_OIDC_ENABLED === "true"`: require valid `http://`/`https://` `GENERIC_OIDC_ISSUER_URL`, non-empty `GENERIC_OIDC_CLIENT_ID`, and non-empty `GENERIC_OIDC_CLIENT_SECRET`; if `GENERIC_OIDC_DEFAULT_ROLE` is set, validate it is `"MEMBER"` or `"VIEWER"`.
- Pair validation: if `GOOGLE_CLIENT_ID` is set without `GOOGLE_CLIENT_SECRET` (or vice versa), report an `error`. Same for `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`.

### 4.3 Token, Cookie & Transport Conventions

- **Access Token:** Short-lived JWT (`15m` TTL), signed via `jose` `HS256` with `JWT_SECRET`, claims `{ sub: userId, email, jti, type: "access" }`. Delivered via `httpOnly` cookie `access_token` (`path: "/"`, `sameSite: "lax"`, `secure: isHttps`) **and** returned in JSON response for API/SDK/non-browser clients. Accepted via `Authorization: Bearer <token>` header (takes precedence) or `access_token` cookie.
- **Refresh Token:** Opaque 32-byte random base64url token (`30d` TTL), SHA-256 hash stored in `RefreshToken` with `familyId`. Delivered via `httpOnly` cookie `refresh_token` (`path: "/api/auth"`, `sameSite: "lax"`, `secure: isHttps`) **and** accepted in `POST /api/auth/refresh` JSON body (`{ refreshToken }`) as fallback for non-browser clients.
- **OAuth Transaction Cookie (`oauth_tx`):** Short-lived (`10m` TTL) AES-256-GCM encrypted `httpOnly` cookie (`path: "/api/auth"`, `sameSite: "lax"`, `secure: isHttps`) storing `{ provider, state, codeVerifier, nonce, inviteToken?, returnTo? }`. Encryption key derived via `crypto.hkdfSync("sha256", JWT_SECRET, "credify-oauth-tx", "aes-256-gcm", 32)`. Cleared immediately on callback.
- **CORS & Middleware (`apps/backend/src/main.ts`):** Enable `cookie-parser` and strict CORS (`origin: [FRONTEND_URL]`, `credentials: true`, `allowedHeaders: ["Authorization", "Content-Type", "x-credify-org", "x-credify-workspace", "Credify-Version"]`).

### 4.4 Auth Endpoints (`/api/auth/*`)

All routes use global prefix `/api` and DTO validation (`whitelist: true`, `forbidNonWhitelisted: true`).

| Method | Path | Auth / Guard | Request / Query | Response / Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/auth/providers` | Public | — | `200 { registrationEnabled: boolean, providers: Array<{ id, kind, displayName }> }` |
| `POST` | `/api/auth/register` | Public + `AuthRateLimitGuard` | `{ email, password (8–128 chars), name, inviteToken? }` | `201 { user, accessToken, organizationId? }` + sets `access_token` & `refresh_token` cookies. Creates `User` only (no auto-org); if `inviteToken` is provided, validates & atomically redeems invite. |
| `POST` | `/api/auth/login` | Public + `AuthRateLimitGuard` | `{ email, password }` | `200 { user, accessToken }` + sets `access_token` & `refresh_token` cookies. `401` on invalid credentials or deleted user. |
| `POST` | `/api/auth/refresh` | Public (cookie or body) + `AuthRateLimitGuard` | Cookie `refresh_token` or `{ refreshToken? }` | `200 { user, accessToken }` + rotates `RefreshToken` row & cookies. Reuse of already-rotated/revoked token revokes entire `familyId` and returns `401`. |
| `POST` | `/api/auth/logout` | Optional Auth | Cookie `refresh_token` or `{ refreshToken? }` | `200 { loggedOut: true }` — revokes active refresh token family & clears `access_token` and `refresh_token` cookies. |
| `GET` | `/api/auth/me` | `JwtAuthGuard` | — | `200 { user, organizations: Array<{ id, name, slug, logoUrl, role, workspaces: Array<{ id, name, slug, isDefault, role }> }> }` |
| `GET` | `/api/auth/oauth/:provider` | Public | Query: `inviteToken?`, `returnTo?` (`/`-relative path only) | `302` redirect to provider authorization URL with PKCE `S256` challenge + sets encrypted `oauth_tx` cookie. `404` if provider unknown/disabled. |
| `GET` | `/api/auth/oauth/:provider/callback` | Public | Query: provider `code`, `state` + `oauth_tx` cookie | Exchanges code via `AuthProvider.exchangeCallback()`, links/provisions user, redeems `inviteToken` or runs Generic OIDC JIT join, sets `access_token` & `refresh_token` cookies, clears `oauth_tx`, and `302` redirects to `${FRONTEND_URL}${returnTo ?? "/"}`. |
| `POST` | `/api/auth/forgot-password` | Public + `AuthRateLimitGuard` | `{ email }` | Always `200 { accepted: true }` (anti-enumeration). If active user exists, creates 1h `PasswordResetToken` and dispatches via `AuthMailerPort`. Never returns raw token. |
| `POST` | `/api/auth/reset-password` | Public + `AuthRateLimitGuard` | `{ token, newPassword (8–128 chars) }` | `200 { reset: true }`. Validates single-use unexpired token, updates `passwordHash`, marks `usedAt`, and revokes all user `RefreshToken` rows. `400` on invalid/expired/used token. |

### 4.5 Organizations, Members & Invites Endpoints (`/api/orgs/*`)

Tenant header rules:
- `x-credify-org`: Must be a valid UUID on tenant-scoped endpoints. Missing or malformed header returns `400 Bad Request` (no silent fallback to an arbitrary org).
- Non-members or cross-org IDs always receive `403 Forbidden`.

| Method | Path | Guards / Required Role | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/orgs` | `JwtAuthGuard` | — | `200` list of active (`deletedAt: null`) organizations where authenticated user is a member, including user's role. |
| `POST` | `/api/orgs` | `JwtAuthGuard` | — | `201` creates `Organization` + auto-creates default `Workspace` (`name: "Default"`, `slug: "default"`, `isDefault: true`) + creates `OrgMember` (`OWNER`) in one transaction. Under `DISABLE_REGISTRATION=true`, permitted only when active `organizationCount === 0` (bootstrap) OR user is already an `OWNER` of at least one org; otherwise `403`. Returns `409` on duplicate slug. |
| `GET` | `/api/orgs/current` | `JwtAuthGuard` + `OrgContextGuard` | `x-credify-org` | `200` active organization details + caller's effective org role & permissions. |
| `PATCH` | `/api/orgs/current` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `200` updates `name`, `slug`, `logoUrl`. Returns `409` on slug conflict. |
| `DELETE` | `/api/orgs/current` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER` | `x-credify-org` | `200 { deleted: true }` soft-deletes organization (`deletedAt = now()`) and its workspaces (`deletedAt = now()`). |
| `GET` | `/api/orgs/current/members` | `JwtAuthGuard` + `OrgContextGuard` + `org:members:read` | `x-credify-org` | `200` lists org members with `USER_PUBLIC_SELECT` + role details. |
| `PATCH` | `/api/orgs/current/members/:userId` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `200` updates member's org role. Blocks demoting the last `OWNER` (`400`). `ADMIN` cannot modify an `OWNER` or assign `OWNER` (`403`). |
| `DELETE` | `/api/orgs/current/members/:userId` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `200 { removed: true }` removes `OrgMember` and all `WorkspaceMember` rows in that org for the user. Blocks removing the last `OWNER` (`400`). `ADMIN` cannot remove an `OWNER` (`403`). |
| `GET` | `/api/orgs/current/invites` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `200` lists pending invites (`acceptedAt: null`, `revokedAt: null`) without `tokenHash`. |
| `POST` | `/api/orgs/current/invites` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `201 { invite, inviteUrl }`. Body: `{ email, roleKey, workspaceId? }`. `ADMIN` cannot invite `OWNER` (`403`). Validates `workspaceId` belongs to org (`400`). Dispatches via `AuthMailerPort` and returns one-time `inviteUrl` (`${FRONTEND_URL}/invites/accept?token=...`) so self-hosters without SMTP can copy/share immediately. |
| `DELETE` | `/api/orgs/current/invites/:inviteId` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `200 { revoked: true }` sets `revokedAt = now()` for org-scoped invite. |
| `POST` | `/api/orgs/invites/inspect` | Public + `AuthRateLimitGuard` | — | Body: `{ token }` (never in URL path to avoid log leakage). `200 { organizationName, roleKey, invitedEmail, workspaceName?, expiresAt }` for valid pending invite; `404`/`410` if invalid/expired/used/revoked. |
| `POST` | `/api/orgs/invites/accept` | `JwtAuthGuard` | — | Body: `{ token }`. Strictly enforces case-insensitive `user.email === invite.email` (`403` on mismatch). Atomically creates `OrgMember` (and `WorkspaceMember` for `invite.workspaceId` or default workspace when role is `MEMBER`/`VIEWER`) and sets `acceptedAt = now()`. Returns `200 { organizationId, workspaceId?, roleKey }`. |

### 4.6 Workspaces & Workspace Members Endpoints (`/api/workspaces/*`)

All `/api/workspaces/*` endpoints require `JwtAuthGuard` + `OrgContextGuard` (`x-credify-org`). Endpoints operating on a specific workspace context additionally accept `x-credify-workspace` (UUID) via `WorkspaceContextGuard`.

| Method | Path | Guards / Role | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` | `/api/workspaces` | `JwtAuthGuard` + `OrgContextGuard` | `x-credify-org` | `200` lists active (`deletedAt: null`) workspaces in the org visible to caller (`OWNER`/`ADMIN`: all org workspaces; `MEMBER`/`VIEWER`: only workspaces where caller has a `WorkspaceMember` row). |
| `POST` | `/api/workspaces` | `JwtAuthGuard` + `OrgContextGuard` + `OWNER\|ADMIN` | `x-credify-org` | `201` creates workspace `{ name, slug }` scoped to org. `409` on duplicate `(organizationId, slug)`. |
| `GET` | `/api/workspaces/current` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` | `x-credify-org`, `x-credify-workspace` | `200` active workspace details + caller's effective workspace role. Returns `403` if workspace belongs to another org or caller lacks workspace membership. |
| `PATCH` | `/api/workspaces/current` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `OWNER\|ADMIN` | `x-credify-org`, `x-credify-workspace` | `200` updates `name`, `slug`. |
| `DELETE` | `/api/workspaces/current` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `OWNER\|ADMIN` | `x-credify-org`, `x-credify-workspace` | `200 { deleted: true }` soft-deletes workspace (`deletedAt = now()`). Rejects with `400` if it is the last active workspace in the org. If `isDefault` was `true`, promotes another active workspace to `isDefault = true` in the same transaction. |
| `GET` | `/api/workspaces/current/members` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` | `x-credify-org`, `x-credify-workspace` | `200` lists explicit `WorkspaceMember` rows (with `USER_PUBLIC_SELECT` and effective role). |
| `POST` | `/api/workspaces/current/members` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `OWNER\|ADMIN` | `x-credify-org`, `x-credify-workspace` | `201` adds an existing `OrgMember` (`{ userId, roleKey? }`) to the workspace. Returns `400` if `userId` is not a member of the organization. |
| `DELETE` | `/api/workspaces/current/members/:userId` | `JwtAuthGuard` + `OrgContextGuard` + `WorkspaceContextGuard` + `OWNER\|ADMIN` | `x-credify-org`, `x-credify-workspace` | `200 { removed: true }` removes `WorkspaceMember` row. |

---

## 5. Security, Multi-Tenancy & Edge Cases

### 5.1 Password Hashing (`LocalScryptProvider`)
- Uses Node `crypto.scrypt` with random 16-byte salt, key length 64 bytes, parameters `N = 16384`, `r = 8`, `p = 1`, encoded as `scrypt:v1:16384:8:1:<saltB64>:<hashB64>`.
- Verification decodes stored parameters, derives key, and compares via `crypto.timingSafeEqual`.
- Password length enforced strictly between 8 and 128 characters to prevent both weak passwords and CPU DoS.

### 5.2 `DISABLE_REGISTRATION=true` Matrix
When `DISABLE_REGISTRATION === "true"`:
- **Bootstrap (`userCount === 0`):** First local `POST /api/auth/register` (or first OAuth login) is permitted so the self-hoster can create the initial admin user, who then creates the first org via `POST /api/orgs`. Checking `userCount === 0` (rather than `organizationCount === 0` alone) closes the pre-org registration race window.
- **Post-bootstrap (`userCount >= 1`):**
  - `POST /api/auth/register` without a valid matching `inviteToken` → `403 Forbidden`.
  - Google / GitHub first-time login for an unknown user without a valid matching `inviteToken` → `403 Forbidden` (existing linked users can still sign in).
  - Generic OIDC (`GENERIC_OIDC_ENABLED=true`) first-time login → **permitted** (JIT user creation). If `inviteToken` is present, redeems the invite; otherwise, unless `GENERIC_OIDC_DEFAULT_ORG_SLUG === "none"`, resolves `GENERIC_OIDC_DEFAULT_ORG_SLUG` (or the sole active org when `organizationCount === 1`) and auto-creates `OrgMember` with `GENERIC_OIDC_DEFAULT_ROLE` (default `"MEMBER"`) plus `WorkspaceMember` for that org's default workspace.
  - `POST /api/orgs` once `organizationCount >= 1` → permitted only if the caller is an `OWNER` of at least one active org; otherwise `403 Forbidden`.

### 5.3 OAuth/OIDC Account Linking & Open-Redirect Protection
- **Lookup order:**
  1. Existing `OAuthIdentity` matching `(provider, providerAccountId)` → sign in that user (reject `401` if `user.deletedAt !== null`).
  2. Existing `User` matching normalized `email`:
     - If `profile.emailVerified === true` → auto-link by creating `OAuthIdentity` and setting `emailVerifiedAt = user.emailVerifiedAt ?? now()`. (For GitHub, `GitHubOAuthProvider` explicitly queries `GET /user/emails` and selects only the `primary && verified` email.)
     - If `profile.emailVerified !== true` → reject with `409 Conflict` (prevents pre-hijacking / account takeover via unverified email).
  3. New `User` → enforce `DISABLE_REGISTRATION` matrix above, create `User` (`passwordHash: null`, `emailVerifiedAt: profile.emailVerified ? now() : null`) + `OAuthIdentity`.
- **`returnTo` validation:** Only relative paths starting with `/` and NOT starting with `//` (nor containing `\`) are accepted; invalid values fall back to `/` to prevent open redirects.

### 5.4 Refresh Token Rotation & Reuse Detection
- `POST /api/auth/refresh` looks up `SHA-256(rawToken)`.
- If the token is already marked `revokedAt !== null` or `replacedByTokenId !== null`, treat as token theft/replay: immediately revoke **all** `RefreshToken` rows sharing `familyId`, clear cookies, and return `401 Unauthorized`.
- On valid refresh, atomically mark the old token `revokedAt = now()` + `replacedByTokenId = newToken.id` and issue a new token in the same `familyId`.

### 5.5 Rate Limiting & Tenant Isolation
- `AuthRateLimitGuard` protects `/api/auth/register`, `/api/auth/login`, `/api/auth/refresh`, `/api/auth/forgot-password`, `/api/auth/reset-password`, and `/api/orgs/invites/inspect` using Redis sliding/fixed window counters (`REDIS_URL`), automatically falling back to an in-memory store when Redis is not connected (e.g., unit/integration tests). Exceeding limits returns `429 Too Many Requests` with `Retry-After`.
- Every org/workspace repository method requires `organizationId` (and `workspaceId` where applicable) and explicitly filters `deletedAt: null`. Cross-org or cross-workspace probes always return `403 Forbidden`.
- Structural guards prevent removing or demoting the last `OWNER` of an organization (`400 Bad Request`) and prevent soft-deleting the last active workspace of an organization (`400 Bad Request`).

---

## 6. Acceptance Criteria

- `AC-1`: `POST /api/auth/register` and `POST /api/auth/login` hash/verify passwords with `crypto.scrypt` + `crypto.timingSafeEqual`, issue `jose` HS256 `access_token` (15m) + rotating DB-backed `refresh_token` (30d) `httpOnly` cookies, and **never** expose `passwordHash` or `tokenHash` in any response or repository public projection.
- `AC-2`: `POST /api/auth/refresh` rotates the refresh token within the same `familyId`, and replaying a previously rotated token revokes the entire `familyId` and returns `401 Unauthorized`; `POST /api/auth/logout` revokes the family and clears cookies.
- `AC-3`: `GenericOidcProvider` (`openid-client` v6 PKCE), `GoogleOidcProvider`, and `GitHubOAuthProvider` execute behind the `AuthProvider` / `AuthProviderManager` registry (zero provider `if` branches in `AuthService`), storing PKCE `state`/`codeVerifier`/`nonce` in the encrypted `oauth_tx` cookie and refusing to auto-link unverified email collisions (`409`).
- `AC-4`: When `DISABLE_REGISTRATION=true`, local/Google/GitHub signups are permitted for the first bootstrap user (`userCount === 0`) and rejected (`403`) thereafter unless redeeming a valid email-matched `OrgInvite`; Generic OIDC JIT creates the user and auto-joins the configured/sole org with `GENERIC_OIDC_DEFAULT_ROLE`; `POST /api/orgs` is restricted to bootstrap (`organizationCount === 0`) or existing org `OWNER`s.
- `AC-5`: Org `OWNER`/`ADMIN` implicitly access all workspaces in their org, while `MEMBER`/`VIEWER` access only workspaces where they hold a `WorkspaceMember` row; any cross-org or unauthorized workspace request via `x-credify-org` / `x-credify-workspace` returns `403 Forbidden` (and missing/invalid UUID header returns `400 Bad Request`).
- `AC-6`: `OrgInvite` enforces case-insensitive email matching, supports redemption via `POST /api/orgs/invites/accept`, `POST /api/auth/register` (`inviteToken`), and OAuth (`?inviteToken=...`), supports `POST /api/orgs/invites/inspect` (body-only token), and returns one-time `inviteUrl` to inviting admins while `POST /api/auth/forgot-password` returns `200 { accepted: true }` without leaking reset tokens or email existence.
- `AC-7`: Structural guards block removing/demoting the last `OWNER` (`400`) and deleting the last active workspace (`400`); `ConfigurationChecker` validates `GENERIC_OIDC_*` and Google/GitHub client ID/secret pairs; `GET /api/auth/providers` returns enabled providers and `registrationEnabled`.
- `AC-8`: Prisma migration + client generation (`pnpm run db:generate`) and full monorepo verification (`pnpm run verify`) pass with zero lint, typecheck, test, or build errors.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm run verify
```
