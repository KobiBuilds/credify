export type BillingProviderId = "self-host" | "stripe";
export type PlanTierKey = "FREE" | "STARTER" | "GROWTH" | "SCALE";
export type PaidPlanTierKey = Exclude<PlanTierKey, "FREE">;
export type PlanLimitKey = "credentials" | "workspaces" | "members" | "templates";

export type PlanLimitsMap = Record<PlanLimitKey, number | null>;
export type PlanUsageMap = Record<PlanLimitKey, number>;

export interface BillingCheckoutInput {
  organizationId: string;
  organizationName: string;
  stripeCustomerId: string | null;
  planTier: PaidPlanTierKey;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingPortalInput {
  stripeCustomerId: string;
  returnUrl: string;
}

export interface VerifiedBillingWebhookEvent {
  id: string;
  type: string;
  dataObject: Record<string, unknown>;
}

export interface BillingProvider {
  readonly id: BillingProviderId;
  isBillingEnabled(): boolean;
  getBaseLimits(planTier: PlanTierKey): PlanLimitsMap;
  resolvePlanTierFromPriceId(priceId: string): PaidPlanTierKey | null;
  createCheckoutSession(
    input: BillingCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }>;
  createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }>;
  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent;
}

export const CLOUD_PLAN_LIMITS: Record<PlanTierKey, PlanLimitsMap> = {
  FREE: {
    credentials: 250,
    workspaces: 2,
    members: 5,
    templates: 5,
  },
  STARTER: {
    credentials: 2_500,
    workspaces: null,
    members: null,
    templates: null,
  },
  GROWTH: {
    credentials: 15_000,
    workspaces: null,
    members: null,
    templates: null,
  },
  SCALE: {
    credentials: 100_000,
    workspaces: null,
    members: null,
    templates: null,
  },
};

export const UNLIMITED_PLAN_LIMITS: PlanLimitsMap = {
  credentials: null,
  workspaces: null,
  members: null,
  templates: null,
};
