---
id: F012
title: Privacy-Respecting Engagement Analytics (Views, Claims, Downloads, Shares) & Optional Learner Backpack (/p/[username])
milestone: M2
wedge: W2
license_zone: AGPL-3.0
status: in-progress
depends_on: [F011]
---

# F012 — Privacy-Respecting Engagement Analytics (Views, Claims, Downloads, Shares) & Optional Learner Backpack (`/p/[username]`)

> **Implementation Sequencing Note:** `F012` depends directly on `F011` (and transitively `F009`), consuming `PublicPortalService.resolveHostContext`, `PublicIssuerProfileDto`, `PortalUrlService`, `RecipientPortalClient` extension slots, `GET /api/public/credentials/:id/preview`, and `apps/frontend/src/proxy.ts`. `F009` and `F011` must reach `verified` before `F012` implementation begins.

## 1. Objective & Market Link

Close the post-issuance feedback loop for credential issuers while giving learners an **optional**, zero-lock-in public showcase (`Wedge #2`, `ADR-006`) without ever compromising recipient privacy or forcing accounts on `/c/[id]`:

- **Cookieless, Zero-PII Engagement Analytics:** Track credential `VIEW`, `UNIQUE_VIEW`, `CLAIM`, `DOWNLOAD` (`pdf | png | svg` recorded authoritatively server-side on successful downloads; `jsonld` recorded via client beacon), `SHARE` (`linkedin | copy_link | x | email`), and `VERIFY` events with **zero tracking cookies, zero third-party analytics scripts, and zero raw IP addresses stored in PostgreSQL**. Daily-rotating Redis-salted hashes deduplicate 24-hour unique views ephemerally, bot/crawler user agents (e.g. `LinkedInBot`, `Slackbot`) are filtered out, and daily rollup rows (`CredentialAnalyticsDaily`) power fast issuer dashboards and CSV exports at `/analytics`.
- **Explicit, Login-Free Claim Semantics:** Record explicit `CLAIM` conversions when a recipient clicks the HMAC-signed `?claim=<token>` CTA from their issuance email (stripping `?claim=` from the URL bar immediately after posting) or saves a credential to their optional Learner Backpack — updating `IssuedCredential.claimedAt` idempotently once per credential while keeping `/c/[id]` 100% viewable without claiming or signing in.
- **Optional Passwordless Learner Backpack (`/p/[username]` & `/backpack`):** Provide a dedicated `LearnerProfile` identity model completely isolated from issuer `User` accounts and RBAC (cryptographically separated via HKDF-derived signing key + `aud: "credify-learner"` + dedicated `credify_learner_session` cookie). Learners optionally verify their email via a single-use passwordless magic link anchored strictly to `FRONTEND_URL`, choose a `/p/[username]` handle, curate which earned credentials are public vs. private (explicit opt-in per credential), edit their headline/bio/social links, and delete/opt-out of their profile cleanly (with PostgreSQL partial unique indexes enabling clean re-signup without resurrecting old JWTs or stale PII). Custom CNAME domains (`/p/[username]` on `certs.acme.edu`) filter strictly to that organization's visible credentials (returning `404` if none exist) to preserve white-label tenant boundaries.

---

## 2. Explicit Non-Goals

- Third-party analytics embeds (Google Analytics, Segment, PostHog) or persistent cross-site tracking cookies.
- Raw per-request IP/geo/device event logs stored in PostgreSQL.
- Outbound `credential.claimed` webhook events (may be added in a future API version; `F012` keeps `F008`'s `WebhookEventType` contract unchanged).
- Learner password login or social OAuth login (learner authentication is strictly passwordless magic-link email verification on `FRONTEND_URL`).
- Allowing learners to import external third-party badges issued outside Credify into `/p/[username]` (deferred post-MVP).
- Public directory/search index of all learners across the platform (profiles are accessible only via direct `/p/[username]` link).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f012_analytics_and_learner_backpack`).

### 3.1 Prisma Models, Partial Indexes & Repository Projections

1. **`IssuedCredential` Extensions (`F006` / `F008` model)**
   - Add two nullable timestamp columns:
     - `firstViewedAt DateTime? @map("first_viewed_at")`
     - `claimedAt DateTime? @map("claimed_at")`
   - Add inverse relations:
     - `analyticsDaily CredentialAnalyticsDaily[]`
     - `learnerVisibilities LearnerCredentialVisibility[]`
   - **Repository Projections (`libraries/server/src/database/repositories/issued-credential.repository.ts`, Law #4):**
     - Add `firstViewedAt: true` and `claimedAt: true` to `ISSUED_CREDENTIAL_ISSUER_SELECT` (and expose both on `IssuedCredentialDto`; keep both **strictly omitted** from `ISSUED_CREDENTIAL_PUBLIC_SELECT` and `PublicCredentialResponseDto`).
     - Add internal-only repository methods (never returned to controllers):
       - `findInternalForClaimEmail(organizationId, workspaceId, credentialId)` — explicit `select` including `id`, `organizationId`, `workspaceId`, `recipientName`, `recipientEmail`, `achievementName`, `identitySalt`, `isTest`, `sendRecipientEmail` (used by `B2bCredentialsService.sendCredentialEmail` to compute `ClaimTokenUtil` without exposing `identitySalt` on issuer DTOs).
       - `findInternalForAnalytics(credentialId)` — explicit `select` including `id`, `organizationId`, `workspaceId`, `templateId`, `identitySalt`, `status`, `isTest`, `deletedAt`, `firstViewedAt`, `claimedAt`.
       - `markFirstViewedIfUnset(credentialId, now)` — conditional `updateMany` (`where: { id: credentialId, firstViewedAt: null, deletedAt: null }`).
       - `markClaimedIfUnset(credentialId, now)` — conditional `updateMany` (`where: { id: credentialId, claimedAt: null, deletedAt: null }`).

2. **`CredentialAnalyticsDaily`** (`@@map("credential_analytics_daily")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `workspaceId String @map("workspace_id")` (FK → `Workspace.id`, `onDelete: Cascade`)
   - `templateId String? @map("template_id")` (FK → `CredentialTemplate.id`, `onDelete: SetNull`)
   - `credentialId String @map("credential_id")` (FK → `IssuedCredential.id`, `onDelete: Cascade`)
   - `date DateTime @db.Date` — UTC calendar date (`YYYY-MM-DD`)
   - `viewsCount Int @default(0) @map("views_count")`
   - `uniqueViewsCount Int @default(0) @map("unique_views_count")`
   - `claimsCount Int @default(0) @map("claims_count")`
   - `downloadsPdfCount Int @default(0) @map("downloads_pdf_count")`
   - `downloadsPngCount Int @default(0) @map("downloads_png_count")`
   - `downloadsSvgCount Int @default(0) @map("downloads_svg_count")`
   - `downloadsJsonLdCount Int @default(0) @map("downloads_jsonld_count")`
   - `sharesLinkedinCount Int @default(0) @map("shares_linkedin_count")`
   - `sharesCopyLinkCount Int @default(0) @map("shares_copy_link_count")`
   - `sharesOtherCount Int @default(0) @map("shares_other_count")`
   - `verifiesCount Int @default(0) @map("verifies_count")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization`, `workspace Workspace`, `template CredentialTemplate?`, `credential IssuedCredential`
   - Constraints & Indexes:
     - `@@unique([credentialId, date])`
     - `@@index([organizationId, workspaceId, date])`
     - `@@index([workspaceId, templateId, date])`

3. **`LearnerProfile`** (`@@map("learner_profiles")`)
   - `id String @id @default(uuid())`
   - `email String` — normalized lowercase email (**no** table-wide `@unique`; enforced via active-row partial unique index below so soft-deleted learners can cleanly re-sign up with a fresh `id` without resurrecting pre-deletion JWTs!)
   - `username String?` — lowercase URL slug matching `SLUG_REGEX` (3–63 chars; nullable until learner picks a handle; enforced via active-row partial unique index below)
   - `displayName String @map("display_name")`
   - `headline String?` — max 160 chars
   - `bio String?` — max 500 chars
   - `avatarUrl String? @map("avatar_url")` — validated `https://` URL (max 2048 chars; `http://` only when `ALLOW_HTTP_DID_WEB === "true"`)
   - `linkedinUrl String? @map("linkedin_url")` — validated `https://` URL (max 2048 chars)
   - `websiteUrl String? @map("website_url")` — validated `https://` URL (max 2048 chars)
   - `isPublic Boolean @default(true) @map("is_public")`
   - `emailVerifiedAt DateTime @map("email_verified_at")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `credentialVisibilities LearnerCredentialVisibility[]`
   - Indexes & Partial Unique Constraints (in migration SQL):
     - `@@index([username, isPublic, deletedAt])`
     - `@@index([email, deletedAt])`
     - `CREATE UNIQUE INDEX learner_profiles_active_email_uidx ON learner_profiles (email) WHERE deleted_at IS NULL;`
     - `CREATE UNIQUE INDEX learner_profiles_active_username_uidx ON learner_profiles (username) WHERE username IS NOT NULL AND deleted_at IS NULL;`
   - **Explicit `select` Projection (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`):**
     - Add `"learnerProfile"`, `"learnerMagicLinkToken"`, and `"learnerCredentialVisibility"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs` so explicit `select` projections (including nested `credential` selects on `LearnerCredentialVisibility`) are mechanically enforced!
     - `LEARNER_PROFILE_PUBLIC_SELECT` strictly omits `email` and `emailVerifiedAt` when serving `/p/[username]`.

4. **`LearnerMagicLinkToken`** (`@@map("learner_magic_link_tokens")`)
   - `id String @id @default(uuid())`
   - `email String` — normalized lowercase recipient email
   - `tokenHash String @unique @map("token_hash")` — SHA-256 hex digest of 32-byte random raw token
   - `contextCredentialId String? @map("context_credential_id")` — optional credential ID to auto-claim after sign-in
   - `expiresAt DateTime @map("expires_at")` — 15 minutes from creation
   - `usedAt DateTime? @map("used_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - Indexes: `@@index([email, createdAt])`, `@@index([expiresAt])`
   - `tokenHash` is strictly omitted from all public projections.

5. **`LearnerCredentialVisibility`** (`@@map("learner_credential_visibilities")`)
   - `id String @id @default(uuid())`
   - `learnerProfileId String @map("learner_profile_id")` (FK → `LearnerProfile.id`, `onDelete: Cascade`)
   - `credentialId String @map("credential_id")` (FK → `IssuedCredential.id`, `onDelete: Cascade`)
   - `isVisible Boolean @default(false) @map("is_visible")` — explicit opt-in per credential
   - `sortOrder Int @default(0) @map("sort_order")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `learnerProfile LearnerProfile`, `credential IssuedCredential`
   - Constraints & Indexes:
     - `@@unique([learnerProfileId, credentialId])`
     - `@@index([learnerProfileId, isVisible, sortOrder])`

6. **Inverse Relations on Existing Models**
   - Add `analyticsDaily CredentialAnalyticsDaily[]` on `Organization`, `Workspace`, and `CredentialTemplate`.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`libraries/helpers/src/contracts/analytics-backpack.contracts.ts`)

Export pure TypeScript contracts from `@credify/helpers` (re-exported from `libraries/helpers/src/index.ts` and `libraries/react-shared/src/index.ts`, per `ADR-008`):
- Extend `IssuedCredentialDto` (`credentials.contracts.ts`) with `firstViewedAt: string | null` and `claimedAt: string | null`.
- `AnalyticsEventType = "VIEW" | "CLAIM" | "DOWNLOAD" | "SHARE" | "VERIFY"`
- `AnalyticsDownloadFormat = "pdf" | "png" | "svg" | "jsonld"`
- `AnalyticsClientDownloadFormat = "jsonld"` (PDF/PNG/SVG are recorded authoritatively server-side on successful downloads)
- `AnalyticsShareChannel = "linkedin" | "copy_link" | "x" | "email"`
- `AnalyticsDailyPointDto`: `{ date: string; views: number; uniqueViews: number; claims: number; downloads: number; shares: number; verifies: number }`
- `AnalyticsSummaryKpisDto`: `{ totalIssued: number; totalClaimed: number; claimRatePct: number; totalViews: number; totalUniqueViews: number; totalDownloads: number; totalShares: number; totalVerifies: number; downloadsByFormat: { pdf: number; png: number; svg: number; jsonld: number }; sharesByChannel: { linkedin: number; copyLink: number; other: number } }`
- `AnalyticsTopCredentialDto`: `{ credentialId: string; recipientName: string; achievementName: string; claimedAt: string | null; views: number; uniqueViews: number; downloads: number; shares: number; verifies: number }`
- `WorkspaceAnalyticsOverviewDto`: `{ from: string; to: string; templateId: string | null; kpis: AnalyticsSummaryKpisDto; series: AnalyticsDailyPointDto[]; topCredentials: AnalyticsTopCredentialDto[] }`
- `CredentialAnalyticsDetailDto`: `{ credentialId: string; firstViewedAt: string | null; claimedAt: string | null; totals: Omit<AnalyticsSummaryKpisDto, "totalIssued" | "totalClaimed" | "claimRatePct">; series: AnalyticsDailyPointDto[] }`
- `LearnerProfileSelfDto`: `{ id, email, username, displayName, headline, bio, avatarUrl, linkedinUrl, websiteUrl, isPublic, createdAt, updatedAt }`
- `LearnerBackpackCredentialDto`: `{ id: string; organizationId: string; issuerName: string; issuerLogoUrl: string | null; achievementName: string; achievementDescription: string; status: CredentialStatusKey; effectiveStatus: CredentialStatusKey; issuedAt: string; expiresAt: string | null; portalUrl: string; previewImageUrl: string | null; isVisible: boolean; sortOrder: number }` (`previewImageUrl` is `null` when `status === "REVOKED"` or `!pngKey`)
- `PublicLearnerCredentialCardDto`: `{ id: string; organizationId: string; issuerName: string; issuerLogoUrl: string | null; achievementName: string; achievementDescription: string; effectiveStatus: "ACTIVE" | "EXPIRED"; issuedAt: string; expiresAt: string | null; portalUrl: string; previewImageUrl: string | null }` (strictly omits `recipientEmail`, `identitySalt`, and private fields)
- `PublicLearnerProfileDto`: `{ username: string; displayName: string; headline: string | null; bio: string | null; avatarUrl: string | null; linkedinUrl: string | null; websiteUrl: string | null; isCustomDomain: boolean; scopedIssuer: PublicIssuerProfileDto | null; credentials: PublicLearnerCredentialCardDto[] }`
- `RESERVED_LEARNER_USERNAMES`: `readonly string[]` (`["admin", "analytics", "api", "api-keys", "auth", "backpack", "batch", "billing", "c", "credentials", "domains", "forgot-password", "health", "invites", "login", "logout", "onboarding", "orgs", "p", "portal-home", "register", "reset-password", "settings", "team", "templates", "verify", "webhooks", "well-known"]`)

### 4.2 Analytics & Claim Services (`libraries/server/src/domains/analytics/`)

1. **`ClaimTokenUtil`** (`claim-token.util.ts`):
   - Generates deterministic, URL-safe, stateless HMAC-SHA256 claim tokens bound to each credential's `id` and private `identitySalt`:
     `base64url(HMAC-SHA256(JWT_SECRET, "credify:claim:v1:" + credentialId + ":" + identitySalt))`
   - Verifies by checking equal byte lengths before `crypto.timingSafeEqual` (preventing `RangeError` / `500` on arbitrary-length tokens).
   - `B2bCredentialsService.sendCredentialEmail` loads the credential via `findInternalForClaimEmail(...)` and appends `?claim=<token>` to the email's `portalUrl` CTA link.
   - **Recipient Email `PATCH` Hygiene (`CredentialsService.patchCredential`):** When an issuer updates `IssuedCredential.recipientEmail` via `PATCH` (which already rotates `identitySalt`, invalidating old claim tokens), inside the same transaction delete any existing `LearnerCredentialVisibility` rows for that `credentialId` and reset `claimedAt = null` so a previously mistyped email address never retains backpack ownership or claim state for the corrected recipient!

2. **`AnalyticsService`** (`analytics.service.ts`):
   - **Privacy-Safe Unique View Deduplication & Redis Concurrency Safety:**
     - Obtains today's ephemeral 32-byte salt in Redis (`credify:analytics:salt:<YYYY-MM-DD>`) using `SET key randomSalt NX EX 129600` followed by `GET key` read-back so concurrent workers at UTC midnight converge on the exact same winning salt!
     - Mirrors `RateLimiterService`'s `NODE_ENV === "test" && !FORCE_REDIS_IN_TESTS` pattern so unit tests never block on Redis while `pnpm run test:e2e` exercises live Redis 8 (`ADR-008`). When Redis is unavailable, degrades non-throwingly to a bounded TTL-evicting in-memory LRU/Map (max 10,000 entries) so memory stays bounded.
     - Computes `visitorHash = SHA-256(dailySalt + "|" + credentialId + "|" + clientIp + "|" + truncatedUa)` and calls `SET credify:analytics:uv:<YYYY-MM-DD>:<visitorHash> 1 NX EX 129600`. Newly set → increments both `viewsCount` and `uniqueViewsCount`; existing → increments `viewsCount` only. **Neither `clientIp` nor `visitorHash` is ever persisted to PostgreSQL.**
     - Reverse-proxy client IP extraction respects Express `trust proxy` (adding optional `TRUST_PROXY` env support in `apps/backend/src/app.bootstrap.ts`, optional validation in `ConfigurationChecker`, and a placeholder entry in `.env.example` so Caddy/Cloudflare deployments preserve distinct visitor IPs for ephemeral hashing rather than collapsing all visitors to loopback).
   - **Bot & Prefetch Filtering:** Skips `VIEW` recording (returning `{ accepted: false }`) if `User-Agent` matches known bots/unfurlers (`bot|crawler|spider|slurp|facebookexternalhit|linkedinbot|slackbot|discordbot|twitterbot|whatsapp|curl|wget|python-requests|go-http-client`) or if `Purpose`/`Sec-Purpose` header contains `prefetch`.
   - **First-View & Test-Credential Hygiene:** Skips analytics persistence silently whenever `credential.isTest === true` or `credential.deletedAt !== null`. On non-bot `VIEW`, atomically sets `firstViewedAt` via `issuedCredentialRepository.markFirstViewedIfUnset(credentialId, now)`.
   - **Idempotent Claim Recording (`recordClaim`):**
     - For public `POST /api/public/analytics/events` with `eventType: "CLAIM"`: requires `claimToken` (verifies against `credential.identitySalt`; returns `403` on missing/invalid token or unknown/deleted credential; rejects `REVOKED` credentials with `409 CREDENTIAL_REVOKED`; returns `202 { accepted: false }` for `isTest: true`).
     - Atomically calls `issuedCredentialRepository.markClaimedIfUnset(credentialId, now)` — only when `count === 1` does it increment `claimsCount` on today's `CredentialAnalyticsDaily` row.
   - **Authoritative Server-Side Download Hook (`PublicCredentialsController.downloadPublicCredential`):**
     - Applies `AuthRateLimitGuard` (`120 req / 60s`) to `downloadPublicCredential` and invokes `analyticsService.recordDownload(credentialId, format)` **strictly after** `loadPublicDownloadArtifact` succeeds (so `404` and `409 CREDENTIAL_REVOKED` never increment download counters), wrapped in `try/catch` + log so analytics issues never break downloads.
   - **Exact Cohort KPI Math & Overview Query (`getWorkspaceOverview`):**
     - Validates `from` and `to` (`YYYY-MM-DD`, default last 30 UTC days inclusive): returns `400 Bad Request` on malformed dates, `from > to`, or span `> 365` days.
     - `totalIssued`: count of non-deleted, `isTest: false` `IssuedCredential` rows in `(organizationId, workspaceId[, templateId])` with `issuedAt ∈ [from 00:00:00.000Z, to 23:59:59.999Z]`.
     - `totalClaimed`: count of that **exact cohort** (`issuedAt ∈ [from, to]`) with `claimedAt IS NOT NULL` — guaranteeing `0 <= claimRatePct <= 100` (`claimRatePct = totalIssued === 0 ? 0 : Number(((totalClaimed / totalIssued) * 100).toFixed(1))`)!
     - Engagement totals (`totalViews`, `totalUniqueViews`, `totalDownloads`, `totalShares`, `totalVerifies`, format/channel breakdowns) and `series` aggregate `CredentialAnalyticsDaily` across `[from, to]`, **zero-filling every missing UTC date** in `[from, to]`.
     - `topCredentials`: top `20` credentials in the workspace ordered by `views DESC, downloads DESC, credentialId ASC`.
     - `GET /api/analytics/credentials/:id`: filters strictly by `(organizationId, workspaceId, credentialId, deletedAt: null)`, returning `404` on cross-workspace access.
   - **CSV Export (`exportWorkspaceAnalyticsCsv`):**
     - Granularity: one row per UTC date per credential with engagement in `[from, to]`, columns `date,credentialId,recipientName,achievementName,claimedAt,views,uniqueViews,claims,downloadsPdf,downloadsPng,downloadsSvg,downloadsJsonLd,sharesLinkedin,sharesCopyLink,sharesOther,verifies`.
     - Neutralizes CSV formula injection for any cell matching `/^[\t\r\n ]*[=+\-@\t\r]/` by prefixing `'`. Sets `Content-Type: text/csv; charset=utf-8`, `Content-Disposition: attachment; filename="credify-analytics-<from>-to-<to>.csv"`, `X-Content-Type-Options: nosniff`.

### 4.3 Learner Backpack Services & Auth (`libraries/server/src/domains/backpack/`)

1. **`LearnerJwtService` & `LearnerJwtGuard`** (`learner-jwt.service.ts`, `apps/backend/src/common/guards/learner-jwt.guard.ts`):
   - Derives a dedicated 32-byte HS256 signing key via **`crypto.hkdfSync("sha256", jwtSecret, "credify-learner-jwt", "hs256", 32)`** (matching `deriveOAuthTxKey` in `auth.crypto.ts`), signing `{ sub: learnerProfile.id, email: learnerProfile.email, type: "learner" }` with `aud: "credify-learner"` (7-day TTL).
   - Cookie: `credify_learner_session` (`HttpOnly`, `SameSite=Lax`, `Path=/`, `Max-Age=604800`, `Secure` computed identically to `apps/backend/src/common/utils/auth-cookies.util.ts`: `apiBase.startsWith("https://") || frontendUrl.startsWith("https://")`).
   - **`LearnerJwtGuard` Extraction & Active-DB Check:** Extracts token from `req.cookies["credify_learner_session"]` (or `Authorization: Bearer <token>` if cookie absent), verifies via `LearnerJwtService` (`aud === "credify-learner"`, `type === "learner"`, HKDF key), AND loads the active `LearnerProfile` (`id = payload.sub AND deletedAt IS NULL`) from PostgreSQL on every request — returning `401 Unauthorized` immediately if the profile was deleted (`DELETE /api/learner/profile`), ensuring deleted 7-day JWTs cannot survive across tabs/devices!
   - Cryptographic HKDF key separation + `type` + `aud` guarantees bidirectional rejection: learner JWTs sent via `Bearer` or `access_token` cookie fail `401` on issuer endpoints, and issuer JWTs sent via `credify_learner_session` cookie or `Bearer` fail `401` on `/api/learner/*`.

2. **`LearnerBackpackService`** (`learner-backpack.service.ts`):
   - `requestMagicLink(email, contextCredentialId?)`:
     - Normalizes email (`normalizeEmail(email)`).
     - **Uniform Pre-Lookup Rate Limiting (preserving anti-enumeration):** Calls `RateLimiterService.consume("learner-magic-link:email:" + sha256(normalizedEmail), 3, 900)` **before** querying `IssuedCredential`/`LearnerProfile` (hashing the email so plaintext emails are not stored as Redis keys; returning uniform `429` if exceeded regardless of whether credentials exist).
     - Checks whether at least one non-deleted, non-test `IssuedCredential` exists for `recipientEmail` (or an active `LearnerProfile` exists). Always returns `200 { sent: true, message: "If credentials exist for this email, a sign-in link has been sent." }`.
     - **Canonical Origin Pinning (Zero Token-Theft Vector):** Always constructs the magic link strictly from configured **`FRONTEND_URL`**: `${frontendUrl}/backpack/verify?token=${rawToken}` (never interpolating client-supplied `Origin`, `Host`, or `Referer` headers!).
     - Stores SHA-256 `tokenHash` in `LearnerMagicLinkToken` (15-min TTL) and dispatches email via `EmailService.send(...)`.
   - `verifyMagicLink(rawToken)`:
     - Atomically marks `LearnerMagicLinkToken.usedAt = now()` (`updateMany` where `tokenHash = hash AND usedAt IS NULL AND expiresAt > now()`). Rejects invalid/expired/reused tokens with `401`.
     - Looks up active `LearnerProfile` (`email = normalizedEmail AND deletedAt IS NULL`). If absent, creates a **fresh `LearnerProfile` row with a new UUID `id`** (`isPublic: true`, nullable headline/bio/links `null`, `displayName` defaulted from latest `IssuedCredential.recipientName`, handling concurrent `P2002` race via retry lookup) — **never** resurrecting a soft-deleted row or its pre-deletion JWTs!
     - If `contextCredentialId` matches a non-deleted, non-test, non-revoked credential owned by `email`, triggers idempotent `AnalyticsService.recordClaim(...)` and ensures a `LearnerCredentialVisibility` row exists (`isVisible: false` until opted in, or toggled explicitly by learner).
     - Returns `{ profile: LearnerProfileSelfDto, token }`.
   - `getMyBackpack(learnerProfileId)`:
     - Queries all non-deleted, non-test `IssuedCredential` rows where `recipientEmail = profile.email` (ordered `issuedAt DESC`), left-joined with `LearnerCredentialVisibility` (explicit nested `select` projections on both models!), returning `{ profile, credentials: LearnerBackpackCredentialDto[] }`.
   - `updateProfile(learnerProfileId, dto)`:
     - Validates `username` (lowercased, `SLUG_REGEX`, rejecting `RESERVED_LEARNER_USERNAMES` with `400`, returning `409 USERNAME_TAKEN` if active conflict), validates `avatarUrl`/`linkedinUrl`/`websiteUrl` (`https://` only, max 2048 chars; `http://` only when `ALLOW_HTTP_DID_WEB === "true"`), and updates profile.
   - `setCredentialVisibility(learnerProfileId, credentialId, isVisible, sortOrder?)`:
     - Verifies non-deleted, non-test credential has `recipientEmail === profile.email` (`404` otherwise).
     - Upserts `LearnerCredentialVisibility`; if `isVisible === true` and `credential.status !== "REVOKED"`, triggers idempotent `AnalyticsService.recordClaim(...)`.
   - `deleteProfile(learnerProfileId)`:
     - Inside a `$transaction`: soft-deletes `LearnerProfile` (`deletedAt = new Date()`, `isPublic = false`, `username = null`, scrubbing `headline = null`, `bio = null`, `avatarUrl = null`, `linkedinUrl = null`, `websiteUrl = null`) and deletes all `LearnerCredentialVisibility` rows for `learnerProfileId` without touching any `IssuedCredential`.
   - `getPublicProfile(rawUsername, effectiveHost)`:
     - Normalizes `username = rawUsername.trim().toLowerCase()`.
     - Resolves `hostContext = await publicPortalService.resolveHostContext(effectiveHost)` (using `F011`'s trusted host rule!).
     - Loads active `LearnerProfile` (`username, isPublic: true, deletedAt: null`) via `LEARNER_PROFILE_PUBLIC_SELECT` (omitting `email`). Returns `404` if not found.
     - Loads visible credentials where `isVisible === true`, `deletedAt === null`, `isTest === false`, `status !== "REVOKED"`, `recipientEmail === profile.email`, and — when `hostContext.isCustomDomain === true` — `organizationId === hostContext.issuer.id`.
     - **Custom-Domain Zero-Credential Isolation:** When `hostContext.isCustomDomain === true` and `credentials.length === 0`, throws `404 NotFoundException` (preventing cross-tenant learner presence leaks on white-label domains!).
     - Resolves the portal origin once per unique `cred.organizationId` via `PortalUrlService.resolvePortalOrigin(cred.organizationId, hostContext.isCustomDomain ? hostContext.hostname : null)` (avoiding N+1 lookups on multi-org platform profiles) and formats each card's `portalUrl` via `PortalUrlService.formatCredentialPortalUrl(origin, cred.id)`.

### 4.4 RBAC Permissions (`libraries/server/src/domains/rbac/rbac.constants.ts`)

Add permission:
- `"workspace:analytics:read"` (granted to `OWNER`, `ADMIN`, `MEMBER`, `VIEWER`).

### 4.5 Backend HTTP Endpoints (`apps/backend/src/api/analytics/` & `apps/backend/src/api/backpack/`)

1. **Public Analytics Ingestion (`PublicAnalyticsController` at `/api/public/analytics`)**
   - `POST /api/public/analytics/events` — unauthenticated, `@UseGuards(AuthRateLimitGuard)` (`120 req / 60s per IP`)
     - Body (`RecordAnalyticsEventDto`):
       - `credentialId`: UUID (required)
       - `eventType`: `"VIEW" | "CLAIM" | "DOWNLOAD" | "SHARE" | "VERIFY"` (required)
       - `format`: required and strictly `"jsonld"` when `eventType === "DOWNLOAD"` (`400` for `"pdf" | "png" | "svg"` or missing `format`, eliminating download double-counting since `pdf`/`png`/`svg` are recorded server-side!)
       - `channel`: required (`"linkedin" | "copy_link" | "x" | "email"`) when `eventType === "SHARE"` (`x` and `email` increment `sharesOtherCount`)
       - `claimToken`: required string when `eventType === "CLAIM"` (`403` if invalid/missing or credential unknown/deleted; `409 CREDENTIAL_REVOKED` if revoked)
     - Returns `202 { accepted: boolean, claimed?: boolean }` (`accepted: false` for bot-filtered `VIEW` or `isTest: true`).

2. **Issuer Workspace Analytics (`AnalyticsController` at `/api/analytics`)**
   - Guards: `JwtAuthGuard`, `OrgContextGuard`, `WorkspaceContextGuard`, `WorkspaceRolesGuard` (`x-credify-org`, `x-credify-workspace`, `@RequireWorkspacePermissions("workspace:analytics:read")`).
   - `GET /api/analytics/overview?from=YYYY-MM-DD&to=YYYY-MM-DD&templateId=<uuid>` → `200 WorkspaceAnalyticsOverviewDto` (`400` on invalid/inverted/`>365d` range).
   - `GET /api/analytics/credentials/:id?from=YYYY-MM-DD&to=YYYY-MM-DD` → `200 CredentialAnalyticsDetailDto` (`404` across workspaces).
   - `GET /api/analytics/export.csv?from=YYYY-MM-DD&to=YYYY-MM-DD&templateId=<uuid>` → `200 text/csv` attachment with formula-injection neutralization.

3. **Learner Backpack Auth & Management (`LearnerBackpackController` at `/api/learner`)**
   - `POST /api/learner/auth/magic-link` — unauthenticated, `@UseGuards(AuthRateLimitGuard)` (`5 req / 60s per IP` + uniform `3 req / 15m per sha256(email)` inside service)
     - Body: `{ email: string, credentialId?: UUID }` → `200 { sent: true, message: string }`
   - `POST /api/learner/auth/verify-magic-link` — unauthenticated, `@UseGuards(AuthRateLimitGuard)` (`20 req / 60s`)
     - Body: `{ token: string }` → sets `credify_learner_session` cookie, returns `200 { profile: LearnerProfileSelfDto }`
   - `POST /api/learner/auth/logout` — clears `credify_learner_session` cookie → `200 { ok: true }`
   - `GET /api/learner/backpack` — `@UseGuards(LearnerJwtGuard)` → `200 { profile: LearnerProfileSelfDto, credentials: LearnerBackpackCredentialDto[] }`
   - `PATCH /api/learner/profile` — `@UseGuards(LearnerJwtGuard)` → updates `username`, `displayName`, `headline`, `bio`, `avatarUrl`, `linkedinUrl`, `websiteUrl`, `isPublic` → `200 { profile: LearnerProfileSelfDto }`
   - `PATCH /api/learner/credentials/:credentialId/visibility` — `@UseGuards(LearnerJwtGuard)` → Body `{ isVisible: boolean, sortOrder?: number }` → `200 { credentialId, isVisible, sortOrder }`
   - `DELETE /api/learner/profile` — `@UseGuards(LearnerJwtGuard)` → soft-deletes & scrubs profile, deletes visibilities, clears `credify_learner_session` cookie → `200 { deleted: true }`

4. **Public Learner Portfolio (`PublicBackpackController` at `/api/public/profiles`)**
   - `GET /api/public/profiles/:username` — unauthenticated, `@UseGuards(AuthRateLimitGuard)` (`120 req / 60s`), `Vary: Host`, uses `F011`'s trusted host resolution (`Host` vs `x-credify-portal-host`) → `200 PublicLearnerProfileDto` (or `404`).

### 4.6 Frontend UI, `apiFetch` Safety & SWR Hooks (`libraries/react-shared` & `apps/frontend`)

- **`apiFetch` Issuer Refresh Isolation (`libraries/react-shared/src/api/api-client.ts`):**
  - Exclude `/learner/` paths from automatic issuer `POST /api/auth/refresh` retries (and pass `skipAuthRefresh: true` on all learner API calls) so unauthenticated `401` calls to `useLearnerBackpack()` never trigger or mutate an issuer session in the same browser!
- **SWR Hooks (`libraries/react-shared/src/hooks/analytics.hooks.ts` & `backpack.hooks.ts`):**
  - `useAnalyticsOverview(orgId, workspaceId, { from, to, templateId })` → `GET /api/analytics/overview`
  - `useCredentialAnalytics(orgId, workspaceId, credentialId)` → `GET /api/analytics/credentials/:id`
  - `useLearnerBackpack()` → `GET /api/learner/backpack` (`skipAuthRefresh: true`, `shouldRetryOnError: false`)
  - Mutations & Downloads: `recordPublicAnalyticsEvent`, `downloadAnalyticsCsv` (raw `fetch` Blob download), `requestLearnerMagicLink`, `verifyLearnerMagicLink`, `logoutLearner`, `updateLearnerProfile`, `setLearnerCredentialVisibility`, `deleteLearnerProfile`.
- **Issuer Analytics Dashboard (`apps/frontend/src/app/(dashboard)/analytics/page.tsx`):**
  - Add `"Analytics"` (`BarChart3` icon) to `NAV_ITEMS` in `DashboardShell` (between `Credentials` and `Batch Studio`). Note: `/analytics` is automatically blocked (`404`) on custom domains by `F011`'s strict allowlist `apps/frontend/src/proxy.ts`!
  - Date range selector (`7d`, `30d`, `90d`), template filter `<Select>`, Export CSV button, KPI cards (`Issued`, `Claim Rate %`, `Views / Unique Views`, `Downloads`, `Shares`, `Verifications`), **native owned SVG chart** (zero third-party charting/UI widget kits per Law #10 & `ADR-006`) plotting daily views/claims/downloads/shares, format/channel breakdown bars, and Top Credentials `DataTable`.
- **Recipient Portal Enhancements (`apps/frontend/src/components/recipient-portal-client.tsx`):**
  - Hooks cleanly into `F011`'s callback/slot props: fires cookieless `VIEW` beacon on mount, processes `?claim=<token>` automatically on mount AND immediately strips `claim` from the address bar via `window.history.replaceState` (preventing recipients from sharing their personal claim URL!), fires `SHARE` beacon on LinkedIn / Copy Link clicks, fires `DOWNLOAD` (`format: "jsonld"`) beacon on raw JSON-LD download, and fires `VERIFY` beacon on live re-verify.
  - **White-Label Backpack Button Hygiene:** Renders a non-intrusive **"Save to Backpack"** button on platform-host `/c/[id]` (and on custom domains only when `!issuer.hideCredifyBranding`, linking cleanly to `${useVariables().frontendUrl}/backpack` so learner magic-link cookies always stay first-party on `FRONTEND_URL` — never breaking `SameSite=Lax` cookies or leaking cross-org credentials on a white-label domain!).
- **Learner Backpack Routes (`apps/frontend/src/app/(public)/`):**
  - `/backpack` (`(public)/backpack/page.tsx`) & `/backpack/verify` (`(public)/backpack/verify/page.tsx`): served strictly on platform host `FRONTEND_URL` (blocked with `404` on custom domains by `proxy.ts`). When signed out, renders passwordless magic-link request form; when signed in (`useLearnerBackpack`), renders Profile & Handle editor (`/p/[username]`, bio, headline, social links, public toggle, delete account `<Dialog>`) and Earned Credentials list with per-credential `Public / Private` visibility toggles.
  - `/p/[username]` (`(public)/p/[username]/page.tsx`): Server Component (`force-dynamic`, React `cache()` deduplicated with `generateMetadata`), allowed on both platform host and verified custom domains via `proxy.ts`, displaying learner header + verified credential card grid linking to each credential's `portalUrl`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero-PII Privacy Guarantee:** Zero tracking cookies; zero third-party scripts; raw IP addresses and daily visitor hashes are never persisted to PostgreSQL; daily Redis salts expire automatically after 36 hours (`SET NX` + `GET` read-back); bounded TTL-evicting memory fallback when Redis is unavailable.
- **Anti-Inflation & Bot Hygiene:** Bot/unfurler User-Agents and prefetch headers are excluded from `VIEW`; `pdf | png | svg` downloads are recorded authoritatively server-side only after `loadPublicDownloadArtifact` succeeds (`POST /api/public/analytics/events` accepts only `format: "jsonld"` for `DOWNLOAD`); `CLAIM` requires valid `claimToken` (or verified learner magic link) and is idempotent once per credential; `isTest: true` credentials are never recorded in analytics.
- **Strict Issuer vs. Learner Auth Isolation:** Learner JWTs use an HKDF-derived signing key (`credify-learner-jwt`), `aud: "credify-learner"`, `type: "learner"`, and cookie `credify_learner_session`. `LearnerJwtGuard` verifies active DB profile (`deletedAt: null`) on every request, and `apiFetch` never triggers issuer refresh on `/learner/*` `401`s.
- **Magic-Link & Re-Signup Security:** `LearnerMagicLinkToken` stores only SHA-256 `tokenHash`, expires in 15 minutes, is single-use, always links strictly to `FRONTEND_URL` (zero `requestOrigin` spoofing), and applies pre-lookup per-email rate limiting (`sha256(email)` key) to preserve anti-enumeration. Soft-deleting a `LearnerProfile` scrubs optional PII fields, clears `username`, invalidates existing 7-day JWTs immediately via `LearnerJwtGuard`, and allows clean re-signup with a fresh `LearnerProfile.id` via PostgreSQL partial unique indexes.
- **Credential Ownership & Email Correction Hygiene:** Learners can only view or toggle visibility for credentials matching their verified `LearnerProfile.email` (`404` otherwise). Changing `IssuedCredential.recipientEmail` via `PATCH` clears orphaned `LearnerCredentialVisibility` rows and resets `claimedAt = null`.
- **Custom-Domain Portfolio Isolation:** On `https://certs.acme.edu/p/alice`, only visible non-revoked credentials issued by Acme are returned, and if `0` exist, `404` is returned to prevent cross-tenant learner enumeration.
- **Revoked Credentials in Public Backpack:** Revoked credentials (`status === "REVOKED"`) are excluded from public `/p/[username]` grids while remaining visible with a `REVOKED` badge inside private `/backpack` and serving HTTP `200` `"REVOKED"` on `/c/[id]` per Law #5.

---

## 6. Acceptance Criteria

- `AC-1`: Visiting `/c/[id]` records a `VIEW`, sets `firstViewedAt` once, and increments `uniqueViewsCount` once per 24h per visitor via ephemeral daily-salted Redis hashing (`SET NX` + `GET`) with zero analytics cookies and zero raw IPs stored in PostgreSQL; bot/unfurler `User-Agent` requests (`LinkedInBot`, `Slackbot`) do not increment `viewsCount`.
- `AC-2`: Opening `/c/[id]?claim=<validToken>` (or posting `eventType: "CLAIM"` with valid `claimToken`) sets `IssuedCredential.claimedAt` and increments `claimsCount` exactly once (subsequent calls are idempotent); invalid/wrong-length `claimToken` returns `403` (never `500`), `REVOKED` returns `409`, and `/c/[id]` strips `?claim=` from the URL bar after claiming.
- `AC-3`: Successful `GET /api/public/credentials/:id/download` increments `downloadsPdfCount`/`downloadsPngCount`/`downloadsSvgCount` (while `404`/`409` failures do not); `POST /api/public/analytics/events` accepts `DOWNLOAD` only for `format: "jsonld"` (`400` for `pdf|png|svg`), records `SHARE` and `VERIFY`, and ignores `isTest: true` credentials.
- `AC-4`: `GET /api/analytics/overview`, `GET /api/analytics/credentials/:id`, and `GET /api/analytics/export.csv` enforce workspace tenant isolation, compute cohort-accurate `0 <= claimRatePct <= 100` with zero-filled UTC `series`, reject invalid/`>365d` ranges with `400`, and neutralize CSV formula-injection cells (`/^[\t\r\n ]*[=+\-@\t\r]/`).
- `AC-5`: `POST /api/learner/auth/magic-link` enforces pre-lookup per-email rate limiting, returns anti-enumerating `200`, generates links strictly using `FRONTEND_URL`, stores only SHA-256 `tokenHash` (`scripts/repo-check.mjs` enforces explicit `select` on `learnerProfile`, `learnerMagicLinkToken`, and `learnerCredentialVisibility`), and `POST /api/learner/auth/verify-magic-link` sets an HKDF-isolated `credify_learner_session` cookie (`aud: "credify-learner"`); bidirectional isolation tests confirm learner JWTs (`Bearer` & `access_token` cookie) return `401` on `/api/orgs` and issuer JWTs (`credify_learner_session` & `Bearer`) return `401` on `/api/learner/backpack`.
- `AC-6`: Signed-in learners can set a unique `/p/[username]` handle (rejecting `RESERVED_LEARNER_USERNAMES` with `400` and active duplicates with `409`), toggle `isVisible` only for credentials matching their verified `recipientEmail` (`404` otherwise), and delete their profile (`DELETE /api/learner/profile`) which immediately invalidates their existing 7-day JWT (`401`), scrubs profile PII, leaves `IssuedCredential` rows intact, and allows clean re-signup with the same email creating a fresh `LearnerProfile.id`.
- `AC-7`: `GET /api/public/profiles/:username` and SSR `/p/[username]` normalize username case, omit `LearnerProfile.email`, return `404` when `isPublic === false` or deleted, exclude `REVOKED` and `isTest` credentials, and when accessed via a verified custom CNAME domain filter strictly to that host org (returning `404` when 0 visible credentials belong to that org).
- `AC-8`: `/analytics` dashboard page renders KPI cards, native owned SVG trend chart, and Top Credentials table; `/backpack`, `/backpack/verify`, and `/p/[username]` work end-to-end in Playwright Chromium E2E tests using strictly owned `libraries/react-shared` primitives, and `apiFetch` never triggers issuer `/api/auth/refresh` on `/learner/*` `401`s.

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

- **Unit Suites:** `ClaimTokenUtil` (HMAC signing + length-guarded `timingSafeEqual`), `AnalyticsService` (bot filtering, Redis `SET NX` + `GET` daily-salt dedup, bounded memory fallback, cohort `claimRatePct` math, zero-filled UTC series, idempotent `firstViewedAt`/`claimedAt`, `isTest` exclusion, CSV formula sanitization), `LearnerJwtService` (HKDF key + `aud` isolation), `LearnerBackpackService` (reserved usernames, pre-lookup rate limit, canonical `FRONTEND_URL` magic link, cross-email `404`, custom-domain 0-credential `404`, revoked exclusion, `PATCH` email cleanup), and React component tests for `/analytics`, `/backpack`, and `/p/[username]`.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8: record `VIEW` (repeat visit dedupes `uniqueViewsCount`, `LinkedInBot` ignored, `firstViewedAt` set once), `CLAIM` (valid token idempotent once, invalid/wrong-length token `403`, revoked `409`), `DOWNLOAD` (real download increments `downloadsPdfCount`, failed `409` does not, client beacon rejects `pdf` with `400` and accepts `jsonld`), `SHARE`, `VERIFY` → assert `/api/analytics/overview` & `export.csv` → complete learner magic-link flow → verify bidirectional Issuer↔Learner JWT rejection across cookies & `Bearer` → set username & opt-in visibility → verify `/api/public/profiles/:username` omits email, scopes by custom domain (and `404` for unrelated org's domain), hides revoked credentials → `DELETE /api/learner/profile` → assert pre-deletion JWT immediately returns `401` and re-signing up with same email succeeds with a new `LearnerProfile.id` (old JWT remains `401`).
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Visit `/c/[id]?claim=<token>` (verifying `?claim=` stripped from URL) → click LinkedIn/Copy Link → log into issuer `/analytics` dashboard and verify non-zero views/claims/shares rendered in KPIs & SVG chart → complete learner magic-link verification at `/backpack/verify?token=...`, set handle, enable credential visibility, and load `/p/[username]` unauthenticated.
