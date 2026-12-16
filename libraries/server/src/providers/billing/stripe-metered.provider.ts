import { readFileSync, statSync } from "node:fs";
import { BadRequestException, Injectable } from "@nestjs/common";
import {
  PAID_PLAN_TIER_KEYS,
  findDuplicateEffectiveStripePriceIds,
  parseBillingPlansJson,
  resolveEffectiveStripePriceIds,
  toBillingPlanCatalogItems,
  type BillingPlanCatalogMap,
} from "@credify/helpers";
import Stripe from "stripe";
import {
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

interface CachedCatalogState {
  cacheKey: string;
  catalog: BillingPlanCatalogMap;
}

@Injectable()
export class StripeMeteredProvider implements BillingProvider {
  readonly id = "stripe" as const;
  private customClient: Stripe | null = null;
  private cachedSecretKey: string | null = null;
  private cachedClient: Stripe | null = null;
  private cachedCatalogState: CachedCatalogState | null = null;

  setClientForTesting(client: Stripe | null): void {
    this.customClient = client;
  }

  isBillingEnabled(): boolean {
    return true;
  }

  isMeteredOverageEnabled(): boolean {
    return process.env.STRIPE_METER_OVERAGE_ENABLED?.trim() === "true";
  }

  getIssuedMeterEventName(): string | null {
    const val = process.env.STRIPE_METER_EVENT_ISSUED?.trim();
    return val ? val : null;
  }

  getActiveHostedMeterEventName(): string | null {
    const val = process.env.STRIPE_METER_EVENT_ACTIVE_HOSTED?.trim();
    return val ? val : null;
  }

  getBaseLimits(planTier: PlanTierKey): PlanLimitsMap {
    const catalog = this.loadPlanCatalog();
    return { ...catalog[planTier].limits };
  }

  getPlanCatalog(): BillingPlanCatalogItemDto[] {
    const catalog = this.loadPlanCatalog();
    return toBillingPlanCatalogItems(catalog);
  }

  resolvePlanTierFromPriceId(priceId: string): PaidPlanTierKey | null {
    const trimmed = priceId.trim();
    if (!trimmed) {
      return null;
    }

    const catalog = this.loadPlanCatalog();
    const effectivePriceIds = this.resolveValidatedEffectivePriceIds(catalog);

    for (const tier of PAID_PLAN_TIER_KEYS) {
      if (effectivePriceIds[tier] && trimmed === effectivePriceIds[tier]) {
        return tier;
      }
    }
    return null;
  }

  async createCheckoutSession(
    input: BillingCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const stripe = this.resolveStripeClient();
    const priceId = this.getRequiredPriceId(input.planTier);

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.organizationId,
      ...(input.stripeCustomerId ? { customer: input.stripeCustomerId } : {}),
      metadata: {
        organizationId: input.organizationId,
        organizationName: input.organizationName,
        planTier: input.planTier,
      },
      subscription_data: {
        metadata: {
          organizationId: input.organizationId,
          planTier: input.planTier,
        },
      },
    });

    if (!session.url) {
      throw new Error("Stripe Checkout Session did not return a redirect URL.");
    }

    return {
      sessionId: session.id,
      checkoutUrl: session.url,
    };
  }

  async createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }> {
    const stripe = this.resolveStripeClient();
    const session = await stripe.billingPortal.sessions.create({
      customer: input.stripeCustomerId,
      return_url: input.returnUrl,
    });

    return {
      portalUrl: session.url,
    };
  }

  constructWebhookEvent(rawBody: Buffer, signature: string): VerifiedBillingWebhookEvent {
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
    if (!webhookSecret) {
      throw new Error("STRIPE_WEBHOOK_SECRET is required when BILLING_ENABLED=true.");
    }

    const stripe = this.resolveStripeClient();
    const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);
    return {
      id: event.id,
      type: event.type,
      dataObject: event.data.object as unknown as Record<string, unknown>,
    };
  }

  async reportMeterEvent(input: BillingMeterEventInput): Promise<void> {
    if (!Number.isInteger(input.value) || input.value < 0) {
      throw new BadRequestException("Billing meter event value must be a non-negative integer.");
    }
    const stripe = this.resolveStripeClient();
    await stripe.billing.meterEvents.create({
      event_name: input.eventName,
      identifier: input.identifier,
      timestamp: Math.floor(input.timestamp.getTime() / 1000),
      payload: {
        stripe_customer_id: input.stripeCustomerId,
        value: String(input.value),
      },
    });
  }

  private loadPlanCatalog(): BillingPlanCatalogMap {
    const plansJson = process.env.BILLING_PLANS_JSON?.trim() ?? "";
    const plansFile = process.env.BILLING_PLANS_FILE?.trim() ?? "";

    if (plansJson && plansFile) {
      throw new Error(
        "Configure either BILLING_PLANS_JSON or BILLING_PLANS_FILE, not both, when BILLING_ENABLED=true.",
      );
    }

    if (!plansJson && !plansFile) {
      throw new Error(
        "BILLING_PLANS_JSON or BILLING_PLANS_FILE is required when BILLING_ENABLED=true.",
      );
    }

    let cacheKey: string;
    let rawJson: string;
    let sourceKey: "BILLING_PLANS_JSON" | "BILLING_PLANS_FILE";

    if (plansFile) {
      if (plansFile.includes("\0")) {
        throw new Error("BILLING_PLANS_FILE must not contain null bytes.");
      }
      sourceKey = "BILLING_PLANS_FILE";
      let fileStat: { mtimeMs: number; size: number };
      try {
        fileStat = statSync(plansFile);
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to read BILLING_PLANS_FILE "${plansFile}": ${reason}`, {
          cause: err,
        });
      }
      cacheKey = `file:${plansFile}:${fileStat.mtimeMs}:${fileStat.size}`;
      if (this.cachedCatalogState?.cacheKey === cacheKey) {
        return this.cachedCatalogState.catalog;
      }
      try {
        rawJson = readFileSync(plansFile, "utf8");
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to read BILLING_PLANS_FILE "${plansFile}": ${reason}`, {
          cause: err,
        });
      }
    } else {
      sourceKey = "BILLING_PLANS_JSON";
      cacheKey = `json:${plansJson}`;
      if (this.cachedCatalogState?.cacheKey === cacheKey) {
        return this.cachedCatalogState.catalog;
      }
      rawJson = plansJson;
    }

    const parsed = parseBillingPlansJson(rawJson, sourceKey);
    if (!parsed.ok) {
      const details = parsed.errors.map((e) => e.message).join("; ");
      throw new Error(`Invalid billing plan catalog configuration: ${details}`);
    }

    this.cachedCatalogState = {
      cacheKey,
      catalog: parsed.catalog,
    };
    return parsed.catalog;
  }

  private resolveValidatedEffectivePriceIds(
    catalog: BillingPlanCatalogMap,
  ): Record<PaidPlanTierKey, string | undefined> {
    const effectivePriceIds = resolveEffectiveStripePriceIds(catalog, process.env);
    const duplicates = findDuplicateEffectiveStripePriceIds(effectivePriceIds);
    if (duplicates.length > 0) {
      throw new Error(
        `Duplicate effective Stripe price ID(s) configured across multiple paid tiers: ${duplicates.join(", ")}.`,
      );
    }
    return effectivePriceIds;
  }

  private getRequiredPriceId(planTier: PaidPlanTierKey): string {
    const catalog = this.loadPlanCatalog();
    const effectivePriceIds = this.resolveValidatedEffectivePriceIds(catalog);
    const priceId = effectivePriceIds[planTier];
    if (!priceId) {
      const envVarName = `STRIPE_PRICE_${planTier}`;
      throw new BadRequestException(
        `${envVarName} (or ${planTier}.stripePriceId in billing plans catalog) is not configured.`,
      );
    }
    return priceId;
  }

  private resolveStripeClient(): Stripe {
    if (this.customClient) {
      return this.customClient;
    }

    const secretKey = process.env.STRIPE_SECRET_KEY?.trim();
    if (!secretKey) {
      throw new Error("STRIPE_SECRET_KEY is required when BILLING_ENABLED=true.");
    }

    if (!this.cachedClient || this.cachedSecretKey !== secretKey) {
      this.cachedClient = new Stripe(secretKey);
      this.cachedSecretKey = secretKey;
    }

    return this.cachedClient;
  }
}
