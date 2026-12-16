import type {
  BillingPlanCatalogItemDto,
  PaidPlanTierKey,
  PlanLimitKey,
  PlanLimitsMap,
  PlanTierKey,
  PlanUsageMap,
} from "@credify/helpers";

export type {
  BillingPlanCatalogItemDto,
  PaidPlanTierKey,
  PlanLimitKey,
  PlanLimitsMap,
  PlanTierKey,
  PlanUsageMap,
};

export type BillingProviderId = "self-host" | "stripe";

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
  getPlanCatalog(): BillingPlanCatalogItemDto[];
  resolvePlanTierFromPriceId(priceId: string): PaidPlanTierKey | null;
  createCheckoutSession(
    input: BillingCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }>;
  createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }>;
  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent;
  reportMeterEvent(input: BillingMeterEventInput): Promise<void>;
}

export const UNLIMITED_PLAN_LIMITS: PlanLimitsMap = {
  credentials: null,
  annualCredentials: null,
  activeHostedCredentials: null,
  workspaces: null,
  members: null,
  templates: null,
};
