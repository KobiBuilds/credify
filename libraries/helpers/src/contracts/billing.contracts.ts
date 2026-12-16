export const PLAN_TIER_KEYS = ["FREE", "STARTER", "GROWTH", "SCALE"] as const;
export type PlanTierKey = (typeof PLAN_TIER_KEYS)[number];

export const PAID_PLAN_TIER_KEYS = ["STARTER", "GROWTH", "SCALE"] as const;
export type PaidPlanTierKey = (typeof PAID_PLAN_TIER_KEYS)[number];

export const PLAN_LIMIT_KEYS = [
  "credentials",
  "annualCredentials",
  "activeHostedCredentials",
  "workspaces",
  "members",
  "templates",
] as const;
export type PlanLimitKey = (typeof PLAN_LIMIT_KEYS)[number];

export type PlanLimitsMap = Record<PlanLimitKey, number | null>;
export type PlanUsageMap = Record<PlanLimitKey, number>;

export interface BillingPlanCatalogEntry {
  tier: PlanTierKey;
  label: string;
  summary: string;
  priceLabel?: string;
  limits: PlanLimitsMap;
  stripePriceId?: string;
}

export type BillingPlanCatalogMap = Record<PlanTierKey, BillingPlanCatalogEntry>;

/**
 * Public/org-admin-safe billing plan catalog item returned by GET /api/orgs/current/billing.
 * Never exposes internal Stripe Price IDs.
 */
export interface BillingPlanCatalogItemDto {
  tier: PlanTierKey;
  label: string;
  summary: string;
  priceLabel?: string;
  limits: PlanLimitsMap;
}

export interface BillingPlanConfigError {
  key: string;
  message: string;
}

export type ParseBillingPlansResult =
  { ok: true; catalog: BillingPlanCatalogMap } | { ok: false; errors: BillingPlanConfigError[] };

const PLAN_TIER_SET = new Set<string>(PLAN_TIER_KEYS);
const PLAN_LIMIT_SET = new Set<string>(PLAN_LIMIT_KEYS);
const ALLOWED_ENTRY_KEYS = new Set<string>([
  "label",
  "summary",
  "priceLabel",
  "limits",
  "stripePriceId",
]);

const MAX_LABEL_LENGTH = 64;
const MAX_SUMMARY_LENGTH = 280;
const MAX_PRICE_LABEL_LENGTH = 40;
const MAX_STRIPE_PRICE_ID_LENGTH = 128;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

/**
 * Parses and strictly validates the runtime billing plan catalog JSON string
 * supplied via BILLING_PLANS_JSON or BILLING_PLANS_FILE.
 *
 * Pure and browser-safe (zero Node.js built-ins).
 */
export function parseBillingPlansJson(
  rawJson: string,
  sourceKey: "BILLING_PLANS_JSON" | "BILLING_PLANS_FILE" = "BILLING_PLANS_JSON",
): ParseBillingPlansResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "Invalid JSON";
    return {
      ok: false,
      errors: [
        {
          key: sourceKey,
          message: `${sourceKey} must contain valid JSON (${reason}).`,
        },
      ],
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ok: false,
      errors: [
        {
          key: sourceKey,
          message: `${sourceKey} must be a JSON object keyed by ${PLAN_TIER_KEYS.join(", ")}.`,
        },
      ],
    };
  }

  const errors: BillingPlanConfigError[] = [];

  for (const key of Object.keys(parsed)) {
    if (!PLAN_TIER_SET.has(key)) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey} contains unsupported plan tier key "${key}". Allowed tiers: ${PLAN_TIER_KEYS.join(", ")}.`,
      });
    }
  }

  const catalog = {} as BillingPlanCatalogMap;

  for (const tier of PLAN_TIER_KEYS) {
    if (!hasOwn(parsed, tier)) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey} is missing required tier "${tier}".`,
      });
      continue;
    }

    const rawEntry = parsed[tier];
    if (!isPlainObject(rawEntry)) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey}.${tier} must be a JSON object.`,
      });
      continue;
    }

    for (const entryKey of Object.keys(rawEntry)) {
      if (!ALLOWED_ENTRY_KEYS.has(entryKey)) {
        errors.push({
          key: sourceKey,
          message: `${sourceKey}.${tier} contains unsupported property "${entryKey}".`,
        });
      }
    }

    const rawLabel = hasOwn(rawEntry, "label") ? rawEntry.label : undefined;
    const label = typeof rawLabel === "string" ? rawLabel.trim() : "";
    if (!label || label.length > MAX_LABEL_LENGTH) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey}.${tier}.label must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters.`,
      });
    }

    const rawSummary = hasOwn(rawEntry, "summary") ? rawEntry.summary : undefined;
    const summary = typeof rawSummary === "string" ? rawSummary.trim() : "";
    if (!summary || summary.length > MAX_SUMMARY_LENGTH) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey}.${tier}.summary must be a non-empty string of at most ${MAX_SUMMARY_LENGTH} characters.`,
      });
    }

    let priceLabel: string | undefined;
    if (
      hasOwn(rawEntry, "priceLabel") &&
      rawEntry.priceLabel !== undefined &&
      rawEntry.priceLabel !== null
    ) {
      if (typeof rawEntry.priceLabel !== "string") {
        errors.push({
          key: sourceKey,
          message: `${sourceKey}.${tier}.priceLabel must be a string when provided.`,
        });
      } else {
        const trimmed = rawEntry.priceLabel.trim();
        if (!trimmed || trimmed.length > MAX_PRICE_LABEL_LENGTH) {
          errors.push({
            key: sourceKey,
            message: `${sourceKey}.${tier}.priceLabel must be a non-empty string of at most ${MAX_PRICE_LABEL_LENGTH} characters when provided.`,
          });
        } else {
          priceLabel = trimmed;
        }
      }
    }

    let stripePriceId: string | undefined;
    if (hasOwn(rawEntry, "stripePriceId") && rawEntry.stripePriceId !== undefined) {
      if (tier === "FREE") {
        errors.push({
          key: sourceKey,
          message: `${sourceKey}.FREE must not specify stripePriceId.`,
        });
      } else if (rawEntry.stripePriceId !== null) {
        if (typeof rawEntry.stripePriceId !== "string") {
          errors.push({
            key: sourceKey,
            message: `${sourceKey}.${tier}.stripePriceId must be a string when provided.`,
          });
        } else {
          const trimmed = rawEntry.stripePriceId.trim();
          if (!trimmed || trimmed.length > MAX_STRIPE_PRICE_ID_LENGTH) {
            errors.push({
              key: sourceKey,
              message: `${sourceKey}.${tier}.stripePriceId must be a non-empty string of at most ${MAX_STRIPE_PRICE_ID_LENGTH} characters when provided.`,
            });
          } else {
            stripePriceId = trimmed;
          }
        }
      }
    }

    const rawLimits = hasOwn(rawEntry, "limits") ? rawEntry.limits : undefined;
    const limits = {} as PlanLimitsMap;
    if (!isPlainObject(rawLimits)) {
      errors.push({
        key: sourceKey,
        message: `${sourceKey}.${tier}.limits must be a JSON object with keys ${PLAN_LIMIT_KEYS.join(", ")}.`,
      });
    } else {
      for (const limitKey of Object.keys(rawLimits)) {
        if (!PLAN_LIMIT_SET.has(limitKey)) {
          errors.push({
            key: sourceKey,
            message: `${sourceKey}.${tier}.limits contains unsupported key "${limitKey}".`,
          });
        }
      }

      for (const limitKey of PLAN_LIMIT_KEYS) {
        if (!hasOwn(rawLimits, limitKey)) {
          errors.push({
            key: sourceKey,
            message: `${sourceKey}.${tier}.limits.${limitKey} is required (non-negative integer or null).`,
          });
          continue;
        }
        const value = rawLimits[limitKey];
        if (value === null) {
          limits[limitKey] = null;
        } else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
          limits[limitKey] = value;
        } else {
          errors.push({
            key: sourceKey,
            message: `${sourceKey}.${tier}.limits.${limitKey} must be a non-negative integer or null.`,
          });
        }
      }
    }

    catalog[tier] = {
      tier,
      label,
      summary,
      ...(priceLabel ? { priceLabel } : {}),
      limits,
      ...(stripePriceId ? { stripePriceId } : {}),
    };
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return { ok: true, catalog };
}

/**
 * Resolves effective Stripe Price IDs for each paid tier.
 * Environment variables (STRIPE_PRICE_STARTER/GROWTH/SCALE) take precedence over
 * optional per-tier stripePriceId values declared in the plan catalog JSON.
 */
export function resolveEffectiveStripePriceIds(
  catalog: BillingPlanCatalogMap | null,
  env: Record<string, string | undefined>,
): Record<PaidPlanTierKey, string | undefined> {
  return {
    STARTER: env.STRIPE_PRICE_STARTER?.trim() || catalog?.STARTER?.stripePriceId || undefined,
    GROWTH: env.STRIPE_PRICE_GROWTH?.trim() || catalog?.GROWTH?.stripePriceId || undefined,
    SCALE: env.STRIPE_PRICE_SCALE?.trim() || catalog?.SCALE?.stripePriceId || undefined,
  };
}

/**
 * Returns any non-empty Stripe Price IDs assigned to more than one paid tier.
 */
export function findDuplicateEffectiveStripePriceIds(
  effectivePriceIds: Record<PaidPlanTierKey, string | undefined>,
): string[] {
  const seen = new Set<string>();
  const duplicates = new Set<string>();

  for (const tier of PAID_PLAN_TIER_KEYS) {
    const id = effectivePriceIds[tier]?.trim();
    if (!id) {
      continue;
    }
    if (seen.has(id)) {
      duplicates.add(id);
    } else {
      seen.add(id);
    }
  }

  return [...duplicates];
}

/**
 * Projects an internal BillingPlanCatalogMap into API-safe ordered DTO items
 * without exposing raw Stripe Price IDs.
 */
export function toBillingPlanCatalogItems(
  catalog: BillingPlanCatalogMap,
): BillingPlanCatalogItemDto[] {
  return PLAN_TIER_KEYS.map((tier) => {
    const entry = catalog[tier];
    return {
      tier: entry.tier,
      label: entry.label,
      summary: entry.summary,
      ...(entry.priceLabel ? { priceLabel: entry.priceLabel } : {}),
      limits: { ...entry.limits },
    };
  });
}
