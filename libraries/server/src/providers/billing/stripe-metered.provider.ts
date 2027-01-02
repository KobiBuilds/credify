import { readFileSync, statSync } from "node:fs";
import { BadRequestException, Injectable, Logger } from "@nestjs/common";
import {
  parseBillingPlansJson,
  toPublicCreditPacks,
  toPublicPlanCatalog,
  type BillingCatalogV2,
  type BillingCreditPackDto,
  type BillingPlanCatalogItemDto,
  type BillingPlanDefinition,
} from "@credify/helpers";
import Stripe from "stripe";
import {
  type BillingCreditPackCheckoutInput,
  type BillingMeterEventInput,
  type BillingPortalInput,
  type BillingProvider,
  type BillingSubscriptionCheckoutInput,
  type ResolvedStripePriceMatch,
  type VerifiedBillingWebhookEvent,
} from "./billing-provider.interface.js";

interface CachedCatalogState {
  cacheKey: string;
  catalog: BillingCatalogV2;
}

@Injectable()
export class StripeMeteredProvider implements BillingProvider {
  readonly id = "stripe" as const;
  private readonly logger = new Logger(StripeMeteredProvider.name);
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

  getCatalog(): BillingCatalogV2 {
    return this.loadPlanCatalog();
  }

  getPlan(planKey: string): BillingPlanDefinition | null {
    const catalog = this.loadPlanCatalog();
    return Object.prototype.hasOwnProperty.call(catalog.plans, planKey)
      ? (catalog.plans[planKey] ?? null)
      : null;
  }

  getDefaultPlanKey(): string {
    return this.loadPlanCatalog().defaultPlanKey;
  }

  getPublicPlanCatalog(): BillingPlanCatalogItemDto[] {
    return toPublicPlanCatalog(this.loadPlanCatalog());
  }

  getPublicCreditPacks(): BillingCreditPackDto[] {
    return toPublicCreditPacks(this.loadPlanCatalog());
  }

  resolvePlanFromPriceId(priceId: string): ResolvedStripePriceMatch | null {
    const trimmed = priceId.trim();
    if (!trimmed) {
      return null;
    }

    const catalog = this.loadPlanCatalog();
    for (const plan of Object.values(catalog.plans)) {
      if (!plan.prices) {
        continue;
      }
      for (const [priceKey, cfg] of Object.entries(plan.prices)) {
        if (cfg.stripePriceId === trimmed) {
          return {
            planKey: plan.key,
            priceKey,
            interval: cfg.interval,
          };
        }
      }
    }
    return null;
  }

  getIssuedMeterEventName(): string | null {
    const val = process.env.STRIPE_METER_EVENT_ISSUED?.trim();
    return val ? val : null;
  }

  getActiveHostedMeterEventName(): string | null {
    const val = process.env.STRIPE_METER_EVENT_ACTIVE_HOSTED?.trim();
    return val ? val : null;
  }

  async createSubscriptionCheckoutSession(
    input: BillingSubscriptionCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const catalog = this.loadPlanCatalog();
    const plan = Object.prototype.hasOwnProperty.call(catalog.plans, input.planKey)
      ? catalog.plans[input.planKey]
      : undefined;
    if (
      !plan ||
      !plan.prices ||
      !Object.prototype.hasOwnProperty.call(plan.prices, input.priceKey)
    ) {
      throw new BadRequestException({
        code: "PLAN_NOT_SELF_SERVE",
        message: `Price "${input.priceKey}" is not configured for plan "${input.planKey}".`,
      });
    }

    const priceConfig = plan.prices[input.priceKey]!;
    const stripe = this.resolveStripeClient();

    const session = await stripe.checkout.sessions.create({
      mode: "subscription",
      line_items: [{ price: priceConfig.stripePriceId, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.organizationId,
      allow_promotion_codes: input.allowPromoCodes,
      ...(input.stripeCustomerId ? { customer: input.stripeCustomerId } : {}),
      metadata: {
        checkoutKind: "subscription",
        organizationId: input.organizationId,
        organizationName: input.organizationName,
        planKey: plan.key,
        priceKey: input.priceKey,
        billingInterval: priceConfig.interval,
      },
      subscription_data: {
        ...(input.trialDays && input.trialDays > 0 ? { trial_period_days: input.trialDays } : {}),
        metadata: {
          organizationId: input.organizationId,
          planKey: plan.key,
          priceKey: input.priceKey,
          billingInterval: priceConfig.interval,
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

  async createCreditPackCheckoutSession(
    input: BillingCreditPackCheckoutInput,
  ): Promise<{ sessionId: string; checkoutUrl: string }> {
    const catalog = this.loadPlanCatalog();
    const pack =
      catalog.creditPacks &&
      Object.prototype.hasOwnProperty.call(catalog.creditPacks, input.creditPackKey)
        ? catalog.creditPacks[input.creditPackKey]
        : undefined;
    if (!pack) {
      throw new BadRequestException({
        code: "CREDIT_PACK_NOT_SELF_SERVE",
        message: `Credit pack "${input.creditPackKey}" is not available.`,
      });
    }

    const stripe = this.resolveStripeClient();
    const session = await stripe.checkout.sessions.create({
      mode: "payment",
      line_items: [{ price: pack.stripePriceId, quantity: 1 }],
      success_url: input.successUrl,
      cancel_url: input.cancelUrl,
      client_reference_id: input.organizationId,
      allow_promotion_codes: true,
      ...(input.stripeCustomerId ? { customer: input.stripeCustomerId } : {}),
      metadata: {
        checkoutKind: "credit_pack",
        organizationId: input.organizationId,
        organizationName: input.organizationName,
        creditPackKey: pack.key,
        credits: String(pack.credits),
      },
    });

    if (!session.url) {
      throw new Error("Stripe Credit Pack Checkout Session did not return a redirect URL.");
    }

    return {
      sessionId: session.id,
      checkoutUrl: session.url,
    };
  }

  async createPortalSession(input: BillingPortalInput): Promise<{ portalUrl: string }> {
    const stripe = this.resolveStripeClient();

    if (input.flow?.type === "subscription_update_confirm") {
      const catalog = this.loadPlanCatalog();
      const plan = Object.prototype.hasOwnProperty.call(catalog.plans, input.flow.planKey)
        ? catalog.plans[input.flow.planKey]
        : undefined;
      if (
        !plan ||
        !plan.prices ||
        !Object.prototype.hasOwnProperty.call(plan.prices, input.flow.priceKey)
      ) {
        throw new BadRequestException({
          code: "PLAN_NOT_SELF_SERVE",
          message: `Price "${input.flow.priceKey}" is not configured for plan "${input.flow.planKey}".`,
        });
      }

      const priceConfig = plan.prices[input.flow.priceKey]!;
      try {
        const subscription = await stripe.subscriptions.retrieve(input.flow.stripeSubscriptionId);
        const items = subscription.items?.data ?? [];
        const primaryItem =
          items.find((item) => item.price?.recurring?.usage_type !== "metered") ?? items[0];

        if (!primaryItem?.id) {
          throw new Error("Active subscription has no updatable subscription item.");
        }

        const session = await stripe.billingPortal.sessions.create({
          customer: input.stripeCustomerId,
          return_url: input.returnUrl,
          flow_data: {
            type: "subscription_update_confirm",
            subscription_update_confirm: {
              subscription: input.flow.stripeSubscriptionId,
              items: [
                {
                  id: primaryItem.id,
                  price: priceConfig.stripePriceId,
                  quantity: primaryItem.quantity ?? 1,
                },
              ],
            },
            after_completion: {
              type: "redirect",
              redirect: {
                return_url: input.flow.afterCompletionReturnUrl,
              },
            },
          },
        });
        return { portalUrl: session.url };
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: "billing.portal_confirm_fallback",
            stripeSubscriptionId: input.flow.stripeSubscriptionId,
            planKey: input.flow.planKey,
            priceKey: input.flow.priceKey,
            reason: err instanceof Error ? err.message : String(err),
          }),
        );
      }

      try {
        const fallbackUpdateSession = await stripe.billingPortal.sessions.create({
          customer: input.stripeCustomerId,
          return_url: input.returnUrl,
          flow_data: {
            type: "subscription_update",
            subscription_update: {
              subscription: input.flow.stripeSubscriptionId,
            },
            after_completion: {
              type: "redirect",
              redirect: {
                return_url: input.flow.afterCompletionReturnUrl,
              },
            },
          },
        });
        return { portalUrl: fallbackUpdateSession.url };
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: "billing.portal_update_fallback",
            stripeSubscriptionId: input.flow.stripeSubscriptionId,
            reason: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    } else if (input.flow?.type === "subscription_update") {
      try {
        const updateSession = await stripe.billingPortal.sessions.create({
          customer: input.stripeCustomerId,
          return_url: input.returnUrl,
          flow_data: {
            type: "subscription_update",
            subscription_update: {
              subscription: input.flow.stripeSubscriptionId,
            },
            after_completion: {
              type: "redirect",
              redirect: {
                return_url: input.flow.afterCompletionReturnUrl,
              },
            },
          },
        });
        return { portalUrl: updateSession.url };
      } catch (err) {
        this.logger.warn(
          JSON.stringify({
            event: "billing.portal_update_fallback",
            stripeSubscriptionId: input.flow.stripeSubscriptionId,
            reason: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }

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

  private loadPlanCatalog(): BillingCatalogV2 {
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
