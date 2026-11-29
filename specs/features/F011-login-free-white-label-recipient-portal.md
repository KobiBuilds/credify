---
id: F011
title: Login-Free White-Label Recipient Portal (/c/[id], Host-Aware SSR OpenGraph, 1-Click LinkedIn, Multi-Format Downloads, Proof Drawer)
milestone: M2
wedge: W1 / W2
license_zone: AGPL-3.0
status: in-progress
depends_on: [F006, F007, F009]
---

# F011 — Login-Free White-Label Recipient Portal (`/c/[id]`, Host-Aware SSR OpenGraph, 1-Click LinkedIn, Multi-Format Downloads, Proof Drawer)

> **Implementation Sequencing Note:** `F011` builds directly on `F009` (`Organization` branding columns, `DomainResolverPort` extensions, dynamic backend CORS, `OrganizationBrandingDto`, `PATCH /api/orgs/current/branding`, and `EmailService.sendForOrganization`). `F009` must reach `verified` before `F011` implementation begins.

## 1. Objective & Market Link

Deliver Credify's frictionless, zero-login earner experience on customer-owned CNAME domains (`Wedge #1` & `Wedge #2`, `ADR-004`, `ADR-006`) — solving learner account-creation drop-off (Credly/Accredible walls) while making every shared credential a high-converting branded verification page:

- **Login-Free White-Label Portal (`/c/[id]`):** Any recipient or employer opens `/c/[id]` with zero signup or login wall to view the rendered certificate/badge, issuer identity, achievement criteria, evidence links, issuance/expiration dates, and cryptographic verification status.
- **Host-Aware Custom CNAME Routing & Strict Tenant Isolation:** Serve `/c/[id]` on both the platform host (`FRONTEND_URL/c/[id]`) and verified organization custom CNAMEs (`https://certs.acme.edu/c/[id]`). Enforce uniform custom-domain host-to-organization isolation (`404` on mismatch) across portal JSON, preview PNG, OpenGraph image, and download endpoints. Automatically route outbound credential emails, baked QR codes, and `portalUrl` to the organization's active primary custom domain, and serve a white-labeled issuer verification landing page at `/` on custom domains via a strict-allowlist Next.js 16 `proxy.ts` (default-denying all auth, onboarding, and dashboard routes with `404`).
- **Host-Aware SSR OpenGraph & Rich Social Previews:** Render Next.js 16 SSR `generateMetadata` with host-aware `og:url`, `og:title`, `og:description`, `twitter:card="summary_large_image"`, org `faviconUrl`, and the revision-versioned 1200×630 zero-Chromium `og:image` served through a revocation-gated endpoint (moving `ogImageKey` out of the unauthenticated `public/` storage prefix so revoked credentials cannot bypass `409 CREDENTIAL_REVOKED`).
- **Pluggable `WalletProvider` & 1-Click LinkedIn Sharing:** Introduce `WalletProvider` + `WalletProviderManager` (`CONSTITUTION.md` Law #9, `ARCHITECTURE.md` §3) starting with `LinkedInDeepLinkProvider` (supporting optional `Organization.linkedinOrganizationId` so LinkedIn links the official company page and logo), paving a zero-refactor path for `F017` Apple `.pkpass` and Google Wallet JWT passes.
- **Multi-Format Downloads & Cryptographic Proof Drawer:** Offer 1-click downloads for baked PDF, baked PNG, baked SVG, and raw signed OBv3 JSON-LD (`?format=jsonld&download=1`), automatically disabling PDF/PNG/SVG downloads (`409 CREDENTIAL_REVOKED`) on `REVOKED` credentials while keeping raw JSON-LD and `"REVOKED"` status transparent per `CONSTITUTION.md` Law #5, plus an interactive Proof Drawer showing SSR-verified (`VerifierService.verifyJsonCredential`) + live re-verifiable Ed25519 `did:web` & W3C Bitstring Status List checks.

---

## 2. Explicit Non-Goals

- Engagement analytics event tracking (`VIEW`, `CLAIM`, `DOWNLOAD`, `SHARE`, `VERIFY`) and optional Learner Backpack (`/p/[username]`, `F012` — `F011` exposes clean optional callback/slot props on `RecipientPortalClient`: `onDownload`, `onShare`, `onVerify`, `extraActions` so `F012` plugs in without rewriting the portal).
- Apple Wallet `.pkpass` and Google Wallet JWT adapters (`F017` — `F011` establishes the `WalletProvider` interface with `WalletShareInput` carrying all fields `F017` needs, plus `LinkedInDeepLinkProvider`).
- Embeddable MIT React widgets (`@credify/react-verify`, `@credify/react-certificate`, `F014`).
- Allowing recipients to edit their own name or request re-issuance self-service (post-MVP workflow).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f011_recipient_portal_and_linkedin_org_id`).

### 3.1 Prisma Schema Updates & Repository Projections

1. **`Organization` Extension (`F002` / `F009` model)**
   - Add optional column:
     - `linkedinOrganizationId String? @map("linkedin_organization_id")` — numeric LinkedIn company ID (e.g. `"1441"`, validated `/^\d{1,20}$/`) so LinkedIn's "Add to Profile" deep link attaches the issuer's official LinkedIn company logo automatically.
2. **Explicit `OrganizationRepository` Portal Projection (`CONSTITUTION.md` Law #4):**
   - Add `ORGANIZATION_PORTAL_SELECT` in `libraries/server/src/database/repositories/organization.repository.ts` selecting `{ id, name, slug, logoUrl, brandPrimaryColor, faviconUrl, hideCredifyBranding, issuerWebsiteUrl, portalSupportEmail, portalFooterText, linkedinOrganizationId }` and **strictly omitting** all Stripe/billing columns (`stripeCustomerId`, `stripeSubscriptionId`, `planTier`, quota counters) for use by `PublicPortalService` and `B2bCredentialsService.sendCredentialEmail`.
3. **Revocation-Safe `ogImageKey` Storage Prefix (`libraries/server/src/rendering/credential-artifact.service.ts`):**
   - Move newly rendered `ogImageKey` from `public/credentials/${organizationId}/${credentialId}/r${revision}/og.png` to non-public **`credentials/${organizationId}/${credentialId}/r${revision}/og.png`** (matching `pdfKey`, `pngKey`, and `svgKey`) so `StorageController` never serves revoked OpenGraph cards unauthenticated via `/api/storage/public/...`. `GET /api/public/credentials/:id/og-image` reads `StorageService.get(credential.ogImageKey)` (remaining backward-compatible with any existing legacy rows created in `F007`!).
   - No new secret-bearing models are introduced; all public queries continue using explicit `select` projections omitting `recipientEmail`, `identitySalt`, and private keys.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`libraries/helpers/src/contracts/portal.contracts.ts` & Barrel Re-exports)

Export pure TypeScript contracts & helpers from `@credify/helpers` (re-exported from `libraries/helpers/src/index.ts` and `libraries/react-shared/src/index.ts`, per `ADR-008`):
- **Shared Host-Classification Helpers (used identically by Next.js `proxy.ts` and NestJS `PublicPortalService`):**
  - `normalizePortalHost(rawHost: string | null | undefined): string | null` — trims, lowercases, handles bracketed IPv6, strips `:port` and trailing `.`, rejects invalid characters/whitespace.
  - `isPlatformHost(normalizedHost: string, env: { mainUrl?: string; frontendUrl?: string; apiBaseUrl?: string; internalApiUrl?: string; allowHttpDidWeb?: string; nodeEnv?: string }): boolean` — returns `true` if `normalizedHost` matches the hostname of `MAIN_URL`, `FRONTEND_URL`, `API_BASE_URL`, or `INTERNAL_API_URL`, OR matches `localhost` / `127.0.0.1` / `[::1]` when `allowHttpDidWeb === "true"` or `nodeEnv !== "production"`.
- Extend `OrganizationBrandingDto` (`domains.contracts.ts`) with `linkedinOrganizationId: string | null`.
- Extend `IssuedCredentialDto` and `PublicCredentialResponseDto` (`credentials.contracts.ts`) with `portalUrl: string` (preserving `publicCredentialUrl` as the OBv3 JSON-LD API identifier URL for backward compatibility).
- `WalletProviderId = "linkedin"` (extensible union for `F017`)
- `WalletShareActionDto`: `{ provider: WalletProviderId; label: string; kind: "redirect_url" | "pass_download"; url: string }`
- `PublicIssuerProfileDto`: `{ id, name, slug, logoUrl, brandPrimaryColor, faviconUrl, hideCredifyBranding, issuerWebsiteUrl, portalSupportEmail, portalFooterText, linkedinOrganizationId, activeDidUri }`
- `PortalHostContextDto`: `{ isCustomDomain: boolean; hostname: string; issuer: PublicIssuerProfileDto | null }`
- `PublicPortalCredentialDto`:
  ```ts
  export interface PublicPortalCredentialDto {
    credential: PublicCredentialResponseDto;
    issuer: PublicIssuerProfileDto;
    verification: VerificationResultDto;
    canonicalPortalUrl: string;
    previewImageUrl: string | null;
    ogImageUrl: string | null;
    downloads: {
      enabled: boolean;
      pdfUrl: string | null;
      pngUrl: string | null;
      svgUrl: string | null;
      jsonLdUrl: string;
    };
    shareActions: WalletShareActionDto[];
    isCustomDomain: boolean;
  }
  ```
  - **Exact Asset URL Origin & Nullability Rules:** All `previewImageUrl`, `ogImageUrl`, and `downloads.*Url` values are absolute URLs rooted at `API_BASE_URL` (trimmed, no trailing slash) with `?v=${credential.revision}` appended to `previewImageUrl` and `ogImageUrl`. Whenever `credential.status === "REVOKED"` OR the corresponding storage key (`pngKey`/`ogImageKey`/`pdfKey`/`svgKey`) is `null`, the respective URL is `null`; additionally, `CredentialsService.toPublicDto` nulls `ogImageKey` whenever `row.status === "REVOKED"` so neither `GET /api/public/credentials/:id` nor `/api/public/portal/credentials/:id` leaks legacy pre-`F011` `public/` OpenGraph keys. `downloads.jsonLdUrl` is always populated (`${apiBaseUrl}/public/credentials/${id}?format=jsonld&download=1`) even when `REVOKED` (per Law #5).

### 4.2 Pluggable `WalletProvider`, `PortalUrlService` & `PublicPortalService` (`libraries/server/src/`)

1. **`WalletProvider` Interface & `WalletProviderManager`** (`libraries/server/src/providers/wallets/`):
   ```ts
   export interface WalletShareInput {
     organizationId: string;
     credentialId: string;
     recipientName: string;
     achievementName: string;
     issuerName: string;
     linkedinOrganizationId?: string | null;
     status: CredentialStatusKey;
     isTest: boolean;
     issuedAt: Date;
     expiresAt: Date | null;
     portalUrl: string;
   }

   export interface WalletProvider {
     readonly id: WalletProviderId;
     isApplicable(input: WalletShareInput): boolean;
     buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto>;
   }
   ```
   - `LinkedInDeepLinkProvider` (`id = "linkedin"`):
     - `isApplicable(input)`: returns `input.status !== "REVOKED" && !input.isTest`.
     - Builds URL `https://www.linkedin.com/profile/add` with `URLSearchParams`:
       - `startTask=CERTIFICATION_NAME`
       - `name=<achievementName>`
       - If `linkedinOrganizationId` is set: `organizationId=<linkedinOrganizationId>`; else: `organizationName=<issuerName>`
       - `issueYear=<UTC full year>`, `issueMonth=<UTC month 1..12>`
       - If `expiresAt` is set: `expirationYear=<UTC full year>`, `expirationMonth=<UTC month 1..12>`
       - `certUrl=<portalUrl>`, `certId=<credentialId>`
   - `WalletProviderManager`: iterates registered `WalletProvider` instances (`getShareActions(input)`) filtering via `provider.isApplicable(input)` — zero provider-specific `if` branches in core portal services (`CONSTITUTION.md` Law #9).

2. **`PortalUrlService`** (`libraries/server/src/domains/portal/portal-url.service.ts`):
   - Split cleanly to avoid N+1 Redis/DB lookups in `CredentialsService.listCredentials`:
     - `resolvePortalOrigin(organizationId: string, verifiedCustomHost?: string | null): Promise<string>`:
       - If `verifiedCustomHost` is supplied (already verified via `DomainResolverPort` as an `ACTIVE` domain belonging to `organizationId`), returns `${scheme}://${verifiedCustomHost}` (`https`, or `http` only when `ALLOW_HTTP_DID_WEB === "true"`).
       - Else resolves `DomainResolverPort.resolvePrimaryDomainByOrganizationId(organizationId)`: when present, returns `${scheme}://${primaryDomain}`; otherwise returns trimmed `FRONTEND_URL`.
     - `formatCredentialPortalUrl(origin: string, credentialId: string): string` (pure synchronous): returns `${origin}/c/${encodeURIComponent(credentialId)}`.
     - `buildCredentialPortalUrl(organizationId: string, credentialId: string, verifiedCustomHost?: string | null): Promise<string>`: convenience wrapper calling the two methods above.
   - Wired into:
     - `CredentialsService` (`listCredentials` calls `resolvePortalOrigin(organizationId)` once per request and passes the origin into `toIssuerDto`, avoiding N+1 lookups; `getCredential` & `getPublicCredential` populate `portalUrl`).
     - `CredentialArtifactService.renderAndBakeAndStore` and `B2bCredentialsService.dryRunCredential` (QR code encodes `portalUrl`).
     - `B2bCredentialsService.sendCredentialEmail` (recipient email CTA links to `portalUrl` and renders org `brandPrimaryColor`, `logoUrl`, and `hideCredifyBranding` via `ORGANIZATION_PORTAL_SELECT`).

3. **`PublicPortalService`** (`libraries/server/src/domains/portal/public-portal.service.ts`):
   - **Trusted Host Resolution Rule (`resolveEffectivePortalHost(reqHostHeader, forwardedPortalHostHeader)`):**
     - Normalize `reqHostHeader` via `normalizePortalHost`.
     - Honor `x-credify-portal-host` **ONLY** when `reqHostHeader` is itself a trusted platform/internal API host (matching `INTERNAL_API_URL`, `API_BASE_URL`, `MAIN_URL`, `FRONTEND_URL`, or loopback `localhost`/`127.0.0.1`/`[::1]`).
     - If the incoming HTTP `Host` header is already a non-platform host (e.g., reverse proxy forwarding `Host: certs.acme.edu` directly to `/api/*`), `Host` strictly takes precedence and any client-supplied `x-credify-portal-host` header is **ignored** (preventing custom-domain tenant isolation bypass!).
   - `resolveHostContext(effectiveHost: string | null)`:
     - When `effectiveHost` is null or `isPlatformHost(effectiveHost, env)` is `true`, returns `{ isCustomDomain: false, hostname, issuer: null }`.
     - Otherwise resolves `DomainResolverPort.resolveOrganizationByHost(effectiveHost)`: if found, loads org via `ORGANIZATION_PORTAL_SELECT` + `activeDidUri` via `DidService.resolveActiveIssuerDid(org.id, effectiveHost)` and returns `{ isCustomDomain: true, hostname: effectiveHost, issuer }`; if not found, throws `404 NotFoundException("Unrecognized custom domain.")`.
   - `assertHostAccessForCredential(credentialOrgId: string, effectiveHost: string | null)`:
     - Shared guard method called uniformly by `getPortalCredential`, `loadPublicPreviewArtifact`, `loadPublicOgImageArtifact`, and `loadPublicDownloadArtifact`! If `hostContext.isCustomDomain && hostContext.issuer.id !== credentialOrgId`, throws `404 NotFoundException("Credential not found.")`.
   - `getPortalCredential(credentialId: string, effectiveHost: string | null)`:
     - Resolves `hostContext`, loads public credential (omitting `recipientEmail` and `identitySalt`; never filtering out `REVOKED` credentials per Law #5), enforces `assertHostAccessForCredential`.
     - Runs cryptographic verification via the existing **`VerifierService.verifyJsonCredential(credential.signedPayloadJson)`**.
     - Computes `canonicalPortalUrl` using `PortalUrlService.resolvePortalOrigin(org.id, hostContext.isCustomDomain ? hostContext.hostname : null)` (preserving the active secondary custom domain host when accessed via a secondary alias, or the primary custom domain / `FRONTEND_URL` otherwise).
     - Computes `shareActions = await walletProviderManager.getShareActions(...)` (empty when `REVOKED` or `isTest`), `downloads`, `previewImageUrl`, and `ogImageUrl`.
     - Sanitizes issuer & evidence URLs server-side (`https:` only, or `http:` only when `ALLOW_HTTP_DID_WEB === "true"`).

### 4.3 Backend HTTP Endpoints (`apps/backend/src/api/portal/` & `credentials/`)

All host-aware public portal & artifact endpoints set **`Vary: Host`** and are thin NestJS controllers:

1. **`GET /api/public/portal/host-context`** — `@UseGuards(AuthRateLimitGuard)` (`@AuthRateLimit({ bucket: "portal:host", limit: 300, windowSeconds: 60 })`)
   - Resolves `effectiveHost` via the trusted host rule (`Host` vs `x-credify-portal-host`).
   - Returns `200 PortalHostContextDto` (or `404` for unrecognized custom host).

2. **`GET /api/public/portal/credentials/:id`** — `@UseGuards(AuthRateLimitGuard)` (`@AuthRateLimit({ bucket: "portal:credential", limit: 300, windowSeconds: 60 })`)
   - Resolves `effectiveHost` via trusted host rule; enforces strict custom-domain tenant isolation (`404` on mismatch).
   - Returns `200 PublicPortalCredentialDto` (`200` for `ACTIVE`, `EXPIRED`, and `REVOKED` per Law #5; `404` only for non-existent or `deletedAt !== null`).

3. **`GET /api/public/credentials/:id/preview`** (addition to `PublicCredentialsController`) — `@UseGuards(AuthRateLimitGuard)` (`120 req / 60s`), `Vary: Host`
   - Enforces `assertHostAccessForCredential` (`404` on custom-domain mismatch) and `409 CREDENTIAL_REVOKED` when `status === "REVOKED"`.
   - Streams `pngKey` with `Content-Type: image/png`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: public, max-age=300`.

4. **`GET /api/public/credentials/:id/og-image`** (addition to `PublicCredentialsController`) — `@UseGuards(AuthRateLimitGuard)` (`120 req / 60s`), `Vary: Host`
   - Enforces `assertHostAccessForCredential` (`404` on custom-domain mismatch) and `409 CREDENTIAL_REVOKED` when `status === "REVOKED"` (`404` if `ogImageKey` is null).
   - Streams `ogImageKey` with `Content-Type: image/png`, `Content-Disposition: inline`, `X-Content-Type-Options: nosniff`, `Cross-Origin-Resource-Policy: cross-origin`, `Cache-Control: public, max-age=300`.

5. **`GET /api/public/credentials/:id/download`** (extension to `PublicCredentialsController`) — `Vary: Host`
   - Enforces `assertHostAccessForCredential` (`404` on custom-domain mismatch) alongside existing `409 CREDENTIAL_REVOKED` gate.

6. **`GET /api/public/credentials/:id`** (extension to `PublicCredentialsController`) — `Vary: Host`
   - Preserves existing `Accept: application/vc+ld+json` / `application/ld+json` content negotiation, AND adds query support for `?format=jsonld` (plus optional `&download=1` setting `Content-Type: application/vc+ld+json; charset=utf-8`, `Content-Disposition: attachment; filename="credential-<id>.json"`, `X-Content-Type-Options: nosniff`) so direct browser download links return the raw signed OBv3 JSON-LD document (including for `REVOKED` credentials per Law #5)! Enforces `assertHostAccessForCredential` when accessed via a custom domain.

7. **`PATCH /api/orgs/current/branding`** (`F009` extension)
   - Accepts `linkedinOrganizationId?: string | null` (validated `/^\d{1,20}$/` or `null`).

### 4.4 Frontend Host Routing, SSR Portal & Native UI (`apps/frontend` & `libraries/react-shared`)

1. **Next.js 16 Host-Aware Proxy (`apps/frontend/src/proxy.ts`):**
   - Exact Next.js 16 signature: `export function proxy(request: NextRequest): NextResponse` and `export const config = { matcher: ["/((?!_next/static|_next/image).*)"] }`.
   - Strips any client-supplied `x-credify-portal-host` header from incoming requests before forwarding.
   - Normalizes incoming `Host` / `X-Forwarded-Host` via shared `normalizePortalHost` and evaluates `isPlatformHost(hostname, env)`.
   - On platform host: passes through normally (`NextResponse.next()`).
   - On custom domains — **strict allowlist (default-deny `404`):**
     - `/` → `NextResponse.rewrite(new URL("/portal-home", request.url))`
     - Allowed paths: `/c/*`, `/verify`, `/p/*` (prepared for `F012`), `/_next/*`, `/favicon.ico`, `/robots.txt`
     - All other paths (`/login`, `/register`, `/forgot-password`, `/reset-password`, `/onboarding`, `/templates`, `/credentials`, `/batch`, `/domains`, `/analytics`, `/webhooks`, `/api-keys`, `/team`, `/billing`, `/settings`, `/backpack`, etc.) → return **`new NextResponse(null, { status: 404 })`** so issuer admin/auth surfaces are never exposed on learner-facing custom CNAMEs!

2. **SSR Backend Fetch Helper (`apps/frontend/src/lib/portal-ssr.ts`):**
   - Uses existing `.env.example` **`INTERNAL_API_URL`** (appending `/api` if absent) falling back to `API_BASE_URL` — zero new undocumented env vars, zero `NEXT_PUBLIC_*` in client components (`ADR-006`).
   - Wraps `fetchPortalHostContext(host)` and `fetchPortalCredential(id, host)` with **React `cache()`** so `PublicLayout`, `generateMetadata`, and `page.tsx` deduplicate SSR fetches within a single request (halving backend hits and preventing container-IP rate-limit self-DoS).
   - Passes `x-credify-portal-host: <normalizedHost>` on SSR fetches (only honored by backend because Next.js calls backend via internal/platform API host).

3. **Host-Aware Public Layout (`apps/frontend/src/app/(public)/layout.tsx`):**
   - Server Component reading `headers()` and calling `fetchPortalHostContext(host)`.
   - **Fail-Closed:** If `host-context` returns `404` (unrecognized custom domain), calls Next.js `notFound()` immediately (never falling back to Credify's platform chrome). On transient `429`/`5xx`, renders a clean retryable error shell.
   - On verified custom domains: overrides **`--credify-brand`** (and computed darkened **`--credify-brand-hover`**) via inline CSS variables on the layout container after strict `/^#[0-9a-fA-F]{6}$/` validation (matching `apps/frontend/src/app/globals.css` Tailwind v4 tokens so `Button`, `Badge`, `Input`, and `Dialog` primitives inherit the org's brand color in both light and dark themes!), renders org logo + name, hides "Issuer Sign In", renders `portalSupportEmail`/`portalFooterText`, and omits "Powered by Credify" when `hideCredifyBranding === true`.

4. **White-Label Custom-Domain Landing (`apps/frontend/src/app/(public)/portal-home/page.tsx`):**
   - Server Component checking `fetchPortalHostContext(host)`: if `!hostContext.isCustomDomain || !hostContext.issuer`, calls `notFound()` (preventing direct `/portal-home` access on platform host).
   - Renders the issuer's logo, name, verified `did:web`, website link, "Verify a Credential by ID" form navigating to `/c/<id>`, and button to `/verify`.

5. **Recipient Credential Portal (`apps/frontend/src/app/(public)/c/[id]/page.tsx`):**
   - Server Component (`export const dynamic = "force-dynamic"`) with `generateMetadata` (sharing React `cache()` fetch with the page body):
     - Emits host-aware `<title>`, `<meta name="description">`, `<link rel="canonical" href={canonicalPortalUrl}>`, `openGraph` (`title`, `description`, `url: canonicalPortalUrl`, `type: "website"`, `images: ogImageUrl ? [{ url: ogImageUrl, width: 1200, height: 630 }] : []`), `twitter: { card: "summary_large_image" }`, and `icons` (`issuer.faviconUrl`).
   - Renders `RecipientPortalClient` (`apps/frontend/src/components/recipient-portal-client.tsx`) built strictly with owned `libraries/react-shared` primitives (`Button`, `Badge`, `Dialog`, `Toast`) and exposing optional extension props (`onDownload?`, `onShare?`, `onVerify?`, `extraActions?`) for `F012`:
     - **Status Banners:**
       - `credential.status === "REVOKED"` → prominent red alert (`revocationReason`, `revokedAt`).
       - `credential.effectiveStatus === "EXPIRED" || verification.status === "EXPIRED"` → prominent amber notice (`expiresAt`).
       - `credential.isTest === true` → prominent `TEST CREDENTIAL — NOT FOR OFFICIAL USE` banner.
     - **Credential Hero:** Visual preview image (`previewImageUrl`, graceful "Generating visual preview…" notice when pending render, clean Revoked placeholder when `REVOKED`), recipient name, achievement title, issuer logo/name/link, issuance & expiration dates, criteria narrative, and clickable evidence links.
     - **Action Bar:**
       - 1-click **Add to LinkedIn Profile** (`shareActions`, disabled when empty/`REVOKED`/`isTest`).
       - **Copy Link** button (copies `canonicalPortalUrl` + toast confirmation).
       - **Downloads:** PDF, Baked PNG, Baked SVG (disabled when `!downloads.enabled` / `REVOKED` or key pending), and **Raw OBv3 JSON-LD** (`downloads.jsonLdUrl`, always enabled!).
       - **Inspect Cryptographic Proof** button opening the **Proof Drawer** (`<Dialog>`).
     - **Cryptographic Proof Drawer:**
       - Shows SSR-verified `VerificationResultDto` (`status`, `issuerDid`, every check in `verification.checks` with pass/fail icons).
       - **"Re-verify Live"** button calling `POST /api/verify` via `useVariables().apiBaseUrl` and updating checks live.
       - Formatted raw signed OBv3 JSON-LD viewer with **Copy JSON-LD** and **Download `.json`** actions, plus link to `/verify?id=<id>`.

6. **Dashboard Integration (`/credentials` & `/domains`):**
   - Add an "Open Portal" external link (`credential.portalUrl`) to each row AND inside the Inspect `<Dialog>` in `apps/frontend/src/app/(dashboard)/credentials/page.tsx`.
   - Add the optional "LinkedIn Organization ID" input to the White-Label Branding section in `apps/frontend/src/app/(dashboard)/domains/page.tsx`.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Strict Custom-Domain Tenant Isolation & Header Trust Boundary:** `x-credify-portal-host` is stripped from external requests in `proxy.ts` and ignored by the backend whenever the incoming HTTP `Host` header is non-platform. Custom-domain isolation (`404` on org mismatch) is enforced uniformly across `/api/public/portal/credentials/:id`, `/preview`, `/og-image`, `/download`, and `/api/public/credentials/:id`.
- **Zero PII Leakage (`CONSTITUTION.md` Law #4):** `PublicPortalCredentialDto`, `ORGANIZATION_PORTAL_SELECT`, and SSR HTML/OpenGraph tags **never** include `recipientEmail`, `identitySalt`, Stripe billing IDs, or private key material.
- **Decoupled Revocation Transparency (`CONSTITUTION.md` Law #5):** Revoked credentials return HTTP `200` on `/c/[id]` and `GET /api/public/portal/credentials/:id` with `"REVOKED"` UI state and accessible raw OBv3 JSON-LD, while PDF/PNG/SVG downloads, `/preview`, and `/og-image` enforce `409 CREDENTIAL_REVOKED`, `ogImageKey` is stored outside `public/` (closing direct `/api/storage/public/...` bypass), `ogImageUrl` is `null`, and `shareActions` is empty.
- **XSS / CSS Injection Prevention (`ADR-006`):** `brandPrimaryColor` is strictly validated against `/^#[0-9a-fA-F]{6}$/` before writing `--credify-brand` / `--credify-brand-hover`. URLs (`logoUrl`, `faviconUrl`, `issuerWebsiteUrl`, evidence `id`) are sanitized server-side in `PublicPortalService` (and defense-in-depth client-side allowing `https:`, plus `http://localhost`/`http://127.0.0.1` only when `useVariables().mainUrl` starts with `http://localhost` or `http://127.0.0.1`, zero `process.env.NEXT_PUBLIC_*`). Zero `dangerouslySetInnerHTML`.
- **ConfigurationChecker:** Validate optional `INTERNAL_API_URL` (`http://` or `https://`, no trailing slash) in `ConfigurationChecker`.

---

## 6. Acceptance Criteria

- `AC-1`: Navigating to `/c/[id]` for an `ACTIVE` credential returns HTTP `200` with zero authentication, renders the visual credential preview, achievement details, issuer branding (`--credify-brand` applied), and SSR OpenGraph tags (`og:title`, `og:description`, `og:url`, `og:image`, `twitter:card`).
- `AC-2`: Requesting `GET /api/public/portal/credentials/:id` (and SSR `/c/[id]`) with a verified custom domain host returns `200` with `isCustomDomain: true`, `Vary: Host`, host-aware `canonicalPortalUrl`, and org branding (`hideCredifyBranding` honored); requesting another org's credential on that custom domain returns `404` uniformly across portal JSON, `/preview`, `/og-image`, and `/download`, and spoofing `x-credify-portal-host` on a custom `Host` header cannot bypass isolation.
- `AC-3`: On a verified custom domain, `proxy.ts` rewrites `/` to `/portal-home` (white-labeled issuer verification landing page), permits `/c/*`, `/verify`, and `/p/*`, and returns HTTP `404` for `/login`, `/forgot-password`, `/onboarding`, `/domains`, and all dashboard routes; unrecognized custom domains fail closed with `404`.
- `AC-4`: `WalletProviderManager` + `LinkedInDeepLinkProvider` generate a valid `https://www.linkedin.com/profile/add?...` URL using `Organization.linkedinOrganizationId` when configured (falling back to `organizationName`), accurate UTC issue/expiration year & month, and `certUrl = canonicalPortalUrl`.
- `AC-5`: Opening the Proof Drawer displays SSR-verified (`VerifierService.verifyJsonCredential`) OBv3 checks (Ed25519 signature, `did:web`, Bitstring Status List, expiry), supports live re-verification via `POST /api/verify`, and exposes Copy & Download `.json` (`?format=jsonld&download=1` returning raw signed OBv3 JSON-LD).
- `AC-6`: Multi-format downloads (PDF, baked PNG, baked SVG, raw JSON-LD) succeed for `ACTIVE` credentials; for a `REVOKED` credential, `/c/[id]` returns `200` with red `"REVOKED"` alert banner, disabled PDF/PNG/SVG downloads (`409` enforced on `/download`, `/preview`, `/og-image` and `ogImageKey` stored outside `public/`), omitted `og:image`, and disabled LinkedIn button while raw JSON-LD (`?format=jsonld&download=1`) and Proof Drawer remain accessible.
- `AC-7`: For an `EXPIRED` credential (`effectiveStatus === "EXPIRED"`), `/c/[id]` displays an `"EXPIRED"` banner; for an `isTest: true` credential, `/c/[id]` displays a `TEST CREDENTIAL` banner and disables LinkedIn sharing.
- `AC-8`: `PortalUrlService` resolves `portalUrl` without N+1 queries on list endpoints and automatically points outbound credential emails (`sendCredentialEmail`) and rendered QR codes to `https://<primary-active-domain>/c/<id>` when the org has a primary active custom domain (falling back to `${FRONTEND_URL}/c/<id>` otherwise).
- `AC-9`: `recipientEmail`, `identitySalt`, and Stripe billing fields never appear anywhere in `GET /api/public/portal/credentials/:id` JSON or `/c/[id]` SSR HTML.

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

- **Unit Suites:** `normalizePortalHost` & `isPlatformHost` (`@credify/helpers`), `LinkedInDeepLinkProvider` (with & without `linkedinOrganizationId`, `REVOKED` & `isTest` applicability), `WalletProviderManager`, `PortalUrlService` (primary domain vs secondary verified host vs platform fallback), `PublicPortalService` (`x-credify-portal-host` trust boundary, cross-tenant `404`, `REVOKED`/`EXPIRED`/`isTest` states), `proxy.ts` strict allowlist (`404` on `/login`, `/forgot-password`, `/onboarding`, `/analytics`), and `RecipientPortalClient` component tests.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 + Redis 8 + StorageService: issue & render credential (verifying `ogImageKey` starts with `credentials/`, not `public/`) → verify `GET /api/public/portal/credentials/:id` returns `VALID` proof, asset URLs with `?v=<rev>`, and LinkedIn deep link → verify `?format=jsonld&download=1` returns raw OBv3 JSON-LD → attach custom domain → assert custom-host isolation (`200` own credential, `404` foreign credential across portal/preview/og-image/download, spoofed `x-credify-portal-host` ignored) → revoke credential → assert portal returns `200` `"REVOKED"`, `downloads.enabled === false`, `ogImageUrl === null`, `/preview` & `/og-image` & `/download` return `409`, and `?format=jsonld&download=1` still returns `200`.
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Load `/c/[id]` unauthenticated, inspect SSR `<meta property="og:title">` and `<meta property="og:image">`, verify LinkedIn button href, trigger PDF/PNG/SVG/JSON-LD downloads, open Proof Drawer and click "Re-verify Live", verify `REVOKED` red banner + disabled downloads, and verify `EXPIRED` & `isTest` banners.
