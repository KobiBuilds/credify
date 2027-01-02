import type {
  BillingCatalogV2,
  BillingCreditPackDto,
  BillingInterval,
  BillingOverageConfig,
  BillingPlanCatalogItemDto,
  BillingPlanDefinition,
  CloudEntitlementKey,
  CloudEntitlementsMap,
  PlanQuotaKey,
  PlanQuotasMap,
  PlanUsageMap,
} from "@credify/helpers";

export type {
  BillingCatalogV2,
  BillingCreditPackDto,
  BillingInterval,
  BillingOverageConfig,
  BillingPlanCatalogItemDto,
  BillingPlanDefinition,
  CloudEntitlementKey,
  CloudEntitlementsMap,
  PlanQuotaKey,
  PlanQuotasMap,
  PlanUsageMap,
};

export type BillingProviderId = "self-host" | "stripe";

export interface BillingSubscriptionCheckoutInput {
  organizationId: string;
  organizationName: string;
  stripeCustomerId: string | null;
  planKey: string;
  priceKey: string;
  trialDays?: number;
  allowPromoCodes: boolean;
  successUrl: string;
  cancelUrl: string;
}

export interface BillingCreditPackCheckoutInput {
  organizationId: string;
  organizationName: string;
  stripeCustomerId: string | null;
  creditPackKey: string;
  successUrl: string;
  cancelUrl: string;
}

export interface ResolvedStripePriceMatch {
  planKey: string;
  priceKey: string;
  interval: BillingInterval;
}

export type BillingPortalFlowInput =
  | {
      type: "subscription_update_confirm";
      stripeSubscriptionId: string;
      planKey: string;
      priceKey: string;
      afterCompletionReturnUrl: string;
    }
  | {
      type: "subscription_update";
      stripeSubscriptionId: string;
      afterCompletionReturnUrl: string;
    };

export interface BillingPortalInput {
  stripeCustomerId: string;
  returnUrl: string;
  flow?: BillingPortalFlowInput;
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
  getCatalog(): BillingCatalogV2 | null;
  getPlan(planKey: string): BillingPlanDefinition | null;
  getDefaultPlanKey(): string;
  getPublicPlanCatalog(): BillingPlanCatalogItemDto[];
  getPublicCreditPacks(): BillingCreditPackDto[];
  resolvePlanFromPriceId(priceId: string): ResolvedStripePriceMatch | null;
  getIssuedMeterEventName(): string | null;
  getActiveHostedMeterEventName(): string | null;
  createSubscriptionCheckoutSession(
    input: BillingSubscriptionCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }>;
  createCreditPackCheckoutSession(
    input: BillingCreditPackCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }>;
  createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }>;
  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent;
  reportMeterEvent(input: BillingMeterEventInput): Promise<void>;
}
