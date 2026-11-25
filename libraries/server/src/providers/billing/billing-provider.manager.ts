import { Injectable } from "@nestjs/common";
import type { BillingProvider } from "./billing-provider.interface.js";
import { UnlimitedSelfHostProvider } from "./unlimited-selfhost.provider.js";
import { StripeMeteredProvider } from "./stripe-metered.provider.js";

@Injectable()
export class BillingProviderManager {
  constructor(
    private readonly selfHostProvider: UnlimitedSelfHostProvider,
    private readonly stripeProvider: StripeMeteredProvider,
  ) {}

  getActiveProvider(): BillingProvider {
    return process.env.BILLING_ENABLED?.trim() === "true"
      ? this.stripeProvider
      : this.selfHostProvider;
  }
}
