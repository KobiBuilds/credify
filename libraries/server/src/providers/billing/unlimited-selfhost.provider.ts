import { BadRequestException, Injectable } from "@nestjs/common";
import {
  UNLIMITED_PLAN_LIMITS,
  type BillingCheckoutInput,
  type BillingMeterEventInput,
  type BillingPlanCatalogItemDto,
  type BillingPortalInput,
  type BillingProvider,
  type PaidPlanTierKey,
  type PlanLimitsMap,
  type PlanTierKey,
  type VerifiedBillingWebhookEvent,
} from "./billing-provider.interface.js";

@Injectable()
export class UnlimitedSelfHostProvider implements BillingProvider {
  readonly id = "self-host" as const;

  isBillingEnabled(): boolean {
    return false;
  }

  isMeteredOverageEnabled(): boolean {
    return false;
  }

  getIssuedMeterEventName(): string | null {
    return null;
  }

  getActiveHostedMeterEventName(): string | null {
    return null;
  }

  getBaseLimits(_planTier: PlanTierKey): PlanLimitsMap {
    return { ...UNLIMITED_PLAN_LIMITS };
  }

  getPlanCatalog(): BillingPlanCatalogItemDto[] {
    return [];
  }

  resolvePlanTierFromPriceId(_priceId: string): PaidPlanTierKey | null {
    return null;
  }

  async createCheckoutSession(
    _input: BillingCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    throw new BadRequestException("Billing checkout is disabled in self-hosted mode.");
  }

  async createPortalSession(_input: BillingPortalInput): Promise<{ portalUrl: string }> {
    throw new BadRequestException("Billing portal is disabled in self-hosted mode.");
  }

  constructWebhookEvent(_rawBody: Buffer, _signature: string): VerifiedBillingWebhookEvent {
    throw new BadRequestException("Stripe webhooks are disabled in self-hosted mode.");
  }

  async reportMeterEvent(_input: BillingMeterEventInput): Promise<void> {
    // Intentional no-op in self-hosted mode (CONSTITUTION.md Law #3)
  }
}
