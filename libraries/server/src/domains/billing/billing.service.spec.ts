import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { BillingService } from "./billing.service.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";
import { UnlimitedSelfHostProvider } from "../../providers/billing/unlimited-selfhost.provider.js";
import { StripeMeteredProvider } from "../../providers/billing/stripe-metered.provider.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";

describe("BillingService", () => {
  const originalEnv = { ...process.env };
  const orgId = "22222222-2222-4222-8222-222222222222";

  let prisma: {
    $transaction: ReturnType<typeof vi.fn>;
  };
  let txMock: {
    organization: {
      findFirst: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    workspace: {
      count: ReturnType<typeof vi.fn>;
    };
    orgMember: {
      count: ReturnType<typeof vi.fn>;
    };
    orgInvite: {
      count: ReturnType<typeof vi.fn>;
    };
    billingWebhookEvent: {
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
  let orgRepo: {
    findBillingById: ReturnType<typeof vi.fn>;
  };
  let workspaceRepo: {
    countActiveInOrg: ReturnType<typeof vi.fn>;
  };
  let orgMemberRepo: {
    countActiveByOrganization: ReturnType<typeof vi.fn>;
  };
  let orgInviteRepo: {
    countPendingUnexpiredByOrganization: ReturnType<typeof vi.fn>;
  };
  let webhookEventRepo: {
    findByStripeEventId: ReturnType<typeof vi.fn>;
    ensureEventExists: ReturnType<typeof vi.fn>;
    markFailed: ReturnType<typeof vi.fn>;
  };
  let selfHostProvider: UnlimitedSelfHostProvider;
  let stripeProvider: StripeMeteredProvider;
  let service: BillingService;

  const baseOrg = {
    id: orgId,
    name: "Acme Corp",
    planTier: "FREE" as const,
    extraCredits: 0,
    periodCredentialsIssued: 0,
    activeTemplatesCount: 0,
    billingPeriodStart: null,
    billingPeriodEnd: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
  };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BILLING_ENABLED: "false",
      FRONTEND_URL: "https://app.credify.test",
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
      STRIPE_PRICE_STARTER: "price_starter_unit",
      STRIPE_PRICE_GROWTH: "price_growth_unit",
      STRIPE_PRICE_SCALE: "price_scale_unit",
    };

    txMock = {
      organization: {
        findFirst: vi.fn().mockResolvedValue(baseOrg),
        update: vi.fn().mockResolvedValue(baseOrg),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      workspace: {
        count: vi.fn().mockResolvedValue(1),
      },
      orgMember: {
        count: vi.fn().mockResolvedValue(1),
      },
      orgInvite: {
        count: vi.fn().mockResolvedValue(0),
      },
      billingWebhookEvent: {
        update: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma = {
      $transaction: vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
    };
    orgRepo = {
      findBillingById: vi.fn().mockResolvedValue(baseOrg),
    };
    workspaceRepo = {
      countActiveInOrg: vi.fn().mockResolvedValue(1),
    };
    orgMemberRepo = {
      countActiveByOrganization: vi.fn().mockResolvedValue(2),
    };
    orgInviteRepo = {
      countPendingUnexpiredByOrganization: vi.fn().mockResolvedValue(1),
    };
    webhookEventRepo = {
      findByStripeEventId: vi.fn().mockResolvedValue(null),
      ensureEventExists: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
    };

    selfHostProvider = new UnlimitedSelfHostProvider();
    stripeProvider = new StripeMeteredProvider();
    service = new BillingService(
      prisma as never,
      new BillingProviderManager(selfHostProvider, stripeProvider),
      orgRepo as never,
      workspaceRepo as never,
      orgMemberRepo as never,
      orgInviteRepo as never,
      webhookEventRepo as never,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    stripeProvider.setClientForTesting(null);
    vi.restoreAllMocks();
  });

  it("bypasses all plan limits with zero DB queries in self-host mode (AC-5)", async () => {
    await expect(service.assertPlanLimit(orgId, "credentials", 50_000)).resolves.toBeUndefined();
    await expect(
      service.reserveCredentialsQuota(txMock as never, orgId, 50_000),
    ).resolves.toBeUndefined();
    await expect(
      service.assertWorkspaceCreationQuotaTx(txMock as never, orgId),
    ).resolves.toBeUndefined();
    await expect(service.assertMemberQuotaTx(txMock as never, orgId)).resolves.toBeUndefined();

    expect(orgRepo.findBillingById).not.toHaveBeenCalled();
    expect(txMock.organization.findFirst).not.toHaveBeenCalled();
    expect(txMock.organization.updateMany).not.toHaveBeenCalled();

    const summary = await service.getBillingSummary(orgId);
    expect(summary.billingEnabled).toBe(false);
    expect(summary.mode).toBe("self-hosted");
    expect(summary.limits).toEqual({
      credentials: null,
      workspaces: null,
      members: null,
      templates: null,
    });
    expect(summary).not.toHaveProperty("stripeCustomerId");
    expect(summary).not.toHaveProperty("stripeSubscriptionId");

    await expect(
      service.createCheckoutSession(orgId, { planTier: "STARTER" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createPortalSession(orgId, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("enforces FREE batch quotas atomically and honors STARTER/GROWTH/SCALE + extraCredits in Cloud mode (AC-6)", async () => {
    process.env.BILLING_ENABLED = "true";

    // Batch of 300 credentials on FREE (cap 250) -> 402 PlanLimitExceededException before creating rows
    await expect(service.assertPlanLimit(orgId, "credentials", 300)).rejects.toThrowError(
      PlanLimitExceededException,
    );
    try {
      await service.assertPlanLimit(orgId, "credentials", 300);
    } catch (err) {
      expect(err).toBeInstanceOf(PlanLimitExceededException);
      expect((err as PlanLimitExceededException).getResponse()).toEqual({
        statusCode: 402,
        code: "PLAN_LIMIT_EXCEEDED",
        message: "Organization plan limit exceeded for credentials.",
        metric: "credentials",
        planTier: "FREE",
        currentUsage: 0,
        requestedDelta: 300,
        effectiveLimit: 250,
      });
    }

    // Concurrent race inside reserveCredentialsQuota when updateMany matches 0 rows -> 402
    txMock.organization.updateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.reserveCredentialsQuota(txMock as never, orgId, 10),
    ).rejects.toBeInstanceOf(PlanLimitExceededException);

    //extraCredits extend effective cap on STARTER (2500 + 500 = 3000)
    const starterWithCredits = {
      ...baseOrg,
      planTier: "STARTER" as const,
      extraCredits: 500,
      periodCredentialsIssued: 2600,
      stripeCustomerId: "cus_123",
      stripeSubscriptionId: "sub_123",
    };
    txMock.organization.findFirst.mockResolvedValueOnce(starterWithCredits);
    txMock.organization.updateMany.mockResolvedValueOnce({ count: 1 });
    await expect(
      service.reserveCredentialsQuota(txMock as never, orgId, 400),
    ).resolves.toBeUndefined();
    expect(txMock.organization.updateMany).toHaveBeenLastCalledWith({
      where: {
        id: orgId,
        deletedAt: null,
        periodCredentialsIssued: { lte: 3000 - 400 },
      },
      data: {
        periodCredentialsIssued: { increment: 400 },
      },
    });

    orgRepo.findBillingById.mockResolvedValueOnce(starterWithCredits);
    const summary = await service.getBillingSummary(orgId);
    expect(summary.billingEnabled).toBe(true);
    expect(summary.mode).toBe("cloud");
    expect(summary.hasBillingCustomer).toBe(true);
    expect(summary.hasActiveSubscription).toBe(true);
    expect(summary.limits).toEqual({
      credentials: 3000,
      workspaces: null,
      members: null,
      templates: null,
    });
  });

  it("rejects open-redirect paths in checkout/portal and constructs URLs against FRONTEND_URL (AC-8)", async () => {
    process.env.BILLING_ENABLED = "true";
    const createSessionMock = vi.fn().mockResolvedValue({
      id: "cs_unit_1",
      url: "https://checkout.stripe.com/pay/cs_unit_1",
    });
    const createPortalMock = vi.fn().mockResolvedValue({
      url: "https://billing.stripe.com/session/bps_1",
    });
    stripeProvider.setClientForTesting({
      checkout: { sessions: { create: createSessionMock } },
      billingPortal: { sessions: { create: createPortalMock } },
    } as never);

    await expect(
      service.createCheckoutSession(orgId, {
        planTier: "GROWTH",
        successPath: "//evil.example.com",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      service.createCheckoutSession(orgId, {
        planTier: "GROWTH",
        cancelPath: "https://evil.example.com",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const checkout = await service.createCheckoutSession(orgId, {
      planTier: "GROWTH",
      successPath: "/settings/billing?ok=1",
    });
    expect(checkout).toEqual({
      sessionId: "cs_unit_1",
      checkoutUrl: "https://checkout.stripe.com/pay/cs_unit_1",
    });
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        client_reference_id: orgId,
        success_url: "https://app.credify.test/settings/billing?ok=1",
        cancel_url: "https://app.credify.test/billing?checkout=cancel",
        metadata: expect.objectContaining({ organizationId: orgId, planTier: "GROWTH" }),
      }),
    );

    // Portal requires stripeCustomerId
    await expect(service.createPortalSession(orgId, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );

    orgRepo.findBillingById.mockResolvedValueOnce({ ...baseOrg, stripeCustomerId: "cus_abc" });
    const portal = await service.createPortalSession(orgId, { returnPath: "/org/billing" });
    expect(portal.portalUrl).toBe("https://billing.stripe.com/session/bps_1");
    expect(createPortalMock).toHaveBeenCalledWith({
      customer: "cus_abc",
      return_url: "https://app.credify.test/org/billing",
    });
  });

  it("handles Stripe webhooks idempotently with strict no-throw discipline (AC-7)", async () => {
    // 1) Self-host mode returns ignored without checking signature
    const disabledRes = await service.handleStripeWebhook(Buffer.from("{}"), "t=1,v1=bad");
    expect(disabledRes).toEqual({
      httpStatus: 200,
      body: { received: false, ignored: "billing_disabled" },
    });

    process.env.BILLING_ENABLED = "true";

    // 2) Missing/invalid signature returns 400 with zero DB writes
    const missingSig = await service.handleStripeWebhook(Buffer.from("{}"), undefined);
    expect(missingSig.httpStatus).toBe(400);
    expect(webhookEventRepo.ensureEventExists).not.toHaveBeenCalled();

    const signPayload = (payload: string): string => {
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${ts}.${payload}`)
        .digest("hex");
      return `t=${ts},v1=${v1}`;
    };

    // 3) Duplicate PROCESSED event returns duplicate: true
    const dupBody = JSON.stringify({
      id: "evt_dup_1",
      object: "event",
      type: "checkout.session.completed",
      data: { object: {} },
    });
    webhookEventRepo.findByStripeEventId.mockResolvedValueOnce({ status: "PROCESSED" });
    const dupRes = await service.handleStripeWebhook(Buffer.from(dupBody), signPayload(dupBody));
    expect(dupRes).toEqual({ httpStatus: 200, body: { received: true, duplicate: true } });

    // 3b) Concurrent duplicate that loses transactional row-lock claim returns duplicate: true without mutating org
    txMock.billingWebhookEvent.updateMany.mockResolvedValueOnce({ count: 0 });
    const raceBody = JSON.stringify({
      id: "evt_race_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "payment",
          client_reference_id: orgId,
          metadata: { organizationId: orgId, extraCredits: "100" },
        },
      },
    });
    const raceRes = await service.handleStripeWebhook(Buffer.from(raceBody), signPayload(raceBody));
    expect(raceRes).toEqual({ httpStatus: 200, body: { received: true, duplicate: true } });
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 4) invoice.paid cycle rollover deducts only overage above baseTierLimit from extraCredits
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planTier: "STARTER",
      extraCredits: 500,
      periodCredentialsIssued: 2650, // 150 overage above STARTER base 2500 -> leaves 350 extraCredits
      stripeCustomerId: "cus_rollover",
      billingPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
    });
    const invoicePayload = JSON.stringify({
      id: "evt_invoice_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_rollover",
          billing_reason: "subscription_cycle",
          period_start: 1793491200, // 2026-11-01
          period_end: 1796083200,
        },
      },
    });
    const invoiceRes = await service.handleStripeWebhook(
      Buffer.from(invoicePayload),
      signPayload(invoicePayload),
    );
    expect(invoiceRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          extraCredits: 350,
          periodCredentialsIssued: 0,
        }),
      }),
    );

    // 4b) Initial subscription_create invoice with null billingPeriodStart populates period dates without rollover deduction
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planTier: "STARTER",
      extraCredits: 500,
      periodCredentialsIssued: 120,
      stripeCustomerId: "cus_init",
      billingPeriodStart: null,
      billingPeriodEnd: null,
    });
    const initialInvoicePayload = JSON.stringify({
      id: "evt_invoice_init_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_init",
          billing_reason: "subscription_create",
          period_start: 1793491200,
          period_end: 1796083200,
        },
      },
    });
    const initialInvoiceRes = await service.handleStripeWebhook(
      Buffer.from(initialInvoicePayload),
      signPayload(initialInvoicePayload),
    );
    expect(initialInvoiceRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: {
          billingPeriodStart: new Date(1793491200 * 1000),
          billingPeriodEnd: new Date(1796083200 * 1000),
        },
      }),
    );

    // 4c) customer.subscription.updated with status canceled/unpaid downgrades to FREE and clears stripeSubscriptionId
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planTier: "GROWTH",
      stripeCustomerId: "cus_cancel",
      stripeSubscriptionId: "sub_cancel_1",
    });
    const canceledUpdatePayload = JSON.stringify({
      id: "evt_sub_canceled_1",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_cancel_1",
          customer: "cus_cancel",
          status: "canceled",
          metadata: { organizationId: orgId },
        },
      },
    });
    const canceledUpdateRes = await service.handleStripeWebhook(
      Buffer.from(canceledUpdatePayload),
      signPayload(canceledUpdatePayload),
    );
    expect(canceledUpdateRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          planTier: "FREE",
          stripeCustomerId: "cus_cancel",
          stripeSubscriptionId: null,
          billingPeriodStart: null,
          billingPeriodEnd: null,
        }),
      }),
    );

    // 5) Unresolvable org returns 200 failed (prevents Stripe retry storm)
    txMock.organization.findFirst.mockResolvedValue(null);
    const orphanPayload = JSON.stringify({
      id: "evt_orphan_1",
      object: "event",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_missing", customer: "cus_missing" } },
    });
    const orphanRes = await service.handleStripeWebhook(
      Buffer.from(orphanPayload),
      signPayload(orphanPayload),
    );
    expect(orphanRes).toEqual({ httpStatus: 200, body: { received: true, status: "failed" } });
    expect(webhookEventRepo.markFailed).toHaveBeenCalledWith(
      "evt_orphan_1",
      "customer.subscription.deleted",
      expect.stringContaining("could not be resolved"),
    );

    // 6) Transient DB error returns controlled 500 retryable: true without throwing
    prisma.$transaction.mockRejectedValueOnce(new Error("ECONNRESET"));
    const transientPayload = JSON.stringify({
      id: "evt_transient_1",
      object: "event",
      type: "customer.subscription.deleted",
      data: { object: { id: "sub_1" } },
    });
    const transientRes = await service.handleStripeWebhook(
      Buffer.from(transientPayload),
      signPayload(transientPayload),
    );
    expect(transientRes).toEqual({
      httpStatus: 500,
      body: { received: true, status: "failed", retryable: true },
    });
  });

  it("throws NotFoundException if organization does not exist when billing is enabled", async () => {
    process.env.BILLING_ENABLED = "true";
    orgRepo.findBillingById.mockResolvedValueOnce(null);
    await expect(service.assertPlanLimit(orgId, "workspaces", 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});
