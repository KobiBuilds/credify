---
id: F034
title: Experiment-Ready Flexible Billing Engine (planKey, Multi-Interval Prices, Credit Packs, Cloud Entitlements, Grace Buffers & Org Overrides)
milestone: M8
wedge: Cloud / W2
license_zone: AGPL-3.0
status: approved
depends_on: [F031, F033]
---

# F034 — Experiment-Ready Flexible Billing Engine (`planKey`, Multi-Interval Prices, Credit Packs, Cloud Entitlements, `grace_buffer` & Org Overrides)

## 1. Objective & Market Link

Replace Credify's rigid 4-tier enum billing model with a **100% config-driven, experiment-ready billing engine** so Credify Cloud can iterate rapidly on pricing tiers, monthly vs. annual billing, grandfathered cohorts, promotional campaigns, one-time credit packs, custom enterprise pilots, and PLG branding entitlements with **zero code deployments and zero database migrations**—while keeping self-hosted deployments 100% unlimited and zero-paywall (`Cloud` / `Wedge #2`, [`ADR-010`](../adrs/ADR-010-prelaunch-v1-spine-flexible-billing-and-universal-quotas.md), amended `CONSTITUTION.md` Law #3, Law #8 & Law #9):

1. **Free-Form `planKey` & Plan Lifecycle Visibility:**
   - Replace Postgres `PlanTier` enum (`FREE | STARTER | GROWTH | SCALE`) with a validated lowercase slug `Organization.planKey` (`String @default("free")`).
   - Support `visibility: "public" | "hidden" | "contact_sales"`, `sortOrder`, and `badge` (e.g., `"Most Popular"`) per plan in `billing-plans.json` v2 so historical cohorts can be **grandfathered** (`"hidden"`) cleanly when launching new pricing without breaking existing Stripe subscriptions or webhooks.
2. **Multi-Interval Pricing, Trials, Promo Codes & One-Time Credit Packs:**
   - Support multiple recurring Stripe price IDs per plan (`"month"` and `"year"` intervals), optional `trialDays` (guarded by persistent `Organization.hasHadSubscription`), Stripe Checkout `allowPromoCodes` (`allow_promotion_codes: true`), and top-level **one-time Stripe Credit Packs** (`mode: "payment"`, settling on both `checkout.session.completed` and `checkout.session.async_payment_succeeded`) that atomically top up `Organization.extraCredits` without requiring a recurring plan upgrade.
3. **Optional Composable Quotas, `grace_buffer` Overages & Cloud Entitlements:**
   - Rename legacy quota keys cleanly (`"credentials"` → `"monthlyIssued"`, `"annualCredentials"` → `"annualIssued"`, `"activeHostedCredentials"` → `"activeHosted"`, `"templates"` → `"designs"` / `Organization.activeDesignsCount`) and add `"customDomains"`, establishing the base `PLAN_QUOTA_KEYS` extended to all **25** org dimensions in `F035`.
   - Make every quota key in `billing-plans.json` **optional** (omitted or `null` = unlimited), so Credify Cloud can pitch 1 crystal-clear commercial metric without forcing 3 overlapping caps.
   - Add per-plan `overage: { mode: "hard_block" | "grace_buffer" | "stripe_metered", gracePercent?: number }` scoped strictly to issuance axes (`monthlyIssued`, `annualIssued`, `activeHosted`) without double-counting `extraCredits`.
   - Add optional Cloud `entitlements` (`hideCredifyBranding`, `customEmail`, `sso`, `walletPasses`, `lms`, `mcp` — all defaulting to `true` when omitted or when `BILLING_ENABLED !== "true"`), enforced consistently across API, emails, portals, and workers.
4. **Per-Organization Custom Overrides & Manual Trials:**
   - Add `Organization.planOverridesJson` and `Organization.trialEndsAt` + `apps/commands` operator CLI commands so VIP pilots, universities, and enterprise deals can receive bespoke quotas, entitlements, credit grants, or trial extensions without inventing one-off Stripe plans.

---

## 2. Explicit Non-Goals

- Hardcoding any real prices, marketing copy, or Stripe Price IDs inside `KobiBuilds/credify` source code (`CONSTITUTION.md` Law #3 & Law #10 — all pricing values live strictly in operator-supplied `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE`).
- Wiring the full **25**-dimension resource quota & anti-abuse safety enforcement matrix across every backend controller, storage byte accounting, multi-org limits, or operator suspension kill-switches (scoped to [`F035`](./F035-universal-resource-quotas-and-abuse-safety-engine.md), which builds directly on this `F034` billing catalog and resolver).
- Supporting non-Stripe payment processors (still pluggable via `BillingProvider` interface, Law #9; Stripe remains the implemented cloud adapter).
- Automated proration invoicing UI (delegated to Stripe Customer Portal).

---

## 3. Data Model & Migrations

Schema location: `libraries/server/src/database/prisma/schema.prisma` (named migration `f034_flexible_billing_engine`).

### 3.1 Enum & Model Changes

1. **Remove `PlanTier` enum** (`plan_tier`).
2. **`Organization`** (`organizations`):
   - Replace `planTier PlanTier @default(FREE) @map("plan_tier")` with `planKey String @default("free") @map("plan_key")`.
   - Rename `activeTemplatesCount Int @default(0) @map("active_templates_count")` → `activeDesignsCount Int @default(0) @map("active_designs_count")`.
   - Add `billingInterval String? @map("billing_interval")` (`"month" | "year" | null`).
   - Add `hasHadSubscription Boolean @default(false) @map("has_had_subscription")` (set to `true` atomically upon first Stripe subscription activation; never cleared on cancellation so canceled orgs cannot re-claim `trialDays`, while Credit Pack buyers who never subscribed retain trial eligibility!).
   - Add `trialEndsAt DateTime? @map("trial_ends_at")`.
   - Add `planOverridesJson Json? @map("plan_overrides_json")` (validated `OrganizationPlanOverrides`: optional `quotas`, `entitlements`, `overage`, `trialPlanKey`, `note`).
   - Add `quotaGraceAlertedAt DateTime? @map("quota_grace_alerted_at")` (throttles grace-buffer owner alert emails to at most once per 24h).
   - Add index `@@index([planKey, deletedAt])`.
3. **Explicit `select` Projections (`Law #4`):**
   - Update `ORGANIZATION_BILLING_SELECT` in `OrganizationRepository` to select `planKey`, `billingInterval`, `hasHadSubscription`, `trialEndsAt`, `planOverridesJson`, `quotaGraceAlertedAt`, `activeDesignsCount`, `extraCredits`, `periodCredentialsIssued`, `annualCredentialsIssued`, `billingPeriodStart`, `billingPeriodEnd`, `annualPeriodStart`, `annualPeriodEnd`, `stripeCustomerId`, `stripeSubscriptionId`. Never expose `planOverridesJson.note` or Stripe IDs to non-admin endpoints.

---

## 4. Interfaces, Contracts & Endpoints

### 4.1 Billing Catalog v2 Schema (`libraries/helpers/src/contracts/billing.contracts.ts`)

Pure, browser-safe parser `parseBillingPlansJson(rawJson, sourceKey)` validating:

```ts
export const PLAN_KEY_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type PlanVisibility = "public" | "hidden" | "contact_sales";
export type OverageMode = "hard_block" | "grace_buffer" | "stripe_metered";

/** Base F034 commercial quota keys (extended to all 25 dimensions in F035). */
export const PLAN_QUOTA_KEYS = [
  "monthlyIssued",
  "annualIssued",
  "activeHosted",
  "designs",
  "workspaces",
  "members",
  "customDomains",
] as const;
export type PlanQuotaKey = (typeof PLAN_QUOTA_KEYS)[number];

export const CLOUD_ENTITLEMENT_KEYS = [
  "hideCredifyBranding",
  "customEmail", // governs org CUSTOM_SMTP & SES_DKIM custom sender config
  "sso",         // governs org-scoped SSO / JIT organization join
  "walletPasses",
  "lms",
  "mcp",
] as const;
export type CloudEntitlementKey = (typeof CLOUD_ENTITLEMENT_KEYS)[number];

export interface BillingPlanPriceConfig {
  stripePriceId?: string;
  priceLabel: string;
  interval: "month" | "year";
}

export interface BillingPlanDefinition {
  key: string; // derived from map key (if supplied in JSON, must equal map key)
  label: string;
  summary: string;
  visibility: PlanVisibility;
  sortOrder: number;
  badge?: string;
  contactUrl?: string; // validated https:// or relative / path (no javascript:)
  trialDays?: number; // integer 1..90
  allowPromoCodes?: boolean;
  prices?: Record<string, BillingPlanPriceConfig>; // e.g. { monthly: ..., annual: ... }
  quotas?: Partial<Record<PlanQuotaKey, number | null>>;
  entitlements?: Partial<Record<CloudEntitlementKey, boolean>>;
  overage?: {
    mode: OverageMode;
    gracePercent?: number; // integer 1..100, required when mode === "grace_buffer"
  };
}

export interface BillingCreditPackDefinition {
  key: string; // derived from map key
  label: string;
  summary: string;
  credits: number; // positive integer 1..1_000_000
  priceLabel: string;
  stripePriceId: string;
  visibility: "public" | "hidden";
  sortOrder: number;
}

export interface BillingCatalogV2 {
  schemaVersion: 2;
  defaultPlanKey: string; // must exist in plans (e.g. "free") and must NOT define prices
  plans: Record<string, BillingPlanDefinition>;
  creditPacks?: Record<string, BillingCreditPackDefinition>;
}
```

- Validation invariants (`parseBillingPlansJson` + `ConfigurationChecker.checkBilling()`):
  - `schemaVersion` must equal `2`; `defaultPlanKey` must exist in `plans` and must not specify `prices`.
  - Every non-default `visibility: "public"` plan must specify at least 1 entry in `prices` with a non-empty `stripePriceId`.
  - `contactUrl` on `contact_sales` plans must be either a valid `https://` URL (no embedded credentials) or a relative path starting with `/` (not `//`).
  - Duplicate `stripePriceId` across any plan price or credit pack fails fast.
  - All omitted `quotas` default to `null` (unlimited); all omitted `entitlements` default to `true`.
  - **Legacy Env Var Removal (`ConfigurationChecker`):** Remove legacy required checks for `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_SCALE`, and remove global `STRIPE_METER_OVERAGE_ENABLED` (metering is now configured per-plan via `overage.mode === "stripe_metered"`). Fail fast in `ConfigurationChecker.checkBilling()` if any catalog plan configures `overage.mode === "stripe_metered"` without `STRIPE_METER_EVENT_ISSUED`.

### 4.2 Pluggable `BillingProvider` Interface (`Law #9`)

Update `libraries/server/src/providers/billing/billing-provider.interface.ts` (implemented cleanly by both `StripeMeteredProvider` and `UnlimitedSelfHostProvider`):
- `getCatalog(): BillingCatalogV2 | null` (returns `null` in `UnlimitedSelfHostProvider`)
- `getPlan(planKey: string): BillingPlanDefinition | null`
- `getDefaultPlanKey(): string`
- `getPublicPlanCatalog(): BillingPlanCatalogItemDto[]` (strips all `stripePriceId` fields)
- `getPublicCreditPacks(): BillingCreditPackDto[]` (strips all `stripePriceId` fields)
- `resolvePlanFromPriceId(priceId: string): { planKey: string; priceKey: string; interval: "month" | "year" } | null`
- `createSubscriptionCheckoutSession(input: BillingSubscriptionCheckoutInput): Promise<{ sessionId: string; checkoutUrl: string }>` (accepting `planKey`, `priceKey`, `trialDays?`, `allowPromoCodes`)
- `createCreditPackCheckoutSession(input: BillingCreditPackCheckoutInput): Promise<{ sessionId: string; checkoutUrl: string }>` (`mode: "payment"`)
- Retain `createPortalSession`, `constructWebhookEvent`, `reportMeterEvent`, `getIssuedMeterEventName`, `getActiveHostedMeterEventName`.

### 4.3 Effective Plan, `grace_buffer`, Free-Tier Rollover & Entitlement Enforcement (`BillingService`)

- **`resolveEffectivePlan(organizationId)`:**
  1. When `!isBillingEnabled()`: returns `mode: "self-hosted"`, all quotas `null` (unlimited), all entitlements `true`, `overage: { mode: "hard_block" }` (never enforced).
  2. When `isBillingEnabled()`:
     - Loads `catalog.plans[org.planKey]` (falling back safely to `catalog.plans[catalog.defaultPlanKey]` if a deleted key is ever encountered, logging an error without crashing).
     - If `org.trialEndsAt > now` and `planOverridesJson?.trialPlanKey` matches a valid plan in `catalog.plans`, uses that plan as the base until `trialEndsAt` expires.
     - Deep-merges `org.planOverridesJson` (`quotas`, `entitlements`, `overage`) on top of the base plan.
- **`grace_buffer` Overage & Free/Non-Subscription Rollover Semantics:**
  - `grace_buffer` applies **strictly to issuance axes** (`monthlyIssued`, `annualIssued`, `activeHosted`) — NEVER to structural resource limits like `workspaces` or `designs`.
  - For each issuance axis with a non-null `baseLimit`:
    - `softLimit = baseLimit + org.extraCredits`
    - `hardCeiling = overage.mode === "grace_buffer" ? Math.ceil(baseLimit * (1 + overage.gracePercent / 100)) + org.extraCredits : softLimit` (zero double-counting or inflation of `extraCredits`!).
    - `inGraceBuffer = overage.mode === "grace_buffer" && currentUsage > softLimit`.
    - Usage exceeding `hardCeiling` fails with `HTTP 402 PLAN_LIMIT_EXCEEDED` (`{ statusCode: 402, code: "PLAN_LIMIT_EXCEEDED", metric, planKey, currentUsage, requestedDelta, effectiveLimit: hardCeiling, upgradeUrl: "/billing" }`).
    - When a transaction enters grace buffer (`usage > softLimit && usage <= hardCeiling`) and `quotaGraceAlertedAt` is null or `> 24h` ago, update `quotaGraceAlertedAt = now` inside the transaction and dispatch `AuditLog` (`billing.quota_grace_entered`) + owner alert email **strictly post-commit** (never performing network I/O while holding DB row locks!).
  - **Rolling 30-Day Monthly Window & Rollover-Only `extraCredits` Settlement:**
    - Add `getEffectiveMonthlyIssued(org, now)` returning `0` whenever `org.billingPeriodEnd !== null && now >= org.billingPeriodEnd` (otherwise `org.periodCredentialsIssued`), and call it across `assertPlanLimit`, `loadCurrentUsage`, and `getBillingSummary` so `PlanGateGuard` never permanently locks out Free or annual-billed orgs on day 31+ before `reserveCredentialsQuota` runs.
    - Inside `reserveCredentialsQuota`, whenever `org.billingPeriodEnd === null || now >= org.billingPeriodEnd` (covering Free orgs without Stripe `invoice.paid` AND annual-billed subscriptions whose Stripe invoice fires yearly), atomically settle any credit-pack overflow (`if (baseMonthlyLimit !== null) { overage = Math.max(0, org.periodCredentialsIssued - baseMonthlyLimit); nextExtraCredits = Math.max(0, org.extraCredits - overage); }`), roll `billingPeriodStart = now`, `billingPeriodEnd = now + 30d`, and reset `periodCredentialsIssued = 0`.
    - Similarly, on annual window rollover (`org.annualPeriodEnd === null || now >= org.annualPeriodEnd`), when `monthlyIssued === null && annualIssued !== null`, settle `annualOverage = Math.max(0, org.annualCredentialsIssued - baseAnnualLimit)` against `extraCredits` before resetting `annualCredentialsIssued = 0`. Never directly decrement `extraCredits` mid-period (rollover settlement is the single authoritative deduction point, preventing double-deduction!).
    - In `handleSubscriptionUpsertTx` and `handleInvoicePaidTx`, write Stripe's subscription cycle timestamps to `billingPeriodStart`/`billingPeriodEnd` **ONLY when `billingInterval === "month"`**; when `billingInterval === "year"`, map Stripe's yearly cycle strictly to `annualPeriodStart`/`annualPeriodEnd`, and have `handleInvoicePaidTx` compare `org.annualPeriodStart` to reset/settle `annualCredentialsIssued` (settling against `extraCredits` only when `monthlyIssued === null && annualIssued !== null`) while leaving `periodCredentialsIssued` and the 30-day monthly window untouched.
    - On subscription cancellation/deletion (`handleSubscriptionUpsertTx` with `canceled`/`unpaid` and `handleSubscriptionDeletedTx`), clear `stripeSubscriptionId: null` and `billingInterval: null` while **preserving existing `billingPeriodStart`/`billingPeriodEnd`** (initializing to `now` / `now + 30d` only if null) so canceled orgs are never permanently locked out of `getEffectiveMonthlyIssued` on day 31+.
  - **Decorator Typing & Structural Guards:**
    - Type `@RequiresPlanLimit` strictly as `PlanQuotaKey | "credentials"` (where `"credentials"` remains the composite issuance decorator evaluating all configured issuance axes: `monthlyIssued`, `annualIssued`, `activeHosted`).
    - Rename existing `@RequiresPlanLimit("templates")` → `@RequiresPlanLimit("designs")`.
    - Add `@UseGuards(PlanGateGuard)` + `@RequiresPlanLimit("customDomains")` on `DomainsController.createDomain` alongside a transactional `customDomains` quota check inside `DomainsService.createDomain`.
- **Exact Entitlement Enforcement Points (`@RequiresEntitlement(key)` in `PlanGateGuard` + Service Hooks, bypassed 100% when `!isBillingEnabled()`):**
  1. `hideCredifyBranding`:
     - `OrganizationsService.updateBranding` rejects setting `hideCredifyBranding: true` with `402 PLAN_ENTITLEMENT_REQUIRED` when `entitlements.hideCredifyBranding === false`.
     - `PublicPortalService.getPortalCredential`, `PublicPortalService.resolveHostContext`, and `B2bCredentialsService.sendCredentialEmail` all compute `effectiveHideCredifyBranding = org.hideCredifyBranding && entitlements.hideCredifyBranding`.
  2. `customEmail`: `OrgEmailController` (`CUSTOM_SMTP` & `SES_DKIM` write/verify routes) requires `entitlements.customEmail === true` (`402 PLAN_ENTITLEMENT_REQUIRED`); `EmailService.sendForOrganization` falls back safely to platform default mail if disabled.
  3. `sso`: enforced on `AuthService.applyJitOrganizationJoin` (rejecting org-scoped JIT SSO auto-join when `entitlements.sso === false`, ready for future per-org SAML/OIDC config).
  4. `walletPasses`: `PublicPortalService` omits Apple/Google Wallet actions when `false`; unauthenticated `PublicWalletController` returns `403 WALLET_PASSES_UNAVAILABLE` (never `402` to end learners!).
  5. `lms`: `LmsIntegrationsController` write endpoints require `entitlements.lms === true` (`402 PLAN_ENTITLEMENT_REQUIRED`); inbound `LtiController` and `LmsWebhooksController` handle disabled entitlement cleanly without throwing (`Law #8`).
  6. `mcp`: `McpAuthGuard` evaluates `entitlements.mcp` **outside** its `try/catch` block (or explicitly rethrows `PlanEntitlementRequiredException` so `402 PLAN_ENTITLEMENT_REQUIRED` is never swallowed into `401`!), and `McpOAuthService` also enforces `entitlements.mcp` in `submitAuthorizeDecision`, `exchangeAuthorizationCode`, and `exchangeRefreshToken` — throwing `McpOAuthProtocolException("access_denied", ..., HttpStatus.PAYMENT_REQUIRED)` outside the family-revoking `catch` block so `OAuthProtocolExceptionFilter` never converts `402` into `{ error: "server_error" }` or revokes valid token families.

### 4.4 Backend & Webhook Endpoints

- `GET /api/orgs/current/billing`:
  - Preserves all existing summary fields (`billingEnabled`, per-org `meteredOverageEnabled` derived from `effectivePlan.overage.mode === "stripe_metered"`, `mode`, `hasBillingCustomer`, `hasActiveSubscription`, `billingPeriodStart`, `billingPeriodEnd`, `annualPeriodStart`, `annualPeriodEnd`, `extraCredits`) and returns `planKey`, `planLabel`, `isHiddenPlan`, `billingInterval`, `hasHadSubscription`, `trialEndsAt`, `overage`, `inGraceBuffer`, `quotas`, `usage`, `entitlements`, `availablePlans` (public + `contact_sales` sorted by `sortOrder`, exposing `prices: Array<{ key, priceLabel, interval }>` with zero `stripePriceId`), and `availableCreditPacks` (public sorted by `sortOrder`, zero `stripePriceId`).
- `GET /api/orgs/current/branding`:
  - Adds optional `canHideCredifyBranding?: boolean` to `OrganizationBrandingDto` (`libraries/helpers/src/contracts/domains.contracts.ts`, derived from `resolveEffectivePlan` on `GET` and excluded from `PATCH` payloads) so `/domains` can show an upgrade prompt without requiring `org:billing:read`.
- `POST /api/orgs/current/billing/checkout`:
  - Body: `{ planKey: string, priceKey?: string, successPath?: string, cancelPath?: string }`.
  - Rejects `"hidden"` or `"contact_sales"` plans with `400 PLAN_NOT_SELF_SERVE`.
  - Passes `allow_promotion_codes: plan.allowPromoCodes ?? false` and `subscription_data.trial_period_days: plan.trialDays` strictly when `plan.trialDays && !org.hasHadSubscription`.
- `POST /api/orgs/current/billing/credit-packs/checkout`:
  - Body: `{ creditPackKey: string, successPath?: string, cancelPath?: string }`.
  - Rejects `"hidden"` credit packs with `400 CREDIT_PACK_NOT_SELF_SERVE`.
  - Creates a Stripe Checkout session (`mode: "payment"`, `allow_promotion_codes: true`, `metadata: { checkoutKind: "credit_pack", organizationId, creditPackKey, credits: String(pack.credits) }`).
- **Stripe Webhook Handler (`POST /api/webhooks/stripe`, No-Throw Law #8):**
  - Handles BOTH `checkout.session.completed` (`payment_status === "paid" || payment_status === "no_payment_required"` for 100%-off promo codes) AND `checkout.session.async_payment_succeeded` for `metadata.checkoutKind === "credit_pack"`: validates integer `credits` (`1..1_000_000`), deduplicates credit grants by **Checkout Session ID** (recording a deterministic `credit_pack_session:<sessionId>` idempotency key in `BillingWebhookEvent` inside the transaction so delivering both `completed` and `async_payment_succeeded` for the same session can NEVER double-credit!), atomically increments `Organization.extraCredits += credits`, and records `AuditLog` (`billing.credit_pack_purchased`).
  - On subscription `checkout.session.completed` (`handleCheckoutCompletedTx`), cuts over from legacy `metadata.planTier` to `metadata.planKey` (validated against `catalog.plans`) and sets `hasHadSubscription = true`.
  - On `customer.subscription.created/updated/deleted`: resolves `(planKey, billingInterval)` from Stripe Price ID (supporting `hidden` grandfathered plans seamlessly), sets `hasHadSubscription = true` on active/trialing subscriptions, maps Stripe period timestamps by `billingInterval` (`month` → `billingPeriodStart`/`End`; `year` → `annualPeriodStart`/`End`), and falls back to `catalog.defaultPlanKey` on deletion.

### 4.5 Operator CLI Commands (`apps/commands`) & `AUDIT_ACTIONS`

Register new constants in `libraries/helpers/src/contracts/governance.contracts.ts`: `BILLING_QUOTA_GRACE_ENTERED`, `BILLING_CREDIT_PACK_PURCHASED`, `BILLING_OVERRIDES_UPDATED`, `BILLING_PLAN_UPDATED`, `BILLING_CREDITS_GRANTED`, `BILLING_TRIAL_UPDATED`.

Add NestJS CLI commands (all audit-logged with `actorType: SYSTEM`):
- `billing:org:show <orgId>`
- `billing:org:set-plan <orgId> <planKey> [--force]` (requires `--force` if `org.stripeSubscriptionId !== null`, warning that subsequent Stripe webhooks will reconcile `planKey`)
- `billing:org:set-overrides <orgId> <jsonOrClear>`
- `billing:org:grant-credits <orgId> <delta> --reason <text>`
- `billing:org:set-trial <orgId> <planKey> --days <n>`

### 4.6 Frontend `/billing` & `/domains` UI (`apps/frontend` + `libraries/react-shared`, Native UI Only Law #10)

- Upgrade `/billing` with Monthly/Annual interval toggle, `sortOrder`-ordered cards, `badge`, `contact_sales` CTA button (validated `contactUrl`), `"Legacy Plan"` banner for `hidden` plans, one-time **Credit Packs** section, grace-buffer banner, and active Trial countdown banner.
- Update `/domains` branding toggle (`hideCredifyBranding`) using `branding.canHideCredifyBranding` to display an inline Cloud upgrade hint when `false` (always enabled when self-hosted).

---

## 5. Security, Multi-Tenancy & Edge Cases

- **No-Throw Stripe Webhooks (`Law #8`):** Malformed metadata, unknown credit pack keys, out-of-range `credits`, or replayed `checkout.session.completed` / `async_payment_succeeded` events are caught, recorded in `BillingWebhookEvent`, and never double-credit `extraCredits` or throw unhandled 500s.
- **Zero Price ID Exposure:** `GET /api/orgs/current/billing` strips all `stripePriceId` fields from DTOs.
- **Override Validation:** `planOverridesJson` rejects negative numbers, unknown keys, invalid `trialPlanKey`, or prototype-pollution keys (`__proto__`, `constructor`, `prototype`).
- **Zero-Fork Self-Host Parity (`Law #3`):** With `BILLING_ENABLED !== "true"`, `BillingService` returns unlimited quotas and all entitlements `true`; `BILLING_PLANS_JSON` / `BILLING_PLANS_FILE` is not required.

---

## 6. Acceptance Criteria

- `AC-1`: `Organization.planKey` accepts arbitrary catalog plan keys with zero schema migrations; legacy `PlanTier` enum and `activeTemplatesCount` are replaced cleanly with `planKey` + `activeDesignsCount` + `hasHadSubscription` + `billingInterval` + `trialEndsAt` + `planOverridesJson`; quota keys are renamed cleanly (`monthlyIssued`, `annualIssued`, `activeHosted`, `designs`, `customDomains`).
- `AC-2`: `parseBillingPlansJson` & `ConfigurationChecker` validate v2 catalogs (rejecting duplicate `stripePriceId`, `prices` on `defaultPlanKey`, `javascript:` `contactUrl`, missing `STRIPE_METER_EVENT_ISSUED` when `stripe_metered` is configured, and removing legacy `STRIPE_PRICE_*` requirements).
- `AC-3`: Hidden grandfathered plans are omitted from `availablePlans` and reject self-serve checkout (`400 PLAN_NOT_SELF_SERVE`), while existing orgs on hidden plans renew cleanly via Stripe webhooks; `hasHadSubscription` prevents repeat `trialDays` after cancellation while preserving trial eligibility for Credit Pack-only buyers.
- `AC-4`: Purchasing a Credit Pack fires `checkout.session.completed` or `checkout.session.async_payment_succeeded` and atomically increments `Organization.extraCredits` exactly once on replay; Free/annual orgs roll `periodCredentialsIssued` every 30 days and consume `extraCredits` cleanly on overflow.
- `AC-5`: `overage: { mode: "grace_buffer", gracePercent: 10 }` allows issuance up to `Math.ceil(baseLimit * 1.1) + extraCredits` (strictly on issuance axes, never `workspaces`/`designs`), dispatches `billing.quota_grace_entered` + owner email post-commit, and fails past `hardCeiling` with `402 PLAN_LIMIT_EXCEEDED`.
- `AC-6`: Cloud `entitlements.hideCredifyBranding = false` blocks `updateBranding` (`402 PLAN_ENTITLEMENT_REQUIRED`) and forces Credify branding across `/c/<code>`, custom-domain host context, and claim emails; `walletPasses = false` hides learner buttons and returns `403` (never `402`); `BILLING_ENABLED !== "true"` unlocks all entitlements unconditionally.
- `AC-7`: `apps/commands` CLI `billing:org:*` commands update overrides, trials, plans (requiring `--force` on active Stripe subscriptions), and credits with `AuditLog` entries.
- `AC-8`: `/billing` renders Monthly/Annual toggle, plan badges, Credit Packs, and hidden-plan / grace-buffer / trial banners; `/domains` uses `canHideCredifyBranding` with native `libraries/react-shared` components.

---

## 7. Verification Plan

```bash
pnpm run db:generate
pnpm --filter @credify/helpers test
pnpm --filter @credify/server test
pnpm --filter @credify/backend test
pnpm --filter @credify/commands test
pnpm --filter @credify/react-shared test
pnpm --filter @credify/frontend test
pnpm run verify
pnpm run test:e2e
pnpm run test:e2e:browser
```
