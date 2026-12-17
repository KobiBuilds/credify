import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, NotFoundException } from "@nestjs/common";
import { BillingService } from "./billing.service.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";
import { UnlimitedSelfHostProvider } from "../../providers/billing/unlimited-selfhost.provider.js";
import { StripeMeteredProvider } from "../../providers/billing/stripe-metered.provider.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";

const TEST_BILLING_PLANS_CATALOG = {
  FREE: {
    label: "Free",
    summary: "Synthetic free test tier.",
    limits: {
      credentials: 250,
      annualCredentials: 1_000,
      activeHostedCredentials: 1_000,
      workspaces: 2,
      members: 5,
      templates: 5,
    },
  },
  STARTER: {
    label: "Starter",
    summary: "Synthetic starter test tier.",
    priceLabel: "Test Starter",
    stripePriceId: "price_catalog_starter",
    limits: {
      credentials: 2_500,
      annualCredentials: 25_000,
      activeHostedCredentials: 25_000,
      workspaces: null,
      members: null,
      templates: null,
    },
  },
  GROWTH: {
    label: "Growth",
    summary: "Synthetic growth test tier.",
    stripePriceId: "price_catalog_growth",
    limits: {
      credentials: 15_000,
      annualCredentials: 150_000,
      activeHostedCredentials: 150_000,
      workspaces: null,
      members: null,
      templates: null,
    },
  },
  SCALE: {
    label: "Scale",
    summary: "Synthetic scale test tier.",
    stripePriceId: "price_catalog_scale",
    limits: {
      credentials: 100_000,
      annualCredentials: 1_000_000,
      activeHostedCredentials: 1_000_000,
      workspaces: null,
      members: null,
      templates: null,
    },
  },
};

describe("BillingService", () => {
  const originalEnv = { ...process.env };
  const orgId = "22222222-2222-4222-8222-222222222222";

  let prisma: {
    $transaction: ReturnType<typeof vi.fn>;
    issuedCredential: { count: ReturnType<typeof vi.fn> };
    issuanceBatch: { findMany: ReturnType<typeof vi.fn> };
    billingMeterDelivery: {
      findMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
    };
    organization: { findMany: ReturnType<typeof vi.fn> };
  };
  let txMock: {
    organization: {
      findFirst: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
    issuedCredential: { count: ReturnType<typeof vi.fn> };
    issuanceBatch: { findMany: ReturnType<typeof vi.fn> };
    billingMeterDelivery: { create: ReturnType<typeof vi.fn> };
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
    annualCredentialsIssued: 0,
    annualPeriodStart: null as Date | null,
    annualPeriodEnd: null as Date | null,
    activeTemplatesCount: 0,
    billingPeriodStart: null as Date | null,
    billingPeriodEnd: null as Date | null,
    stripeCustomerId: null as string | null,
    stripeSubscriptionId: null as string | null,
  };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BILLING_ENABLED: "false",
      BILLING_PLANS_JSON: JSON.stringify(TEST_BILLING_PLANS_CATALOG),
      BILLING_PLANS_FILE: "",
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
      issuedCredential: {
        count: vi.fn().mockResolvedValue(0),
      },
      issuanceBatch: {
        findMany: vi.fn().mockResolvedValue([]),
      },
      billingMeterDelivery: {
        create: vi.fn().mockResolvedValue({ id: "meter-1" }),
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
      issuedCredential: { count: vi.fn().mockResolvedValue(0) },
      issuanceBatch: { findMany: vi.fn().mockResolvedValue([]) },
      billingMeterDelivery: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: "meter-1" }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      organization: { findMany: vi.fn().mockResolvedValue([]) },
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

  it("bypasses all plan limits with zero DB queries in self-host mode (AC-5, F018 AC-1)", async () => {
    await expect(service.assertPlanLimit(orgId, "credentials", 50_000)).resolves.toBeUndefined();
    await expect(service.reserveCredentialsQuota(txMock as never, orgId, 50_000)).resolves.toBe(
      false,
    );
    await expect(
      service.assertWorkspaceCreationQuotaTx(txMock as never, orgId),
    ).resolves.toBeUndefined();
    await expect(service.assertMemberQuotaTx(txMock as never, orgId)).resolves.toBeUndefined();

    expect(orgRepo.findBillingById).not.toHaveBeenCalled();
    expect(txMock.organization.findFirst).not.toHaveBeenCalled();
    expect(txMock.organization.update).not.toHaveBeenCalled();
    expect(txMock.billingMeterDelivery.create).not.toHaveBeenCalled();

    const summary = await service.getBillingSummary(orgId);
    expect(summary.billingEnabled).toBe(false);
    expect(summary.meteredOverageEnabled).toBe(false);
    expect(summary.mode).toBe("self-hosted");
    expect(summary.limits).toEqual({
      credentials: null,
      annualCredentials: null,
      activeHostedCredentials: null,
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

  it("enforces FREE batch quotas atomically across 3 credential axes and honors STARTER + extraCredits in Cloud mode (AC-6, F018 AC-2, AC-3)", async () => {
    process.env.BILLING_ENABLED = "true";

    // Batch of 300 credentials on FREE (period cap 250) -> 402 PlanLimitExceededException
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

    // Active hosted + in-flight batch cap on FREE (cap 1000) -> 402 naming activeHostedCredentials
    prisma.issuedCredential.count.mockResolvedValueOnce(950);
    prisma.issuanceBatch.findMany.mockResolvedValueOnce([
      { totalCount: 100, processedCount: 40, failedCount: 10 }, // 50 in-flight -> total 1000
    ]);
    await expect(service.assertPlanLimit(orgId, "credentials", 1)).rejects.toMatchObject({
      response: expect.objectContaining({
        metric: "activeHostedCredentials",
        currentUsage: 1000,
        effectiveLimit: 1000,
      }),
    });

    // Annual rollover read helper returns 0 when annualPeriodEnd has elapsed
    const rolledOrg = {
      ...baseOrg,
      annualCredentialsIssued: 999,
      annualPeriodStart: new Date("2025-01-01T00:00:00.000Z"),
      annualPeriodEnd: new Date("2026-01-01T00:00:00.000Z"),
    };
    expect(service.getEffectiveAnnualIssued(rolledOrg, new Date("2026-06-01T00:00:00.000Z"))).toBe(
      0,
    );

    // extraCredits extend effective cap on STARTER (2500 + 500 = 3000)
    const starterWithCredits = {
      ...baseOrg,
      planTier: "STARTER" as const,
      extraCredits: 500,
      periodCredentialsIssued: 2600,
      annualCredentialsIssued: 2600,
      annualPeriodStart: new Date("2026-01-01T00:00:00.000Z"),
      annualPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      stripeCustomerId: "cus_123",
      stripeSubscriptionId: "sub_123",
    };
    txMock.organization.update.mockResolvedValueOnce(starterWithCredits);
    await expect(
      service.reserveCredentialsQuota(txMock as never, orgId, 400, "batch:b-1"),
    ).resolves.toBe(false);
    expect(txMock.organization.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          periodCredentialsIssued: 3000,
          annualCredentialsIssued: 3000,
        }),
      }),
    );

    orgRepo.findBillingById.mockResolvedValueOnce(starterWithCredits);
    const summary = await service.getBillingSummary(orgId);
    expect(summary.billingEnabled).toBe(true);
    expect(summary.mode).toBe("cloud");
    expect(summary.hasBillingCustomer).toBe(true);
    expect(summary.hasActiveSubscription).toBe(true);
    expect(summary.limits).toEqual({
      credentials: 3000,
      annualCredentials: 25_500,
      activeHostedCredentials: 25_500,
      workspaces: null,
      members: null,
      templates: null,
    });
  });

  it("allows paid burst overage when STRIPE_METER_OVERAGE_ENABLED=true, inserts 1 BillingMeterDelivery, and flushes/snapshots cleanly (F018 AC-3)", async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.STRIPE_METER_OVERAGE_ENABLED = "true";
    process.env.STRIPE_METER_EVENT_ISSUED = "credify.credentials_issued";
    process.env.STRIPE_METER_EVENT_ACTIVE_HOSTED = "credify.active_hosted_credentials";

    const paidBurstOrg = {
      ...baseOrg,
      planTier: "STARTER" as const,
      periodCredentialsIssued: 2500,
      annualCredentialsIssued: 25_000,
      annualPeriodStart: new Date("2026-01-01T00:00:00.000Z"),
      annualPeriodEnd: new Date("2027-01-01T00:00:00.000Z"),
      stripeCustomerId: "cus_burst_1",
      stripeSubscriptionId: "sub_burst_1",
    };
    orgRepo.findBillingById.mockResolvedValueOnce(paidBurstOrg);
    await expect(service.assertPlanLimit(orgId, "credentials", 50)).resolves.toBeUndefined();

    txMock.organization.update.mockResolvedValueOnce(paidBurstOrg);
    await expect(
      service.reserveCredentialsQuota(txMock as never, orgId, 50, "batch:grad-2026"),
    ).resolves.toBe(true);
    expect(txMock.billingMeterDelivery.create).toHaveBeenCalledTimes(1);
    expect(txMock.billingMeterDelivery.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: orgId,
          meterEventName: "credify.credentials_issued",
          idempotencyIdentifier: "batch:grad-2026",
          value: 50,
          status: "PENDING",
        }),
      }),
    );

    // Snapshot supports value: 0 gauge when active count drops to 0
    prisma.organization.findMany.mockResolvedValueOnce([{ id: orgId }]);
    prisma.issuedCredential.count.mockResolvedValueOnce(0);
    prisma.billingMeterDelivery.createMany.mockResolvedValueOnce({ count: 1 });
    const snapRes = await service.snapshotActiveHostedCredentialsMeter("2026-11-29T21");
    expect(snapRes).toEqual({ billingEnabled: true, snapshotsQueued: 1 });
    expect(prisma.billingMeterDelivery.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            organizationId: orgId,
            meterEventName: "credify.active_hosted_credentials",
            idempotencyIdentifier: `active:${orgId}:2026-11-29T21`,
            value: 0,
          }),
        ],
      }),
    );

    // Flush calls Stripe billing.meterEvents.create and marks REPORTED
    const meterCreateMock = vi.fn().mockResolvedValue({ identifier: "batch:grad-2026" });
    stripeProvider.setClientForTesting({
      billing: { meterEvents: { create: meterCreateMock } },
    } as never);
    prisma.billingMeterDelivery.findMany.mockResolvedValueOnce([
      {
        id: "del-1",
        meterEventName: "credify.credentials_issued",
        idempotencyIdentifier: "batch:grad-2026",
        value: 50,
        eventTimestamp: new Date("2026-11-29T21:00:00.000Z"),
        organization: { id: orgId, stripeCustomerId: "cus_burst_1", deletedAt: null },
      },
    ]);
    const flushRes = await service.flushPendingBillingMeterEvents(50);
    expect(flushRes).toEqual({ billingEnabled: true, reportedCount: 1, failedCount: 0 });
    expect(meterCreateMock).toHaveBeenCalledWith({
      event_name: "credify.credentials_issued",
      identifier: "batch:grad-2026",
      timestamp: Math.floor(new Date("2026-11-29T21:00:00.000Z").getTime() / 1000),
      payload: {
        stripe_customer_id: "cus_burst_1",
        value: "50",
      },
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

  it("loads billing catalog from BILLING_PLANS_FILE, hot-reloads on change, strips stripePriceId from availablePlans, and fails closed when misconfigured", async () => {
    process.env.BILLING_ENABLED = "true";

    // Self-host summary omits plan catalog; metered summary exposes ordered plans without stripePriceId
    const meteredSummary = await service.getBillingSummary(orgId);
    expect(meteredSummary.availablePlans.map((p) => p.tier)).toEqual([
      "FREE",
      "STARTER",
      "GROWTH",
      "SCALE",
    ]);
    for (const plan of meteredSummary.availablePlans) {
      expect(plan).not.toHaveProperty("stripePriceId");
    }
    expect(meteredSummary.availablePlans[1]?.priceLabel).toBe("Test Starter");

    // Env STRIPE_PRICE_* takes precedence over catalog stripePriceId
    expect(stripeProvider.resolvePlanTierFromPriceId("price_starter_unit")).toBe("STARTER");
    expect(stripeProvider.resolvePlanTierFromPriceId("price_catalog_starter")).toBeNull();

    // When STRIPE_PRICE_* is unset, catalog stripePriceId is used as fallback
    delete process.env.STRIPE_PRICE_STARTER;
    expect(stripeProvider.resolvePlanTierFromPriceId("price_catalog_starter")).toBe("STARTER");

    // Fail closed when neither BILLING_PLANS_JSON nor BILLING_PLANS_FILE is configured
    delete process.env.BILLING_PLANS_JSON;
    delete process.env.BILLING_PLANS_FILE;
    expect(() => stripeProvider.getBaseLimits("FREE")).toThrow(
      /BILLING_PLANS_JSON or BILLING_PLANS_FILE is required/,
    );

    // Load from BILLING_PLANS_FILE and pick up updates dynamically
    const dir = mkdtempSync(join(tmpdir(), "credify-billing-catalog-"));
    const catalogFile = join(dir, "plans.json");
    try {
      const initialCatalog = structuredClone(TEST_BILLING_PLANS_CATALOG);
      initialCatalog.FREE.limits.credentials = 42;
      writeFileSync(catalogFile, JSON.stringify(initialCatalog), "utf8");
      process.env.BILLING_PLANS_FILE = catalogFile;

      expect(stripeProvider.getBaseLimits("FREE").credentials).toBe(42);

      // Fail closed when both BILLING_PLANS_JSON and BILLING_PLANS_FILE are set
      process.env.BILLING_PLANS_JSON = JSON.stringify(initialCatalog);
      expect(() => stripeProvider.getBaseLimits("FREE")).toThrow(/not both/);
      delete process.env.BILLING_PLANS_JSON;

      // Update file content (different size & mtime) and verify hot reload
      const updatedCatalog = structuredClone(initialCatalog);
      updatedCatalog.FREE.limits.credentials = 1234;
      updatedCatalog.STARTER.label = "Custom Campus";
      writeFileSync(catalogFile, JSON.stringify(updatedCatalog, null, 2), "utf8");

      expect(stripeProvider.getBaseLimits("FREE").credentials).toBe(1234);
      expect(stripeProvider.getPlanCatalog().find((p) => p.tier === "STARTER")?.label).toBe(
        "Custom Campus",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when effective Stripe price IDs collide across paid tiers (checkout, price resolution & webhook)", async () => {
    process.env.BILLING_ENABLED = "true";

    // Case 1: STRIPE_PRICE_STARTER overrides STARTER to collide with GROWTH.stripePriceId from catalog
    process.env.STRIPE_PRICE_STARTER = "price_catalog_growth";
    delete process.env.STRIPE_PRICE_GROWTH;
    process.env.STRIPE_PRICE_SCALE = "price_scale_unique";

    expect(() => stripeProvider.resolvePlanTierFromPriceId("price_catalog_growth")).toThrow(
      /Duplicate effective Stripe price ID/,
    );
    await expect(service.createCheckoutSession(orgId, { planTier: "STARTER" })).rejects.toThrow(
      /Duplicate effective Stripe price ID/,
    );

    // Webhook catches collision without throwing (Law #8), marks FAILED, and returns retryable 500
    const ts = Math.floor(Date.now() / 1000);
    const payload = JSON.stringify({
      id: "evt_collision_1",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_col_1",
          customer: "cus_col_1",
          metadata: { organizationId: orgId },
          items: { data: [{ price: { id: "price_catalog_growth" } }] },
        },
      },
    });
    const sig = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
      .update(`${ts}.${payload}`)
      .digest("hex");

    const webhookRes = await service.handleStripeWebhook(Buffer.from(payload), `t=${ts},v1=${sig}`);
    expect(webhookRes).toEqual({
      httpStatus: 500,
      body: { received: true, status: "failed", retryable: true },
    });
    expect(webhookEventRepo.markFailed).toHaveBeenCalledWith(
      "evt_collision_1",
      "customer.subscription.updated",
      expect.stringContaining("Duplicate effective Stripe price ID"),
    );

    // Case 2: Duplicate catalog stripePriceId values directly in BILLING_PLANS_JSON
    delete process.env.STRIPE_PRICE_STARTER;
    delete process.env.STRIPE_PRICE_GROWTH;
    delete process.env.STRIPE_PRICE_SCALE;
    const dupCatalog = structuredClone(TEST_BILLING_PLANS_CATALOG);
    dupCatalog.SCALE.stripePriceId = dupCatalog.GROWTH.stripePriceId;
    process.env.BILLING_PLANS_JSON = JSON.stringify(dupCatalog);

    expect(() => stripeProvider.resolvePlanTierFromPriceId("price_catalog_growth")).toThrow(
      /Duplicate effective Stripe price ID/,
    );
  });

  it("defers plan/credit grants on unpaid checkout.session.completed and activates on async_payment_succeeded (SEC-L6)", async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify(TEST_BILLING_PLANS_CATALOG);

    const signPayload = (payload: string): string => {
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${ts}.${payload}`)
        .digest("hex");
      return `t=${ts},v1=${v1}`;
    };

    // 1. Unpaid checkout.session.completed persists stripeCustomerId only (no planTier / extraCredits grant)
    txMock.organization.findFirst.mockResolvedValueOnce({ ...baseOrg, planTier: "FREE" });
    const unpaidBody = JSON.stringify({
      id: "evt_unpaid_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "payment",
          payment_status: "unpaid",
          client_reference_id: orgId,
          customer: "cus_sepa_1",
          metadata: { organizationId: orgId, planTier: "STARTER", extraCredits: "500" },
        },
      },
    });
    const unpaidRes = await service.handleStripeWebhook(
      Buffer.from(unpaidBody),
      signPayload(unpaidBody),
    );
    expect(unpaidRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: { stripeCustomerId: "cus_sepa_1" },
      }),
    );

    txMock.organization.update.mockClear();

    // 2. checkout.session.async_payment_succeeded with payment_status="paid" activates plan & credits
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planTier: "FREE",
      stripeCustomerId: "cus_sepa_1",
    });
    const asyncPaidBody = JSON.stringify({
      id: "evt_async_paid_1",
      object: "event",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          mode: "payment",
          payment_status: "paid",
          client_reference_id: orgId,
          customer: "cus_sepa_1",
          metadata: { organizationId: orgId, planTier: "STARTER", extraCredits: "500" },
        },
      },
    });
    const asyncPaidRes = await service.handleStripeWebhook(
      Buffer.from(asyncPaidBody),
      signPayload(asyncPaidBody),
    );
    expect(asyncPaidRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          stripeCustomerId: "cus_sepa_1",
          planTier: "STARTER",
          extraCredits: { increment: 500 },
        }),
      }),
    );

    txMock.organization.update.mockClear();

    // 3. checkout.session.async_payment_failed logs warning without mutating organization
    txMock.organization.findFirst.mockResolvedValueOnce({ id: orgId });
    const asyncFailedBody = JSON.stringify({
      id: "evt_async_failed_1",
      object: "event",
      type: "checkout.session.async_payment_failed",
      data: {
        object: {
          client_reference_id: orgId,
          customer: "cus_sepa_1",
        },
      },
    });
    const asyncFailedRes = await service.handleStripeWebhook(
      Buffer.from(asyncFailedBody),
      signPayload(asyncFailedBody),
    );
    expect(asyncFailedRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 4. payment_status="no_payment_required" (e.g. 100% coupon / trial) activates plan
    txMock.organization.findFirst.mockResolvedValueOnce({ ...baseOrg, planTier: "FREE" });
    const couponBody = JSON.stringify({
      id: "evt_coupon_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "subscription",
          payment_status: "no_payment_required",
          client_reference_id: orgId,
          customer: "cus_coupon_1",
          metadata: { organizationId: orgId, planTier: "GROWTH" },
        },
      },
    });
    const couponRes = await service.handleStripeWebhook(
      Buffer.from(couponBody),
      signPayload(couponBody),
    );
    expect(couponRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          stripeCustomerId: "cus_coupon_1",
          planTier: "GROWTH",
        }),
      }),
    );

    txMock.organization.update.mockClear();

    // 5. Missing/unrecognized payment_status does NOT mutate planTier or extraCredits
    txMock.organization.findFirst.mockResolvedValueOnce({ ...baseOrg, planTier: "FREE" });
    const unknownStatusBody = JSON.stringify({
      id: "evt_unknown_status_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "payment",
          client_reference_id: orgId,
          customer: "cus_unknown_1",
          metadata: { organizationId: orgId, planTier: "SCALE", extraCredits: "999" },
        },
      },
    });
    const unknownRes = await service.handleStripeWebhook(
      Buffer.from(unknownStatusBody),
      signPayload(unknownStatusBody),
    );
    expect(unknownRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).not.toHaveBeenCalled();
  });
});
