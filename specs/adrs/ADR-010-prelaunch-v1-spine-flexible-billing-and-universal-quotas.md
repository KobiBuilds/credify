---
id: ADR-010
title: Pre-Launch v1.0.0 Spine — Prefixed UUIDv7 IDs, Immutable DID Handles, Cursor v1 API, Flexible Billing & Universal Quota Engine
status: accepted
date: 2026-12-23
---

# ADR-010 — Pre-Launch `v1.0.0` Spine: Prefixed UUIDv7 IDs, Immutable DID Handles, Cursor `/v1` API, Flexible Billing & Universal Quota Engine

## Context

Following completion of Milestones 0–7 (`F001`–`F030`), Credify is deployed exclusively to an internal `dev` environment with **zero production tenants** (`stage` and `prod` are unlaunched). Before opening `v1.0.0` to production tenants and aggressive user acquisition, a holistic pre-launch architecture and abuse-readiness audit identified structural decisions that are inexpensive to fix now but prohibitively expensive—or permanently irreversible—once external issuers, learners, and API/SDK integrators adopt the platform:

1. **Cryptographic & URL Permanence:** Default platform DIDs (`did:web:<host>:orgs:<slug>`) and status lists (`/orgs/:slug/status-lists/...`) are coupled to mutable `Organization.slug`, meaning renaming a slug immediately breaks verification of all previously issued credentials and allows slug squatting. Public `/c/[id]` URLs embed 36-character UUIDv4s, increasing QR code density on printed certificates and badges.
2. **Database & API Ergonomics:** Random UUIDv4 primary keys cause Postgres B-tree fragmentation at scale and blur entity types across REST APIs, MCP tools, and support logs. Additionally, all existing Credify secret tokens use the `cred_*` namespace (`cred_live_`, `cred_test_`, `cred_whs_`, `cred_mcp_*`, `cred_obv3_*`), which is globally scrubbed by observability and triage redactors—so `IssuedCredential` IDs must use a strictly disjoint prefix (`crd_`). Soft-deleted `User.email` and `Workspace(organizationId, slug)` rows collide with table-wide `@unique` constraints, preventing clean re-registration or slug reuse. All `/v1/*` endpoints currently rely on offset `page`/`limit` pagination, which degrades and drifts at scale.
3. **Accumulated Pre-Launch Technical Debt:** `apps/orchestrator/src/workflows/` holds 13 workflow `.ts` files (14 including `index.ts`: `issue-batch.v1..v5`, `issue-credential.v1..v2`, `re-render-credential.v1..v2`, plus singleton `v1` workflows) and `libraries/server/src/database/prisma/migrations/` holds 20 incremental pre-launch migrations (plus `migration_lock.toml`), even though zero production Temporal histories or production databases exist yet.
4. **Rigid Monetization vs. Rapid Go-To-Market Experimentation:** `Organization.planTier` is a hardcoded Postgres enum (`FREE | STARTER | GROWTH | SCALE`) forcing 1 Stripe price ID per tier and 6 mandatory limit keys (including three overlapping credential caps and legacy `"templates"` naming), with no support for monthly/annual toggles, hidden grandfathered plans, Stripe promo codes, one-time credit packs, per-org pilot overrides, soft-cap grace buffers, or Cloud Free-tier branding/domain guardrails.
5. **Unbounded Abuse & Deliverability Surface Under Aggressive Acquisition:** Unverified email/password signups can send live emails to third parties; a single user can create unlimited Free organizations to bypass org quotas; `isTest: true` issuance and credential re-renders bypass `PlanGateGuard`; there is no byte-level storage tracking, bounce/complaint suppression, bot protection, reserved slug blocklist, domain-verified issuer trust badge, or manual operator suspension kill-switch; and `/c/[id]` lacks clickable PLG attribution while `/` exposes internal `RuntimeStatusCard` diagnostics to end customers.
6. **OB 3.0 Lifecycle Parity vs. 1EdTech Strict Schema:** `VerifierService` already supports `SUSPENDED` and `NOT_YET_VALID` (`validFrom`), while 1EdTech's strict `ob_v3p0_achievementcredential_schema.json` enforces a single-object `credentialStatus`. Supporting `validFrom` natively and making issuer-side `SUSPENDED` opt-in (`statusMode`, defaulting to strict single-object `REVOCATION_ONLY`) preserves 100% `vc.1ed.tech` certification conformance.

## Decision

We authorize a coordinated **Milestone 8 (`F031`–`F037`, paired with downstream cloud deployment hardening)** pre-`v1.0.0` wave under the following architectural invariants:

1. **One-Time Pre-`v1.0.0` Clean-Slate Reset (`F031`):**
   - Permit a single pre-launch clean reset of the non-production `dev` PostgreSQL database and Temporal namespace before `stage` and `prod` launch.
   - Collapse legacy Temporal workflow versions (`issue-batch.v1..v4`, `issue-credential.v1`, `re-render-credential.v1`) into clean `v1` implementations and squash all 20 incremental pre-launch Prisma migrations into a clean `v1.0.0` baseline migration.
   - Once `v1.0.0` deploys to `stage`/`prod`, `CONSTITUTION.md` Law #7 Temporal immutability and additive-only Prisma migration discipline apply permanently without exception.

2. **Prefixed Time-Sorted Base32 UUIDv7 Primary Keys (`crd_` Disjoint from `cred_*`) & Short `publicCode` (`F031`):**
   - Adopt prefixed Crockford Base32-encoded UUIDv7 IDs (`<prefix>_<26-char lowercase Base32>`, **29–30 chars total** for 2–3 char prefixes, big-endian 130-bit monotonic sort) across all UUID-keyed entities (representative prefixes: `org_`, `ws_`, `usr_`, `crd_` for `IssuedCredential` — strictly disjoint from `cred_*` secret tokens — `ach_`, `dsn_`, `bat_`, `job_`, `end_`, `key_`, `whk_`, `dom_`, `rst_`, `lms_`, `dsr_`, `aud_`; see canonical registries in `F031 §3.1` and `F036 §3.1` for `evt_` and `sup_`).
   - Add a unique 12-character Base58 `publicCode` on `IssuedCredential` for canonical `/c/<code>` URLs and low-density QR codes, while also resolving `/c/<crd_...>` seamlessly.

3. **Immutable Platform `did:web` Org Handles & Operational vs. Cryptographic Soft-Delete (`F031`):**
   - Anchor default platform `did:web` identifiers and status-list URLs on immutable `Organization.id` (`did:web:<host>:orgs:<org_...>`, `/orgs/:orgId/did.json`, `/orgs/:orgId/status-lists/:id`) while custom domains continue resolving `did:web:<custom-host>`. `Organization.slug` remains human-editable without ever breaking issued credentials.
   - Enforce PostgreSQL partial unique indexes (`WHERE "deleted_at" IS NULL`) on operational identifiers (`User.email`, `Organization.slug`, `Workspace(organizationId, slug)`), while keeping cryptographic identifiers (`OrganizationKey(organizationId, keyFragment)`, `IssuedCredential(statusListId, statusListIndex)`) globally unique forever.

4. **Strict-Default OB 3.0 Lifecycle (`validFrom` + Opt-In `SUSPENDED`) (`F032`):**
   - Add `validFrom` (scheduled validity) natively to `IssuedCredential` and `Achievement` issuance.
   - Add `CredentialStatus.SUSPENDED` and `StatusListPurpose.SUSPENSION` to the schema, defaulting every credential to `statusMode = REVOCATION_ONLY` (single `BitstringStatusListEntry` passing strict 1EdTech `vc.1ed.tech` JSON Schema), with opt-in `SUSPENSION_ONLY` (single reversible suspension entry, also strict 1EdTech compliant) and `REVOCATION_AND_SUSPENSION` (W3C VC 2.0 2-element array, explicitly documented as extended VC 2.0 mode).

5. **`Credify-Version: 2027-01-01` & Cursor-Only `/v1/*` Pagination (`F033`):**
   - Bump the default B2B API version header from `2026-11-01` to `2027-01-01`.
   - Standardize every `/v1/*` list endpoint (excluding bounded static catalogs like `/v1/designs/starters`), `@credify/sdk`, `@credify/cli`, MCP list tools, and `specs/openapi/v1.openapi.json` on keyset cursor pagination (`cursor`, `limit` → `{ data, nextCursor, hasMore }`), while keeping internal dashboard UI endpoints on `page`/`limit` for `Page X of Y` tables.

6. **Law #3 Amendment — Experiment-Ready Billing (`F034`) & Two-Layer Universal Quota/Safety Engine (`F035`):**
   - Preserve **100% zero-fork, zero-paywall self-hosted parity**: when `BILLING_ENABLED !== "true"`, all commercial quotas are unlimited and all feature entitlements resolve to `true`.
   - Clarify `CONSTITUTION.md` Law #3 so that when `BILLING_ENABLED === "true"` (Credify Cloud), the operator's runtime `billing-plans.json` v2 catalog may define arbitrary `planKey` tiers (`visibility: public | hidden | contact_sales`), multi-interval `prices`, `trialDays`, Stripe promo codes, one-time `creditPacks`, optional composable `quotas` (including `customDomains` and `designs` replacing `templates`), Cloud `entitlements` (defaulting to `true`, allowing e.g. `hideCredifyBranding: false` on Cloud Free for PLG), `overage` (`hard_block | grace_buffer | stripe_metered`), and per-org `planOverridesJson` / `trialEndsAt`.
   - Introduce a two-layer **Universal Resource Quota & Anti-Abuse Safety Engine (`F035`)** covering **25** organization resource/rate/storage/retention dimensions, `MAX_FREE_ORGS_PER_USER`, `testCredentialsMonthly` + 30-day test auto-prune, atomic `Organization.storageUsedBytes` tracking, unauthenticated/learner safety ceilings, Graceful Over-Quota downgrade behavior, `402 PLAN_LIMIT_EXCEEDED` vs. `429 RATE_LIMIT_EXCEEDED / SAFETY_LIMIT_EXCEEDED` contracts, and an operator `Organization`/`User` `suspendedAt` kill-switch.

7. **Day-1 Trust, Deliverability & PLG Acquisition Funnel (`F036`, `F037`):**
   - Enforce email verification soft-gating (allowing test issuance + live self-preview to the user's signup email before verification, while gating live emails to third parties), reserved slug blocklist, standalone `_credify-org-verify.<domain>` DNS TXT + automatic `"Verified Domain"` badges, optional env-gated Cloudflare Turnstile, provider-agnostic `EmailSuppression` with signed Resend (Svix) & AWS SES (SNS) webhooks, and new-org email velocity ramp limits (`F036`).
   - Ship clickable `MARKETING_URL` portal attribution, a 60-second First-Credential Activation Dashboard (relocating `RuntimeStatusCard` to self-hosted `/settings`), unauthenticated `/try` Starter Playground, and `/integrations` No-Code Hub (`F037`), paired with downstream deployment container resource limits, read-only operational view updates, and `k6` stress gating.

## Alternatives Considered

- **Using `cred_` as the `IssuedCredential` ID prefix:** Rejected because Credify's secret token namespace (`cred_live_`, `cred_test_`, `cred_whs_`, `cred_mcp_*`, `cred_obv3_*`) is scrubbed globally via broad `cred_*` patterns in external observability and triage scrubbers. Using `crd_` guarantees zero false-positive redactions without weakening secret scrubbing.
- **Keeping `did:web:<host>:orgs:<slug>` with slug tombstones:** Rejected because anchoring on immutable `org_...` allows orgs to freely rebrand slugs while preserving permanent DID resolution with zero alias-table complexity.
- **Emitting `[revocation, suspension]` arrays by default:** Rejected because 1EdTech's strict `ob_v3p0_achievementcredential_schema.json` enforces single-object `credentialStatus`; keeping `REVOCATION_ONLY` as the default preserves 100% `vc.1ed.tech` compliance.
- **Putting all anti-abuse caps strictly behind `BILLING_ENABLED=true`:** Rejected because self-hosted instances also benefit from generous env-overridable safety ceilings (file size, concurrent batches, unauthenticated DCR/playground limits) without imposing commercial paywalls.

## Consequences

- Every public URL, DID URI, entity ID prefix, `/v1` cursor contract, and billing catalog format launches in `v1.0.0` cleanly with zero legacy debt.
- `CONSTITUTION.md` Law #3 is updated to explicitly reflect Cloud runtime `entitlements` and two-layer safety ceilings while preserving 100% zero-paywall self-hosted parity; Law #5 notes that neither `REVOKED` nor `SUSPENDED` ever sets `deletedAt`.
- Downstream non-production `dev` operators execute a single documented clean-slate DB + Temporal reset when rolling out `F031`; `stage` and `prod` bootstrap directly from the squashed `v1.0.0` baseline migration.
