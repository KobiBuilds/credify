---
id: F038
title: Account Menu Dropdown, Inline Appearance Switcher & Personal /account Page
milestone: M9
wedge: Core / UX
license_zone: AGPL-3.0
status: verified
depends_on: [F002, F003, F004, F031, F036]
---

# F038 — Account Menu Dropdown, Inline Appearance Switcher & Personal `/account` Page

## 1. Objective & UX Rationale

Consolidate top-bar user controls and deliver a dedicated personal account surface while strictly preserving Credify's Personal vs. Organization boundary (`CONSTITUTION.md` Laws #2, #3, #4, #6, #9, #10):

1. **Compact Sticky Top-Header Account Pill Dropdown (`AccountMenu`):**
   - Replace the standalone `[Light | Dark | System]` pill and `[Name / Email | Sign out]` bar in `DashboardShell`'s sticky top bar with a single right-aligned **Account Pill** (`UserAvatar` + Display Name + Chevron on desktop; `UserAvatar` + Chevron on mobile).
   - Keep the left side of the desktop top header clean and empty (mobile retains the sidebar hamburger button and organization name).
   - Clicking the pill opens a WAI-ARIA 1.2 compliant disclosure popover (`DropdownMenu`, owned native primitive in `@credify/react-shared`) containing:
     - **Identity Header** (outside `role="menu"`): `UserAvatar`, Display Name, Email, and `Verified` / `Unverified` badge.
     - **Personal Account Navigation** (`DropdownMenuGroup` with `role="menu"` and `role="menuitem"` items supporting `ArrowDown`/`ArrowUp`/`Home`/`End` navigation):
       - `Profile & Preferences` → `/account`
       - `Password & Security` → `/account?tab=security`
       - `Active Sessions` → `/account?tab=sessions`
     - **Inline Appearance Switcher** (outside `role="menu"`): `Appearance` label + `<ThemeToggle fullWidth />` (`Light` | `Dark` | `System`) which updates the theme live **without closing the popover** so users can preview Warm Paper & Graphite immediately.
     - **Sign Out Footer:** Red `Sign out` action separated by a hairline divider.
2. **Dedicated Personal `/account` Surface (Zero Schema Migration):**
   - Reachable from the Account Menu (leaving `/settings` strictly scoped to Organization & Workspace settings under `Advanced Settings`).
   - Three URL-synced tabs (`?tab=profile|security|sessions`):
     - **Profile:** Edit display name (`1–120` chars), upload PNG/JPEG/WebP profile photo (`<= 2 MB`, binary magic-byte validated, zero SVG) stored via platform `StorageService` and served through a provider-agnostic public avatar route, remove photo, and view read-only Email + `Verified`/`Unverified` badge (with `Resend verification email` when unverified).
     - **Password & Security:** Automatically adapts to `user.hasPassword` — **Update Password** (`currentPassword` + `newPassword` + confirmation) when a password exists, or **Set a Password** (`newPassword` + confirmation) for OAuth-only users (`passwordHash === null`). Atomically updates `passwordHash`, revokes all other active web `RefreshToken` families (keeping the caller's current browser session alive), invalidates all unused `PasswordResetToken` rows, and dispatches a best-effort security alert email pointing to non-tokenized `${FRONTEND_URL}/forgot-password`. Also displays read-only Connected Sign-In Methods (`OAuthIdentity`).
     - **Active Sessions:** Lists active web login sessions (`RefreshToken`) sorted with `This device` (`isCurrent: true`) first, showing `deviceSummary`, full `ipAddress`, signed-in and expiry timestamps, individual `Revoke` on other sessions, and `Sign out other devices` with a native `<Dialog>` confirmation. MCP OAuth client refresh tokens remain explicitly independent of web login sessions.

---

## 2. Explicit Non-Goals

- Adding Prisma schema migrations or new database tables/columns (all required fields already exist on `User`, `OAuthIdentity`, `RefreshToken`, and `PasswordResetToken`).
- Changing the user's primary email address (email remains read-only in `F038`).
- Allowing users to unlink OAuth identities or manage MCP OAuth client integrations from `/account`.
- Introducing third-party UI component libraries, CSS-in-JS, or `process.env.NEXT_PUBLIC_*` reads in client code (`CONSTITUTION.md` Law #10).
- Serving user avatars through `/api/storage/*` (which only serves `STORAGE_PROVIDER=local` and fails with `404` on S3/GCS); avatars MUST be served through a provider-agnostic endpoint backed by `StorageService.get(...)` (`CONSTITUTION.md` Law #9).

---

## 3. Data Model & Zero-Migration Reuse

No Prisma schema changes or SQL migrations are required. Existing columns reused strictly with explicit Prisma `select` projections (`CONSTITUTION.md` Law #4):

- `User`: `id` (`usr_...`), `email`, `name`, `avatarUrl`, `passwordHash` (nullable for OAuth-only accounts), `emailVerifiedAt`, `deletedAt`, `suspendedAt`, `createdAt`, `updatedAt`.
- `OAuthIdentity`: `id`, `userId`, `provider`, `email`, `displayName`, `avatarUrl`, `createdAt` (strictly omitting `providerAccountId` from API responses).
- `RefreshToken`: `id` (`rft_...`), `userId`, `familyId`, `tokenHash`, `expiresAt`, `revokedAt`, `replacedByTokenId`, `userAgent`, `ipAddress`, `createdAt` (strictly omitting `tokenHash` and `familyId` from API responses).
- `PasswordResetToken`: `userId`, `usedAt` (invalidated atomically on password change/set).

---

## 4. API & Security Contracts

### 4.1 Authenticated Account Endpoints (`apps/backend/src/api/auth/auth.controller.ts`)

All routes require `JwtAuthGuard` + `AuthRateLimitGuard` and read the current browser session token from the existing `REFRESH_TOKEN_COOKIE` (`refresh_token`, `Path=/api/auth`):

| Method & Path | Rate Limit | Request / Params | Response / Status Codes |
| :--- | :--- | :--- | :--- |
| `GET /api/auth/me` | existing | — | Backwards-compatible `{ user: PublicUser & { hasPassword: boolean }, organizations }` (never returns `passwordHash`) |
| `PATCH /api/auth/me` | `20 / 60s` | `UpdateProfileDto { name: string (1..120 trimmed) }` | `200 { user }` (`400` on blank/invalid name, `403` if suspended) |
| `POST /api/auth/me/avatar` | `10 / 60s` | `UploadAvatarDto { mimeType: "image/png" \| "image/jpeg" \| "image/webp", imageBase64: string }` (scoped `4mb` JSON body parser strictly on `/api/auth/me/avatar`) | `200 { user }` (`400 INVALID_AVATAR_FORMAT` / `AVATAR_TOO_LARGE` when `> 2 MiB` decoded or magic bytes mismatch; SVG forbidden) |
| `DELETE /api/auth/me/avatar` | `10 / 60s` | — | `200 { user }` (`avatarUrl: null`, best-effort deletes prior Credify-managed object) |
| `POST /api/auth/change-password` | `10 / 300s` | `ChangePasswordDto { currentPassword?: string, newPassword: string (8..128) }` | `200 { updated: true, action: "changed" \| "set", revokedOtherSessions: number }`. Errors: `400 CURRENT_PASSWORD_REQUIRED`, `401 INVALID_CURRENT_PASSWORD`, `400 PASSWORD_UNCHANGED`, `403` suspended. |
| `GET /api/auth/security` | `60 / 60s` | — | `200 AccountSecurityResponseDto { hasPassword, emailVerifiedAt, oauthIdentities, sessions }` (capped at 100 active sessions; sorted `isCurrent: true` first, then `createdAt DESC`) |
| `DELETE /api/auth/sessions/:sessionId` | `20 / 60s` | `sessionId` validated via `ParseEntityIdPipe("rft")` | `200 { revoked: true }`. Errors: `400` malformed ID, `404` unknown or cross-user session (zero IDOR), `400 CANNOT_REVOKE_CURRENT_SESSION`. |
| `DELETE /api/auth/sessions` | `10 / 60s` | Requires active `refresh_token` cookie belonging to caller | `200 { revokedCount: number }`. Error: `400 CURRENT_SESSION_REQUIRED` if no active current session cookie. |

### 4.2 Provider-Agnostic Public Avatar Route (`apps/backend/src/api/auth/public-avatars.controller.ts`)

- `GET /api/public/avatars/:userId/:fileName` (`AuthRateLimitGuard`, `180 / 60s`)
- Validates `:userId` via `ParseEntityIdPipe("usr")` and `:fileName` strictly against `/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$/i` (rejecting path traversal or non-raster extensions with `404`).
- Reads bytes from `StorageService.get("public/avatars/${userId}/${fileName}")` so local, S3, and GCS backends behave identically (`Law #9`).
- Emits hardened headers:
  - `Content-Type: image/png | image/jpeg | image/webp`
  - `Cache-Control: public, max-age=31536000, immutable`
  - `Content-Security-Policy: default-src 'none'; img-src 'self' data:; sandbox`
  - `X-Content-Type-Options: nosniff`
  - `Cross-Origin-Resource-Policy: cross-origin`

### 4.3 Security & Reliability Invariants

1. **Orphan & Cleanup Safety:** If `userRepository.updateProfile` throws after `storageService.upload`, the newly uploaded avatar object MUST be best-effort deleted before rethrowing. Upon successful upload or removal, any prior Credify-managed avatar matching `public/avatars/${userId}/<uuid>.<ext>` is best-effort deleted (external OAuth URLs are never deleted).
2. **Atomic Password Rotation:** `scrypt` hashing runs *outside* any database transaction. Inside `prisma.$transaction`, Credify atomically updates `user.passwordHash`, revokes other active `refreshToken` rows (`revokedAt: null`, `expiresAt: { gt: now }`, excluding `currentFamilyId` when present), and marks all unused `passwordResetToken` rows (`usedAt: null`) as `usedAt: now`.
3. **Security Alert Email:** After committing a password change or initial password set, `AuthService` invokes `AuthMailerPort.sendPasswordChangedEmail` (HTML-escaped, non-tokenized `${FRONTEND_URL}/forgot-password` link) inside a `try/catch` so outbound mail latency or failures never roll back or fail the password update.
4. **Frontend `apiFetch` 401 Guard:** When a `401` JSON response contains `code === "INVALID_CURRENT_PASSWORD"`, `apiFetch` MUST skip `/auth/refresh` and auto-retry so entering a wrong current password does not rotate refresh tokens or re-run `scrypt`, while generic `401` responses from expired JWTs still transparently refresh once and retry.
5. **Avatar URL Sanitization & Recovery:** `UserAvatar` validates `avatarUrl` to allow only `http:`, `https:`, or relative `/` paths (blocking `//`, `javascript:`, `data:`) and tracks load failures per-URL (`failedUrl === safeAvatarUrl`) so updating `avatarUrl` recovers immediately.

---

## 5. Acceptance Criteria

- **AC-1 (Header De-Cluttering & Sticky Top Bar):** `DashboardShell` removes the standalone top-bar `ThemeToggle` and `[Name/Email | Sign out]` bar and replaces them with a single right-aligned `AccountMenu` pill trigger (`data-testid="account-menu-trigger"`) that stays pinned at the top of the viewport on long scrolled pages, displays `UserAvatar` + Display Name + Chevron on desktop and `UserAvatar` + Chevron on mobile, and never renders `ThemeToggle` or `Sign out` inside `<aside>`.
- **AC-2 (Accessible Disclosure Popover & Inline Appearance Switcher):** Opening `AccountMenu` renders `data-testid="account-menu-panel"` without `role="menu"` on the outer panel; places Identity Header (`Verified`/`Unverified`) and `<ThemeToggle fullWidth />` outside `role="menu"`; wraps `/account`, `/account?tab=security`, and `/account?tab=sessions` links in `DropdownMenuGroup` (`role="menu"` + `role="menuitem"`) with `ArrowDown`/`ArrowUp`/`Home`/`End` keyboard navigation; restores focus to the trigger on `Escape`; closes on outside pointer-down; and keeps the popover open when toggling Light/Dark/System themes.
- **AC-3 (`GET /api/auth/me` Password State):** `GET /api/auth/me` includes `user.hasPassword: boolean` (`true` when `passwordHash !== null`, `false` for OAuth-only users) and never exposes `passwordHash`.
- **AC-4 (Display Name Update):** `PATCH /api/auth/me` trims and validates `1–120` character names, persists via `UserRepository.updateProfile` (`USER_PUBLIC_SELECT`), and `/account` Profile tab updates the top-header pill immediately upon save.
- **AC-5 (Provider-Agnostic Avatar Upload, Serving & Removal):** `POST /api/auth/me/avatar` accepts `<= 2 MB` base64 PNG/JPEG/WebP verified by binary magic bytes (rejecting SVG, spoofed bytes, and `> 2 MB` payloads with `400`), stores under `public/avatars/<userId>/<uuid>.<ext>`, rolls back orphan uploads on DB failure, deletes prior managed avatars on replace/remove, and serves avatars via `GET /api/public/avatars/:userId/:fileName` with `nosniff`, strict `sandbox` CSP, immutable cache, and `Cross-Origin-Resource-Policy: cross-origin`.
- **AC-6 (OAuth-Only Initial Password Set):** Users with `passwordHash === null` see "Set a Password" on `/account?tab=security`, can call `POST /api/auth/change-password` without `currentPassword` (receiving `{ updated: true, action: "set" }`), and can subsequently log in with email and password.
- **AC-7 (Atomic Password Rotation, Alert Email & Non-Refresh 401):** Users with an existing password must supply `currentPassword` (`400 CURRENT_PASSWORD_REQUIRED` if missing, `401 INVALID_CURRENT_PASSWORD` if wrong, `400 PASSWORD_UNCHANGED` if equal). Valid changes atomically update `passwordHash`, revoke other active web sessions while keeping the caller's current `refresh_token` family alive, invalidate unused `PasswordResetToken` rows, send a best-effort HTML-escaped alert email with non-tokenized `/forgot-password` link, and `apiFetch` does not call `/auth/refresh` on `401 INVALID_CURRENT_PASSWORD`.
- **AC-8 (Active Sessions & IDOR Protection):** `GET /api/auth/security` returns `oauthIdentities` (without `providerAccountId`) and active web `sessions` sorted `isCurrent: true` first with `deviceSummary`, full `ipAddress`, and timestamps (without `tokenHash` or `familyId`). `DELETE /api/auth/sessions/:sessionId` rejects malformed IDs (`400`), cross-user/unknown IDs (`404`), and the caller's current session (`400 CANNOT_REVOKE_CURRENT_SESSION`); `DELETE /api/auth/sessions` revokes all other active families while keeping the current session alive.
- **AC-9 (WCAG 2.1 AA & Responsive Polish):** Open `AccountMenu` popover and all three `/account` tabs pass `axe-core` WCAG 2.1 AA (`0` critical/serious violations) in Light (Warm Paper) and Dark (Warm Graphite) themes across Desktop (`1440×900`) and Mobile (`390×844`) with zero horizontal overflow and zero console/CSP errors.
- **AC-10 (Constitution & Architecture Parity):** Zero Prisma migrations, zero third-party UI kits, zero `process.env.NEXT_PUBLIC_*` in client code, zero raw SQL, strict Pure ESM `.js` imports, and zero paywall gating in self-hosted mode.

---

## 6. Verification Plan

1. **Static, Type, Lint, Unit & Build Gate:**
   - `pnpm run verify` (`repo:check`, `lint`, `format:check`, `typecheck`, `test`, `build`)
2. **Live Backend E2E (PostgreSQL 18.7 + Redis 8):**
   - `pnpm --filter @credify/backend exec node ../../scripts/e2e-prepare-schema.mjs e2e_backend 2 -- vitest run --config vitest.e2e.config.ts test/e2e/f038-account-profile-security.e2e.spec.ts test/e2e/auth-tenancy.e2e.spec.ts`
   - `pnpm run test:e2e`
3. **Live Browser Playwright E2E (Desktop + Mobile, Light + Dark, WCAG 2.1 AA):**
   - `ALLOW_PRIVATE_WEBHOOK_TARGETS=true pnpm run test:e2e:browser` (covering `f038-account-menu.e2e.spec.ts`, updated `app-shell.e2e.spec.ts`, and `visual-a11y.e2e.spec.ts`)
4. **Independent Read-Only Mode B Review (`ADR-008`):**
   - Read-only `research` subagent audits `git diff main...HEAD` against `F038`, `specs/CONSTITUTION.md`, and `AGENTS.md` until `APPROVE`.
