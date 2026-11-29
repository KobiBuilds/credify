---
id: F017
title: Digital Wallet Passes (Apple .pkpass & Google Wallet JWT — Cloud Convenience Moat)
milestone: M3
wedge: W1 / Cloud
license_zone: AGPL-3.0
status: in-progress
depends_on: [F007, F011, F012]
---

# F017 — Digital Wallet Passes (Apple `.pkpass` & Google Wallet JWT — Cloud Convenience Moat)

> **Implementation Sequencing Note:** `F017` builds on `verified` specs `F007` (`satori` + `@resvg/resvg-js` deterministic PNG rendering), `F011` (`WalletProvider`, `WalletProviderManager`, `PublicPortalService`, `RecipientPortalClient`), and `F012` (`AnalyticsService` share/download event recording). All upstream dependencies are already `verified`.

## 1. Objective & Market Link

Deliver 1-click **"Add to Apple Wallet" (`.pkpass`)** and **"Add to Google Wallet" (`savetowallet` RS256 JWT)** directly on Credify's login-free white-label recipient portal (`/c/[id]`) to establish Credify's **Cloud Convenience Moat (`Wedge #1 / Cloud`)** while strictly honoring **Zero-Fork Self-Hosted Parity (`CONSTITUTION.md` Law #3)**:

- **Out-of-the-Box Cloud Convenience with Zero Artificial Self-Host Gates (Law #3):** Procuring an Apple Developer Pass Type ID signing certificate and Google Pay & Wallet Issuer approval takes weeks of manual compliance review. On Credify Cloud, platform-level Apple & Google Wallet signing credentials are pre-configured so **every** organization gets dynamically branded (`org.name`, `brandPrimaryColor`, logo, QR code) Apple & Google Wallet passes immediately. On Self-Hosted deployments, `BILLING_ENABLED` **never** gates wallet providers: self-hosters who supply `APPLE_WALLET_*` and/or `GOOGLE_WALLET_*` environment variables get the exact same behavior, and when omitted, `isApplicable()` cleanly returns `false` with zero config errors.
- **Pure-ESM, Zero-Chromium, Zero-Subprocess `.pkpass` Signing (`ApplePassKitProvider`, Laws #6 & #9):** Build `.pkpass` archives entirely in-process using deterministic `satori` + `@resvg/resvg-js` PNG asset generation (`icon.png`, `icon@2x.png`, `logo.png`, `logo@2x.png`), pure-TypeScript ASN.1 DER PKCS#7 / CMS detached `SignedData` (`node:crypto` + WWDR intermediate cert chain), and pure-Node `node:zlib` ZIP packaging — spawning **zero** `openssl` CLI subprocesses and **zero** headless browsers.
- **Live Pass Refresh & Decoupled Revocation (`CONSTITUTION.md` Law #5):** Implement Apple PassKit's `webServiceURL` registration & pull-refresh protocol (`/api/public/wallet/apple/v1/...` via `WalletPassService` + `AppleWalletRegistrationRepository`) so passes already saved to an earner's iPhone reflect live `PATCH` updates (`F006`, including `recipientEmail` edits!) and transition visibly to `VOIDED / REVOKED` (HTTP `200` with `voided: true` and `revocationReason`) when revoked, while fresh wallet download attempts on `/c/[id]` for revoked or expired credentials return `409`.

---

## 2. Explicit Non-Goals

- Spawning `openssl smime` child processes, native C++ PKCS#7 addons, or headless Chromium to render wallet pass graphics.
- Gating `ApplePassKitProvider` or `GoogleWalletProvider` behind `BILLING_ENABLED === "true"` or paid `PlanTier` checks (forbidden by `CONSTITUTION.md` Law #3).
- Outbound APNs HTTP/2 push notification dispatch to `api.push.apple.com` (`F017` implements the complete PassKit `webServiceURL` device registration, `passesUpdatedSince` change-list, and `Last-Modified` / `If-Modified-Since` pass refresh protocol while encrypting `pushToken` at rest for future push expansion; outbound APNs push delivery is deferred post-Milestone 3).
- Per-organization custom Apple Pass Type ID `.p12` uploads in PostgreSQL (platform-level signing certs dynamically brand every pass with each organization's name, colors, logo, and custom CNAME `canonicalPortalUrl` QR code).
- NFC Value Added Services (`VAS`) smart-tap hardware reader protocols (passes use standard `PKBarcodeFormatQR` / Google `QR_CODE` encoding `canonicalPortalUrl`).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f017_apple_wallet_device_registrations`).

### 3.1 Prisma Model & Indexes

1. **`AppleWalletDeviceRegistration`** (`@@map("apple_wallet_device_registrations")`) — Apple PassKit Web Service Device Subscriptions
   - `id String @id @default(uuid())`
   - `credentialId String @map("credential_id")` (FK → `IssuedCredential.id`, `onDelete: Cascade`)
   - `deviceLibraryIdentifier String @map("device_library_identifier")` — iOS Wallet device identifier (`1–128` chars)
   - `passTypeIdentifier String @map("pass_type_identifier")` — e.g. `"pass.dev.credify.credential"` (`1–128` chars)
   - `encryptedPushToken String @map("encrypted_push_token")` — APNs push token encrypted at rest via `EncryptionService` (`enc:v1:...`)
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `credential IssuedCredential` (add `appleWalletRegistrations AppleWalletDeviceRegistration[]` to `IssuedCredential`)
   - Constraints & Indexes:
     - `@@unique([deviceLibraryIdentifier, passTypeIdentifier, credentialId])`
     - `@@index([deviceLibraryIdentifier, passTypeIdentifier])`
     - `@@index([credentialId])`

2. **Three-Layer Repository & Mechanical Prisma `select` Guardrails (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`)**
   - Add `"appleWalletDeviceRegistration"` to `SENSITIVE_PRISMA_MODELS` in `scripts/repo-check.mjs`.
   - Create `AppleWalletRegistrationRepository` (`libraries/server/src/database/repositories/apple-wallet-registration.repository.ts`) using explicit `APPLE_WALLET_REGISTRATION_PUBLIC_SELECT` (`id`, `credentialId`, `deviceLibraryIdentifier`, `passTypeIdentifier`, `createdAt`, `updatedAt`) which **strictly omits** `encryptedPushToken`.
   - Create `WalletPassService` (`libraries/server/src/domains/portal/wallet-pass.service.ts`) orchestrating host validation, status/expiry checks, `WalletProvider` generation, `AnalyticsService.recordShare`, and `AppleWalletRegistrationRepository` calls so controllers in `apps/backend` remain thin HTTP adapters (`eslint.config.mjs` Law #4).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts & Browser-Safe `ConfigurationChecker` (`libraries/helpers`)

1. **`libraries/helpers/src/contracts/portal.contracts.ts` & `analytics-backpack.contracts.ts`:**
   - Widen `WalletProviderId` from `"linkedin"` to `"linkedin" | "apple_wallet" | "google_wallet"`.
   - Widen `AnalyticsShareChannel` in `analytics-backpack.contracts.ts` (and `RecordAnalyticsEventDto` in `libraries/server/src/dtos/analytics/analytics.dto.ts` + `AnalyticsService` channel handling) to `"linkedin" | "copy_link" | "x" | "email" | "apple_wallet" | "google_wallet"` (where `"x"`, `"email"`, `"apple_wallet"`, and `"google_wallet"` increment `sharesOtherCount`).
2. **Browser-Safe `ConfigurationChecker` (`libraries/helpers/src/configuration/configuration.checker.ts`) & `.env.example`:**
   - Because `@credify/helpers` is transpiled into `apps/frontend` browser bundles (`apps/frontend/next.config.ts`), `ConfigurationChecker` **must remain 100% pure TypeScript/regex with zero `node:crypto` or `node:buffer` imports**; deep X.509 / PKCS#8 / PKCS#1 / SEC1 key parsing via `node:crypto` executes inside `libraries/server`.
   - Normalize literal `\\n` sequences (`.replace(/\\n/g, "\n")`) and base64-encoded PEM strings in both `ConfigurationChecker` and `libraries/server` providers so single-line Docker/PaaS `.env` values work seamlessly.
   - **Apple Wallet Group (all optional when omitted; validated as a complete group if any key is non-empty):**
     - `APPLE_WALLET_PASS_TYPE_ID` (must start with `"pass."`, e.g., `pass.com.example.credential`)
     - `APPLE_WALLET_TEAM_ID` (`^[A-Z0-9]{10}$`)
     - `APPLE_WALLET_SIGNER_CERT_PEM` (non-placeholder PEM `-----BEGIN CERTIFICATE-----` or valid base64 PEM)
     - `APPLE_WALLET_SIGNER_KEY_PEM` (non-placeholder PEM `PRIVATE KEY` / `RSA PRIVATE KEY` / `EC PRIVATE KEY` or valid base64 PEM; encrypted `ENCRYPTED PRIVATE KEY` rejected with clear error)
     - `APPLE_WALLET_WWDR_CERT_PEM` (Apple WWDR intermediate X.509 PEM certificate or base64 PEM)
   - **Google Wallet Group (all optional when omitted; validated as a complete group if any key is non-empty):**
     - `GOOGLE_WALLET_ISSUER_ID` (`^\d{10,30}$`)
     - `GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL` (valid email format)
     - `GOOGLE_WALLET_PRIVATE_KEY_PEM` (non-placeholder PEM private key or base64 PEM)
   - Add empty-string entries with comments to `.env.example` (`CONSTITUTION.md` Law #10 — zero real or test keys committed).

### 4.2 Pluggable `WalletProvider` Implementations (`libraries/server/src/providers/wallets/`, Law #9)

Extend `WalletShareInput` with `brandPrimaryColor?: string | null`, `issuerLogoUrl?: string | null`, and `apiBaseUrl: string`, update `PublicPortalService.getPortalCredential` to pass `brandPrimaryColor: issuer.brandPrimaryColor`, `issuerLogoUrl: issuer.logoUrl`, and `apiBaseUrl: apiBase`, and wire both new providers into `WalletProviderManager`:

1. **`ApplePassKitProvider` (`apple-passkit.provider.ts`, `id = "apple_wallet"`):**
   - `isApplicable(input)`: returns `true` iff `!input.isTest && input.status === "ACTIVE" && (input.expiresAt === null || input.expiresAt.getTime() > Date.now())` and all 5 `APPLE_WALLET_*` env vars are configured (preventing expired credentials whose DB `status` is still `"ACTIVE"` from rendering broken `409` wallet buttons on `/c/[id]`!).
   - `buildShareAction(input)`: returns `{ provider: "apple_wallet", label: "Add to Apple Wallet", kind: "pass_download", url: "${input.apiBaseUrl}/public/credentials/${encodeURIComponent(input.credentialId)}/wallet/apple" }`.
   - `derivePassAuthToken(credentialId: string): string`:
     - Deterministically derives a 64-char lowercase hex token from `JWT_SECRET` + **immutable** `credentialId` via `Buffer.from(hkdfSync("sha256", jwtSecret, Buffer.from(credentialId, "utf8"), Buffer.from("credify-apple-pass-auth-v1", "utf8"), 32)).toString("hex")`.
     - **Crucial `F006` Compatibility:** Does **not** depend on `IssuedCredential.identitySalt` (which rotates when `recipientEmail` is patched via `PATCH /api/v1/credentials/:id`!), guaranteeing passes already saved in an earner's iPhone Wallet continue authenticating cleanly across all post-issuance edits while keeping per-credential PRF isolation!
   - `generatePkpassBuffer(passInput: WalletPassRenderInput): Promise<Buffer>`:
     - Deterministic PNG assets (`icon.png` `29x29`, `icon@2x.png` `58x58`, `logo.png` `160x50`, `logo@2x.png` `320x100`) rendered in-memory via `satori` + `@resvg/resvg-js` (`F007`) using `#RRGGBB` `brandPrimaryColor` (fallback `#0f172a`) and org monogram/title.
     - `pass.json`:
       - Converts validated `#RRGGBB` colors into **Apple PassKit-required CSS RGB triples** (`"rgb(15, 23, 42)"`, `"rgb(255, 255, 255)"`) for `backgroundColor`, `foregroundColor` (WCAG luminance-contrasted white or dark slate), and `labelColor`!
       - Sets `formatVersion: 1`, `passTypeIdentifier`, `teamIdentifier`, `serialNumber: credentialId`, `organizationName: issuerName`, `description: achievementName`, `webServiceURL: "${apiBaseUrl}/public/wallet/apple"`, `authenticationToken`, `...(expiresAt ? { expirationDate: expiresAt.toISOString() } : {})`, `voided: status === "REVOKED" || effectiveStatus === "EXPIRED"`, `barcodes: [{ format: "PKBarcodeFormatQR", message: canonicalPortalUrl, messageEncoding: "iso-8859-1" }]`, and `generic` fields (`RECIPIENT`, `ISSUER`, `ISSUED`, `STATUS`, plus `REVOCATION REASON` in `backFields` when `REVOKED`).
     - `manifest.json`: deterministic sorted JSON map of filename → lowercase SHA-1 hex digest (per Apple PassKit Package Format Reference).
     - `signature`: pure-TypeScript DER-encoded CMS / PKCS#7 `SignedData` (`1.2.840.113549.1.7.2`) detached signature (`pkcs7-detached-signer.ts`) embedding signer X.509 certificate + Apple WWDR intermediate certificate, signed Attributes (`contentType`, `signingTime`, `messageDigest` SHA-256 of `manifest.json`), and RSA/ECDSA signature via `node:crypto.createPrivateKey` (supporting PKCS#8, PKCS#1, and SEC1 PEM keys after `\\n` normalization).
     - Packaged into a standard ZIP `Buffer` (`zip-archive.util.ts`).

2. **`GoogleWalletProvider` (`google-wallet.provider.ts`, `id = "google_wallet"`):**
   - `isApplicable(input)`: returns `true` iff `!input.isTest && input.status === "ACTIVE" && (input.expiresAt === null || input.expiresAt.getTime() > Date.now())` and all 3 `GOOGLE_WALLET_*` env vars are configured.
   - `buildShareAction(input)`: returns `{ provider: "google_wallet", label: "Add to Google Wallet", kind: "redirect_url", url: "${input.apiBaseUrl}/public/credentials/${encodeURIComponent(input.credentialId)}/wallet/google" }`.
   - `buildSaveToWalletUrl(passInput: WalletPassRenderInput): Promise<string>`:
     - Builds a compact Google Wallet Generic Pass payload (`genericClasses`, `genericObjects` with 6-digit `#RRGGBB` `hexBackgroundColor`, `QR_CODE` `canonicalPortalUrl`, `validTimeInterval`, `linksModuleData`), signs an RS256 JWT (`iss: serviceAccountEmail`, `aud: "google"`, `typ: "savetowallet"`, `iat`, `origins: [portalOrigin]`) via `jose` `SignJWT` (`< 1,800` chars), and returns `https://pay.google.com/gp/v/save/${jwt}`.

### 4.3 Domain Service, DTOs & Thin Backend Controllers (`libraries/server` & `apps/backend/src/api/wallet/`)

1. **`AnalyticsService.recordShare` (`libraries/server/src/domains/analytics/analytics.service.ts`):**
   - Add authoritative server-side `recordShare(credentialId: string, channel: AnalyticsShareChannel, now?: Date): Promise<void>` (mirroring `recordDownload`, ignoring `isTest: true`, and incrementing `sharesOtherCount` for `"apple_wallet"` and `"google_wallet"`).
2. **`class-validator` DTOs (`libraries/server/src/dtos/portal/apple-wallet.dto.ts`):**
   - Required so NestJS global `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true })` accepts PassKit JSON payloads cleanly:
     - `RegisterAppleWalletDeviceDto`: `@IsString() @IsNotEmpty() @MaxLength(512) pushToken!: string;`
     - `AppleWalletLogDto`: `@IsOptional() @IsArray() @IsString({ each: true }) @MaxLength(1000, { each: true }) logs?: string[];`
3. **Portal Wallet Pass Endpoints (`PublicWalletController` at `/api/public/credentials/:id/wallet`, delegating to `WalletPassService`)**
   - Rate-limited via `AuthRateLimitGuard` (`60 req / 60s per IP`), `Vary: Host`, resolves `effectiveHost = publicPortalService.resolveEffectivePortalHost(hostHeader, forwardedPortalHost)` and enforces `assertHostAccessForCredential` (`404` on cross-org custom domain access).
   - Rejects `isTest === true` (`400`), unconfigured provider (`404`), and `status === "REVOKED"` or `effectiveStatus === "EXPIRED"` (`expiresAt <= now`) with **`409 Conflict` (`CREDENTIAL_REVOKED` / `CREDENTIAL_EXPIRED`)**.
   - Calls `analyticsService.recordShare(credentialId, "apple_wallet" | "google_wallet")` best-effort *only after* validation and pass/JWT generation succeed.
   - `GET /api/public/credentials/:id/wallet/apple` → `200 OK` with `Content-Type: application/vnd.apple.pkpass`, `Content-Disposition: attachment; filename="credential-${id}.pkpass"`, **`Last-Modified: ${credential.updatedAt.toUTCString()}`**, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
   - `GET /api/public/credentials/:id/wallet/google` → `302 Found` with `Location: https://pay.google.com/gp/v/save/<jwt>` and `Cache-Control: no-store`.
4. **Apple PassKit Web Service Live-Refresh Endpoints (`ApplePassWebServiceController` at `/api/public/wallet/apple/v1`, delegating to `WalletPassService`)**
   - Verifies Apple Wallet is configured and `:passTypeIdentifier === APPLE_WALLET_PASS_TYPE_ID` (`404` otherwise).
   - Authenticated routes verify `Authorization: ApplePass <token>` via length-checked `timingSafeEqual` against `derivePassAuthToken(serialNumber)` (`401` on missing/invalid header, checked before reading/mutating registrations!).
   - `POST /api/public/wallet/apple/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber` — `@Body() dto: RegisterAppleWalletDeviceDto` → upserts via `AppleWalletRegistrationRepository` (encrypting `dto.pushToken` with `EncryptionService`) → `201 Created` (new) or `200 OK` (already registered).
   - `DELETE /api/public/wallet/apple/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier/:serialNumber` → deletes registration → `200 OK` (or `404` if not registered).
   - `GET /api/public/wallet/apple/v1/devices/:deviceLibraryIdentifier/registrations/:passTypeIdentifier?passesUpdatedSince=<tag>` — unauthenticated per Apple PassKit spec: parses optional `passesUpdatedSince` (ISO-8601 or integer epoch-ms / epoch-s; `400` if malformed), queries registered credentials for `(deviceLibraryIdentifier, passTypeIdentifier)` where `credential.deletedAt === null` and `credential.updatedAt > parsedSince`, and returns `200 { serialNumbers: string[], lastUpdated: maxUpdatedAt.toISOString() }` (so immediate re-polling with `?passesUpdatedSince=<lastUpdated>` deterministically returns **`204 No Content`**!).
   - `GET /api/public/wallet/apple/v1/passes/:passTypeIdentifier/:serialNumber` — verifies `ApplePass` token, parses optional `If-Modified-Since` header comparing **whole seconds** (`Math.floor(credential.updatedAt.getTime() / 1000) <= Math.floor(imsDate.getTime() / 1000)` → **`304 Not Modified`**, avoiding RFC 7231 sub-second truncation loops!), and otherwise returns **`200 OK` `application/vnd.apple.pkpass`** with **`Last-Modified: ${credential.updatedAt.toUTCString()}`** even when `status === "REVOKED"` (embedding `voided: true`, `STATUS: REVOKED`, and `revocationReason` per Law #5!).
   - `POST /api/public/wallet/apple/v1/log` — `@Body() dto: AppleWalletLogDto`, rate-limited (`30 req / 60s`), logs sanitized diagnostic count → `200 OK`.

### 4.4 Recipient Portal UI Integration (`apps/frontend/src/components/recipient-portal-client.tsx`)

- Update `RecipientPortalClient` (`F011`) to render distinct, native owned SVG wallet buttons (`"Add to Apple Wallet"`, `"Add to Google Wallet"` using `libraries/react-shared` `<Button>` primitives — zero third-party UI kits per `ADR-006`) whenever `shareActions` includes `"apple_wallet"` or `"google_wallet"`, automatically hidden when unconfigured, `isTest: true`, `status === "REVOKED"`, or `effectiveStatus === "EXPIRED"`.
- **No Analytics Double-Counting:** Clicking `"Add to Apple Wallet"` or `"Add to Google Wallet"` navigates to `action.url` (where `PublicWalletController` records `recordShare` authoritatively server-side) and **does not** fire a second client-side `POST /api/public/analytics/events` beacon!

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Zero-Subprocess Cryptographic Safety:** Generating `.pkpass` files never invokes `child_process.exec`/`spawn` (`openssl`), eliminating shell-injection vectors and external binary version drift across `linux/amd64` and `linux/arm64` slim containers.
- **Custom-Domain White-Label Isolation:** Requesting `/api/public/credentials/:id/wallet/apple` or `/wallet/google` on Organization A's custom domain (`certs.acme.edu`) for Organization B's credential returns `404` (`PublicPortalService.assertHostAccessForCredential`), and valid custom-domain passes embed `https://certs.acme.edu/c/<id>` as their QR verification URL.
- **Patch-Safe Pass Auth Token Isolation:** `derivePassAuthToken(credentialId)` uses a dedicated HKDF info label (`"credify-apple-pass-auth-v1"`) salted per `credentialId` (independent of `identitySalt`), so `PATCH`ing `recipientName` or `recipientEmail` never invalidates existing iPhone Wallet passes, while compromising one `.pkpass` grants access **only** to that single `serialNumber`.
- **Apple `rgb(r, g, b)` Formatting & WCAG Contrast:** `pass.json` strictly formats colors as `"rgb(r, g, b)"` with automatic WCAG contrast selection (`rgb(255, 255, 255)` vs `rgb(15, 23, 42)`), while Google Wallet uses `#RRGGBB` and compact `< 1,800`-char `savetowallet` JWTs.

---

## 6. Acceptance Criteria

- `AC-1`: When `APPLE_WALLET_*` and `GOOGLE_WALLET_*` are unset, `ConfigurationChecker` (zero `node:*` imports) passes with `0` issues and `GET /api/public/portal/credentials/:id` returns only `linkedin` in `shareActions`; when configured (including `\\n`-escaped PEM strings), both `apple_wallet` and `google_wallet` appear for active non-expired credentials identically whether `BILLING_ENABLED === "false"` (Self-Hosted) or `BILLING_ENABLED === "true"` (Cloud) (Law #3), and are omitted when `REVOKED`, `EXPIRED` (`expiresAt <= now`), or `isTest: true`.
- `AC-2`: `GET /api/public/credentials/:id/wallet/apple` returns `200` `application/vnd.apple.pkpass` + `Last-Modified` header containing a valid ZIP with `pass.json` (`rgb(r, g, b)` colors, `webServiceURL: "<API_BASE_URL>/public/wallet/apple"`, `expirationDate` when applicable), `manifest.json` (SHA-1 file hashes), deterministic `@resvg/resvg-js` PNG icons/logos (Law #6), and a DER PKCS#7 detached `signature` cryptographically verifiable against `manifest.json` and the configured X.509 signer + WWDR certificates with zero subprocess calls.
- `AC-3`: `GET /api/public/credentials/:id/wallet/google` returns a `302` redirect to `https://pay.google.com/gp/v/save/<jwt>` whose RS256 signature verifies against the configured Google service account public key and encodes the credential's `canonicalPortalUrl` QR code; each `/wallet/apple` or `/wallet/google` click increments `sharesOtherCount` **exactly once** (zero client-beacon double-counting).
- `AC-4`: Direct downloads on `/wallet/apple` and `/wallet/google` return `409` for `REVOKED` or `EXPIRED` (`expiresAt <= now`) credentials, `400` for `isTest: true`, and `404` on mismatched custom domains; meanwhile, Apple PassKit Web Service `GET /api/public/wallet/apple/v1/passes/:passTypeId/:serialNumber` (`Authorization: ApplePass <validToken>`) returns `304 Not Modified` when whole-second `If-Modified-Since` matches `updatedAt`, continues authenticating (`200`) after `recipientEmail` is `PATCH`ed (`F006`), returns `200` `.pkpass` with `voided: true` and `revocationReason` after revocation (`deletedAt === null`, Law #5), and returns `401` on invalid `ApplePass` tokens or `404` on mismatched `:passTypeId`.
- `AC-5`: Device registration (`POST`/`GET`/`DELETE /api/public/wallet/apple/v1/devices/...` with `RegisterAppleWalletDeviceDto` under `forbidNonWhitelisted: true`) encrypts `pushToken` via `EncryptionService`, `scripts/repo-check.mjs` enforces explicit `select:` projections on `appleWalletDeviceRegistration` (Law #4), and polling `passesUpdatedSince=<lastUpdated>` returns `204 No Content` until a `PATCH` or `revoke` updates `updatedAt`.
- `AC-6`: `/c/[id]` renders `"Add to Apple Wallet"` and `"Add to Google Wallet"` buttons when active and non-expired (and hides them when revoked or expired) in Playwright Chromium E2E tests using strictly owned `libraries/react-shared` primitives (`ADR-006`, Law #10).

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

- **Unit Suites:** `ConfigurationChecker` (optional wallet groups, `\\n` PEM normalization, partial-config errors, zero `node:*` imports — constructing synthetic test PEM strings dynamically in tests so `.agents/hooks/secret-guard.sh` and Gitleaks never see literal `BEGIN PRIVATE KEY` headers in VCS per Law #10!), `pkcs7-detached-signer` & `zip-archive.util` (ASN.1 DER CMS signature verification against runtime-generated ephemeral X.509 certs via `node:crypto`), `ApplePassKitProvider` (`rgb(r, g, b)` colors, `expirationDate`, `isApplicable` expiry check, `derivePassAuthToken` stability across `identitySalt` rotation, `voided: true` on `REVOKED`), `GoogleWalletProvider` (`jose` RS256 `savetowallet` JWT claims & URL length `< 1800` chars), `AnalyticsService.recordShare` (single-count verification), and `RecipientPortalClient` wallet button rendering.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + ephemeral runtime X.509 / RS256 keys:
  1. Issue an active live credential (`BILLING_ENABLED="false"`) → verify `apple_wallet` & `google_wallet` in `GET /api/public/portal/credentials/:id` (and verify an expired credential omits both from `shareActions` and returns `409` on direct `/wallet/apple`).
  2. Download `GET /api/public/credentials/:id/wallet/apple` → inspect `Last-Modified` header, unzip `.pkpass`, verify `rgb(...)` colors in `pass.json`, verify `manifest.json` SHA-1 hashes & CMS `signature`, and extract `authenticationToken`; call `GET /api/public/credentials/:id/wallet/google` (`302` + valid RS256 JWT); assert `sharesOtherCount === 2` (1 per provider).
  3. Register iOS device via `POST /api/public/wallet/apple/v1/devices/...` (`201`) → verify `GET .../passes/:passTypeId/:id` with `If-Modified-Since: <Last-Modified>` returns **`304`** (even when `updatedAt` has non-zero milliseconds!) → `PATCH` `recipientEmail` via `/api/v1/credentials/:id` → verify original `authenticationToken` still succeeds (`200`)!
  4. Revoke credential via `/api/v1/credentials/:id/revoke` → assert `GET .../registrations/:passTypeId?passesUpdatedSince=...` returns `200 { serialNumbers: [id], lastUpdated }` and immediate re-poll with `passesUpdatedSince=<lastUpdated>` returns **`204`** → fetch `GET .../v1/passes/:passTypeId/:id` (`200`, `voided: true` in `pass.json`) while fresh `GET /api/public/credentials/:id/wallet/apple` returns `409`.
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Load `/c/[id]` with runtime test wallet keys enabled → verify `"Add to Apple Wallet"` and `"Add to Google Wallet"` buttons render cleanly without firing duplicate client share beacons; load a `REVOKED` `/c/[id]` and verify wallet buttons are hidden while the `REVOKED` banner displays.
