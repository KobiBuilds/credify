export const PLAN_KEY_REGEX = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type PlanVisibility = "public" | "hidden" | "contact_sales";
export const ALL_PLAN_VISIBILITIES: readonly PlanVisibility[] = [
  "public",
  "hidden",
  "contact_sales",
];

export type BillingInterval = "month" | "year";
export const ALL_BILLING_INTERVALS: readonly BillingInterval[] = ["month", "year"];

export type OverageMode = "hard_block" | "grace_buffer" | "stripe_metered";
export const ALL_OVERAGE_MODES: readonly OverageMode[] = [
  "hard_block",
  "grace_buffer",
  "stripe_metered",
];

/** All 25 unified organization commercial & safety quota dimensions (F034 + F035). */
export const PLAN_QUOTA_KEYS = [
  "monthlyIssued",
  "annualIssued",
  "activeHosted",
  "testCredentialsMonthly",
  "maxBatchSize",
  "maxConcurrentBatches",
  "rerendersPerDay",
  "dsarExportsPerDay",
  "designs",
  "achievements",
  "workspaces",
  "members",
  "customDomains",
  "apiKeys",
  "webhooks",
  "lmsRegistrations",
  "lmsCourseRules",
  "signingKeys",
  "stagedRosters",
  "storageMb",
  "emailsPerDay",
  "webhookDeliveriesPerDay",
  "apiRateLimitPerMin",
  "mcpRateLimitPerMin",
  "auditLogRetentionDays",
] as const;
export type PlanQuotaKey = (typeof PLAN_QUOTA_KEYS)[number];

/** Issuance quota axes covered by `extraCredits`, `grace_buffer`, and `stripe_metered`. */
export const ISSUANCE_QUOTA_KEYS: readonly PlanQuotaKey[] = [
  "monthlyIssued",
  "annualIssued",
  "activeHosted",
];

/** Primary commercial quota cards rendered on `/billing` (F035 §4.7). */
export const COMMERCIAL_PRIMARY_QUOTA_KEYS: readonly PlanQuotaKey[] = [
  "monthlyIssued",
  "annualIssued",
  "activeHosted",
  "designs",
  "achievements",
  "workspaces",
  "members",
  "customDomains",
  "storageMb",
];

/** Secondary operational/safety limits grouped inside collapsible disclosure on `/billing` (F035 §4.7). */
export const SAFETY_SECONDARY_QUOTA_KEYS: readonly PlanQuotaKey[] = [
  "testCredentialsMonthly",
  "maxBatchSize",
  "maxConcurrentBatches",
  "apiKeys",
  "webhooks",
  "lmsRegistrations",
  "lmsCourseRules",
  "signingKeys",
  "stagedRosters",
  "emailsPerDay",
  "webhookDeliveriesPerDay",
  "rerendersPerDay",
  "dsarExportsPerDay",
  "apiRateLimitPerMin",
  "mcpRateLimitPerMin",
  "auditLogRetentionDays",
];

export type StorageObjectCategory =
  "design_bg" | "org_logo" | "roster" | "artifact" | "dsar_export" | "batch";

export const CLOUD_ENTITLEMENT_KEYS = [
  "hideCredifyBranding",
  "customEmail",
  "sso",
  "walletPasses",
  "lms",
  "mcp",
] as const;
export type CloudEntitlementKey = (typeof CLOUD_ENTITLEMENT_KEYS)[number];

export type PlanQuotasMap = Record<PlanQuotaKey, number | null>;
export type PlanUsageMap = Record<PlanQuotaKey, number>;
export type CloudEntitlementsMap = Record<CloudEntitlementKey, boolean>;

export const UNLIMITED_PLAN_QUOTAS: Readonly<PlanQuotasMap> = Object.freeze({
  monthlyIssued: null,
  annualIssued: null,
  activeHosted: null,
  testCredentialsMonthly: null,
  maxBatchSize: null,
  maxConcurrentBatches: null,
  rerendersPerDay: null,
  dsarExportsPerDay: null,
  designs: null,
  achievements: null,
  workspaces: null,
  members: null,
  customDomains: null,
  apiKeys: null,
  webhooks: null,
  lmsRegistrations: null,
  lmsCourseRules: null,
  signingKeys: null,
  stagedRosters: null,
  storageMb: null,
  emailsPerDay: null,
  webhookDeliveriesPerDay: null,
  apiRateLimitPerMin: null,
  mcpRateLimitPerMin: null,
  auditLogRetentionDays: null,
});

export const DEFAULT_CLOUD_ENTITLEMENTS: Readonly<CloudEntitlementsMap> = Object.freeze({
  hideCredifyBranding: true,
  customEmail: true,
  sso: true,
  walletPasses: true,
  lms: true,
  mcp: true,
});

export interface SafetyLimitSpec {
  envVar: string;
  defaultLimit: number | null;
}

/** Layer-2 anti-abuse safety ceiling env bindings & generous self-hosted defaults (F035 §4.1). */
export const SAFETY_QUOTA_SPECS: Readonly<Partial<Record<PlanQuotaKey, SafetyLimitSpec>>> =
  Object.freeze({
    testCredentialsMonthly: { envVar: "SAFETY_TEST_CREDENTIALS_MONTHLY", defaultLimit: null },
    maxBatchSize: { envVar: "SAFETY_MAX_BATCH_SIZE", defaultLimit: 5_000 },
    maxConcurrentBatches: { envVar: "SAFETY_MAX_CONCURRENT_BATCHES", defaultLimit: 10 },
    rerendersPerDay: { envVar: "SAFETY_RERENDERS_PER_DAY", defaultLimit: 1_000 },
    dsarExportsPerDay: { envVar: "SAFETY_DSAR_EXPORTS_PER_DAY", defaultLimit: 20 },
    apiKeys: { envVar: "SAFETY_MAX_API_KEYS", defaultLimit: 200 },
    webhooks: { envVar: "SAFETY_MAX_WEBHOOKS", defaultLimit: 100 },
    lmsCourseRules: { envVar: "SAFETY_MAX_LMS_RULES", defaultLimit: 500 },
    signingKeys: { envVar: "SAFETY_MAX_SIGNING_KEYS", defaultLimit: 20 },
    stagedRosters: { envVar: "SAFETY_MAX_STAGED_ROSTERS", defaultLimit: 25 },
    storageMb: { envVar: "SAFETY_MAX_STORAGE_MB", defaultLimit: null },
    emailsPerDay: { envVar: "SAFETY_EMAILS_PER_DAY", defaultLimit: 10_000 },
    webhookDeliveriesPerDay: { envVar: "SAFETY_WEBHOOK_DELIVERIES_PER_DAY", defaultLimit: 50_000 },
    apiRateLimitPerMin: { envVar: "SAFETY_API_RATE_LIMIT_PER_MIN", defaultLimit: 1_200 },
    mcpRateLimitPerMin: { envVar: "SAFETY_MCP_RATE_LIMIT_PER_MIN", defaultLimit: 600 },
  });

function parseEnvNonNegativeInt(
  env: Record<string, string | undefined>,
  key: string,
  fallback: number,
  min = 1,
): number {
  const raw = env[key]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < min) {
    return fallback;
  }
  return parsed;
}

export function resolveSafetyQuotaCeiling(
  metric: PlanQuotaKey,
  env: Record<string, string | undefined> = process.env,
): number | null {
  const spec = SAFETY_QUOTA_SPECS[metric];
  if (!spec) {
    return null;
  }
  const raw = env[spec.envVar]?.trim();
  if (!raw) {
    return spec.defaultLimit;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    return spec.defaultLimit;
  }
  return parsed;
}

export function resolveMaxFreeOrgsPerUser(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_FREE_ORGS_PER_USER", 1, 1);
}

export function resolveMaxUploadDesignBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_UPLOAD_DESIGN_BYTES", 5 * 1024 * 1024, 1024);
}

export function resolveMaxUploadLogoBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_UPLOAD_LOGO_BYTES", 2 * 1024 * 1024, 1024);
}

export function resolveMaxUploadRosterBytes(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_UPLOAD_ROSTER_BYTES", 10 * 1024 * 1024, 1024);
}

export function resolveMaxLearnerExternalCredentials(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_LEARNER_EXTERNAL_CREDENTIALS", 250, 1);
}

export function resolveMaxOAuthDcrClientsPerIpDay(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "MAX_OAUTH_DCR_CLIENTS_PER_IP_DAY", 20, 1);
}

export function resolveTryPlaygroundRendersPerIpMin(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "TRY_PLAYGROUND_RENDERS_PER_IP_MIN", 15, 1);
}

export function resolveSafetyMcpIpRateLimitPerMin(
  env: Record<string, string | undefined> = process.env,
): number {
  return parseEnvNonNegativeInt(env, "SAFETY_MCP_IP_RATE_LIMIT_PER_MIN", 1_200, 1);
}

export function resolveTestCredentialRetentionDays(
  env: Record<string, string | undefined> = process.env,
): number {
  const defaultDays = env["BILLING_ENABLED"]?.trim() === "true" ? 30 : 0;
  return parseEnvNonNegativeInt(env, "TEST_CREDENTIAL_RETENTION_DAYS", defaultDays, 0);
}

export interface BillingOverageConfig {
  mode: OverageMode;
  gracePercent?: number;
}

export interface BillingPlanPriceConfig {
  stripePriceId: string;
  priceLabel: string;
  interval: BillingInterval;
}

export interface BillingPlanPriceDto {
  key: string;
  priceLabel: string;
  interval: BillingInterval;
}

export interface BillingPlanDefinition {
  key: string;
  label: string;
  summary: string;
  visibility: PlanVisibility;
  sortOrder: number;
  badge?: string;
  contactUrl?: string;
  trialDays?: number;
  allowPromoCodes?: boolean;
  prices?: Record<string, BillingPlanPriceConfig>;
  quotas?: Partial<Record<PlanQuotaKey, number | null>>;
  entitlements?: Partial<Record<CloudEntitlementKey, boolean>>;
  overage?: BillingOverageConfig;
}

export interface BillingCreditPackDefinition {
  key: string;
  label: string;
  summary: string;
  credits: number;
  priceLabel: string;
  stripePriceId: string;
  visibility: "public" | "hidden";
  sortOrder: number;
}

export interface BillingCatalogV2 {
  schemaVersion: 2;
  defaultPlanKey: string;
  plans: Record<string, BillingPlanDefinition>;
  creditPacks?: Record<string, BillingCreditPackDefinition>;
}

export interface OrganizationPlanOverrides {
  quotas?: Partial<Record<PlanQuotaKey, number | null>>;
  entitlements?: Partial<Record<CloudEntitlementKey, boolean>>;
  overage?: BillingOverageConfig;
  trialPlanKey?: string | null;
  note?: string | null;
}

/**
 * Public / org-admin-safe billing plan catalog item returned by GET /api/orgs/current/billing.
 * Never exposes raw Stripe Price IDs.
 */
export interface BillingPlanCatalogItemDto {
  key: string;
  label: string;
  summary: string;
  visibility: Exclude<PlanVisibility, "hidden">;
  sortOrder: number;
  badge?: string;
  contactUrl?: string;
  trialDays?: number;
  allowPromoCodes: boolean;
  prices: BillingPlanPriceDto[];
  quotas: PlanQuotasMap;
  entitlements: CloudEntitlementsMap;
  overage: BillingOverageConfig;
}

/**
 * Public / org-admin-safe one-time credit pack item returned by GET /api/orgs/current/billing.
 * Never exposes raw Stripe Price IDs.
 */
export interface BillingCreditPackDto {
  key: string;
  label: string;
  summary: string;
  credits: number;
  priceLabel: string;
  sortOrder: number;
}

export interface BillingPlanConfigError {
  key: string;
  message: string;
}

export type ParseBillingPlansResult =
  { ok: true; catalog: BillingCatalogV2 } | { ok: false; errors: BillingPlanConfigError[] };

export type ValidatePlanOverridesResult =
  { ok: true; overrides: OrganizationPlanOverrides } | { ok: false; errors: string[] };

const PLAN_VISIBILITY_SET = new Set<string>(ALL_PLAN_VISIBILITIES);
const CREDIT_PACK_VISIBILITY_SET = new Set<string>(["public", "hidden"]);
const BILLING_INTERVAL_SET = new Set<string>(ALL_BILLING_INTERVALS);
const OVERAGE_MODE_SET = new Set<string>(ALL_OVERAGE_MODES);
const PLAN_QUOTA_SET = new Set<string>(PLAN_QUOTA_KEYS);
const CLOUD_ENTITLEMENT_SET = new Set<string>(CLOUD_ENTITLEMENT_KEYS);
const FORBIDDEN_PROTOTYPE_KEYS = new Set<string>(["__proto__", "constructor", "prototype"]);

const ALLOWED_ROOT_KEYS = new Set<string>([
  "schemaVersion",
  "defaultPlanKey",
  "plans",
  "creditPacks",
]);

const ALLOWED_PLAN_KEYS = new Set<string>([
  "key",
  "label",
  "summary",
  "visibility",
  "sortOrder",
  "badge",
  "contactUrl",
  "trialDays",
  "allowPromoCodes",
  "prices",
  "quotas",
  "entitlements",
  "overage",
]);

const ALLOWED_PRICE_KEYS = new Set<string>(["stripePriceId", "priceLabel", "interval"]);

const ALLOWED_OVERAGE_KEYS = new Set<string>(["mode", "gracePercent"]);

const ALLOWED_CREDIT_PACK_KEYS = new Set<string>([
  "key",
  "label",
  "summary",
  "credits",
  "priceLabel",
  "stripePriceId",
  "visibility",
  "sortOrder",
]);

const ALLOWED_OVERRIDE_KEYS = new Set<string>([
  "quotas",
  "entitlements",
  "overage",
  "trialPlanKey",
  "note",
]);

const MAX_LABEL_LENGTH = 64;
const MAX_SUMMARY_LENGTH = 280;
const MAX_BADGE_LENGTH = 40;
const MAX_PRICE_LABEL_LENGTH = 40;
const MAX_STRIPE_PRICE_ID_LENGTH = 128;
const MAX_CONTACT_URL_LENGTH = 512;
const MAX_NOTE_LENGTH = 500;
const MAX_CREDIT_PACK_CREDITS = 1_000_000;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function hasOwn(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function isValidBillingContactUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_CONTACT_URL_LENGTH || hasControlChars(trimmed)) {
    return false;
  }
  if (trimmed.startsWith("/")) {
    return !trimmed.startsWith("//") && !trimmed.includes("\\");
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (!parsed.hostname || parsed.username || parsed.password) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isValidPlanKey(key: string): boolean {
  return PLAN_KEY_REGEX.test(key) && !FORBIDDEN_PROTOTYPE_KEYS.has(key);
}

function parseOverageObject(
  raw: unknown,
  pathPrefix: string,
  errors: string[],
): BillingOverageConfig | undefined {
  if (!isPlainObject(raw)) {
    errors.push(`${pathPrefix} must be a JSON object.`);
    return undefined;
  }
  for (const k of Object.keys(raw)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(k) || !ALLOWED_OVERAGE_KEYS.has(k)) {
      errors.push(`${pathPrefix} contains unsupported property "${k}".`);
    }
  }
  const modeRaw = hasOwn(raw, "mode") ? raw.mode : undefined;
  if (typeof modeRaw !== "string" || !OVERAGE_MODE_SET.has(modeRaw)) {
    errors.push(`${pathPrefix}.mode must be one of ${ALL_OVERAGE_MODES.join(", ")}.`);
    return undefined;
  }
  const mode = modeRaw as OverageMode;
  const graceRaw = hasOwn(raw, "gracePercent") ? raw.gracePercent : undefined;

  if (mode === "grace_buffer") {
    if (
      typeof graceRaw !== "number" ||
      !Number.isSafeInteger(graceRaw) ||
      graceRaw < 1 ||
      graceRaw > 100
    ) {
      errors.push(
        `${pathPrefix}.gracePercent must be an integer between 1 and 100 when mode is "grace_buffer".`,
      );
      return undefined;
    }
    return { mode, gracePercent: graceRaw };
  }

  if (graceRaw !== undefined) {
    errors.push(`${pathPrefix}.gracePercent is only allowed when mode is "grace_buffer".`);
    return undefined;
  }

  return { mode };
}

/**
 * Normalizes a partial plan quotas object into a full PlanQuotasMap (omitted entries -> null).
 */
export function resolvePlanQuotasMap(
  partial?: Partial<Record<PlanQuotaKey, number | null>>,
): PlanQuotasMap {
  const result = { ...UNLIMITED_PLAN_QUOTAS };
  if (!partial) {
    return result;
  }
  for (const key of PLAN_QUOTA_KEYS) {
    if (hasOwn(partial as Record<string, unknown>, key) && partial[key] !== undefined) {
      result[key] = partial[key] ?? null;
    }
  }
  return result;
}

/**
 * Normalizes a partial Cloud entitlements object into a full CloudEntitlementsMap (omitted -> true).
 */
export function resolveCloudEntitlementsMap(
  partial?: Partial<Record<CloudEntitlementKey, boolean>>,
): CloudEntitlementsMap {
  const result = { ...DEFAULT_CLOUD_ENTITLEMENTS };
  if (!partial) {
    return result;
  }
  for (const key of CLOUD_ENTITLEMENT_KEYS) {
    if (typeof partial[key] === "boolean") {
      result[key] = partial[key];
    }
  }
  return result;
}

/**
 * Validates an Organization.planOverridesJson payload (CLI & runtime safe).
 * Rejects prototype-pollution keys, unknown quota/entitlement keys, negative numbers,
 * invalid overage configs, and unknown trialPlanKey references.
 */
export function validateOrganizationPlanOverrides(
  raw: unknown,
  validPlanKeys?: ReadonlySet<string>,
): ValidatePlanOverridesResult {
  if (!isPlainObject(raw)) {
    return { ok: false, errors: ["planOverridesJson must be a plain JSON object."] };
  }

  const errors: string[] = [];
  const overrides: OrganizationPlanOverrides = {};

  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(key) || !ALLOWED_OVERRIDE_KEYS.has(key)) {
      errors.push(`planOverridesJson contains unsupported property "${key}".`);
    }
  }

  if (hasOwn(raw, "quotas") && raw.quotas !== undefined) {
    if (!isPlainObject(raw.quotas)) {
      errors.push("planOverridesJson.quotas must be a plain JSON object.");
    } else {
      const quotas: Partial<Record<PlanQuotaKey, number | null>> = {};
      for (const qKey of Object.keys(raw.quotas)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(qKey) || !PLAN_QUOTA_SET.has(qKey)) {
          errors.push(`planOverridesJson.quotas contains unsupported key "${qKey}".`);
          continue;
        }
        const value = raw.quotas[qKey];
        if (value === null) {
          quotas[qKey as PlanQuotaKey] = null;
        } else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
          quotas[qKey as PlanQuotaKey] = value;
        } else {
          errors.push(`planOverridesJson.quotas.${qKey} must be a non-negative integer or null.`);
        }
      }
      overrides.quotas = quotas;
    }
  }

  if (hasOwn(raw, "entitlements") && raw.entitlements !== undefined) {
    if (!isPlainObject(raw.entitlements)) {
      errors.push("planOverridesJson.entitlements must be a plain JSON object.");
    } else {
      const entitlements: Partial<Record<CloudEntitlementKey, boolean>> = {};
      for (const eKey of Object.keys(raw.entitlements)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(eKey) || !CLOUD_ENTITLEMENT_SET.has(eKey)) {
          errors.push(`planOverridesJson.entitlements contains unsupported key "${eKey}".`);
          continue;
        }
        const value = raw.entitlements[eKey];
        if (typeof value !== "boolean") {
          errors.push(`planOverridesJson.entitlements.${eKey} must be a boolean.`);
        } else {
          entitlements[eKey as CloudEntitlementKey] = value;
        }
      }
      overrides.entitlements = entitlements;
    }
  }

  if (hasOwn(raw, "overage") && raw.overage !== undefined) {
    const parsedOverage = parseOverageObject(raw.overage, "planOverridesJson.overage", errors);
    if (parsedOverage) {
      overrides.overage = parsedOverage;
    }
  }

  if (hasOwn(raw, "trialPlanKey") && raw.trialPlanKey !== undefined) {
    if (raw.trialPlanKey === null) {
      overrides.trialPlanKey = null;
    } else if (typeof raw.trialPlanKey !== "string" || !isValidPlanKey(raw.trialPlanKey)) {
      errors.push("planOverridesJson.trialPlanKey must be a valid plan key or null.");
    } else if (validPlanKeys && !validPlanKeys.has(raw.trialPlanKey)) {
      errors.push(
        `planOverridesJson.trialPlanKey "${raw.trialPlanKey}" does not exist in the active billing catalog.`,
      );
    } else {
      overrides.trialPlanKey = raw.trialPlanKey;
    }
  }

  if (hasOwn(raw, "note") && raw.note !== undefined) {
    if (raw.note === null) {
      overrides.note = null;
    } else if (typeof raw.note !== "string" || raw.note.trim().length > MAX_NOTE_LENGTH) {
      errors.push(
        `planOverridesJson.note must be a string of at most ${MAX_NOTE_LENGTH} characters or null.`,
      );
    } else {
      overrides.note = raw.note.trim();
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, overrides };
}

/**
 * Parses and strictly validates the runtime BillingCatalogV2 JSON string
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
          message: `${sourceKey} must be a BillingCatalogV2 JSON object.`,
        },
      ],
    };
  }

  const errors: BillingPlanConfigError[] = [];
  const pushError = (message: string) => errors.push({ key: sourceKey, message });

  for (const rootKey of Object.keys(parsed)) {
    if (FORBIDDEN_PROTOTYPE_KEYS.has(rootKey) || !ALLOWED_ROOT_KEYS.has(rootKey)) {
      pushError(`${sourceKey} contains unsupported root property "${rootKey}".`);
    }
  }

  if (parsed.schemaVersion !== 2) {
    pushError(`${sourceKey}.schemaVersion must equal 2.`);
  }

  const rawDefaultPlanKey = hasOwn(parsed, "defaultPlanKey") ? parsed.defaultPlanKey : undefined;
  const defaultPlanKey = typeof rawDefaultPlanKey === "string" ? rawDefaultPlanKey.trim() : "";
  if (!defaultPlanKey || !isValidPlanKey(defaultPlanKey)) {
    pushError(
      `${sourceKey}.defaultPlanKey must be a valid lowercase plan key matching ${PLAN_KEY_REGEX.source}.`,
    );
  }

  const rawPlans = hasOwn(parsed, "plans") ? parsed.plans : undefined;
  const plans: Record<string, BillingPlanDefinition> = Object.create(null) as Record<
    string,
    BillingPlanDefinition
  >;
  const seenStripePriceIds = new Map<string, string>();

  if (!isPlainObject(rawPlans) || Object.keys(rawPlans).length === 0) {
    pushError(`${sourceKey}.plans must be a non-empty JSON object keyed by planKey.`);
  } else {
    for (const planKey of Object.keys(rawPlans)) {
      if (!isValidPlanKey(planKey)) {
        pushError(
          `${sourceKey}.plans key "${planKey}" must match ${PLAN_KEY_REGEX.source} and not be a reserved prototype property.`,
        );
        continue;
      }

      const rawPlan = rawPlans[planKey];
      const planPath = `${sourceKey}.plans.${planKey}`;
      if (!isPlainObject(rawPlan)) {
        pushError(`${planPath} must be a JSON object.`);
        continue;
      }

      for (const prop of Object.keys(rawPlan)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(prop) || !ALLOWED_PLAN_KEYS.has(prop)) {
          pushError(`${planPath} contains unsupported property "${prop}".`);
        }
      }

      if (hasOwn(rawPlan, "key") && rawPlan.key !== undefined && rawPlan.key !== planKey) {
        pushError(`${planPath}.key must match its map key "${planKey}" when provided.`);
      }

      const label = typeof rawPlan.label === "string" ? rawPlan.label.trim() : "";
      if (!label || label.length > MAX_LABEL_LENGTH) {
        pushError(
          `${planPath}.label must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters.`,
        );
      }

      const summary = typeof rawPlan.summary === "string" ? rawPlan.summary.trim() : "";
      if (!summary || summary.length > MAX_SUMMARY_LENGTH) {
        pushError(
          `${planPath}.summary must be a non-empty string of at most ${MAX_SUMMARY_LENGTH} characters.`,
        );
      }

      const rawVisibility = hasOwn(rawPlan, "visibility") ? rawPlan.visibility : undefined;
      let visibility: PlanVisibility = "public";
      if (typeof rawVisibility !== "string" || !PLAN_VISIBILITY_SET.has(rawVisibility)) {
        pushError(`${planPath}.visibility must be one of ${ALL_PLAN_VISIBILITIES.join(", ")}.`);
      } else {
        visibility = rawVisibility as PlanVisibility;
      }

      const rawSortOrder = hasOwn(rawPlan, "sortOrder") ? rawPlan.sortOrder : undefined;
      const sortOrder =
        typeof rawSortOrder === "number" && Number.isSafeInteger(rawSortOrder) ? rawSortOrder : 0;
      if (typeof rawSortOrder !== "number" || !Number.isSafeInteger(rawSortOrder)) {
        pushError(`${planPath}.sortOrder must be a safe integer.`);
      }

      let badge: string | undefined;
      if (hasOwn(rawPlan, "badge") && rawPlan.badge !== undefined && rawPlan.badge !== null) {
        if (typeof rawPlan.badge !== "string") {
          pushError(`${planPath}.badge must be a string when provided.`);
        } else {
          const trimmed = rawPlan.badge.trim();
          if (!trimmed || trimmed.length > MAX_BADGE_LENGTH) {
            pushError(
              `${planPath}.badge must be a non-empty string of at most ${MAX_BADGE_LENGTH} characters.`,
            );
          } else {
            badge = trimmed;
          }
        }
      }

      let contactUrl: string | undefined;
      if (
        hasOwn(rawPlan, "contactUrl") &&
        rawPlan.contactUrl !== undefined &&
        rawPlan.contactUrl !== null
      ) {
        if (
          typeof rawPlan.contactUrl !== "string" ||
          !isValidBillingContactUrl(rawPlan.contactUrl)
        ) {
          pushError(
            `${planPath}.contactUrl must be a valid https:// URL (no credentials) or relative "/" path.`,
          );
        } else {
          contactUrl = rawPlan.contactUrl.trim();
        }
      }

      let trialDays: number | undefined;
      if (
        hasOwn(rawPlan, "trialDays") &&
        rawPlan.trialDays !== undefined &&
        rawPlan.trialDays !== null
      ) {
        if (
          typeof rawPlan.trialDays !== "number" ||
          !Number.isSafeInteger(rawPlan.trialDays) ||
          rawPlan.trialDays < 1 ||
          rawPlan.trialDays > 90
        ) {
          pushError(`${planPath}.trialDays must be an integer between 1 and 90.`);
        } else {
          trialDays = rawPlan.trialDays;
        }
      }

      let allowPromoCodes: boolean | undefined;
      if (hasOwn(rawPlan, "allowPromoCodes") && rawPlan.allowPromoCodes !== undefined) {
        if (typeof rawPlan.allowPromoCodes !== "boolean") {
          pushError(`${planPath}.allowPromoCodes must be a boolean when provided.`);
        } else {
          allowPromoCodes = rawPlan.allowPromoCodes;
        }
      }

      // Prices validation
      let prices: Record<string, BillingPlanPriceConfig> | undefined;
      const isDefaultPlan = planKey === defaultPlanKey;
      const hasPricesProp = hasOwn(rawPlan, "prices") && rawPlan.prices !== undefined;

      if (isDefaultPlan && hasPricesProp) {
        pushError(`${planPath} is defaultPlanKey and must not define prices.`);
      } else if (hasPricesProp) {
        if (!isPlainObject(rawPlan.prices)) {
          pushError(`${planPath}.prices must be a JSON object keyed by priceKey.`);
        } else {
          const parsedPrices: Record<string, BillingPlanPriceConfig> = Object.create(
            null,
          ) as Record<string, BillingPlanPriceConfig>;
          const priceKeys = Object.keys(rawPlan.prices);
          for (const priceKey of priceKeys) {
            if (!isValidPlanKey(priceKey)) {
              pushError(
                `${planPath}.prices key "${priceKey}" must match ${PLAN_KEY_REGEX.source}.`,
              );
              continue;
            }
            const rawPrice = rawPlan.prices[priceKey];
            const pricePath = `${planPath}.prices.${priceKey}`;
            if (!isPlainObject(rawPrice)) {
              pushError(`${pricePath} must be a JSON object.`);
              continue;
            }
            for (const pProp of Object.keys(rawPrice)) {
              if (FORBIDDEN_PROTOTYPE_KEYS.has(pProp) || !ALLOWED_PRICE_KEYS.has(pProp)) {
                pushError(`${pricePath} contains unsupported property "${pProp}".`);
              }
            }
            const stripePriceId =
              typeof rawPrice.stripePriceId === "string" ? rawPrice.stripePriceId.trim() : "";
            if (!stripePriceId || stripePriceId.length > MAX_STRIPE_PRICE_ID_LENGTH) {
              pushError(
                `${pricePath}.stripePriceId must be a non-empty string of at most ${MAX_STRIPE_PRICE_ID_LENGTH} characters.`,
              );
            } else {
              const existingOwner = seenStripePriceIds.get(stripePriceId);
              if (existingOwner) {
                pushError(
                  `Duplicate stripePriceId "${stripePriceId}" found in ${pricePath} (already assigned to ${existingOwner}).`,
                );
              } else {
                seenStripePriceIds.set(stripePriceId, pricePath);
              }
            }

            const priceLabel =
              typeof rawPrice.priceLabel === "string" ? rawPrice.priceLabel.trim() : "";
            if (!priceLabel || priceLabel.length > MAX_PRICE_LABEL_LENGTH) {
              pushError(
                `${pricePath}.priceLabel must be a non-empty string of at most ${MAX_PRICE_LABEL_LENGTH} characters.`,
              );
            }

            const intervalRaw = hasOwn(rawPrice, "interval") ? rawPrice.interval : undefined;
            if (typeof intervalRaw !== "string" || !BILLING_INTERVAL_SET.has(intervalRaw)) {
              pushError(
                `${pricePath}.interval must be one of ${ALL_BILLING_INTERVALS.join(", ")}.`,
              );
            }

            if (
              stripePriceId &&
              priceLabel &&
              typeof intervalRaw === "string" &&
              BILLING_INTERVAL_SET.has(intervalRaw)
            ) {
              parsedPrices[priceKey] = {
                stripePriceId,
                priceLabel,
                interval: intervalRaw as BillingInterval,
              };
            }
          }
          if (Object.keys(parsedPrices).length > 0) {
            prices = parsedPrices;
          }
        }
      }

      if (
        !isDefaultPlan &&
        visibility === "public" &&
        (!prices || Object.keys(prices).length === 0)
      ) {
        pushError(
          `${planPath} is a non-default public plan and must define at least one entry in prices.`,
        );
      }

      // Quotas validation (every quota key is optional; omitted/null = unlimited)
      let quotas: Partial<Record<PlanQuotaKey, number | null>> | undefined;
      if (hasOwn(rawPlan, "quotas") && rawPlan.quotas !== undefined) {
        if (!isPlainObject(rawPlan.quotas)) {
          pushError(`${planPath}.quotas must be a JSON object.`);
        } else {
          quotas = {};
          for (const qKey of Object.keys(rawPlan.quotas)) {
            if (FORBIDDEN_PROTOTYPE_KEYS.has(qKey) || !PLAN_QUOTA_SET.has(qKey)) {
              pushError(`${planPath}.quotas contains unsupported key "${qKey}".`);
              continue;
            }
            const value = rawPlan.quotas[qKey];
            if (value === null) {
              quotas[qKey as PlanQuotaKey] = null;
            } else if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
              quotas[qKey as PlanQuotaKey] = value;
            } else {
              pushError(`${planPath}.quotas.${qKey} must be a non-negative integer or null.`);
            }
          }
        }
      }

      // Entitlements validation (every entitlement key is optional; omitted = true)
      let entitlements: Partial<Record<CloudEntitlementKey, boolean>> | undefined;
      if (hasOwn(rawPlan, "entitlements") && rawPlan.entitlements !== undefined) {
        if (!isPlainObject(rawPlan.entitlements)) {
          pushError(`${planPath}.entitlements must be a JSON object.`);
        } else {
          entitlements = {};
          for (const eKey of Object.keys(rawPlan.entitlements)) {
            if (FORBIDDEN_PROTOTYPE_KEYS.has(eKey) || !CLOUD_ENTITLEMENT_SET.has(eKey)) {
              pushError(`${planPath}.entitlements contains unsupported key "${eKey}".`);
              continue;
            }
            const value = rawPlan.entitlements[eKey];
            if (typeof value !== "boolean") {
              pushError(`${planPath}.entitlements.${eKey} must be a boolean.`);
            } else {
              entitlements[eKey as CloudEntitlementKey] = value;
            }
          }
        }
      }

      // Overage validation
      let overage: BillingOverageConfig | undefined;
      if (hasOwn(rawPlan, "overage") && rawPlan.overage !== undefined) {
        const overageErrs: string[] = [];
        overage = parseOverageObject(rawPlan.overage, `${planPath}.overage`, overageErrs);
        for (const msg of overageErrs) {
          pushError(msg);
        }
      }

      plans[planKey] = {
        key: planKey,
        label,
        summary,
        visibility,
        sortOrder,
        ...(badge !== undefined ? { badge } : {}),
        ...(contactUrl !== undefined ? { contactUrl } : {}),
        ...(trialDays !== undefined ? { trialDays } : {}),
        ...(allowPromoCodes !== undefined ? { allowPromoCodes } : {}),
        ...(prices !== undefined ? { prices } : {}),
        ...(quotas !== undefined ? { quotas } : {}),
        ...(entitlements !== undefined ? { entitlements } : {}),
        ...(overage !== undefined ? { overage } : {}),
      };
    }
  }

  if (defaultPlanKey && !hasOwn(plans, defaultPlanKey)) {
    pushError(`${sourceKey}.defaultPlanKey "${defaultPlanKey}" must exist in ${sourceKey}.plans.`);
  }

  // Optional Credit Packs validation
  let creditPacks: Record<string, BillingCreditPackDefinition> | undefined;
  if (hasOwn(parsed, "creditPacks") && parsed.creditPacks !== undefined) {
    if (!isPlainObject(parsed.creditPacks)) {
      pushError(`${sourceKey}.creditPacks must be a JSON object when provided.`);
    } else {
      creditPacks = Object.create(null) as Record<string, BillingCreditPackDefinition>;
      for (const packKey of Object.keys(parsed.creditPacks)) {
        if (!isValidPlanKey(packKey)) {
          pushError(
            `${sourceKey}.creditPacks key "${packKey}" must match ${PLAN_KEY_REGEX.source}.`,
          );
          continue;
        }
        const rawPack = parsed.creditPacks[packKey];
        const packPath = `${sourceKey}.creditPacks.${packKey}`;
        if (!isPlainObject(rawPack)) {
          pushError(`${packPath} must be a JSON object.`);
          continue;
        }
        for (const prop of Object.keys(rawPack)) {
          if (FORBIDDEN_PROTOTYPE_KEYS.has(prop) || !ALLOWED_CREDIT_PACK_KEYS.has(prop)) {
            pushError(`${packPath} contains unsupported property "${prop}".`);
          }
        }
        if (hasOwn(rawPack, "key") && rawPack.key !== undefined && rawPack.key !== packKey) {
          pushError(`${packPath}.key must match its map key "${packKey}" when provided.`);
        }

        const label = typeof rawPack.label === "string" ? rawPack.label.trim() : "";
        if (!label || label.length > MAX_LABEL_LENGTH) {
          pushError(
            `${packPath}.label must be a non-empty string of at most ${MAX_LABEL_LENGTH} characters.`,
          );
        }

        const summary = typeof rawPack.summary === "string" ? rawPack.summary.trim() : "";
        if (!summary || summary.length > MAX_SUMMARY_LENGTH) {
          pushError(
            `${packPath}.summary must be a non-empty string of at most ${MAX_SUMMARY_LENGTH} characters.`,
          );
        }

        const creditsRaw = hasOwn(rawPack, "credits") ? rawPack.credits : undefined;
        const credits =
          typeof creditsRaw === "number" &&
          Number.isSafeInteger(creditsRaw) &&
          creditsRaw >= 1 &&
          creditsRaw <= MAX_CREDIT_PACK_CREDITS
            ? creditsRaw
            : 0;
        if (credits === 0) {
          pushError(
            `${packPath}.credits must be an integer between 1 and ${MAX_CREDIT_PACK_CREDITS}.`,
          );
        }

        const priceLabel = typeof rawPack.priceLabel === "string" ? rawPack.priceLabel.trim() : "";
        if (!priceLabel || priceLabel.length > MAX_PRICE_LABEL_LENGTH) {
          pushError(
            `${packPath}.priceLabel must be a non-empty string of at most ${MAX_PRICE_LABEL_LENGTH} characters.`,
          );
        }

        const stripePriceId =
          typeof rawPack.stripePriceId === "string" ? rawPack.stripePriceId.trim() : "";
        if (!stripePriceId || stripePriceId.length > MAX_STRIPE_PRICE_ID_LENGTH) {
          pushError(
            `${packPath}.stripePriceId must be a non-empty string of at most ${MAX_STRIPE_PRICE_ID_LENGTH} characters.`,
          );
        } else {
          const existingOwner = seenStripePriceIds.get(stripePriceId);
          if (existingOwner) {
            pushError(
              `Duplicate stripePriceId "${stripePriceId}" found in ${packPath} (already assigned to ${existingOwner}).`,
            );
          } else {
            seenStripePriceIds.set(stripePriceId, packPath);
          }
        }

        const rawVis = hasOwn(rawPack, "visibility") ? rawPack.visibility : undefined;
        let visibility: "public" | "hidden" = "public";
        if (typeof rawVis !== "string" || !CREDIT_PACK_VISIBILITY_SET.has(rawVis)) {
          pushError(`${packPath}.visibility must be "public" or "hidden".`);
        } else {
          visibility = rawVis as "public" | "hidden";
        }

        const rawSortOrder = hasOwn(rawPack, "sortOrder") ? rawPack.sortOrder : undefined;
        const sortOrder =
          typeof rawSortOrder === "number" && Number.isSafeInteger(rawSortOrder) ? rawSortOrder : 0;
        if (typeof rawSortOrder !== "number" || !Number.isSafeInteger(rawSortOrder)) {
          pushError(`${packPath}.sortOrder must be a safe integer.`);
        }

        creditPacks[packKey] = {
          key: packKey,
          label,
          summary,
          credits,
          priceLabel,
          stripePriceId,
          visibility,
          sortOrder,
        };
      }
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    catalog: {
      schemaVersion: 2,
      defaultPlanKey,
      plans,
      ...(creditPacks !== undefined ? { creditPacks } : {}),
    },
  };
}

/**
 * Returns plan keys that configure `overage.mode === "stripe_metered"`.
 */
export function findCatalogStripeMeteredPlans(catalog: BillingCatalogV2): string[] {
  return Object.values(catalog.plans)
    .filter((plan) => plan.overage?.mode === "stripe_metered")
    .map((plan) => plan.key);
}

/**
 * Projects a BillingCatalogV2 into API-safe ordered public & contact_sales plan items
 * with all `stripePriceId` fields stripped.
 */
export function toPublicPlanCatalog(catalog: BillingCatalogV2): BillingPlanCatalogItemDto[] {
  return Object.values(catalog.plans)
    .filter(
      (plan): plan is BillingPlanDefinition & { visibility: Exclude<PlanVisibility, "hidden"> } =>
        plan.visibility !== "hidden",
    )
    .sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key))
    .map((plan) => ({
      key: plan.key,
      label: plan.label,
      summary: plan.summary,
      visibility: plan.visibility,
      sortOrder: plan.sortOrder,
      ...(plan.badge ? { badge: plan.badge } : {}),
      ...(plan.contactUrl ? { contactUrl: plan.contactUrl } : {}),
      ...(plan.trialDays !== undefined ? { trialDays: plan.trialDays } : {}),
      allowPromoCodes: plan.allowPromoCodes ?? false,
      prices: plan.prices
        ? Object.entries(plan.prices).map(([priceKey, cfg]) => ({
            key: priceKey,
            priceLabel: cfg.priceLabel,
            interval: cfg.interval,
          }))
        : [],
      quotas: resolvePlanQuotasMap(plan.quotas),
      entitlements: resolveCloudEntitlementsMap(plan.entitlements),
      overage: plan.overage ? { ...plan.overage } : { mode: "hard_block" },
    }));
}

/**
 * Projects a BillingCatalogV2's creditPacks into API-safe ordered public DTO items
 * with all `stripePriceId` fields stripped.
 */
export function toPublicCreditPacks(catalog: BillingCatalogV2): BillingCreditPackDto[] {
  if (!catalog.creditPacks) {
    return [];
  }
  return Object.values(catalog.creditPacks)
    .filter((pack) => pack.visibility === "public")
    .sort((a, b) => a.sortOrder - b.sortOrder || a.key.localeCompare(b.key))
    .map((pack) => ({
      key: pack.key,
      label: pack.label,
      summary: pack.summary,
      credits: pack.credits,
      priceLabel: pack.priceLabel,
      sortOrder: pack.sortOrder,
    }));
}
