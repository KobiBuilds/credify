---
id: F002
title: Multi-Tenant Organizations, Workspaces, RBAC & Pure-ESM Auth (Local, Google, GitHub, Generic OIDC)
milestone: M0
wedge: Core
license_zone: AGPL-3.0
status: draft
depends_on: [F001]
---

# F002 — Tenancy, Pure-ESM Auth, OIDC SSO & RBAC

## 1. Objective & Market Link
Provide multi-tenant organization/workspace isolation and enterprise-ready authentication **without** Credify/Certifier's \$249/mo–\$10k/yr SSO cliff (`Wedge #2`) and with Postiz-grade self-hosted lockdown (`DISABLE_REGISTRATION=true`). Uses Pure-ESM primitives (`crypto.scrypt`, `jose`, `openid-client`) to eliminate legacy CJS Passport/bcrypt build issues on Node 24/26 and NestJS 12.

## 2. Explicit Non-Goals
- Per-tenant SAML 2.0 XML metadata UI (planned extension inside `AuthProviderManager` after Generic OIDC).
- Organization billing quotas (`F003`).
- Learner public portfolio `/p/[username]` (`F012`).

## 3. Data Model & Migrations
- `Role` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`, `isSystem`)
- `User` (`email`, `name`, `passwordHash` using `scrypt`, `oauthIdentities[]`, `deletedAt`) — repository **never** returns `passwordHash`.
- `Organization` (`name`, `slug`, `logoUrl`, `planTier`, `extraCredits`, `deletedAt`)
- `OrgMember`, `Workspace`, `WorkspaceMember`, `OrgInvite` (token hash + expiry + role).

## 4. Interfaces, Contracts & Endpoints
- `AuthProvider` interface & `AuthProviderManager` (`local`, `google`, `github`, `generic-oidc` via `openid-client`).
- Endpoints under `/api/auth/*`: `POST /register`, `POST /login`, `POST /logout`, `POST /refresh`, `GET /me`, `GET /oauth/:provider`, `GET /oauth/:provider/callback`, `POST /forgot-password`, `POST /reset-password`.
- Endpoints under `/api/orgs/*` and `/api/workspaces/*`: CRUD, member listing, invite send/accept, workspace switching (`x-credify-org`, `x-credify-workspace`).
- Cookie (`access_token`, `httpOnly`, `sameSite: "lax"`) + `Authorization: Bearer` validation via `jose`.

## 5. Security, Multi-Tenancy & Edge Cases
- When `DISABLE_REGISTRATION=true`, new local signups are rejected once at least 1 organization exists, unless accepting a valid `OrgInvite` or authenticating via configured `GENERIC_OIDC` (`Postiz` behavior).
- Password hashing uses Node `crypto.scrypt` with random 16-byte salt and `crypto.timingSafeEqual`.
- Every org/workspace query filters explicitly on authenticated membership and `deletedAt: null`.

## 6. Acceptance Criteria
- `AC-1`: Local register/login issues signed `jose` JWT cookies and never returns `passwordHash`.
- `AC-2`: Generic OIDC (`Authentik`/`Keycloak`/`Okta`) authenticates via `openid-client` PKCE flow.
- `AC-3`: `DISABLE_REGISTRATION=true` permits only the bootstrap org or invited/OIDC users.
- `AC-4`: Non-members receive `403 Forbidden` on any cross-org or cross-workspace query.

## 7. Verification Plan
```bash
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
```
