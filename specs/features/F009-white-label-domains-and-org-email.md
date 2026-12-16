---
id: F009
title: Zero-Tax White-Labeling (DomainProvider, Caddy On-Demand TLS, Cloudflare for SaaS & Per-Org SMTP / SESv2 DKIM Wizard)
milestone: M2
wedge: W2
license_zone: AGPL-3.0
status: verified
depends_on: [F003, F008]
---

# F009 — Zero-Tax White-Labeling (`DomainProvider`: Caddy On-Demand TLS + Cloudflare for SaaS) & Per-Org SMTP / SESv2 DKIM Wizard

## 1. Objective & Market Link

Eliminate the legacy "white-label tax" across digital credentialing platforms (where Certifier, Accredible, and Credly lock custom domains and custom email sending behind expensive Enterprise tiers) and unlock `Wedge #2` (Zero-Tax White-Labeling) with full self-host parity (`CONSTITUTION.md` Law #3 & Law #9):

- **Pluggable Custom Domains (`DomainProvider`):** Support multiple custom CNAME hostnames per organization (with one designated `isPrimary` hostname driving root `did:web` signing and available via `DomainResolverPort` for downstream `F011` recipient portal URLs and emails, plus optional secondary domain aliases). Provide two clean adapters behind `DomainProvider` + `DomainProviderManager`:
  - `CaddyOnDemandProvider` (`DOMAIN_PROVIDER=caddy`, self-host default): verifies DNS TXT ownership (`_credify-verify.<hostname>`) and CNAME delegation, and backs Caddy's On-Demand TLS `ask` endpoint (`GET /api/domains/caddy/ask`) so self-hosters get zero-touch HTTPS certificates without abusing Let's Encrypt quotas.
  - `CloudflareSaasProvider` (`DOMAIN_PROVIDER=cloudflare`, Cloudflare for SaaS): provisions and polls Cloudflare Custom Hostnames via Cloudflare for SaaS API with TXT/CNAME ownership & TLS status tracking.
- **Live `DOMAIN_RESOLVER_PORT` Wiring, `DidService`/`SigningKeyService` Integration & Dynamic CORS:** Implement `F005`'s `DomainResolverPort` using a Redis-cached `DomainsResolverAdapter` (60s TTL + immediate invalidation on mutation/org soft-delete), update `DidService.resolveActiveIssuerDid` and `SigningKeyService.listOrganizationKeys` so root `did:web:<primary-domain>` resolves automatically even without an inbound `requestHost`, and dynamically allow verified `ACTIVE` custom domain origins in backend CORS.
- **Org-Level White-Label Branding:** Store per-organization portal branding (`logoUrl`, `brandPrimaryColor`, `faviconUrl`, `hideCredifyBranding`, `issuerWebsiteUrl`, `portalSupportEmail`, `portalFooterText`) ready for `F011` recipient portals.
- **Per-Org Custom Email (`SmtpConfig` — Platform Default, Custom SMTP, or AWS SESv2 Easy DKIM):** Allow every organization (Free, Starter, Growth, Scale, and Self-Hosted) to deliver credential emails from its own domain via encrypted, SSRF-hardened Custom SMTP (`Nodemailer`) or AWS SESv2 Easy DKIM (3-CNAME wizard + SPF/DMARC checklist with strict cross-org domain exclusivity). Require explicit verification before activating a custom sender; once active, never silently fall back to the platform default `From:` address on transient send failures (let Temporal's `email` queue retry, while offering a 1-click "Revert to Platform Default" action).

---

## 2. Explicit Non-Goals

- Public white-label recipient portal `/c/[id]`, rewriting outbound credential email/QR links from `/verify?id=...` to `https://<primary-domain>/c/<id>`, host-aware SSR OpenGraph cards, LinkedIn sharing, and custom-domain `/` landing page (`F011` — `F009` provides the verified domain records, `DomainResolverPort.resolvePrimaryDomainByOrganizationId`, dynamic CORS, and branding metadata that `F011` consumes).
- Per-domain branding overrides distinct from organization branding (branding is organization-scoped in `F009`).
- Fuzzy CSV/XLSX roster preflight and Batch Studio UI (`F010`).
- Privacy-respecting engagement analytics and learner backpack (`/p/[username]`, `F012`).
- All-in-one container packaging with bundled Caddyfile (`F018` — `F009` documents the reference Caddy `on_demand_tls.ask` config and implements the backend/provider/UI surfaces).
- Automated inbound bounce/complaint SNS webhooks for SESv2 (deferred to post-MVP Cloud ops).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (Prisma 7, `@prisma/adapter-pg`, named SQL migration `f009_white_label_domains_and_org_email`).

### 3.1 Prisma Enums & Models

1. **`CustomDomainStatus` Enum** (`@@map("custom_domain_status")`)
   - Values: `PENDING_DNS`, `PENDING_TLS`, `ACTIVE`, `FAILED`

2. **`EmailConfigMode` Enum** (`@@map("email_config_mode")`)
   - Values: `PLATFORM_DEFAULT`, `CUSTOM_SMTP`, `SES_DKIM`

3. **`EmailVerificationStatus` Enum** (`@@map("email_verification_status")`)
   - Values: `UNVERIFIED`, `PENDING`, `VERIFIED`, `FAILED`

4. **`Organization` Extensions (`F002` model)**
   - Add white-label branding columns (nullable / defaulted so existing orgs migrate with zero downtime):
     - `brandPrimaryColor String? @map("brand_primary_color")` — validated `#RRGGBB` hex string
     - `faviconUrl String? @map("favicon_url")` — validated safe URL (max 2048 chars)
     - `hideCredifyBranding Boolean @default(false) @map("hide_credify_branding")` — removes "Powered by Credify" badges on `F011` portals (available in all tiers & self-hosted per Law #3)
     - `issuerWebsiteUrl String? @map("issuer_website_url")` — validated safe URL (max 2048 chars)
     - `portalSupportEmail String? @map("portal_support_email")` — validated email (max 320 chars)
     - `portalFooterText String? @map("portal_footer_text")` — max 280 chars, plain text (HTML-escaped on render)
   - Add inverse relations:
     - `customDomains CustomDomain[]`
     - `smtpConfig SmtpConfig?`
   - **Organization Soft-Delete Cascade (`OrganizationRepository.softDeleteWithWorkspaces` / `OrganizationsService.softDeleteOrganization`):**
     - When an organization is soft-deleted, inside the same `$transaction`: soft-delete all active `CustomDomain` rows (`deletedAt = now`, `isPrimary = false`), clear `SmtpConfig.sesDomain = null` / `activeMode = "PLATFORM_DEFAULT"` / `configuredMode = "PLATFORM_DEFAULT"` / `verificationStatus = "UNVERIFIED"` (releasing both custom hostnames and SES sender domains), and invalidate all corresponding Redis `credify:domain:*` cache entries immediately after commit.

5. **`CustomDomain`** (`@@map("custom_domains")`)
   - `id String @id @default(uuid())`
   - `organizationId String @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `hostname String` — lowercase punycode-normalized FQDN without scheme, port, or trailing dot (e.g. `certs.acme.edu`)
   - `isPrimary Boolean @default(false) @map("is_primary")`
   - `provider String` — `DomainProviderId` (`"caddy" | "cloudflare"`) recorded at creation; subsequent `verify`/`deprovision` calls dispatch via `DomainProviderManager.getProvider(domain.provider)`
   - `providerExternalId String? @map("provider_external_id")` — Cloudflare Custom Hostname ID (null for Caddy)
   - `status CustomDomainStatus @default(PENDING_DNS)`
   - `verificationToken String @map("verification_token")` — random `credify-verify=<32hex>` TXT record value
   - `cnameTarget String @map("cname_target")` — expected CNAME target host (e.g. `CADDY_CNAME_TARGET` or `CLOUDFLARE_SAAS_FALLBACK_ORIGIN`)
   - `dnsRecordsJson Json @map("dns_records_json")` — structured array of required DNS records (`DnsInstructionRecord[]`)
   - `lastCheckedAt DateTime? @map("last_checked_at")`
   - `verifiedAt DateTime? @map("verified_at")`
   - `lastError String? @map("last_error")`
   - `deletedAt DateTime? @map("deleted_at")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
   - Indexes & Constraints:
     - `@@index([organizationId, deletedAt])`
     - `@@index([hostname, status, deletedAt])`
     - **SQL Partial Unique Indexes (in migration SQL):**
       - `CREATE UNIQUE INDEX custom_domains_active_hostname_uidx ON custom_domains (hostname) WHERE deleted_at IS NULL;` (prevents two orgs from claiming the same live hostname while allowing clean re-registration after soft-delete)
       - `CREATE UNIQUE INDEX custom_domains_org_primary_uidx ON custom_domains (organization_id) WHERE is_primary = true AND deleted_at IS NULL;` (enforces at most one primary domain per active org at the DB level)

6. **`SmtpConfig`** (`@@map("smtp_configs")`)
   - Single per-organization email delivery configuration (model name `SmtpConfig` aligns directly with `CONSTITUTION.md` Law #4 and `scripts/repo-check.mjs` `SENSITIVE_PRISMA_MODELS`).
   - `id String @id @default(uuid())` (pre-generated via `randomUUID()` before insert so `EncryptionService` `AAD` binds the exact `id`)
   - `organizationId String @unique @map("organization_id")` (FK → `Organization.id`, `onDelete: Cascade`)
   - `activeMode EmailConfigMode @default(PLATFORM_DEFAULT) @map("active_mode")` — currently active sending mode; can only become `CUSTOM_SMTP` or `SES_DKIM` once verified
   - `configuredMode EmailConfigMode @default(PLATFORM_DEFAULT) @map("configured_mode")` — mode currently being configured/verified in the wizard
   - `verificationStatus EmailVerificationStatus @default(UNVERIFIED) @map("verification_status")`
   - `fromName String? @map("from_name")`
   - `fromAddress String? @map("from_address")`
   - `replyTo String? @map("reply_to")`
   - **Custom SMTP Fields:**
     - `smtpHost String? @map("smtp_host")`
     - `smtpPort Int? @map("smtp_port")`
     - `smtpSecure Boolean @default(false) @map("smtp_secure")`
     - `smtpUsername String? @map("smtp_username")`
     - `encryptedPassword String? @map("encrypted_password")` — encrypted via `EncryptionService.encrypt(pass, "org:" + organizationId + ":smtp:" + id)`; **never** returned by public projections
   - **AWS SESv2 Easy DKIM Fields:**
     - `sesDomain String? @map("ses_domain")` — lowercase ASCII punycode sender domain (e.g. `mail.acme.edu`)
     - `sesOwnershipToken String? @map("ses_ownership_token")` — per-org random `credify-email-verify=<32hex>` TXT token required at `_credify-email-verify.<sesDomain>` to prove org DNS ownership before activating SESv2 identity (prevents cross-org hijacking of pre-existing AWS account SES identities)
     - `sesRegion String? @map("ses_region")` — resolved SESv2 region used when provisioning
     - `sesDkimTokensJson Json? @map("ses_dkim_tokens_json")` — `string[]` of 3 Easy DKIM selector tokens from AWS SESv2
     - `sesDkimRecordsJson Json? @map("ses_dkim_records_json")` — structured DNS records (`1 ownership TXT` + `3 DKIM CNAMEs` + advisory `SPF TXT` + `DMARC TXT`)
   - `verifiedAt DateTime? @map("verified_at")`
   - `lastTestedAt DateTime? @map("last_tested_at")`
   - `lastError String? @map("last_error")`
   - `createdAt DateTime @default(now()) @map("created_at")`
   - `updatedAt DateTime @updatedAt @map("updated_at")`
   - Relations: `organization Organization @relation(fields: [organizationId], references: [id], onDelete: Cascade)`
   - **SQL Partial Unique Index (in migration SQL):**
     - `CREATE UNIQUE INDEX smtp_configs_ses_domain_uidx ON smtp_configs (ses_domain) WHERE ses_domain IS NOT NULL;` (enforces global exclusivity of each SESv2 domain identity across organizations; service layer additionally blocks parent/subdomain overlaps across active organizations!)
   - **Explicit `select` Projection (`CONSTITUTION.md` Law #4 & `scripts/repo-check.mjs`):**
     - `SMTP_CONFIG_PUBLIC_SELECT` selects `{ id, organizationId, activeMode, configuredMode, verificationStatus, fromName, fromAddress, replyTo, smtpHost, smtpPort, smtpSecure, smtpUsername, sesDomain, sesRegion, sesDkimRecordsJson, verifiedAt, lastTestedAt, lastError, createdAt, updatedAt }` and **strictly omits** `encryptedPassword` and `sesOwnershipToken` (ownership token value appears inside `sesDkimRecordsJson` for org admins only).
     - `hasSmtpPassword: boolean` is derived inside `OrgEmailConfigRepository` via a dedicated internal projection (`SMTP_CONFIG_SUMMARY_SELECT` or `encryptedPassword !== null` check mapped strictly inside the repository before returning a safe record) so `encryptedPassword` never leaves the repository/mail layer.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Shared Contracts (`libraries/helpers/src/contracts/domains.contracts.ts`)

Export pure, zero-runtime-dependency TypeScript contracts from `@credify/helpers` (`ADR-008`):
- `CustomDomainStatusValue = "PENDING_DNS" | "PENDING_TLS" | "ACTIVE" | "FAILED"`
- `DomainProviderId = "caddy" | "cloudflare"`
- `DnsInstructionRecord`: `{ type: "CNAME" | "TXT"; name: string; value: string; purpose: "routing" | "ownership" | "dkim" | "spf" | "dmarc"; required: boolean }`
- `CustomDomainDto`: `{ id, organizationId, hostname, isPrimary, provider, status, cnameTarget, dnsRecords: DnsInstructionRecord[], lastCheckedAt, verifiedAt, lastError, createdAt, updatedAt }`
- `OrganizationBrandingDto`: `{ logoUrl: string | null; brandPrimaryColor: string | null; faviconUrl: string | null; hideCredifyBranding: boolean; issuerWebsiteUrl: string | null; portalSupportEmail: string | null; portalFooterText: string | null }`
- `EmailConfigModeValue = "PLATFORM_DEFAULT" | "CUSTOM_SMTP" | "SES_DKIM"`
- `EmailVerificationStatusValue = "UNVERIFIED" | "PENDING" | "VERIFIED" | "FAILED"`
- `OrgEmailConfigDto`: `{ id: string | null; organizationId: string; activeMode: EmailConfigModeValue; configuredMode: EmailConfigModeValue; verificationStatus: EmailVerificationStatusValue; fromName: string | null; fromAddress: string | null; replyTo: string | null; smtpHost: string | null; smtpPort: number | null; smtpSecure: boolean; smtpUsername: string | null; hasSmtpPassword: boolean; sesDomain: string | null; sesRegion: string | null; dkimRecords: DnsInstructionRecord[]; sesDkimAvailable: boolean; verifiedAt: string | null; lastTestedAt: string | null; lastError: string | null; updatedAt: string | null }`
- `DOMAIN_HOSTNAME_REGEX` & `BRAND_HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/`

### 4.2 Pluggable Provider Interfaces (`libraries/server/src/providers/`)

1. **`DomainProvider` & `DomainProviderManager`** (`libraries/server/src/providers/domains/`):
   ```ts
   export interface ProvisionDomainInput {
     hostname: string;
     verificationToken: string;
   }

   export interface ProvisionDomainResult {
     providerExternalId: string | null;
     cnameTarget: string;
     status: CustomDomainStatusValue;
     dnsRecords: DnsInstructionRecord[];
   }

   export interface VerifyDomainInput {
     hostname: string;
     verificationToken: string;
     cnameTarget: string;
     providerExternalId: string | null;
   }

   export interface VerifyDomainResult {
     status: CustomDomainStatusValue;
     dnsRecords: DnsInstructionRecord[];
     verifiedAt: Date | null;
     errorMessage: string | null;
   }

   export interface DomainProvider {
     readonly id: DomainProviderId;
     getCnameTarget(): string;
     provision(input: ProvisionDomainInput): Promise<ProvisionDomainResult>;
     verify(input: VerifyDomainInput): Promise<VerifyDomainResult>;
     deprovision(input: { hostname: string; providerExternalId: string | null }): Promise<void>;
   }
   ```
   - `DNS_LOOKUP_PORT = Symbol("DNS_LOOKUP_PORT")` (`DnsLookupPort` wrapping `node:dns/promises` `resolveCname`, `resolveTxt`, and `lookup` so unit/E2E tests mock DNS deterministically without external network calls).
   - `CaddyOnDemandProvider` (`id = "caddy"`):
     - `getCnameTarget()`: returns `CADDY_CNAME_TARGET` (or hostname of `MAIN_URL` / `FRONTEND_URL`).
     - `provision(...)`: returns `status: "PENDING_DNS"` with two required records: `CNAME <hostname> → <cnameTarget>` and `TXT _credify-verify.<hostname> → credify-verify=<token>`.
     - `verify(...)`: resolves TXT at `_credify-verify.<hostname>` (must contain `verificationToken`) and CNAME at `<hostname>` (must resolve to `cnameTarget`, case-insensitive, stripping trailing dot). When both pass, returns `status: "ACTIVE"`, `verifiedAt: new Date()`. When either fails, returns `status: "PENDING_DNS"` with an actionable `errorMessage`.
     - `deprovision(...)`: no-op (Caddy stops renewing automatically once `ask` returns `403`).
   - `CloudflareSaasProvider` (`id = "cloudflare"`):
     - `getCnameTarget()`: returns `CLOUDFLARE_SAAS_FALLBACK_ORIGIN`.
     - `provision(...)`: calls `POST https://api.cloudflare.com/client/v4/zones/{CLOUDFLARE_ZONE_ID}/custom_hostnames` with `{ hostname, ssl: { method: "txt", type: "dv" } }` via injectable `CLOUDFLARE_API_CLIENT_PORT`, returns `providerExternalId`, `cnameTarget`, `status: "PENDING_DNS"`, and combined CNAME + Cloudflare TXT ownership/SSL validation records.
     - `verify(...)`: calls `GET .../custom_hostnames/{providerExternalId}` — maps Cloudflare `status === "active" && ssl.status === "active"` → `"ACTIVE"`, ownership verified / SSL pending → `"PENDING_TLS"`, invalid/blocked → `"FAILED"`, otherwise `"PENDING_DNS"`.
     - `deprovision(...)`: calls `DELETE .../custom_hostnames/{providerExternalId}` (treats `404` as idempotent success).
   - `DomainProviderManager`: exposes `getActiveProvider(): DomainProvider` (reading `DOMAIN_PROVIDER`, default `"caddy"`) and `getProvider(id: DomainProviderId): DomainProvider` so `verify` and `deprovision` always use the domain's stored `domain.provider`. Core `DomainsService` (`libraries/server/src/domains/**`) **never reads `process.env.DOMAIN_PROVIDER`** (mechanically enforced by `eslint.config.mjs`) and contains **zero provider-specific `if` branches** (`CONSTITUTION.md` Law #9).

2. **`EmailIdentityProvider` & Per-Org Transport Extensions** (`libraries/server/src/providers/mail/`):
   - Export DI token `EMAIL_IDENTITY_PROVIDER = Symbol("EMAIL_IDENTITY_PROVIDER")` and interface `EmailIdentityProvider` (`libraries/server/src/providers/mail/email-identity-provider.interface.ts`), bound to `AwsSesV2IdentityProvider` in `ServerModule`:
     - `isAvailable(): boolean` — returns `true` when `AWS_SES_REGION` or `AWS_REGION` is configured (or a test client is injected).
     - `createDomainIdentity(domain: string, ownershipToken: string, allowExistingForOwner: boolean): Promise<{ region: string; dkimTokens: string[]; dnsRecords: DnsInstructionRecord[] }>` — calls SESv2 `CreateEmailIdentityCommand` (`RSA_2048_BIT`). Handles `AlreadyExistsException` idempotently **only** when `allowExistingForOwner === true` (or fetches existing DKIM tokens while still requiring DNS TXT verification of `ownershipToken` at `_credify-email-verify.<domain>` before `verify` can succeed!). Returns 1 required ownership TXT (`_credify-email-verify.<domain>`) + 3 required DKIM CNAMEs + advisory SPF & DMARC TXT records.
     - `checkDomainIdentity(domain: string, ownershipToken: string): Promise<{ status: EmailVerificationStatusValue; dkimTokens: string[]; dnsRecords: DnsInstructionRecord[]; errorMessage: string | null }>` — verifies **both** (1) DNS TXT `_credify-email-verify.<domain>` contains `ownershipToken` via `DnsLookupPort` AND (2) SESv2 `GetEmailIdentityCommand` reports `VerifiedForSendingStatus === true && DkimAttributes.Status === "SUCCESS"`. Only when both succeed does it return `status: "VERIFIED"`.
     - `deleteDomainIdentity(domain: string): Promise<void>` — calls `DeleteEmailIdentityCommand` (ignoring `NotFoundException`), invoked **only** if no active organization owns `domain`.
     - Supports injectable `SesIdentityClientLike` for deterministic testing.
   - **SSRF-Safe Pinned-IP Custom SMTP (`NodemailerSmtpProvider`):**
     - Add `sendWithConfig(message: ResolvedEmailMessage, config: CustomSmtpTransportOptions): Promise<EmailDeliveryResult>` and `verifyConnection(config: CustomSmtpTransportOptions): Promise<void>`.
     - Before connecting, resolve `config.host` via `DnsLookupPort.lookup(host, { all: true })` and validate **every** resolved IP against `isPrivateOrReservedIp` reused from `libraries/server/src/domains/verifier/ssrf-safe-http.client.ts` (blocking loopback, RFC1918, link-local, `0.0.0.0/8`, `100.64.0.0/10`, `::`, `::1`, `fc00::/7`, `fe80::/10`, IPv4-mapped IPv6 `::ffff:*`, NAT64 `64:ff9b::/96`, and 6to4 `2002::/16`) unless `ALLOW_PRIVATE_SMTP_TARGETS === "true"`.
     - **Eliminate DNS Rebinding (TOCTOU):** Connect Nodemailer to the validated `pinnedAddress` (`host: pinnedAddress`) with `tls: { servername: originalHost }` (and `servername: originalHost` so TLS SNI and X.509 hostname verification still strictly validate `originalHost`).
     - **Enforce Explicit Socket Timeouts:** Always configure `connectionTimeout: 10_000`, `greetingTimeout: 10_000`, and `socketTimeout: 15_000` on custom SMTP transports so tarpit hosts cannot exhaust `/smtp/test` or Temporal `email` worker concurrency.
   - **`AwsSesV2DkimProvider` Hardening (`libraries/server/src/providers/mail/aws-sesv2-dkim.provider.ts`):**
     - RFC-quote `message.fromName` (`"${message.fromName.replace(/["\\]/g, "\\$&")}" <${message.fromAddress}>`) so org names containing commas (e.g. `"Acme, Inc."`) serialize cleanly in `FromEmailAddress` and raw MIME.
     - Accept optional `regionOverride?: string` on `send(message, options?)` (defaulting to `AWS_SES_REGION ?? AWS_REGION`) so per-org SESv2 sends target the exact `SmtpConfig.sesRegion` provisioned for the org.
   - **`EmailService.sendForOrganization(organizationId: string, input: SendEmailInput)`:**
     - Loads org's `SmtpConfig` via `OrgEmailConfigRepository.findInternalByOrganizationId(organizationId)` (inside `@credify/server` only).
     - If no row exists or `activeMode === "PLATFORM_DEFAULT"`: dispatches via `this.send(input)`.
     - If `activeMode === "CUSTOM_SMTP"`: asserts `verificationStatus === "VERIFIED"`, decrypts `encryptedPassword` (when present) using `AAD = "org:" + organizationId + ":smtp:" + config.id`, applies `fromName`/`fromAddress`/`replyTo` from `SmtpConfig`, and calls `nodemailerProvider.sendWithConfig(...)`. **Never silently falls back to platform default on error** — throws so Temporal retries on the `email` queue.
     - If `activeMode === "SES_DKIM"`: asserts `verificationStatus === "VERIFIED"` and that `fromAddress` domain equals `sesDomain` (or a subdomain of `sesDomain`), applies `fromName`/`fromAddress`/`replyTo`, and calls `awsSesV2DkimProvider.send(..., { regionOverride: config.sesRegion ?? undefined })`. **Never silently falls back to platform default on error.**
   - Wire `B2bCredentialsService.sendCredentialEmail(...)` to call `this.emailService.sendForOrganization(input.organizationId, ...)`.

3. **`DomainResolverPort` Implementation (`DomainsResolverAdapter`) & `DidService`/`SigningKeyService` Updates:**
   - Extend `DomainResolverPort` (`libraries/server/src/domains/keys/domain-resolver.port.ts`) with:
     ```ts
     export interface ResolvedCustomHostOrg {
       organizationId: string;
       organizationSlug: string;
       hostname: string;
       isPrimary: boolean;
     }

     export interface DomainResolverPort {
       resolveOrganizationSlugByHost(host: string): Promise<string | null>;
       resolveOrganizationByHost(host: string): Promise<ResolvedCustomHostOrg | null>;
       resolvePrimaryDomainByOrganizationId(organizationId: string): Promise<string | null>;
     }
     ```
   - `DomainsResolverAdapter`:
     - Normalizes inbound `host` (lowercase, strip `:port` and trailing dot, ASCII punycode) before cache lookup and DB query (fixing `DidService.validateRequestHost` authorities that include `:443`/`:4000`).
     - Filters strictly by `status: "ACTIVE"`, `deletedAt: null`, and `organization: { deletedAt: null }`.
     - `resolveOrganizationByHost` matches **any** `ACTIVE` custom domain for an active org; `resolvePrimaryDomainByOrganizationId` matches **only** `isPrimary: true` & `status: "ACTIVE"`.
     - Caches lookups in Redis (`credify:domain:host:<hostname>` and `credify:domain:primary:<orgId>`, 60s TTL; graceful DB fallback when Redis is unavailable) and immediately invalidates relevant cache keys on verify, primary change, delete, or org soft-delete.
   - Register `{ provide: DOMAIN_RESOLVER_PORT, useExisting: DomainsResolverAdapter }` in `ServerModule`.
   - **Update `DidService.resolveActiveIssuerDid(organizationId, requestHost?)` (`did.service.ts`):**
     - Keep explicit `requestHost` match first; when `requestHost` is omitted (or does not match an active custom domain for `org`), call `this.domainResolver.resolvePrimaryDomainByOrganizationId(organizationId)` — if a primary domain exists, return `this.buildDidWebFromAuthority(primaryDomain)`! Otherwise fall back to the existing `baseOrigin` root/path `did:web` logic.
   - **Update `SigningKeyService.listOrganizationKeys(organizationId)` (`signing-key.service.ts`):**
     - Consult `DidService.resolveActiveIssuerDid(organizationId)` and `DomainResolverPort.resolvePrimaryDomainByOrganizationId(organizationId)` so `activeDidUri` and `rootDidDocumentUrl` accurately surface `did:web:<primary-domain>` and `https://<primary-domain>/.well-known/did.json` whenever an org has an active primary custom domain.

### 4.3 RBAC Permissions (`libraries/server/src/domains/rbac/rbac.constants.ts`)

Add four permissions to `Permission` union and `SYSTEM_ROLES`:
- `"org:domains:read"` (`OWNER`, `ADMIN`, `MEMBER`, `VIEWER`)
- `"org:domains:manage"` (`OWNER`, `ADMIN`)
- `"org:email:read"` (`OWNER`, `ADMIN`, `MEMBER`)
- `"org:email:manage"` (`OWNER`, `ADMIN`)

### 4.4 Backend HTTP Endpoints (`apps/backend/src/api/domains/`)

All management endpoints use thin NestJS controllers (`JwtAuthGuard`, `OrgContextGuard`, `OrgRolesGuard`, `x-credify-org` header; **zero `PlanGateGuard`** per Law #3; zero `PrismaService` or repository imports per `eslint.config.mjs`).

1. **Custom Domains (`DomainsController` at `/api/orgs/current/domains`)**
   - `GET /api/orgs/current/domains` — `@RequireOrgPermissions("org:domains:read")` → `200 { domains: CustomDomainDto[], activeProvider: DomainProviderId, cnameTarget: string }`
   - `POST /api/orgs/current/domains` — `@RequireOrgPermissions("org:domains:manage")`
     - Body (`CreateCustomDomainDto`): `{ hostname: string }` (validates normalized FQDN, rejects IPs, `localhost`, wildcard `*.`, platform hosts, and single-label hosts; no `setPrimary` flag on creation because newly created domains start in `PENDING_DNS`)
     - Returns `201 { domain: CustomDomainDto }` (`409 DOMAIN_ALREADY_CLAIMED` if hostname is already claimed by any active org)
   - `POST /api/orgs/current/domains/:id/verify` — `@RequireOrgPermissions("org:domains:manage")`, `@UseGuards(AuthRateLimitGuard)` (`@AuthRateLimit({ bucket: "domains:verify", limit: 20, windowSeconds: 60 })`)
     - Dispatches `DomainProviderManager.getProvider(domain.provider).verify(...)`, updates status/timestamps, and invalidates Redis host/primary caches.
     - **Primary Auto-Promotion & Demotion Rules:** If transitioning to `ACTIVE` and the org currently has no active primary domain, atomically sets `isPrimary = true` inside a `$transaction`. Conversely, if an existing `isPrimary === true` domain transitions out of `ACTIVE` (e.g. `PENDING_DNS` or `FAILED` on re-check), atomically clears `isPrimary = false` and invalidates Redis caches.
     - Returns `200 { domain: CustomDomainDto }`
   - `PATCH /api/orgs/current/domains/:id/primary` — `@RequireOrgPermissions("org:domains:manage")`
     - Requires target domain `status === "ACTIVE"` (`409 DOMAIN_NOT_ACTIVE` otherwise); atomically demotes previous primary and promotes `:id` in a `$transaction`, invalidates Redis caches.
     - Returns `200 { domain: CustomDomainDto }`
   - `DELETE /api/orgs/current/domains/:id` — `@RequireOrgPermissions("org:domains:manage")`
     - Calls `DomainProviderManager.getProvider(domain.provider).deprovision(...)`, sets `deletedAt = new Date()`, `isPrimary = false`, invalidates Redis caches.
     - Returns `200 { deleted: true }`

2. **Caddy On-Demand TLS Ask Endpoint (`CaddyAskController` at `/api/domains/caddy/ask`)**
   - Thin controller delegating to `DomainsService.checkCaddyAsk(domain, providedSecret)` (`GET /api/domains/caddy/ask?domain=<hostname>`), unauthenticated (no JWT), rate-limited (`AuthRateLimitGuard`: 120 req / 60s per IP).
   - **Secret Auth:** When `CADDY_ASK_SECRET` is configured, reads `X-Credify-Caddy-Secret` header (or `secret` query parameter), hashes both expected and provided strings with SHA-256 (equal 32-byte buffers — preventing `RangeError` on length mismatch), and compares via `crypto.timingSafeEqual`. Mismatches return `403 { allowed: false }`.
   - **Allowlist Logic:** Normalizes `domain`, rejects malformed hostnames with `400`, returns `200 { allowed: true }` **only** if `domain` matches:
     - a non-deleted `CustomDomain` row with `status IN ("PENDING_TLS", "ACTIVE")` whose parent `Organization` also has `deletedAt: null`, OR
     - any configured platform hostname from `MAIN_URL`, `FRONTEND_URL`, `API_BASE_URL`, or `ISSUER_DID_BASE_URL`.
   - Returns `403 { allowed: false }` for `PENDING_DNS`, `FAILED`, soft-deleted, or unknown domains.

3. **Organization White-Label Branding (`OrganizationsController` extension at `/api/orgs/current/branding`)**
   - `GET /api/orgs/current/branding` — `@RequireOrgPermissions("org:read")` → `200 { branding: OrganizationBrandingDto }`
   - `PATCH /api/orgs/current/branding` — `@RequireOrgPermissions("org:update")`
     - Body (`UpdateOrgBrandingDto`): `{ logoUrl?, brandPrimaryColor?, faviconUrl?, hideCredifyBranding?, issuerWebsiteUrl?, portalSupportEmail?, portalFooterText? }`.
     - **Consistent Validation & Nullability Rules:** Passing `null` (or empty string `""` normalized to `null`) clears any nullable field. `brandPrimaryColor` must match `/^#[0-9a-fA-F]{6}$/`. `logoUrl`, `faviconUrl`, and `issuerWebsiteUrl` (max 2048 chars) must be `https://` URLs (`http://` permitted only when `ALLOW_HTTP_DID_WEB === "true"` for local dev), rejecting `javascript:`/`data:`/`file:`; `logoUrl` and `faviconUrl` also permit internal storage paths starting with `/api/storage/public/`. `portalSupportEmail` must be a valid email (max 320 chars); `portalFooterText` max 280 chars plain text.
     - Returns `200 { branding: OrganizationBrandingDto }`

4. **Per-Org Email Configuration (`OrgEmailController` at `/api/orgs/current/email-config`)**
   - `GET /api/orgs/current/email-config` — `@RequireOrgPermissions("org:email:read")`
     - Always returns `200 { config: OrgEmailConfigDto }`. When no `SmtpConfig` row exists yet for the org, returns the deterministic synthetic default (`id: null`, `activeMode: "PLATFORM_DEFAULT"`, `configuredMode: "PLATFORM_DEFAULT"`, `verificationStatus: "UNVERIFIED"`, `hasSmtpPassword: false`, `dkimRecords: []`, `sesDkimAvailable: emailIdentityProvider.isAvailable()`). Never returns `encryptedPassword`.
   - `PUT /api/orgs/current/email-config/smtp` — `@RequireOrgPermissions("org:email:manage")`
     - Body (`UpsertOrgSmtpConfigDto`): `{ smtpHost, smtpPort, smtpSecure, smtpUsername?, smtpPassword?, clearSmtpPassword?: boolean, fromName, fromAddress, replyTo? }`.
     - **Credential Safety & Anti-Exfiltration Rules:**
       - Enforces paired credentials: `smtpUsername` without an effective password (new or safely preserved) OR `smtpPassword` without `smtpUsername` returns `400 Bad Request`.
       - Preserving the existing `encryptedPassword` (when `smtpPassword` is omitted and `clearSmtpPassword !== true`) is allowed **ONLY** when `smtpHost`, `smtpPort`, `smtpSecure`, and `smtpUsername` are identical to the stored values. Changing `smtpHost`, `smtpPort`, `smtpSecure`, or `smtpUsername` **invalidates** the stored password (requiring a new `smtpPassword` if `smtpUsername` is non-empty, or clearing `encryptedPassword = null` for unauthenticated SMTP) so an attacker cannot swap `smtpHost` to capture decrypted credentials!
       - Validates `smtpHost` against SSRF (`isPrivateOrReservedIp` unless `ALLOW_PRIVATE_SMTP_TARGETS === "true"`).
     - **Deterministic State Transition:** Encrypts new `smtpPassword` via `EncryptionService`, sets `configuredMode = "CUSTOM_SMTP"`, `verificationStatus = "PENDING"`, `verifiedAt = null`, `lastError = null`, and **deterministically sets `activeMode = "PLATFORM_DEFAULT"`** until `/smtp/test` verifies the updated configuration (so live deliveries never hit an unverified/broken config; response clearly reflects `activeMode: "PLATFORM_DEFAULT"` and `verificationStatus: "PENDING"`).
     - Returns `200 { config: OrgEmailConfigDto }`.
   - `POST /api/orgs/current/email-config/smtp/test` — `@RequireOrgPermissions("org:email:manage")`, rate-limited (`10 req / 60s`)
     - Body: `{ testRecipientEmail: string, activateOnSuccess?: boolean }`.
     - Sends a real test email through `NodemailerSmtpProvider.sendWithConfig(...)` (pinned IP + timeouts). On success: sets `verificationStatus = "VERIFIED"`, `verifiedAt = new Date()`, `lastTestedAt = new Date()`, `lastError = null`, and when `activateOnSuccess !== false` promotes `activeMode = "CUSTOM_SMTP"`. On failure: records truncated sanitized `lastError` (stripping any secret/password), sets `verificationStatus = "FAILED"`, returns `422 Unprocessable Entity`.
     - Returns `200 { ok: true, messageId: string, config: OrgEmailConfigDto }`.
   - `POST /api/orgs/current/email-config/ses/init` — `@RequireOrgPermissions("org:email:manage")`, rate-limited (`10 req / 60s`)
     - Returns `503 Service Unavailable` (`SES_NOT_CONFIGURED`) if `EmailIdentityProvider.isAvailable()` is `false`.
     - Body (`InitOrgSesDkimDto`): `{ sesDomain, fromName, fromAddress, replyTo? }` (normalizes `sesDomain` to lowercase punycode FQDN; validates `fromAddress` domain equals `sesDomain` or a subdomain of `sesDomain`).
     - **Cross-Org SES Domain Exclusivity Guard:** Queries `smtp_configs` across all active organizations (`organization.deletedAt: null`) and returns `409 SES_DOMAIN_ALREADY_CLAIMED` if another organization already owns `sesDomain`, any ancestor domain of `sesDomain`, or any subdomain of `sesDomain` (backed by DB partial unique index `smtp_configs_ses_domain_uidx`).
     - Generates a fresh per-org `sesOwnershipToken = "credify-email-verify=" + randomBytes(16).toString("hex")`, calls `EmailIdentityProvider.createDomainIdentity(sesDomain, sesOwnershipToken, isSameOrgReinit)`, stores `sesDkimTokensJson` + `sesDkimRecordsJson` (ownership TXT + 3 DKIM CNAMEs + advisory SPF & DMARC TXT), sets `configuredMode = "SES_DKIM"`, `verificationStatus = "PENDING"`, and keeps `activeMode = "PLATFORM_DEFAULT"` (if switching from `CUSTOM_SMTP` or re-initializing) until verified.
     - Returns `201 { config: OrgEmailConfigDto }`.
   - `POST /api/orgs/current/email-config/ses/verify` — `@RequireOrgPermissions("org:email:manage")`, rate-limited (`20 req / 60s`)
     - Returns `503 Service Unavailable` if `EmailIdentityProvider.isAvailable()` is `false`.
     - Calls `EmailIdentityProvider.checkDomainIdentity(sesDomain, sesOwnershipToken)`. Only when **both** per-org DNS TXT ownership AND SESv2 Easy DKIM verification pass does it set `verificationStatus = "VERIFIED"`, `verifiedAt = new Date()`, and promote `activeMode = "SES_DKIM"`.
     - Returns `200 { config: OrgEmailConfigDto }`.
   - `POST /api/orgs/current/email-config/revert-default` — `@RequireOrgPermissions("org:email:manage")`
     - Body: `{ clearSavedConfig?: boolean }` (default `false`).
     - Switches `activeMode = "PLATFORM_DEFAULT"`, `configuredMode = "PLATFORM_DEFAULT"`, `lastError = null`.
     - When `clearSavedConfig === false`: preserves saved SMTP/SES fields and sets `verificationStatus = "UNVERIFIED"` (requiring re-test/re-verify before re-activating).
     - When `clearSavedConfig === true`: nulls all SMTP fields (`smtpHost`, `smtpPort`, `smtpUsername`, `encryptedPassword`) and SES fields (`sesDomain`, `sesOwnershipToken`, `sesRegion`, `sesDkimTokensJson`, `sesDkimRecordsJson`), sets `verificationStatus = "UNVERIFIED"`, and calls best-effort `EmailIdentityProvider.deleteDomainIdentity(previousSesDomain)` **only** after verifying this org was the sole owner of `previousSesDomain`.
     - Returns `200 { config: OrgEmailConfigDto }`.

5. **Dynamic Backend CORS (`apps/backend/src/app.bootstrap.ts`)**
   - Upgrade `app.enableCors` to use an Express callback `origin(requestOrigin, callback)`:
     - If `!requestOrigin` (server-to-server / `curl`), call `callback(null, true)`.
     - Allow static origins matching `FRONTEND_URL` and `MAIN_URL`.
     - Otherwise parse `new URL(requestOrigin)`: require `https:` (or `http:` only when `ALLOW_HTTP_DID_WEB === "true"`), resolve `app.get(DOMAIN_RESOLVER_PORT, { strict: false })`, and inside `try/catch` (fail-closed `callback(null, false)` on any error, never returning an unhandled Promise) call `domainResolver.resolveOrganizationByHost(parsed.hostname)` — allowing the origin (`callback(null, true)`) if and only if an `ACTIVE` custom domain matches.

### 4.5 ConfigurationChecker Extensions (`libraries/helpers/src/configuration/configuration.checker.ts`)

- Validate `DOMAIN_PROVIDER` (`caddy` | `cloudflare`, default `caddy`).
- When `DOMAIN_PROVIDER=cloudflare`: require `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID`, and `CLOUDFLARE_SAAS_FALLBACK_ORIGIN` (valid hostname).
- When `DOMAIN_PROVIDER=caddy`: validate `CADDY_CNAME_TARGET` (optional valid hostname). If `CADDY_ASK_SECRET` is set, require length ≥ 16 and reject known placeholder values (`error`). Emit a `warning` for absent `CADDY_ASK_SECRET` **only** when `NODE_ENV === "production"`, `CADDY_CNAME_TARGET` is configured, or `MAIN_URL` is a non-localhost `https://` origin (preserving zero-warning parity for existing local dev `ConfigurationChecker` tests!).
- Validate `ALLOW_PRIVATE_SMTP_TARGETS` (`"true" | "false"`, optional).
- Update `.env.example` with empty/placeholder entries only (Law #10).

### 4.6 Frontend UI & SWR Hooks (`libraries/react-shared` & `apps/frontend`)

- **SWR Hooks (`libraries/react-shared/src/hooks/domains.hooks.ts`):**
  - `useOrgDomains(orgId)` → `GET /api/orgs/current/domains`
  - `useOrgBranding(orgId)` → `GET /api/orgs/current/branding`
  - `useOrgEmailConfig(orgId)` → `GET /api/orgs/current/email-config`
  - Mutations (`libraries/react-shared/src/api/mutations.ts`): `createOrgDomain`, `verifyOrgDomain`, `setPrimaryOrgDomain`, `deleteOrgDomain`, `updateOrgBranding`, `upsertOrgSmtpConfig`, `testOrgSmtpConfig`, `initOrgSesDkim`, `verifyOrgSesDkim`, `revertOrgEmailToDefault`.
- **Dashboard Page (`apps/frontend/src/app/(dashboard)/domains/page.tsx`):**
  - Replaces the Milestone 2 placeholder with three native Tailwind v4 sections built solely on `libraries/react-shared` primitives (`Button`, `Input`, `Select`, `Badge`, `Dialog`, `DataTable`, `Toast`):
    1. **Custom Domains:** Add hostname form, domains table with status badges (`PENDING_DNS`, `PENDING_TLS`, `ACTIVE`, `FAILED`), expandable DNS instructions card with 1-click Copy buttons for CNAME + TXT records, "Verify DNS" button, "Set Primary" action, and "Remove" confirmation `<Dialog>`.
    2. **White-Label Branding:** Logo URL, brand primary color picker + hex input, favicon URL, issuer website URL, support email, footer text, and "Hide 'Powered by Credify' badge" checkbox — available in all tiers and self-hosted mode with zero paywall lock icons.
    3. **Custom Email Delivery Wizard:** Status header showing active sender mode (`Platform Default`, `Custom SMTP`, or `AWS SESv2 DKIM`) + 1-click "Revert to Platform Default" button when a custom sender is active; mode selector tabs for **Custom SMTP** (host/port/TLS/user/password/from/reply-to + "Save & Send Test Email" modal) and **AWS SESv2 Easy DKIM** (disabled with clear env hint when `sesDkimAvailable === false`, otherwise sender domain + From address + ownership TXT & 3-CNAME DKIM + SPF/DMARC copy table + "Verify DKIM Status" button).
  - Note: Replacing the `/domains` placeholder requires updating the legacy Milestone 2 placeholder assertion in `apps/frontend/test/e2e/app-shell.e2e.spec.ts` alongside adding full `F009` Playwright coverage.

---

## 5. Security, Multi-Tenancy & Edge Cases

- **Tenant Isolation:** Every domain, branding, and email-config query/mutation scopes strictly to `organizationId` from `OrgContextGuard` (`x-credify-org`). Cross-org domain `:id` mutations return `404`.
- **Global Hostname & SES Domain Hijacking Prevention:**
  - `custom_domains_active_hostname_uidx` prevents two organizations from claiming the same live hostname. Hostname normalization converts IDNs to ASCII punycode, lowercases, strips trailing dots, and rejects IPv4/IPv6 literals, `localhost`, single-label hosts, wildcard prefixes (`*`), and Credify's own platform hosts.
  - `smtp_configs_ses_domain_uidx`, parent/subdomain overlap rejection (`409`), and mandatory per-org DNS TXT ownership verification (`_credify-email-verify.<sesDomain>`) prevent any tenant from hijacking or deleting another tenant's AWS SESv2 domain identity.
- **On-Demand TLS Abuse Protection:** `GET /api/domains/caddy/ask` verifies `CADDY_ASK_SECRET` via SHA-256 + `timingSafeEqual` (when configured) and only returns `200` for `PENDING_TLS | ACTIVE` domains belonging to non-deleted organizations (or configured platform hosts).
- **SMTP SSRF, DNS Rebinding & Password Exfiltration Protection:** Custom SMTP hosts resolve DNS and validate all IPs against `isPrivateOrReservedIp`, pin the validated IP on the Nodemailer socket with `tls: { servername: originalHost }`, enforce explicit socket timeouts (`10s`/`10s`/`15s`), and never preserve `encryptedPassword` across `smtpHost`/`smtpPort`/`smtpSecure`/`smtpUsername` edits. All `fromName`, `fromAddress`, and `replyTo` headers strip CR/LF (`[\r\n]`).
- **Secret Handling & Encryption at Rest:** `SmtpConfig.encryptedPassword` uses `EncryptionService` with AAD `org:<organizationId>:smtp:<configId>`. Repository queries on `prisma.smtpConfig` enforce explicit `select` projections (`scripts/repo-check.mjs`). Sanitized SMTP/SES error messages never expose passwords.
- **No Silent White-Label Leak on Email Failure:** Once `activeMode` is `CUSTOM_SMTP` or `SES_DKIM`, transient errors throw inside `EmailService.sendForOrganization(...)` so Temporal retries on the `email` queue rather than sending from the platform's default domain.
- **Org Soft-Delete & Primary Demotion:** Soft-deleting an org or demoting/deleting a primary domain immediately clears `isPrimary` and invalidates Redis domain caches so `DidService` falls back cleanly to path-based `did:web:<platform>:orgs:<slug>`.

---

## 6. Acceptance Criteria

- `AC-1`: `POST /api/orgs/current/domains` creates a `CustomDomain` in `PENDING_DNS` with provider-generated CNAME and TXT records; duplicate active hostnames across organizations return `409 Conflict`, and invalid/IP/wildcard/platform hostnames return `400 Bad Request`.
- `AC-2`: `POST /api/orgs/current/domains/:id/verify` dispatches via `DomainProviderManager.getProvider(domain.provider)`, transitions a domain to `ACTIVE` when `CaddyOnDemandProvider` or `CloudflareSaasProvider` succeeds, auto-promotes the first active domain to `isPrimary = true`, clears `isPrimary` if a primary domain drops out of `ACTIVE`, and supports switching primary across multiple active domains via `PATCH /api/orgs/current/domains/:id/primary`.
- `AC-3`: `GET /api/domains/caddy/ask?domain=<host>` returns `200` for `ACTIVE` / `PENDING_TLS` domains of active orgs (and platform hosts), validates `CADDY_ASK_SECRET` via SHA-256 + `timingSafeEqual` (handling mismatched lengths with `403`, never `500`), and returns `403` for `PENDING_DNS`, soft-deleted, or unknown domains.
- `AC-4`: Once an org has an `ACTIVE` primary custom domain: (a) `GET /.well-known/did.json` with `Host: <custom-domain>` (with or without `:port`) returns `did:web:<custom-domain>`, (b) `DidService.resolveActiveIssuerDid(orgId)` (with no `requestHost`) and `SigningKeyService.listOrganizationKeys` resolve `did:web:<primary-domain>`, (c) CORS allows `Origin: https://<custom-domain>` while rejecting unverified origins, and (d) deleting the domain or soft-deleting the org immediately invalidates Redis caches so `/.well-known/did.json` returns `404` and `resolveActiveIssuerDid` reverts to path-based DID.
- `AC-5`: `PUT /api/orgs/current/email-config/smtp` encrypts `smtpPassword` via `EncryptionService` (`enc:v1:...`), omits `encryptedPassword` from all API responses, rejects unpaired `smtpUsername`/`smtpPassword` (`400`), invalidates stored password whenever `smtpHost`/`smtpPort`/`smtpSecure`/`smtpUsername` changes, rejects private/loopback/IPv4-mapped IPv6 SMTP hosts when `ALLOW_PRIVATE_SMTP_TARGETS !== "true"`, keeps `activeMode = "PLATFORM_DEFAULT"` until `POST /api/orgs/current/email-config/smtp/test` succeeds, and then activates `CUSTOM_SMTP`.
- `AC-6`: `POST /api/orgs/current/email-config/ses/init` rejects overlapping/parent/subdomain `sesDomain` owned by another active org (`409`), returns `503` when AWS SES is unconfigured, returns ownership TXT + 3 DKIM CNAME + SPF + DMARC records, and `POST /api/orgs/current/email-config/ses/verify` requires both per-org DNS TXT ownership and SESv2 Easy DKIM verification before promoting `activeMode = "SES_DKIM"`.
- `AC-7`: `EmailService.sendForOrganization(orgId, ...)` routes credential emails through the active `CUSTOM_SMTP` (pinned IP + timeouts) or `SES_DKIM` sender, throws without silently falling back to platform default on send failure, and switches back to `PLATFORM_DEFAULT` immediately after `POST /api/orgs/current/email-config/revert-default`.
- `AC-8`: `PATCH /api/orgs/current/branding` persists white-label branding (`logoUrl`, `brandPrimaryColor`, `faviconUrl`, `hideCredifyBranding`, `issuerWebsiteUrl`, `portalSupportEmail`, `portalFooterText`) with strict URL/hex validation, `null` clearing support, and zero billing gate under both `BILLING_ENABLED="true"` and `"false"`.
- `AC-9`: `/domains` dashboard page renders Custom Domains, White-Label Branding, and Custom Email Delivery Wizard using owned `libraries/react-shared` primitives and SWR hooks, passing Playwright E2E flows (including updated `app-shell.e2e.spec.ts`).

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

- **Unit Suites:** `DomainProviderManager`, `CaddyOnDemandProvider`, `CloudflareSaasProvider`, `AwsSesV2IdentityProvider` (per-org TXT ownership + `AlreadyExistsException` rules), `NodemailerSmtpProvider` (IP pinning, `isPrivateOrReservedIp`, timeouts), `EmailService.sendForOrganization` (strict no-fallback), `OrgEmailService` (host-swap password invalidation, cross-org SES parent/subdomain overlap `409`), `DidService`/`SigningKeyService` primary domain resolution, `ConfigurationChecker` (preserving zero-warning local defaults), and `DomainsPage` React component tests.
- **Live E2E Suites (`pnpm run test:e2e`):** Real PostgreSQL 18.7 partial unique indexes (`custom_domains_active_hostname_uidx`, `custom_domains_org_primary_uidx`, `smtp_configs_ses_domain_uidx`), encrypted `SmtpConfig` persistence, Caddy `ask` `200`/`403` enforcement (including mismatched secret length), Redis-cached `DOMAIN_RESOLVER_PORT` + `/.well-known/did.json` + `resolveActiveIssuerDid` + dynamic CORS (`Origin` allow/reject) + org soft-delete cascade, and branding CRUD with `BILLING_ENABLED="true"`.
- **Playwright Browser E2E (`pnpm run test:e2e:browser`):** Navigating to `/domains`, adding a custom domain, viewing DNS instructions, saving white-label branding (`hideCredifyBranding`), and configuring/reverting custom SMTP settings.
