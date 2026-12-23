import { BadRequestException, Injectable } from "@nestjs/common";
import type {
  BillingCatalogV2,
  BillingCreditPackCheckoutInput,
  BillingCreditPackDto,
  BillingMeterEventInput,
  BillingPlanCatalogItemDto,
  BillingPlanDefinition,
  BillingPortalInput,
  BillingProvider,
  BillingSubscriptionCheckoutInput,
  ResolvedStripePriceMatch,
  VerifiedBillingWebhookEvent,
} from "./billing-provider.interface.js";

@Injectable()
export class UnlimitedSelfHostProvider implements BillingProvider {
  readonly id = "self-host" as const;

  isBillingEnabled(): boolean {
    return false;
  }

  getCatalog(): BillingCatalogV2 | null {
    return null;
  }

  getPlan(_planKey: string): BillingPlanDefinition | null {
    return null;
  }

  getDefaultPlanKey(): string {
    return "free";
  }

  getPublicPlanCatalog(): BillingPlanCatalogItemDto[] {
    return [];
  }

  getPublicCreditPacks(): BillingCreditPackDto[] {
    return [];
  }

  resolvePlanFromPriceId(_priceId: string): ResolvedStripePriceMatch | null {
    return null;
  }

  getIssuedMeterEventName(): string | null {
    return null;
  }

  getActiveHostedMeterEventName(): string | null {
    return null;
  }

  async createSubscriptionCheckoutSession(
    _input: BillingSubscriptionCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    throw new BadRequestException("Billing checkout is disabled in self-hosted mode.");
  }

  async createCreditPackCheckoutSession(
    _input: BillingCreditPackCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    throw new BadRequestException("Credit pack checkout is disabled in self-hosted mode.");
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
