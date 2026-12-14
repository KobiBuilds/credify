---
id: F025
title: Open Badges 3.0 Core Conformance (v1.4.5), Spec-Compliant PNG/SVG Baking, Web Resource & vc.1ed.tech Verification Gate
milestone: M5
wedge: W1 / Core
license_zone: AGPL-3.0
status: in-progress
depends_on: [F005, F006, F007, F011, F024]
---

# F025 — Open Badges 3.0 Core Conformance (`v1.4.5`), Spec-Compliant Baking & `vc.1ed.tech` Verification Gate

## 1. Objective & Market Link

Bring Credify's Open Badges 3.0 issuance, PNG/SVG cryptographic baking, Web Resource serving, JSON-LD canonicalization, and continuous QA/CI validation into strict conformance with the official **1EdTech Open Badges Specification v3.0 (`Document Version 1.4.5`, issued June 29, 2026)** ([OB-30](https://www.imsglobal.org/spec/ob/v3p0/)), [OB-CERT-30](https://www.imsglobal.org/spec/ob/v3p0/cert/), and [OB-IMPL-30](https://www.imsglobal.org/spec/ob/v3p0/impl/), verified continuously against the official **`https://vc.1ed.tech/`** (`OB30Inspector`) validator (replacing the obsolete `verifybadge.org` endpoint).

Live verification of credentials issued on `dev` against `https://vc.1ed.tech/` uncovered four concrete conformance defects that undermine Credify's core open-standards wedge (`Wedge #1` & `Core`):

1. **`issuer.url` Warning (`OB-30 §B.1.14`, `IssuerProbe`):** All credential signing/preview sites currently set `issuer.url` to `DidService.getConfiguredBaseOrigin()` (the API origin, e.g., `https://dev-api.opencredify.com`), ignoring `Organization.issuerWebsiteUrl` and `PortalUrlService.resolvePortalOrigin()`. Because `GET/HEAD /` on the API origin returns `404 Cannot GET /`, `vc.1ed.tech` flags `url "https://dev-api.opencredify.com" in issuer is not accessible` (`outcome: "WARNING"`, `valid: 0`).
2. **Baked PNG Keyword Mismatch (`OB-30 §5.3.1.1`):** `CredentialBakingService` writes an `iTXt` chunk with the Open Badges 2.0 keyword `"openbadges"` instead of the normative Open Badges 3.0 keyword `"openbadgecredential"`, causing `vc.1ed.tech` to fail with `FATAL: No credential inside PNG`.
3. **Baked SVG Namespace & Structure Mismatch (`OB-30 §5.3.2.1`):** `CredentialBakingService` emits `<metadata><openbadges:credential xmlns:openbadges="https://purl.imsglobal.org/spec/ob/v3p0">...</openbadges:credential></metadata>` (extra `/spec` path segment, nested inside `<metadata>`, XML-escaped instead of `<![CDATA[...]]>`), causing `vc.1ed.tech` to fail with `FATAL: No credential inside SVG`.
4. **Web Resource Dereferencing & Safe-Mode Canonicalization (`OB-30 §5.2`, `OB-CERT-30 §3.1`):** `GET /api/public/credentials/:id` returns Credify's internal `{ credential }` DTO wrapper instead of the raw `OpenBadgeCredential` JSON-LD when requested with `Accept: */*` or `Accept: application/json`, and `canonizeRdfc10` omits JSON-LD `safe: true` mode required by `OB-CERT-30 §3.1`.

`F025` resolves all four defects (including absolute-URL normalization for self-hosted relative `/api/storage/public/...` logos/images so `safe: true` never regresses self-hosted mode), preserves backward compatibility for previously baked/issued credentials, migrates tooling to `https://vc.1ed.tech/`, and adds automated offline schema/test-vector verification, live `vc.1ed.tech` QA gating, and weekly upstream 1EdTech/W3C standard-drift monitoring so Credify stays conformant as the standard evolves.

---

## 2. Explicit Non-Goals

- Adding `extensions.json`, `credentialSchema`, `awardedDate`, bumped `validFrom` on live `PATCH`, `refreshService` (`1EdTechCredentialRefresh`), or full `OB-30 §9.1` verifier upgrades (`validFrom` not-yet-valid checks, runtime schema checks, single refresh-after-proof, `suspension` status lists, `did:key` / `did:jwk` / HTTP key URLs, `VC-JWT`, `ecdsa-sd-2023`, recipient identifier verification) — explicitly scoped to **`F026`**.
- Adding TrustEd Credentials 1.0 profile fields (`alignment`, `creditsAvailable`/`creditsEarned`, `achievementType`, `result`, dereferenceable HTTPS `achievement.id` URLs, `endorsement`/`endorsementJwt`) or Open Badges 3.0 Host/Wallet REST API (`/ims/ob/v3p0/*`) — explicitly scoped to **`F027`**.
- Modifying Prisma schema or adding database migrations (`None` required for `F025`).
- Modifying MIT-licensed packages under `sdks/*` (`CONSTITUTION.md` Law #2 — zero SDK changes required).
- Changing PDF baking format (`openbadges-credential.json` remains a Credify-specific value-add verified by `/api/verify/file`; `OB-30 §5.3` standardizes PNG and SVG baking only).
- Modifying private `credify-cloud-infra` Terraform stacks or Caddy overlays (the backend root `GET`/`HEAD /` handler works seamlessly behind existing `Caddyfile.internal`, self-hosted `var/docker/Caddyfile`, and `var/docker/nginx.conf` with zero infrastructure edits).

---

## 3. Data Model & Migrations

**Prisma Schema Changes:** `None`.

- **Repository Projection Update (`libraries/server/src/database/repositories/organization.repository.ts`):**
  - Add `issuerWebsiteUrl: true` to `ORGANIZATION_PUBLIC_SELECT` and `issuerWebsiteUrl?: string | null` to `OrganizationRecord` so `OrganizationRepository.findActiveById(id)` returns the organization's public branding website URL alongside `logoUrl` across all credential-signing and dry-run services without requiring extra queries or breaking existing unit test mocks.
  - `issuerWebsiteUrl` is a non-secret public branding field; all secret-bearing models and explicit `select` projections remain unchanged (`CONSTITUTION.md` Law #4).

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Issuer Profile URL & Asset URI Normalization (`OB-30 §B.1.14`, `§B.1.13`) + API Root Endpoint

1. **Pure URL Helpers & `PortalUrlService` (`libraries/server/src/domains/portal/portal-url.service.ts`):**
   - Export `sanitizeIssuerProfileUrl(rawUrl?: string | null, options?: { allowHttpForVerifiedHost?: boolean }): string | undefined`:
     - Trim and parse via `new URL(trimmed)`. Return `undefined` on parse failure.
     - Reject any URL containing embedded credentials (`parsed.username || parsed.password`).
     - Permit `parsed.protocol === "https:"`, **or** `parsed.protocol === "http:"` strictly when `process.env.ALLOW_HTTP_DID_WEB?.trim() === "true"` **and** (`parsed.hostname` is `localhost`, `127.0.0.1`, or `[::1]`/`::1`, **or** `options?.allowHttpForVerifiedHost === true`).
     - Normalize consistently across all branches: if `parsed.pathname === "/" && !parsed.search && !parsed.hash`, return `parsed.origin` (no trailing slash); otherwise return `parsed.toString()`.
   - Export `resolveAbsoluteCredentialAssetUrl(rawUrl: string | null | undefined, baseOrigin: string): string | undefined`:
     - Required so self-hosted organizations using local-storage relative paths (`"/api/storage/public/..."`, permitted by `OrganizationsService.updateBranding`) never produce relative `@id` IRIs that fail JSON-LD `safe: true` canonicalization or OB 3.0 JSON Schema `format: "uri"` (`CONSTITUTION.md` Law #3).
     - If `trimmed.startsWith("/api/storage/public/")`, construct `${baseOrigin.replace(/\/+$/, "")}${trimmed}` and validate via `sanitizeIssuerProfileUrl(candidate, { allowHttpForVerifiedHost: true })`.
     - Otherwise validate `trimmed` via `sanitizeIssuerProfileUrl(trimmed)`.
     - Return `undefined` if invalid or non-HTTP(S) (omitting optional `image` cleanly).
   - Add method on `PortalUrlService`:
     ```ts
     async resolveIssuerProfileUrl(
       organizationId: string,
       issuerWebsiteUrl?: string | null,
     ): Promise<string | undefined>
     ```
     Resolution precedence:
     1. `sanitizeIssuerProfileUrl(issuerWebsiteUrl)` — if defined, return it.
     2. Check verified primary custom domain via `DomainResolverPort.resolvePrimaryDomainByOrganizationId(organizationId)` (if available): format with `${this.getCustomDomainScheme()}://${primaryDomain.toLowerCase()}` and validate via `sanitizeIssuerProfileUrl(candidate, { allowHttpForVerifiedHost: true })` (ensuring `ALLOW_HTTP_DID_WEB="true"` local/CI E2E custom-domain tests work while production custom domains always resolve to `https://<cname>`).
     3. Fall back to `sanitizeIssuerProfileUrl(this.getPlatformFrontendOrigin())` (`FRONTEND_URL` or `MAIN_URL`).
     4. If none passes the scheme guard, return `undefined` (omitting optional `Profile.url` per `OB-30 §B.1.14` multiplicity `[0..1]`).
     - **Never** fall back to `API_BASE_URL` or `DidService.getConfiguredBaseOrigin()`.

2. **Consistent, Outside-Transaction Wiring Across All 4 Signing & Dry-Run Call Sites:**
   - Resolve `issuerProfileUrl` and `issuerImageUrl` (via `resolveAbsoluteCredentialAssetUrl(org.logoUrl, this.didService.getConfiguredBaseOrigin())`) **once before entering `prisma.$transaction(...)`** (avoiding Redis/DB `DomainResolverPort` I/O inside an open Prisma transaction or repeated per-credential lookups in DSAR erasure loops), and normalize `achievementImageUrl` with `resolveAbsoluteCredentialAssetUrl(achievementImageUrl, baseOrigin)`:
     - [`CredentialsService.issueDirectCredentialWithMeta`](../../libraries/server/src/domains/credentials/credentials.service.ts)
     - [`CredentialsService.patchCredential`](../../libraries/server/src/domains/credentials/credentials.service.ts)
     - [`PrivacyDsarService.eraseRecipientData`](../../libraries/server/src/domains/governance/privacy-dsar.service.ts) (inject `@Optional() private readonly portalUrlService?: PortalUrlService`, falling back to `sanitizeIssuerProfileUrl(org.issuerWebsiteUrl) ?? sanitizeIssuerProfileUrl(process.env.FRONTEND_URL ?? process.env.MAIN_URL)` when omitted in isolated unit tests)
     - [`B2bCredentialsService.dryRunCredential`](../../libraries/server/src/domains/b2b/b2b-credentials.service.ts) (`?dry_run=true` preview payload, including normalized `url` and optional `image` when present)
   - When `issuerProfileUrl` is defined, pass `url: issuerProfileUrl` in `issuer`; when `undefined`, omit `url` (existing `OpenBadgesV3Provider.sign` already handles optional `request.issuer.url` and `request.issuer.imageUrl` cleanly with zero provider-specific branching per `CONSTITUTION.md` Law #9).

3. **API Root `GET /` & `HEAD /` Endpoint (`apps/backend`):**
   - Exclude `"/"` in `BACKEND_GLOBAL_PREFIX_EXCLUDES` (`apps/backend/src/app.bootstrap.ts`) alongside `"/.well-known/{*path}"`, `"/orgs/:slug/did.json"`, and `"/orgs/:slug/status-lists/:listId"`.
   - Add thin `ApiRootController` (`apps/backend/src/api-root.controller.ts`, registered in `AppModule`), decorated at the **class level** with `@UseGuards(AuthRateLimitGuard)` and `@AuthRateLimit({ bucket: "public:api-root", limit: 300, windowSeconds: 60 })` so both `@Get()` and `@Head()` inherit rate limiting and `X-RateLimit-*` headers:

| Method | Path | Guards / Rate Limit | Headers | Behavior & Status |
| :--- | :--- | :--- | :--- | :--- |
| `GET` / `HEAD` | `/` | Class-level `AuthRateLimitGuard` (`bucket: "public:api-root"`, `300 req/min/IP`) | Standard F019 security headers (`X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, HSTS on HTTPS, no `X-Powered-By`) | `200 OK` `application/json`: `{ service: "credify-backend", status: "ok", version: SERVER_VERSION, ...(docsUrl ? { docsUrl } : {}) }` where `docsUrl = sanitizeIssuerProfileUrl(process.env.FRONTEND_URL ?? process.env.MAIN_URL)` (omitted if unset/invalid). Automatically exempt from `MaintenanceModeGuard` (`SAFE_READ_METHODS`). |

   - **Operational impact:** Retroactively ensures **already-issued** credentials whose signed `issuer.url` points to `https://<api-host>` (e.g., `https://dev-api.opencredify.com`) pass `vc.1ed.tech`'s `IssuerProbe` with `0` warnings, while keeping frontend `/` routing untouched across `Caddyfile.internal`, `var/docker/Caddyfile`, and `var/docker/nginx.conf`.

### 4.2 Spec-Compliant OB 3.0 PNG & SVG Baking (`OB-30 §5.3.1` & `§5.3.2`)

Update [`CredentialBakingService`](../../libraries/server/src/rendering/credential-baking.service.ts) (`implements BakedCredentialExtractorPort`):

1. **PNG Baking (`OB-30 §5.3.1.1`):**
   - Constants:
     - `OPENBADGES_PNG_KEYWORD = "openbadgecredential"`
     - `LEGACY_OPENBADGES_PNG_KEYWORD = "openbadges"`
   - `bakePng(pngBuffer, signedPayloadJson)`:
     - Strip any existing `iTXt` chunk whose keyword matches `"openbadgecredential"` **or** `"openbadges"` (enforcing §5.3.1.1 *"An `iTXt` chunk with the keyword `openbadgecredential` MUST NOT appear in a PNG more than once"*).
     - Insert a single uncompressed `iTXt` chunk (`compressionFlag = 0`, `compressionMethod = 0`, empty `languageTag`, empty `translatedKeyword`, UTF-8 JSON bytes of `signedPayloadJson`, valid IEEE 802.3 CRC32) with keyword `"openbadgecredential"` immediately before `IEND`.
   - `extractFromPng(pngBuffer)`:
     - Scan **all** PNG `iTXt` chunks before selecting a payload so an earlier legacy `"openbadges"` chunk never shadows a subsequent `"openbadgecredential"` chunk. Prefer `"openbadgecredential"`; fall back to legacy `"openbadges"` only if no `"openbadgecredential"` chunk is present.
     - Bounds-check `data.length < kwEnd + 5` (malformed `iTXt` header → `BadRequestException`) before inspecting `data[kwEnd + 1]` (`compressionFlag`), and reject compressed `iTXt` chunks (`compressionFlag !== 0`, per §5.3.1.1 *"Compression MUST NOT be used"*).

2. **SVG Baking (`OB-30 §5.3.2.1` & `§5.3.2.2`):**
   - Constants:
     - `OPENBADGES_XML_NS = "https://purl.imsglobal.org/ob/v3p0"` (exact normative URI without `/spec`).
   - `serializeJsonForSafeSvgCdata(signedPayloadJson)`:
     - Run `JSON.stringify(signedPayloadJson)` and replace characters that can break CDATA or trigger `StorageService`'s `assertSafeSvgPayload` rules (`DANGEROUS_SVG_ELEMENTS_REGEX`, `INLINE_EVENT_HANDLER_REGEX`, `DTD_OR_ENTITY_REGEX`, `URI_ATTR_REGEX`, `CSS_URL_REGEX`) using valid RFC 8259 JSON string Unicode escapes (none of these characters ever appear outside JSON string literals in `JSON.stringify` output):
       - `]]>` → `]\u005d>` (prevents premature CDATA close)
       - `<` → `\u003c`, `>` → `\u003e`, `&` → `\u0026`, `=` → `\u003d`, `(` → `\u0028` (neutralizes `<script>`, `on*=`, and `url(javascript:...)` CSS URI false positives)
     - Round-trip invariant: `JSON.parse(serializeJsonForSafeSvgCdata(obj))` reproduces the exact original object semantically, while the serialized SVG contains zero raw `<script>`, `on*=`, `url(...)`, or `]]>` sequences.
   - `bakeSvg(svgText, signedPayloadJson)`:
     - Strip **all** existing baked credential blocks using global `/gi` regexes:
       - `/<metadata>\s*<openbadges:credential\b[\s\S]*?<\/openbadges:credential>\s*<\/metadata>/gi`
       - `/<openbadges:credential\b[\s\S]*?<\/openbadges:credential>/gi`
       (enforcing §5.3.2.1 *"There MUST be only one `<openbadges:credential>` tag in an SVG"*).
     - Locate the opening `<svg\b[^>]*>` tag (supports multi-line `<svg\n ...>` tags). Explicitly reject self-closing `<svg .../>` tags (`/\/>\s*$/`) with `BadRequestException` so invalid XML is never emitted.
     - Strip any stale `xmlns:openbadges` attribute from the opening `<svg ...>` tag using `/\s+xmlns:openbadges\s*=\s*(?:"[^"]*"|'[^']*')/gi` (handling both single/double quotes and arbitrary whitespace) and inject `xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0"` onto `<svg>`.
     - Insert `<openbadges:credential><![CDATA[${safeJson}]]></openbadges:credential>` directly after the opening `<svg ...>` tag.
     - Assert `assertSafeSvgPayload("baked-badge.svg", "image/svg+xml", Buffer.from(baked, "utf8"))` before returning (`CONSTITUTION.md` Law #10).
   - `extractFromSvg(svgBuffer)`:
     - Match the first `<openbadges:credential\b[^>]*>([\s\S]*?)<\/openbadges:credential>` element (`OB-30 §5.3.2.2`).
     - If trimmed inner text matches `/^<!\[CDATA\[([\s\S]*?)\]\]>$/`, extract the inner CDATA payload and parse via `parseJsonObject`.
     - Otherwise (backward compatibility with legacy Credify XML-escaped baked SVGs), decode XML entities (`unescapeXml`) and parse via `parseJsonObject`.

3. **Spec Superseding Notes:**
   - Add brief superseding cross-reference notes in `specs/features/F006-bitstring-revocation-live-patch-and-verifier.md` (linking `F025 §4.3` for default `OB-30 §5.2` raw JSON-LD + `?format=envelope`) and `specs/features/F007-zero-chromium-renderer-overlay-and-baking.md` (linking `F025 §4.2` for `openbadgecredential` PNG keyword and `https://purl.imsglobal.org/ob/v3p0` SVG CDATA baking).

### 4.3 OB 3.0 Web Resource Compliance (`GET /api/public/credentials/:id`, `OB-30 §5.2`)

Update [`PublicCredentialsController.getPublicCredential`](../../apps/backend/src/api/credentials/public-credentials.controller.ts):

| Method | Path | Query / Accept | Response Content-Type & Body |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/public/credentials/:id` | Default (`Accept: */*`, `Accept: application/json`, `Accept: application/vc+ld+json`, `Accept: application/ld+json`, or `?format=jsonld`) | `200 OK`, `Content-Type: application/vc+ld+json; charset=utf-8`, `Vary: Host, Accept`, `X-Content-Type-Options: nosniff`, optional `Content-Disposition: attachment; filename="credential-<id>.json"` when `download=1\|true`. Body is raw `JSON.stringify(credential.signedPayloadJson)` (`OpenBadgeCredential`). |
| `GET` | `/api/public/credentials/:id` | `?format=envelope` | `200 OK`, `Content-Type: application/json; charset=utf-8`, `Vary: Host, Accept`. Body is `{ credential: PublicCredentialResponseDto }` (omitting `recipientEmail`, preserving `status: "REVOKED"` + `revocationReason` per Law #5). |

- Custom-domain isolation (`404` when a verified custom domain requests another organization's credential) and decoupled revocation (`200` on `REVOKED` credentials; never `404`) remain enforced identically in both modes.
- **Affected Callers & Tests Explicitly Updated:**
  1. [`libraries/react-shared/src/api/mutations.ts`](../../libraries/react-shared/src/api/mutations.ts) (`fetchPublicCredential`): request `/public/credentials/${encodeURIComponent(credentialId)}?format=envelope`, keeping its TypeScript return contract `Promise<{ credential: PublicCredentialResponseDto }>` and `apps/frontend/src/app/(public)/verify/page.tsx` 100% intact.
  2. [`tests/load/public-portal-verify.k6.js`](../../tests/load/public-portal-verify.k6.js) (`setup()`): expect the raw `OpenBadgeCredential` JSON-LD directly at `GET ${API_BASE_URL}/public/credentials/${CREDENTIAL_ID}` (`body && body["@context"]`) and pass `JSON.stringify({ credential: body })` to `POST /api/verify`.
  3. [`apps/backend/test/e2e/credentials-verifier.e2e.spec.ts`](../../apps/backend/test/e2e/credentials-verifier.e2e.spec.ts): assert both default raw JSON-LD (`application/vc+ld+json`, `Vary: Host, Accept`, `200` active & revoked, zero `recipientEmail`) and `?format=envelope` (`{ credential }` with `status: "REVOKED"`, `revocationReason`, and omitted `recipientEmail`).

### 4.4 JSON-LD Safe Mode Enforcement (`OB-CERT-30 §3.1`)

Update [`libraries/server/src/providers/credentials/data-integrity-eddsa.util.ts`](../../libraries/server/src/providers/credentials/data-integrity-eddsa.util.ts):

- Extend `JsonLdModuleShape.toRDF` options type with `safe?: boolean` and pass `safe: true` inside `canonizeRdfc10`:
  ```ts
  const nquads = (await jsonldRuntime.toRDF(document, {
    documentLoader: offlineDocumentLoader,
    format: "application/n-quads",
    safe: true,
  })) as string;
  ```
- Extend `signDocumentEddsaRdfc2022` and `signDocumentEddsaJcs2022` `created` input option to `created?: Date | string` (preserving exact ISO-8601 strings such as `"2010-01-01T19:23:24Z"` when explicitly provided for deterministic test-vector verification, while defaulting to `(new Date()).toISOString()`).

### 4.5 Offline Official OB 3.0 Schema Validation & `OB-IMPL-30 §9` Test Vector

1. **Vendored Official Schemas & Manifest (`libraries/server/src/providers/credentials/obv3-schemas/`):**
   - `ob_v3p0_achievementcredential_schema.json` (verbatim from `https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_achievementcredential_schema.json`, JSON Schema Draft `2019-09`)
   - `ob_v3p0_profile_schema.json` (verbatim from `https://purl.imsglobal.org/spec/ob/v3p0/schema/json/ob_v3p0_profile_schema.json`, JSON Schema Draft `2019-09`)
   - `obv3-spec-manifest.json` pinning:
     - `specUrl: "https://www.imsglobal.org/spec/ob/v3p0/"`
     - `documentVersion: "1.4.5"`
     - `dateIssued: "June 29, 2026"`
     - `obContextUrl: "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json"`
     - `contexts`: array of `{ url, localPath }` for all 6 files in `obv3-contexts/`
     - `schemas`: array of `{ url, localPath }` for all vendored files in `obv3-schemas/`
   - Update [`libraries/server/scripts/copy-assets.mjs`](../../libraries/server/scripts/copy-assets.mjs) to copy `src/providers/credentials/obv3-schemas` → `dist/providers/credentials/obv3-schemas`.

2. **Offline Schema Validator Dependency (`libraries/server/package.json`):**
   - Add `ajv` (`MIT`) and `ajv-formats` (`MIT`) to `libraries/server/package.json` `dependencies` (AGPL-3.0 compatible; reused by `F026` runtime schema verification).
   - Instantiate Draft 2019-09 validator with **`strict: false`** (1EdTech's official Draft 2019-09 schema fails Ajv's default `strict: true` tuple rule on `#/properties/%40context/oneOf/1`) using Pure-ESM `NodeNext`-safe CJS interop imports:
     ```ts
     import { Ajv2019 } from "ajv/dist/2019.js";
     import addFormatsMod from "ajv-formats";
     const addFormats = ("default" in addFormatsMod ? addFormatsMod.default : addFormatsMod) as (ajv: Ajv2019) => Ajv2019;
     const ajv = addFormats(new Ajv2019({ strict: false, allErrors: true }));
     ```
     with zero network schema fetching.

3. **Unit Conformance Suite (`libraries/server/src/providers/credentials/obv3-conformance.spec.ts`):**
   - Validates minimal, full (evidence, criteria, expiration, achievement image, org logo — including self-hosted relative `/api/storage/public/...` logo/image normalized to absolute URLs — and issuer URL), and GDPR-erased credentials produced by `OpenBadgesV3Provider.sign` against vendored `ob_v3p0_achievementcredential_schema.json` and `ob_v3p0_profile_schema.json` (0 Ajv errors).
   - Executes 1EdTech's official **OB-IMPL-30 §9 Linked Data Proof Test Vector** (`§9.1–9.13`, keypair built programmatically from published hex bytes — zero PEM header literals in source so `gitleaks` stays clean): asserts exact `publicKeyMultibase` (`z6MkjZRZv3aez3r18pB1RBFJR1kwUVJ5jHt92JmQwXbd5hwi`), exact `proofValue` signature reproduction, and `verifyDocumentDataIntegrityEddsa` round-trip pass.
   - Verifies JSON-LD `safe: true` rejects unmapped properties and relative `@id` IRIs during both `signDocumentEddsaRdfc2022` and `verifyDocumentDataIntegrityEddsa`.

### 4.6 Migration to `https://vc.1ed.tech/` & Continuous Standard-Drift Guardrails

1. **External Validator CLI & Skill Migration (`.agents/skills/obv3-conformance/`):**
   - Replace all legacy `verifybadge.org` references in `.agents/skills/obv3-conformance/scripts/verify-obv3.py` and `.agents/skills/obv3-conformance/SKILL.md` with **`https://vc.1ed.tech`** (overridable via `--base-url` or `OBV3_VALIDATOR_BASE_URL`).
   - CLI interface for `verify-obv3.py`:
     - `--file <path>` (or positional `<path>`): uploads file via `POST /upload` (`multipart/form-data`: `file`, `validatorId`).
     - `--uri <url>`: submits URI via `POST /uploaduri` (`multipart/form-data`: `uri`, `validatorId`).
     - `--bundle <credential-api-url>`: fetches JSON-LD (`?format=jsonld&download=1`), Baked PNG (`/download?format=png`), and Baked SVG (`/download?format=svg`), and validates all 4 targets (**JSON-LD file**, **API URI**, **Baked PNG**, **Baked SVG**) sequentially.
     - `--validator <id>`: `OB30Inspector` (default) or `TrustedCredentials10Inspector`.
     - `--report-dir <dir>`: writes full JSON validation report(s).
   - Correctly parses `vc.1ed.tech` v1.15.0 JSON reports (`summary.outcome`, `summary.totalRun`, `fatals`, `errors`, `warnings`, `exceptions`, `notRun`).
   - Deterministic exit codes:
     - `0`: all target(s) achieved `summary.outcome == "VALID"` (`0` fatals, `0` errors, `0` warnings, `0` exceptions).
     - `1`: one or more targets reported `WARNING`, `ERROR`, `FATAL`, or `EXCEPTION`.
     - `2`: upstream validator network/HTTP 5xx outage (distinguishable from conformance failure).

2. **Live `vc.1ed.tech` External Conformance Gate in Deployed QA (`live-qa.yml`, `playwright.live.config.ts` & `deployed-smoke.live.spec.ts`):**
   - Add helper `apps/frontend/test/e2e/live/obv3-external-validator.util.ts` invoking `https://vc.1ed.tech/` (`OB30Inspector`) for a live credential bundle (**JSON-LD file**, **API URI**, **Baked PNG**, **Baked SVG**) with explicit `15_000ms` per-request timeout and bounded retries (up to 2 retries on transient 5xx/network errors).
   - Update `deployed-smoke.live.spec.ts` Journey 5:
     - Switch active non-test credential issuance from `POST ${target.apiBaseUrl}/credentials` (which does not dispatch Temporal rendering) to `POST ${target.apiBaseUrl}/v1/credentials` using existing JWT `tenantHeaders` (`CombinedAuthGuard`) with `{ templateId: tpl.id, isTest: false, sendRecipientEmail: false, ... }`, triggering `issueCredentialWorkflowV1` to render and bake PNG/SVG/PDF/OG artifacts while avoiding outbound emails to synthetic `@credify.test` addresses.
     - Increase Playwright live-suite test timeout budget to `180_000ms` (`apps/frontend/playwright.live.config.ts` `timeout: 180_000`) to accommodate artifact render polling (up to `30s`) plus external `vc.1ed.tech` checks across all 12 journeys cleanly.
     - Strictly before Journey 6 revocation, when `OBV3_EXTERNAL_VALIDATOR_ENABLED !== "false"`, poll `/download?format=png` and `/download?format=svg` until both return `200 OK` (bounded `30s`), then validate **JSON-LD file**, **API URI**, **Baked PNG**, and **Baked SVG** against `https://vc.1ed.tech/` (`OB30Inspector`):
       - Hard-fail the test on any `FATAL`, `ERROR`, `WARNING`, or `EXCEPTION` outcome (`outcome !== "VALID"`).
       - On upstream `vc.1ed.tech` 5xx/unreachable after bounded retries, record a Playwright warning annotation unless `OBV3_EXTERNAL_VALIDATOR_STRICT === "true"` (hard-fails when strict).
   - Pass `OBV3_EXTERNAL_VALIDATOR_ENABLED: "true"` in `.github/workflows/live-qa.yml`.

3. **Weekly Upstream OB 3.0 Spec/Context/Schema Drift Canary:**
   - Update [`eslint.config.mjs`](../../eslint.config.mjs) (`**/*.mjs` globals block) to declare `fetch: "readonly"` and `AbortSignal: "readonly"` so `.mjs` operational scripts using native Node 24 `fetch` pass `pnpm run lint` cleanly.
   - Add `scripts/check-obv3-upstream-drift.mjs` (zero extra dependencies, native Node 24 `fetch` with `AbortSignal.timeout(20_000)`) reading `libraries/server/src/providers/credentials/obv3-schemas/obv3-spec-manifest.json` and verifying:
     1. Canonical key-order-independent, whitespace-independent deep JSON equality between all 6 vendored `obv3-contexts/*.json` files and their live W3C/1EdTech URLs.
     2. Canonical deep JSON equality between vendored `obv3-schemas/*.json` files and their live `purl.imsglobal.org` URLs.
     3. Stripping HTML tags/collapsing whitespace on `https://www.imsglobal.org/spec/ob/v3p0/` to extract `Document Version` (handling multi-line `<td>` cells) and referenced `context-*.json` URL, asserting exact match with `obv3-spec-manifest.json`.
   - Add `.github/workflows/obv3-spec-canary.yml` running weekly (`cron: "0 4 * * 1"`) + `workflow_dispatch` to surface upstream 1EdTech/W3C spec or context updates promptly without adding external network flakiness to PR CI (`ci.yml`).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **SVG XSS & CDATA Breakout Containment (`CONSTITUTION.md` Law #10):** `serializeJsonForSafeSvgCdata` Unicode-escapes `<`, `>`, `&`, `=`, `(`, and `]]>` inside JSON strings before wrapping in `<![CDATA[...]]>`, and `bakeSvg` unconditionally runs `assertSafeSvgPayload` on the final SVG bytes. Adversarial recipient/achievement inputs containing `]]><script>alert(1)</script>`, `onload=alert(1)`, or `url(javascript:alert(1))` remain inert, pass `assertSafeSvgPayload`, and decode cleanly via `JSON.parse` in both Credify and `vc.1ed.tech`.
- **Anti-Malleability via JSON-LD Safe Mode:** Enforcing `safe: true` in `canonizeRdfc10` prevents unmapped/injected JSON properties from being silently discarded during RDFC-1.0 signing or verification.
- **Self-Hosted Parity (`CONSTITUTION.md` Law #3):** `resolveAbsoluteCredentialAssetUrl` converts self-hosted relative `/api/storage/public/...` organization logos and achievement images into absolute HTTP(S) IRIs prior to signing so JSON-LD `safe: true` works identically in Self-Hosted LocalStorage and Credify Cloud S3/GCS deployments.
- **Issuer URL Sanitization:** `sanitizeIssuerProfileUrl` rejects embedded credentials (`user:pass@`), `javascript:`, `data:`, `file:`, and malformed values, permitting only `https:` (or `http:` strictly for loopback / verified custom hosts when `ALLOW_HTTP_DID_WEB === "true"`).
- **Custom-Domain Isolation & Decoupled Revocation (`Law #5`):** `GET /api/public/credentials/:id` enforces verified custom-domain tenant isolation (`404` on foreign org credentials) and returns `200 OK` (never `404`) for `REVOKED` credentials in both default raw JSON-LD mode and `?format=envelope` mode, never exposing `recipientEmail`.
- **API Root Endpoint Hardening:** `GET`/`HEAD /` enforces class-level `AuthRateLimitGuard` (`300 req/min/IP`), returns non-sensitive public metadata only, and inherits all `F019` security headers.
- **External Validator Data Hygiene:** `deployed-smoke.live.spec.ts` only submits synthetic `qa-synthetic-*` credentials from `dev`/`stage` (enforced by existing `live-safety.util.ts` production denylist); never targets `prod` or real earner PII.
- **Backward Compatibility:**
  - `extractFromPng` scans all chunks preferring OB 3.0 `"openbadgecredential"` and falls back to legacy `"openbadges"`.
  - `extractFromSvg` supports both OB 3.0 `<![CDATA[...]]>` and legacy XML-escaped `<openbadges:credential>` (direct or inside `<metadata>`).
  - Previously issued credentials signed with `issuer.url = "https://<api-host>"` pass `IssuerProbe` via `ApiRootController`.

---

## 6. Acceptance Criteria

- `AC-1`: `CredentialBakingService.bakePng` writes a single uncompressed `iTXt` chunk with keyword `"openbadgecredential"` (stripping any existing `"openbadgecredential"` or `"openbadges"` chunks), and `extractFromPng` scans all `iTXt` chunks preferring `"openbadgecredential"`, falls back to legacy `"openbadges"`, and bounds-checks malformed headers.
- `AC-2`: `CredentialBakingService.bakeSvg` strips all existing baked credential blocks (`/gi`), rejects self-closing `<svg .../>`, normalizes `xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0"` on `<svg>`, inserts a single direct child `<openbadges:credential><![CDATA[...]]></openbadges:credential>` using XSS-safe JSON Unicode escaping (passing `assertSafeSvgPayload` even with `]]><script>`, `onload=1`, and `url(javascript:alert(1))` inputs), and `extractFromSvg` extracts both CDATA and legacy XML-escaped `<openbadges:credential>` SVGs accurately.
- `AC-3`: `OrganizationRepository.findActiveById` selects `issuerWebsiteUrl`; all 4 credential signing/dry-run paths (`CredentialsService.issueDirectCredentialWithMeta`, `CredentialsService.patchCredential`, `PrivacyDsarService.eraseRecipientData`, `B2bCredentialsService.dryRunCredential`) resolve `issuer.url` outside `prisma.$transaction` via `org.issuerWebsiteUrl` → verified primary custom domain → `FRONTEND_URL`/`MAIN_URL` (never falling back to `API_BASE_URL`), and normalize relative `/api/storage/public/...` `org.logoUrl` / `achievementImageUrl` into absolute URLs before signing.
- `AC-4`: `GET /` and `HEAD /` on `apps/backend` (`ApiRootController` with class-level `AuthRateLimitGuard`) return `200 OK` JSON with F019 security headers and `X-RateLimit-*` headers, without interfering with frontend `/` routes.
- `AC-5`: `GET /api/public/credentials/:id` returns raw `OpenBadgeCredential` JSON-LD (`Content-Type: application/vc+ld+json; charset=utf-8`, `Vary: Host, Accept`) by default for `Accept: */*`, `Accept: application/json`, and `Accept: application/vc+ld+json` (`OB-30 §5.2`), returns `{ credential }` (omitting `recipientEmail`) when `?format=envelope` is specified, continues returning `200` on `REVOKED` credentials; `@credify/react-shared`'s `fetchPublicCredential`, `tests/load/public-portal-verify.k6.js`, and `apps/backend/test/e2e/credentials-verifier.e2e.spec.ts` are updated cleanly.
- `AC-6`: `canonizeRdfc10` enforces JSON-LD `safe: true` during both signing and verification; unmapped properties and relative `@id` IRIs fail signing/verification cleanly while self-hosted orgs with normalized `/api/storage/public/...` logos sign cleanly.
- `AC-7`: Vendored official 1EdTech Draft 2019-09 JSON Schemas (`ob_v3p0_achievementcredential_schema.json`, `ob_v3p0_profile_schema.json`) and `obv3-spec-manifest.json` are bundled via `copy-assets.mjs`; `obv3-conformance.spec.ts` validates signed credentials via `Ajv2019({ strict: false, allErrors: true })` with 0 errors and reproduces 1EdTech's official `OB-IMPL-30 §9` Linked Data Proof Test Vector deterministically.
- `AC-8`: Zero `verifybadge.org` references remain outside historical spec prose (`.agents/`, `apps/`, `libraries/`, `sdks/`, `scripts/`, `tests/`, `.github/`); `.agents/skills/obv3-conformance/scripts/verify-obv3.py` and `SKILL.md` target `https://vc.1ed.tech/`, parse `fatals`/`errors`/`warnings`/`exceptions`/`notRun`, and support `--file`, `--uri`, and `--bundle` modes.
- `AC-9`: `deployed-smoke.live.spec.ts` Journey 5 issues via `POST /api/v1/credentials` (triggering Temporal PNG/SVG rendering with `sendRecipientEmail: false`), validates the live credential bundle (**JSON-LD, API URI, Baked PNG, Baked SVG**) against `https://vc.1ed.tech/` (`OB30Inspector`) within the `180_000ms` Playwright live budget asserting `outcome === "VALID"` (0 fatals, 0 errors, 0 warnings); `scripts/check-obv3-upstream-drift.mjs` (passing `eslint.config.mjs`) and `.github/workflows/obv3-spec-canary.yml` verify upstream context/schema/spec alignment cleanly.
- `AC-10`: `pnpm run verify`, `pnpm run test:e2e`, and `pnpm run test:e2e:browser` pass with zero errors.

---

## 7. Verification Plan

```bash
# 1. Offline unit conformance, baking, Ajv2019 schema & OB-IMPL-30 §9 test vector
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/react-shared test

# 2. Full monorepo constitutional, lint, format, typecheck, test & build gate
pnpm run verify

# 3. Live PostgreSQL 18.7 + Redis 8 + Temporal E2E suites + Playwright browser E2E
pnpm run config:check
pnpm run test:e2e
pnpm run test:e2e:browser

# 4. Verify upstream OB 3.0 drift checker & zero verifybadge.org references in active repo files
node scripts/check-obv3-upstream-drift.mjs
! rg --hidden 'verifybadge\.org' .agents apps libraries sdks scripts tests .github

# 5. Live external 1EdTech vc.1ed.tech validation against deployed dev environment (post-deploy)
python3 .agents/skills/obv3-conformance/scripts/verify-obv3.py --bundle "https://dev-api.opencredify.com/api/public/credentials/<credential-id>"
```
