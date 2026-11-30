export type BillingProviderId = "self-host" | "stripe";
export type PlanTierKey = "FREE" | "STARTER" | "GROWTH" | "SCALE";
export type PaidPlanTierKey = Exclude<PlanTierKey, "FREE">;
export type PlanLimitKey =
  | "credentials"
  | "annualCredentials"
  | "activeHostedCredentials"
  | "workspaces"
  | "members"
  | "templates";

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

export interface BillingMeterEventInput {
  stripeCustomerId: string;
  eventName: string;
  value: number;
  identifier: string;
  timestamp: Date;
}

export interface BillingProvider {
  readonly id: BillingProviderId;
  isBillingEnabled(): boolean;
  isMeteredOverageEnabled(): boolean;
  getIssuedMeterEventName(): string | null;
  getActiveHostedMeterEventName(): string | null;
  getBaseLimits(planTier: PlanTierKey): PlanLimitsMap;
  resolvePlanTierFromPriceId(priceId: string): PaidPlanTierKey | null;
  createCheckoutSession(
    input: BillingCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }>;
  createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }>;
  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent;
  reportMeterEvent(input: BillingMeterEventInput): Promise<void>;
}

export const CLOUD_PLAN_LIMITS: Record<PlanTierKey, PlanLimitsMap> = {
  FREE: {
    credentials: 250,
    annualCredentials: 1_000,
    activeHostedCredentials: 1_000,
    workspaces: 2,
    members: 5,
    templates: 5,
  },
  STARTER: {
    credentials: 2_500,
    annualCredentials: 25_000,
    activeHostedCredentials: 25_000,
    workspaces: null,
    members: null,
    templates: null,
  },
  GROWTH: {
    credentials: 15_000,
    annualCredentials: 150_000,
    activeHostedCredentials: 150_000,
    workspaces: null,
    members: null,
    templates: null,
  },
  SCALE: {
    credentials: 100_000,
    annualCredentials: 1_000_000,
    activeHostedCredentials: 1_000_000,
    workspaces: null,
    members: null,
    templates: null,
  },
};

export const UNLIMITED_PLAN_LIMITS: PlanLimitsMap = {
  credentials: null,
  annualCredentials: null,
  activeHostedCredentials: null,
  workspaces: null,
  members: null,
  templates: null,
};
