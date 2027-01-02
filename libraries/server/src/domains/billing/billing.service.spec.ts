import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { AUDIT_ACTIONS, type BillingCatalogV2 } from "@credify/helpers";
import { BillingService } from "./billing.service.js";
import { PlanEntitlementRequiredException } from "./plan-entitlement-required.exception.js";
import { PlanLimitExceededException } from "./plan-limit-exceeded.exception.js";
import { UnlimitedSelfHostProvider } from "../../providers/billing/unlimited-selfhost.provider.js";
import { StripeMeteredProvider } from "../../providers/billing/stripe-metered.provider.js";
import { BillingProviderManager } from "../../providers/billing/billing-provider.manager.js";

const TEST_BILLING_CATALOG_V2: BillingCatalogV2 = {
  schemaVersion: 2,
  defaultPlanKey: "free",
  plans: {
    free: {
      key: "free",
      label: "Free",
      summary: "Synthetic free test tier.",
      visibility: "public",
      sortOrder: 0,
      quotas: {
        monthlyIssued: 250,
        annualIssued: 1_000,
        activeHosted: 1_000,
        designs: 5,
        workspaces: 2,
        members: 5,
        customDomains: 0,
      },
      entitlements: {
        hideCredifyBranding: false,
        customEmail: false,
        sso: false,
        walletPasses: false,
        lms: false,
        mcp: false,
      },
      overage: { mode: "hard_block" },
    },
    starter: {
      key: "starter",
      label: "Starter",
      summary: "Synthetic starter test tier.",
      visibility: "public",
      sortOrder: 10,
      badge: "Most Popular",
      trialDays: 14,
      allowPromoCodes: true,
      prices: {
        monthly: {
          stripePriceId: "price_catalog_starter_mo",
          priceLabel: "$49 / mo",
          interval: "month",
        },
        annual: {
          stripePriceId: "price_catalog_starter_yr",
          priceLabel: "$490 / yr",
          interval: "year",
        },
      },
      quotas: {
        monthlyIssued: 2_500,
        annualIssued: 25_000,
        activeHosted: 25_000,
        designs: null,
        workspaces: null,
        members: null,
        customDomains: 1,
      },
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: false,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "grace_buffer", gracePercent: 10 },
    },
    growth: {
      key: "growth",
      label: "Growth",
      summary: "Synthetic growth test tier with stripe metered overage.",
      visibility: "public",
      sortOrder: 20,
      allowPromoCodes: true,
      prices: {
        monthly: {
          stripePriceId: "price_catalog_growth_mo",
          priceLabel: "$149 / mo",
          interval: "month",
        },
      },
      quotas: {
        monthlyIssued: 15_000,
        annualIssued: 150_000,
        activeHosted: 150_000,
        designs: null,
        workspaces: null,
        members: null,
        customDomains: 5,
      },
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "stripe_metered" },
    },
    legacy_founder: {
      key: "legacy_founder",
      label: "Legacy Founder",
      summary: "Grandfathered hidden cohort.",
      visibility: "hidden",
      sortOrder: 5,
      prices: {
        monthly: {
          stripePriceId: "price_legacy_founder_mo",
          priceLabel: "$19 / mo",
          interval: "month",
        },
      },
      quotas: {
        monthlyIssued: 5_000,
      },
      overage: { mode: "hard_block" },
    },
    enterprise: {
      key: "enterprise",
      label: "Enterprise",
      summary: "Custom enterprise tier.",
      visibility: "contact_sales",
      sortOrder: 30,
      contactUrl: "https://credify.example.com/sales",
      overage: { mode: "hard_block" },
    },
  },
  creditPacks: {
    pack_500: {
      key: "pack_500",
      label: "500 Credit Boost",
      summary: "One-time issuance boost.",
      credits: 500,
      priceLabel: "$25 one-time",
      stripePriceId: "price_pack_500",
      visibility: "public",
      sortOrder: 10,
    },
    pack_hidden: {
      key: "pack_hidden",
      label: "VIP Private Pack",
      summary: "Hidden pack.",
      credits: 1_000,
      priceLabel: "$40 one-time",
      stripePriceId: "price_pack_hidden",
      visibility: "hidden",
      sortOrder: 20,
    },
  },
};

describe("BillingService (F034 Flexible Billing Engine)", () => {
  const originalEnv = { ...process.env };
  const orgId = "org_0196f8a2b3c47abc8def012345";

  let prisma: {
    $transaction: ReturnType<typeof vi.fn>;
    issuedCredential: { count: ReturnType<typeof vi.fn> };
    issuanceBatch: { findMany: ReturnType<typeof vi.fn> };
    customDomain: { count: ReturnType<typeof vi.fn> };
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
    customDomain: { count: ReturnType<typeof vi.fn> };
    billingMeterDelivery: { create: ReturnType<typeof vi.fn> };
    workspace: { count: ReturnType<typeof vi.fn> };
    orgMember: { count: ReturnType<typeof vi.fn> };
    orgInvite: { count: ReturnType<typeof vi.fn> };
    billingWebhookEvent: {
      create: ReturnType<typeof vi.fn>;
      createMany: ReturnType<typeof vi.fn>;
      update: ReturnType<typeof vi.fn>;
      updateMany: ReturnType<typeof vi.fn>;
    };
  };
  let orgRepo: {
    findBillingById: ReturnType<typeof vi.fn>;
    findActiveOwnerEmails: ReturnType<typeof vi.fn>;
  };
  let workspaceRepo: { countActiveInOrg: ReturnType<typeof vi.fn> };
  let orgMemberRepo: { countActiveByOrganization: ReturnType<typeof vi.fn> };
  let orgInviteRepo: { countPendingUnexpiredByOrganization: ReturnType<typeof vi.fn> };
  let customDomainRepo: { countActiveInOrg: ReturnType<typeof vi.fn> };
  let webhookEventRepo: {
    findByStripeEventId: ReturnType<typeof vi.fn>;
    ensureEventExists: ReturnType<typeof vi.fn>;
    markFailed: ReturnType<typeof vi.fn>;
  };
  let auditLogService: {
    record: ReturnType<typeof vi.fn>;
    recordBestEffort: ReturnType<typeof vi.fn>;
  };
  let emailService: { send: ReturnType<typeof vi.fn> };
  let selfHostProvider: UnlimitedSelfHostProvider;
  let stripeProvider: StripeMeteredProvider;
  let service: BillingService;

  const baseOrg = {
    id: orgId,
    name: "Acme Corp",
    planKey: "free",
    billingInterval: null as string | null,
    hasHadSubscription: false,
    trialEndsAt: null as Date | null,
    planOverridesJson: null as unknown,
    quotaGraceAlertedAt: null as Date | null,
    extraCredits: 0,
    periodCredentialsIssued: 0,
    annualCredentialsIssued: 0,
    annualPeriodStart: new Date(Date.now() - 86_400_000) as Date | null,
    annualPeriodEnd: new Date(Date.now() + 364 * 86_400_000) as Date | null,
    activeDesignsCount: 0,
    billingPeriodStart: new Date(Date.now() - 86_400_000) as Date | null,
    billingPeriodEnd: new Date(Date.now() + 29 * 86_400_000) as Date | null,
    stripeCustomerId: null as string | null,
    stripeSubscriptionId: null as string | null,
  };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      BILLING_ENABLED: "false",
      BILLING_PLANS_JSON: JSON.stringify(TEST_BILLING_CATALOG_V2),
      BILLING_PLANS_FILE: "",
      FRONTEND_URL: "https://app.credify.test",
      STRIPE_SECRET_KEY: "stripe-unit-secret-key",
      STRIPE_WEBHOOK_SECRET: "stripe-unit-webhook-secret",
      STRIPE_METER_EVENT_ISSUED: "credify.credentials_issued",
      STRIPE_METER_EVENT_ACTIVE_HOSTED: "credify.active_hosted_credentials",
    };

    txMock = {
      organization: {
        findFirst: vi.fn().mockResolvedValue(baseOrg),
        update: vi.fn().mockResolvedValue(baseOrg),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
      issuedCredential: { count: vi.fn().mockResolvedValue(0) },
      issuanceBatch: { findMany: vi.fn().mockResolvedValue([]) },
      customDomain: { count: vi.fn().mockResolvedValue(0) },
      billingMeterDelivery: { create: vi.fn().mockResolvedValue({ id: "meter-1" }) },
      workspace: { count: vi.fn().mockResolvedValue(1) },
      orgMember: { count: vi.fn().mockResolvedValue(1) },
      orgInvite: { count: vi.fn().mockResolvedValue(0) },
      billingWebhookEvent: {
        create: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
        createMany: vi.fn().mockResolvedValue({ count: 1 }),
        update: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
        updateMany: vi.fn().mockResolvedValue({ count: 1 }),
      },
    };
    prisma = {
      $transaction: vi.fn(async (fn: (tx: typeof txMock) => Promise<unknown>) => fn(txMock)),
      issuedCredential: { count: vi.fn().mockResolvedValue(0) },
      issuanceBatch: { findMany: vi.fn().mockResolvedValue([]) },
      customDomain: { count: vi.fn().mockResolvedValue(0) },
      billingMeterDelivery: {
        findMany: vi.fn().mockResolvedValue([]),
        update: vi.fn().mockResolvedValue({ id: "meter-1" }),
        createMany: vi.fn().mockResolvedValue({ count: 0 }),
      },
      organization: { findMany: vi.fn().mockResolvedValue([]) },
    };
    orgRepo = {
      findBillingById: vi.fn().mockResolvedValue(baseOrg),
      findActiveOwnerEmails: vi
        .fn()
        .mockResolvedValue([{ email: "owner@acme.test", name: "Acme Owner" }]),
    };
    workspaceRepo = { countActiveInOrg: vi.fn().mockResolvedValue(1) };
    orgMemberRepo = { countActiveByOrganization: vi.fn().mockResolvedValue(2) };
    orgInviteRepo = { countPendingUnexpiredByOrganization: vi.fn().mockResolvedValue(1) };
    customDomainRepo = { countActiveInOrg: vi.fn().mockResolvedValue(0) };
    webhookEventRepo = {
      findByStripeEventId: vi.fn().mockResolvedValue(null),
      ensureEventExists: vi.fn().mockResolvedValue(undefined),
      markFailed: vi.fn().mockResolvedValue({ id: "evt-row-1" }),
    };
    auditLogService = {
      record: vi.fn().mockResolvedValue(undefined),
      recordBestEffort: vi.fn().mockResolvedValue(undefined),
    };
    emailService = { send: vi.fn().mockResolvedValue({ messageId: "msg-1" }) };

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
      undefined,
      undefined,
      auditLogService as never,
      customDomainRepo as never,
      emailService as never,
    );
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    stripeProvider.setClientForTesting(null);
    vi.restoreAllMocks();
  });

  it("bypasses all plan limits and entitlements with zero DB queries in self-host mode (Law #3, AC-6)", async () => {
    await expect(service.assertPlanLimit(orgId, "credentials", 50_000)).resolves.toBeUndefined();
    await expect(service.assertEntitlement(orgId, "hideCredifyBranding")).resolves.toBeUndefined();
    await expect(service.assertEntitlement(orgId, "customEmail")).resolves.toBeUndefined();
    await expect(service.assertEntitlement(orgId, "mcp")).resolves.toBeUndefined();
    await expect(service.reserveCredentialsQuota(txMock as never, orgId, 50_000)).resolves.toEqual({
      meterQueued: false,
      graceAlert: null,
    });
    await expect(
      service.assertWorkspaceCreationQuotaTx(txMock as never, orgId),
    ).resolves.toBeUndefined();
    await expect(service.assertMemberQuotaTx(txMock as never, orgId)).resolves.toBeUndefined();
    await expect(
      service.assertCustomDomainQuotaTx(txMock as never, orgId),
    ).resolves.toBeUndefined();

    expect(orgRepo.findBillingById).not.toHaveBeenCalled();
    expect(txMock.organization.findFirst).not.toHaveBeenCalled();
    expect(txMock.organization.update).not.toHaveBeenCalled();

    const summary = await service.getBillingSummary(orgId);
    expect(summary.billingEnabled).toBe(false);
    expect(summary.meteredOverageEnabled).toBe(false);
    expect(summary.mode).toBe("self-hosted");
    expect(summary.quotas).toEqual({
      monthlyIssued: null,
      annualIssued: null,
      activeHosted: null,
      testCredentialsMonthly: null,
      maxBatchSize: 5_000,
      maxConcurrentBatches: 10,
      rerendersPerDay: 1_000,
      dsarExportsPerDay: 20,
      designs: null,
      achievements: null,
      workspaces: null,
      members: null,
      customDomains: null,
      apiKeys: 200,
      webhooks: 100,
      lmsRegistrations: null,
      lmsCourseRules: 500,
      signingKeys: 20,
      stagedRosters: 25,
      storageMb: null,
      emailsPerDay: 10_000,
      webhookDeliveriesPerDay: 50_000,
      apiRateLimitPerMin: 1_200,
      mcpRateLimitPerMin: 600,
      auditLogRetentionDays: null,
    });
    expect(summary.entitlements).toEqual({
      hideCredifyBranding: true,
      customEmail: true,
      sso: true,
      walletPasses: true,
      lms: true,
      mcp: true,
    });
    expect(summary.availablePlans).toEqual([]);
    expect(summary.availableCreditPacks).toEqual([]);
    expect(summary).not.toHaveProperty("stripeCustomerId");
    expect(summary).not.toHaveProperty("stripeSubscriptionId");

    await expect(
      service.createCheckoutSession(orgId, { planKey: "starter" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      service.createCreditPackCheckoutSession(orgId, { creditPackKey: "pack_500" }),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(service.createPortalSession(orgId, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("computes live rolling-window monthly, annual, and test issuance counts in self-hosted getBillingSummary (QA-001)", async () => {
    prisma.issuedCredential.count = vi
      .fn()
      .mockImplementation((args?: { where?: { isTest?: boolean; issuedAt?: { gte?: Date } } }) => {
        if (args?.where?.isTest === true) {
          return Promise.resolve(3);
        }
        if (args?.where?.isTest === false && args.where.issuedAt?.gte) {
          const ageDays = (Date.now() - args.where.issuedAt.gte.getTime()) / 86_400_000;
          return Promise.resolve(ageDays > 100 ? 42 : 7);
        }
        // activeHosted count (no isTest / issuedAt filter)
        return Promise.resolve(50);
      });

    const summary = await service.getBillingSummary(orgId);
    expect(summary.mode).toBe("self-hosted");
    expect(summary.usage.monthlyIssued).toBe(7);
    expect(summary.usage.annualIssued).toBe(42);
    expect(summary.usage.testCredentialsMonthly).toBe(3);
    expect(summary.usage.activeHosted).toBe(50);
  });

  it("enforces quotas, rolling 30d window rollover, grace_buffer math (no extraCredits inflation), and post-commit alerts (AC-4, AC-5)", async () => {
    process.env.BILLING_ENABLED = "true";

    // Batch of 300 on free (monthlyIssued cap 250) -> 402 PlanLimitExceededException with upgradeUrl
    try {
      await service.assertPlanLimit(orgId, "credentials", 300);
      expect.unreachable("Should have thrown PlanLimitExceededException");
    } catch (err) {
      expect(err).toBeInstanceOf(PlanLimitExceededException);
      expect((err as PlanLimitExceededException).getResponse()).toEqual({
        statusCode: 402,
        code: "PLAN_LIMIT_EXCEEDED",
        message: "Organization plan limit exceeded for monthlyIssued.",
        metric: "monthlyIssued",
        planKey: "free",
        currentUsage: 0,
        requestedDelta: 300,
        effectiveLimit: 250,
        upgradeUrl: "/billing",
      });
    }

    // Active hosted + in-flight batch cap on free (cap 1000)
    prisma.issuedCredential.count.mockResolvedValueOnce(950);
    prisma.issuanceBatch.findMany.mockResolvedValueOnce([
      { totalCount: 100, processedCount: 40, failedCount: 10 },
    ]);
    await expect(service.assertPlanLimit(orgId, "credentials", 1)).rejects.toMatchObject({
      response: expect.objectContaining({
        metric: "activeHosted",
        currentUsage: 1000,
        effectiveLimit: 1000,
      }),
    });

    // Rolling 30-day read helper returns 0 when billingPeriodEnd has elapsed
    const expiredMonthOrg = {
      ...baseOrg,
      periodCredentialsIssued: 250,
      billingPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
      billingPeriodEnd: new Date("2026-11-01T00:00:00.000Z"),
    };
    expect(
      service.getEffectiveMonthlyIssued(expiredMonthOrg, new Date("2026-11-15T00:00:00.000Z")),
    ).toBe(0);

    // grace_buffer math on starter: monthlyIssued=2500, gracePercent=10, extraCredits=500
    // softLimit = 2500 + 500 = 3000; hardCeiling = Math.ceil(2500 * 1.1) + 500 = 2750 + 500 = 3250 (NOT 3300!)
    const starterGraceOrg = {
      ...baseOrg,
      planKey: "starter",
      extraCredits: 500,
      periodCredentialsIssued: 3000,
      annualCredentialsIssued: 3000,
      stripeCustomerId: "cus_starter_1",
      stripeSubscriptionId: "sub_starter_1",
    };

    // Exceeding hardCeiling (3000 + 251 = 3251 > 3250) -> 402
    orgRepo.findBillingById.mockResolvedValueOnce(starterGraceOrg);
    await expect(service.assertPlanLimit(orgId, "credentials", 251)).rejects.toMatchObject({
      response: expect.objectContaining({
        metric: "monthlyIssued",
        effectiveLimit: 3250,
      }),
    });

    // Entering grace buffer (3000 + 100 = 3100 <= 3250) succeeds and returns graceAlert payload
    txMock.organization.update.mockResolvedValueOnce(starterGraceOrg);
    const reserveRes = await service.reserveCredentialsQuota(txMock as never, orgId, 100, "b:1");
    expect(reserveRes.meterQueued).toBe(false);
    expect(reserveRes.graceAlert).toEqual({
      organizationId: orgId,
      organizationName: "Acme Corp",
      planKey: "starter",
      metric: "monthlyIssued",
      currentUsage: 3100,
      softLimit: 3000,
      hardCeiling: 3250,
    });
    // Post-commit flush emits audit log + owner email strictly outside DB lock
    await service.flushPostCommitReservationEffects(reserveRes);
    expect(auditLogService.recordBestEffort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgId,
        action: AUDIT_ACTIONS.BILLING_QUOTA_GRACE_ENTERED,
      }),
    );
    expect(emailService.send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "owner@acme.test",
      }),
    );

    // Grace buffer NEVER applies to structural axes like customDomains (cap 1 on starter)
    orgRepo.findBillingById.mockResolvedValueOnce(starterGraceOrg);
    customDomainRepo.countActiveInOrg.mockResolvedValueOnce(1);
    await expect(service.assertPlanLimit(orgId, "customDomains", 1)).rejects.toMatchObject({
      response: expect.objectContaining({
        metric: "customDomains",
        effectiveLimit: 1,
      }),
    });
  });

  it("enforces Cloud entitlements (402 PLAN_ENTITLEMENT_REQUIRED) and respects planOverridesJson & manual trials (AC-6, AC-7)", async () => {
    process.env.BILLING_ENABLED = "true";

    // Free plan disables hideCredifyBranding, customEmail, sso, walletPasses, lms, mcp
    await expect(service.assertEntitlement(orgId, "hideCredifyBranding")).rejects.toBeInstanceOf(
      PlanEntitlementRequiredException,
    );
    await expect(service.assertEntitlement(orgId, "mcp")).rejects.toMatchObject({
      response: expect.objectContaining({
        statusCode: 402,
        code: "PLAN_ENTITLEMENT_REQUIRED",
        entitlement: "mcp",
        planKey: "free",
        upgradeUrl: "/billing",
      }),
    });

    // Active trial on starter unlocks starter entitlements & quotas
    const trialingOrg = {
      ...baseOrg,
      planKey: "free",
      trialEndsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      planOverridesJson: {
        trialPlanKey: "starter",
        entitlements: { sso: true },
        quotas: { customDomains: 4 },
      },
    };
    orgRepo.findBillingById.mockResolvedValue(trialingOrg);
    const effective = await service.resolveEffectivePlan(orgId);
    expect(effective.isTrialActive).toBe(true);
    expect(effective.trialPlanKey).toBe("starter");
    expect(effective.entitlements.hideCredifyBranding).toBe(true);
    expect(effective.entitlements.sso).toBe(true);
    expect(effective.quotas.customDomains).toBe(4);
    expect(effective.quotas.monthlyIssued).toBe(2500);
  });

  it("enforces Stripe checkout rules: hidden/contact_sales blocked, hasHadSubscription trial guard, and credit pack checkout (AC-3, AC-4)", async () => {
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

    // Hidden plan and contact_sales plan reject self-serve checkout with 400 PLAN_NOT_SELF_SERVE
    await expect(
      service.createCheckoutSession(orgId, { planKey: "legacy_founder" }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "PLAN_NOT_SELF_SERVE" }),
    });
    await expect(
      service.createCheckoutSession(orgId, { planKey: "enterprise" }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "PLAN_NOT_SELF_SERVE" }),
    });

    // Hidden credit pack rejects with 400 CREDIT_PACK_NOT_SELF_SERVE
    await expect(
      service.createCreditPackCheckoutSession(orgId, { creditPackKey: "pack_hidden" }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "CREDIT_PACK_NOT_SELF_SERVE" }),
    });

    // Open redirect rejected
    await expect(
      service.createCheckoutSession(orgId, {
        planKey: "starter",
        priceKey: "monthly",
        successPath: "//evil.example.com",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // First-time buyer (hasHadSubscription=false, even if stripeCustomerId exists from Credit Pack!) gets trialDays=14
    orgRepo.findBillingById.mockResolvedValueOnce({
      ...baseOrg,
      stripeCustomerId: "cus_credit_pack_only",
      hasHadSubscription: false,
    });
    await service.createCheckoutSession(orgId, {
      planKey: "starter",
      priceKey: "annual",
      successPath: "/billing?checkout=success",
    });
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        customer: "cus_credit_pack_only",
        allow_promotion_codes: true,
        line_items: [{ price: "price_catalog_starter_yr", quantity: 1 }],
        subscription_data: expect.objectContaining({
          trial_period_days: 14,
          metadata: expect.objectContaining({ organizationId: orgId, planKey: "starter" }),
        }),
      }),
    );

    // Returning canceled customer (hasHadSubscription=true) does NOT receive trial_period_days
    createSessionMock.mockClear();
    orgRepo.findBillingById.mockResolvedValueOnce({
      ...baseOrg,
      stripeCustomerId: "cus_prior_sub",
      hasHadSubscription: true,
    });
    await service.createCheckoutSession(orgId, {
      planKey: "starter",
      priceKey: "monthly",
    });
    const lastSubCall = createSessionMock.mock.calls[0]?.[0] as {
      subscription_data?: Record<string, unknown>;
    };
    expect(lastSubCall.subscription_data?.trial_period_days).toBeUndefined();

    // Credit pack checkout uses mode: "payment" + allow_promotion_codes: true
    createSessionMock.mockClear();
    await service.createCreditPackCheckoutSession(orgId, {
      creditPackKey: "pack_500",
    });
    expect(createSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        allow_promotion_codes: true,
        line_items: [{ price: "price_pack_500", quantity: 1 }],
        metadata: expect.objectContaining({
          checkoutKind: "credit_pack",
          organizationId: orgId,
          creditPackKey: "pack_500",
          credits: "500",
        }),
      }),
    );
  });

  it("handles Stripe webhooks idempotently: credit pack session dedup, hidden plan renewal, interval-aware period mapping, and no-throw discipline (AC-3, AC-4)", async () => {
    process.env.BILLING_ENABLED = "true";

    const signPayload = (payload: string): string => {
      const ts = Math.floor(Date.now() / 1000);
      const v1 = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${ts}.${payload}`)
        .digest("hex");
      return `t=${ts},v1=${v1}`;
    };

    // 1) Hidden grandfathered plan renews cleanly via price ID lookup
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planKey: "free",
      stripeCustomerId: "cus_legacy",
    });
    const legacySubPayload = JSON.stringify({
      id: "evt_legacy_sub_1",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_legacy_1",
          customer: "cus_legacy",
          status: "active",
          current_period_start: 1793491200,
          current_period_end: 1796083200,
          items: { data: [{ price: { id: "price_legacy_founder_mo" } }] },
          metadata: { organizationId: orgId },
        },
      },
    });
    const legacyRes = await service.handleStripeWebhook(
      Buffer.from(legacySubPayload),
      signPayload(legacySubPayload),
    );
    expect(legacyRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          planKey: "legacy_founder",
          billingInterval: "month",
          hasHadSubscription: true,
        }),
      }),
    );

    // 2) Annual subscription maps Stripe cycle strictly to annualPeriodStart/End, NOT billingPeriodStart/End
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planKey: "free",
      stripeCustomerId: "cus_yr",
    });
    const annualSubPayload = JSON.stringify({
      id: "evt_annual_sub_1",
      object: "event",
      type: "customer.subscription.created",
      data: {
        object: {
          id: "sub_yr_1",
          customer: "cus_yr",
          status: "active",
          current_period_start: 1767225600,
          current_period_end: 1798761600,
          items: { data: [{ price: { id: "price_catalog_starter_yr" } }] },
          metadata: { organizationId: orgId },
        },
      },
    });
    await service.handleStripeWebhook(Buffer.from(annualSubPayload), signPayload(annualSubPayload));
    const annualUpdateData = txMock.organization.update.mock.calls[0]?.[0]?.data as Record<
      string,
      unknown
    >;
    expect(annualUpdateData.planKey).toBe("starter");
    expect(annualUpdateData.billingInterval).toBe("year");
    expect(annualUpdateData.annualPeriodStart).toEqual(new Date(1767225600 * 1000));
    expect(annualUpdateData.annualPeriodEnd).toEqual(new Date(1798761600 * 1000));
    expect(annualUpdateData.billingPeriodStart).toBeUndefined();
    expect(annualUpdateData.billingPeriodEnd).toBeUndefined();

    // 3) Subscription cancellation preserves existing billingPeriodStart/End while clearing subscription & interval
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planKey: "starter",
      billingInterval: "month",
      stripeCustomerId: "cus_cancel",
      stripeSubscriptionId: "sub_cancel_1",
    });
    const canceledPayload = JSON.stringify({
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
    await service.handleStripeWebhook(Buffer.from(canceledPayload), signPayload(canceledPayload));
    const cancelData = txMock.organization.update.mock.calls[0]?.[0]?.data as Record<
      string,
      unknown
    >;
    expect(cancelData.planKey).toBe("free");
    expect(cancelData.stripeSubscriptionId).toBeNull();
    expect(cancelData.billingInterval).toBeNull();
    expect(cancelData.billingPeriodStart).toEqual(baseOrg.billingPeriodStart);
    expect(cancelData.billingPeriodEnd).toEqual(baseOrg.billingPeriodEnd);

    // 4) Credit pack paid via checkout.session.completed increments extraCredits and records session dedup key
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({ ...baseOrg });
    const packPayload = JSON.stringify({
      id: "evt_pack_paid_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_pack_session_1",
          mode: "payment",
          payment_status: "paid",
          client_reference_id: orgId,
          customer: "cus_pack_buyer",
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: orgId,
            creditPackKey: "pack_500",
            credits: "500",
          },
        },
      },
    });
    const packRes = await service.handleStripeWebhook(
      Buffer.from(packPayload),
      signPayload(packPayload),
    );
    expect(packRes).toEqual({ httpStatus: 200, body: { received: true } });
    expect(txMock.billingWebhookEvent.createMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            stripeEventId: "credit_pack_session:cs_pack_session_1",
          }),
        ],
        skipDuplicates: true,
      }),
    );
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: orgId },
        data: expect.objectContaining({
          extraCredits: { increment: 500 },
          stripeCustomerId: "cus_pack_buyer",
        }),
      }),
    );
    // Notice credit pack purchase never flips hasHadSubscription!
    const packUpdateData = txMock.organization.update.mock.calls[0]?.[0]?.data as Record<
      string,
      unknown
    >;
    expect(packUpdateData.hasHadSubscription).toBeUndefined();

    // 5) Unresolvable org returns 200 failed without throwing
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
  });

  it("allows stripe_metered burst overage per-plan without legacy global flag and flushes/snapshots cleanly", async () => {
    process.env.BILLING_ENABLED = "true";

    const growthOrg = {
      ...baseOrg,
      planKey: "growth",
      periodCredentialsIssued: 15_000,
      annualCredentialsIssued: 150_000,
      stripeCustomerId: "cus_burst_1",
      stripeSubscriptionId: "sub_burst_1",
    };
    orgRepo.findBillingById.mockResolvedValueOnce(growthOrg);
    await expect(service.assertPlanLimit(orgId, "credentials", 50)).resolves.toBeUndefined();

    txMock.organization.update.mockResolvedValueOnce(growthOrg);
    const res = await service.reserveCredentialsQuota(
      txMock as never,
      orgId,
      50,
      "batch:grad-2026",
    );
    expect(res).toEqual({ meterQueued: true, graceAlert: null });
    expect(txMock.billingMeterDelivery.create).toHaveBeenCalledTimes(1);

    // Flush reports to Stripe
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
  });

  it("loads v2 catalog from BILLING_PLANS_FILE, hot-reloads, hides hidden plans & stripePriceIds, and rejects missing/duplicate config (AC-2, AC-3)", async () => {
    process.env.BILLING_ENABLED = "true";

    const summary = await service.getBillingSummary(orgId);
    expect(summary.availablePlans.map((p) => p.key)).toEqual([
      "free",
      "starter",
      "growth",
      "enterprise",
    ]);
    expect(summary.availablePlans.find((p) => p.key === "legacy_founder")).toBeUndefined();
    expect(summary.availableCreditPacks.map((p) => p.key)).toEqual(["pack_500"]);
    for (const plan of summary.availablePlans) {
      for (const price of plan.prices) {
        expect(price).not.toHaveProperty("stripePriceId");
      }
    }

    // Fail closed when neither BILLING_PLANS_JSON nor BILLING_PLANS_FILE is configured
    delete process.env.BILLING_PLANS_JSON;
    delete process.env.BILLING_PLANS_FILE;
    expect(() => stripeProvider.getCatalog()).toThrow(
      /BILLING_PLANS_JSON or BILLING_PLANS_FILE is required/,
    );

    const dir = mkdtempSync(join(tmpdir(), "credify-billing-catalog-v2-"));
    const catalogFile = join(dir, "plans.json");
    try {
      const initialCatalog = structuredClone(TEST_BILLING_CATALOG_V2);
      initialCatalog.plans.free!.quotas!.monthlyIssued = 42;
      writeFileSync(catalogFile, JSON.stringify(initialCatalog), "utf8");
      process.env.BILLING_PLANS_FILE = catalogFile;

      expect(stripeProvider.getPlan("free")?.quotas?.monthlyIssued).toBe(42);

      // Hot-reload on update
      const updatedCatalog = structuredClone(initialCatalog);
      updatedCatalog.plans.free!.quotas!.monthlyIssued = 1234;
      updatedCatalog.plans.starter!.label = "Custom Campus";
      writeFileSync(catalogFile, JSON.stringify(updatedCatalog, null, 2), "utf8");

      expect(stripeProvider.getPlan("free")?.quotas?.monthlyIssued).toBe(1234);
      expect(stripeProvider.getPublicPlanCatalog().find((p) => p.key === "starter")?.label).toBe(
        "Custom Campus",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws NotFoundException when organization does not exist in Cloud mode", async () => {
    process.env.BILLING_ENABLED = "true";
    orgRepo.findBillingById.mockResolvedValueOnce(null);
    await expect(service.assertPlanLimit(orgId, "workspaces", 1)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it("computes exact integer grace_buffer hard ceilings (no IEEE-754 off-by-one) and enforces 24h alert cooldown (F034 Mode B)", async () => {
    process.env.BILLING_ENABLED = "true";
    const catalog = structuredClone(TEST_BILLING_CATALOG_V2);
    for (const [baseLimit, expectedCeiling] of [
      [50, 55],
      [100, 110],
      [200, 220],
    ] as const) {
      catalog.plans.starter!.quotas!.monthlyIssued = baseLimit;
      catalog.plans.starter!.overage = { mode: "grace_buffer", gracePercent: 10 };
      process.env.BILLING_PLANS_JSON = JSON.stringify(catalog);

      // Issuing up to exact ceiling succeeds
      const orgAtCeilingMinusOne = {
        ...baseOrg,
        planKey: "starter",
        periodCredentialsIssued: expectedCeiling - 1,
        annualCredentialsIssued: expectedCeiling - 1,
        quotaGraceAlertedAt: null,
      };
      txMock.organization.update.mockResolvedValueOnce(orgAtCeilingMinusOne);
      const okRes = await service.reserveCredentialsQuota(
        txMock as never,
        orgId,
        1,
        `ok-${baseLimit}`,
      );
      expect(okRes.meterQueued).toBe(false);
      expect(okRes.graceAlert).toMatchObject({
        metric: "monthlyIssued",
        softLimit: baseLimit,
        hardCeiling: expectedCeiling,
        currentUsage: expectedCeiling,
      });

      // Exceeding exact ceiling by 1 fails closed with 402 (never baseLimit+1 due to float 50*1.1=55.00000000000001)
      const orgAtCeiling = {
        ...baseOrg,
        planKey: "starter",
        periodCredentialsIssued: expectedCeiling,
        annualCredentialsIssued: expectedCeiling,
      };
      txMock.organization.update.mockResolvedValueOnce(orgAtCeiling);
      await expect(
        service.reserveCredentialsQuota(txMock as never, orgId, 1, `over-${baseLimit}`),
      ).rejects.toBeInstanceOf(PlanLimitExceededException);
    }

    // 24h cooldown suppresses repeat grace alerts when quotaGraceAlertedAt is recent
    catalog.plans.starter!.quotas!.monthlyIssued = 100;
    process.env.BILLING_PLANS_JSON = JSON.stringify(catalog);
    const recentlyAlertedOrg = {
      ...baseOrg,
      planKey: "starter",
      periodCredentialsIssued: 102,
      annualCredentialsIssued: 102,
      quotaGraceAlertedAt: new Date(Date.now() - 2 * 60 * 60 * 1000), // 2h ago (< 24h)
    };
    txMock.organization.update.mockResolvedValueOnce(recentlyAlertedOrg);
    const suppressed = await service.reserveCredentialsQuota(
      txMock as never,
      orgId,
      1,
      "cooldown-1",
    );
    expect(suppressed.graceAlert).toBeNull();
  });

  it("requires active stripeSubscriptionId before emitting metered overage outbox or snapshots, clears stale trialEndsAt on override reset, and fails closed on missing credit pack sessionId / null intervals", async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.STRIPE_WEBHOOK_SECRET = "stripe-unit-webhook-secret-f034";
    const signPayload = (body: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const sig = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${ts}.${body}`)
        .digest("hex");
      return `t=${ts},v1=${sig}`;
    };

    // 1) Manual trial on a stripe_metered plan without stripeSubscriptionId must NOT queue meter delivery
    const trialNoSubOrg = {
      ...baseOrg,
      planKey: "free",
      stripeCustomerId: "cus_old_canceled",
      stripeSubscriptionId: null,
      trialEndsAt: new Date(Date.now() + 7 * 86_400_000),
      planOverridesJson: { trialPlanKey: "growth" },
      periodCredentialsIssued: 1,
      annualCredentialsIssued: 1,
    };
    txMock.organization.update.mockResolvedValueOnce(trialNoSubOrg);
    const trialRes = await service.reserveCredentialsQuota(txMock as never, orgId, 1, "trial-1");
    expect(trialRes.meterQueued).toBe(false);
    expect(txMock.billingMeterDelivery.create).not.toHaveBeenCalled();

    // Active hosted snapshot filters out orgs without active subscriptions
    prisma.organization.findMany.mockResolvedValueOnce([]);
    const snapRes = await service.snapshotActiveHostedCredentialsMeter("2026-12-23T14");
    expect(snapRes).toEqual({ billingEnabled: true, snapshotsQueued: 0 });
    expect(prisma.organization.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          stripeCustomerId: { not: null },
          stripeSubscriptionId: { not: null },
        }),
      }),
    );

    // 2) Clearing overrides clears stale trialEndsAt and getBillingSummary hides inactive trialEndsAt
    orgRepo.findBillingById.mockResolvedValueOnce({
      ...baseOrg,
      trialEndsAt: new Date(Date.now() + 5 * 86_400_000),
      planOverridesJson: null,
    });
    const staleSummary = await service.getBillingSummary(orgId);
    expect(staleSummary.trialEndsAt).toBeNull();

    orgRepo.findBillingById
      .mockResolvedValueOnce(trialNoSubOrg)
      .mockResolvedValueOnce({ ...baseOrg, trialEndsAt: null, planOverridesJson: null });
    txMock.organization.update.mockClear();
    await service.adminSetOrganizationOverrides(orgId, null);
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ trialEndsAt: null }),
      }),
    );

    // 3) Credit pack webhook missing sessionId fails closed without granting extraCredits
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({ ...baseOrg });
    const missingSessionPayload = JSON.stringify({
      id: "evt_pack_no_session",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "payment",
          payment_status: "paid",
          client_reference_id: orgId,
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: orgId,
            creditPackKey: "pack_500",
            credits: "500",
          },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(missingSessionPayload),
      signPayload(missingSessionPayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 4) Annual invoice.paid renewal resets annualCredentialsIssued & settles extraCredits ONLY when monthlyIssued === null
    const annualCatalog = structuredClone(TEST_BILLING_CATALOG_V2);
    annualCatalog.plans.starter!.quotas!.monthlyIssued = null;
    annualCatalog.plans.starter!.quotas!.annualIssued = 1000;
    process.env.BILLING_PLANS_JSON = JSON.stringify(annualCatalog);

    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planKey: "starter",
      billingInterval: "year",
      annualCredentialsIssued: 1200,
      extraCredits: 500,
      stripeCustomerId: "cus_annual_1",
      stripeSubscriptionId: "sub_annual_1",
    });
    const annualInvoicePayload = JSON.stringify({
      id: "evt_annual_inv_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_annual_1",
          subscription: "sub_annual_1",
          billing_reason: "subscription_cycle",
          lines: {
            data: [
              {
                price: { id: "price_catalog_starter_yr", recurring: { interval: "year" } },
                period: { start: 1_800_000_000, end: 1_831_536_000 },
              },
            ],
          },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(annualInvoicePayload),
      signPayload(annualInvoicePayload),
    );
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          annualCredentialsIssued: 0,
          extraCredits: 300,
        }),
      }),
    );

    // 5) invoice.paid with unknown/null interval does not fall through to monthly reset
    txMock.organization.update.mockClear();
    txMock.organization.findFirst.mockResolvedValueOnce({
      ...baseOrg,
      planKey: "starter",
      billingInterval: null,
      periodCredentialsIssued: 45,
      stripeCustomerId: "cus_null_interval",
      stripeSubscriptionId: "sub_null_interval",
    });
    const unknownIntervalPayload = JSON.stringify({
      id: "evt_unknown_int_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_null_interval",
          subscription: "sub_null_interval",
          billing_reason: "subscription_cycle",
          lines: { data: [] },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(unknownIntervalPayload),
      signPayload(unknownIntervalPayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();
  });

  it("blocks duplicate subscription checkout with 409 and deep-links plan changes via Stripe Portal subscription_update_confirm with graceful fallback (QA-009)", async () => {
    process.env.BILLING_ENABLED = "true";

    const subsRetrieve = vi.fn().mockResolvedValue({
      id: "sub_active_growth",
      items: {
        data: [
          {
            id: "si_metered_1",
            quantity: 1,
            price: { recurring: { usage_type: "metered" } },
          },
          {
            id: "si_licensed_primary",
            quantity: 1,
            price: { recurring: { usage_type: "licensed" } },
          },
        ],
      },
    });
    const portalCreate = vi.fn().mockResolvedValue({
      url: "https://billing.stripe.com/p/session/confirm_123",
    });
    const checkoutCreate = vi.fn();

    stripeProvider.setClientForTesting({
      checkout: { sessions: { create: checkoutCreate } },
      subscriptions: { retrieve: subsRetrieve },
      billingPortal: { sessions: { create: portalCreate } },
    } as never);

    orgRepo.findBillingById.mockResolvedValue({
      ...baseOrg,
      planKey: "growth",
      billingInterval: "month",
      hasHadSubscription: true,
      stripeCustomerId: "cus_active_1",
      stripeSubscriptionId: "sub_active_growth",
    });

    // 1) Duplicate subscription checkout MUST throw ConflictException (409 ACTIVE_SUBSCRIPTION_EXISTS)
    await expect(
      service.createCheckoutSession(orgId, { planKey: "starter", priceKey: "monthly" }),
    ).rejects.toThrow(ConflictException);
    expect(checkoutCreate).not.toHaveBeenCalled();

    // 2) Portal session with planKey/priceKey deep-links straight to subscription_update_confirm
    const confirmRes = await service.createPortalSession(orgId, {
      returnPath: "/billing?tab=plans",
      planKey: "starter",
      priceKey: "annual",
      afterCompletionPath: "/billing?portal=updated",
    });
    expect(confirmRes.portalUrl).toBe("https://billing.stripe.com/p/session/confirm_123");
    expect(subsRetrieve).toHaveBeenCalledWith("sub_active_growth");
    expect(portalCreate).toHaveBeenCalledWith({
      customer: "cus_active_1",
      return_url: "https://app.credify.test/billing?tab=plans",
      flow_data: {
        type: "subscription_update_confirm",
        subscription_update_confirm: {
          subscription: "sub_active_growth",
          items: [
            {
              id: "si_licensed_primary",
              price: "price_catalog_starter_yr",
              quantity: 1,
            },
          ],
        },
        after_completion: {
          type: "redirect",
          redirect: { return_url: "https://app.credify.test/billing?portal=updated" },
        },
      },
    });

    // 3) If subscription_update_confirm fails, gracefully fall back to subscription_update
    portalCreate.mockReset();
    portalCreate
      .mockRejectedValueOnce(new Error("Price not configured in portal"))
      .mockResolvedValueOnce({ url: "https://billing.stripe.com/p/session/fallback_update" });

    const fallbackRes = await service.createPortalSession(orgId, {
      returnPath: "/billing?tab=plans",
      planKey: "starter",
      priceKey: "monthly",
    });
    expect(fallbackRes.portalUrl).toBe("https://billing.stripe.com/p/session/fallback_update");
    expect(portalCreate).toHaveBeenNthCalledWith(2, {
      customer: "cus_active_1",
      return_url: "https://app.credify.test/billing?tab=plans",
      flow_data: {
        type: "subscription_update",
        subscription_update: {
          subscription: "sub_active_growth",
        },
        after_completion: {
          type: "redirect",
          redirect: { return_url: "https://app.credify.test/billing?portal=updated" },
        },
      },
    });

    // 4) Passing planKey when org has no active subscription throws BadRequestException
    orgRepo.findBillingById.mockResolvedValueOnce({
      ...baseOrg,
      stripeCustomerId: "cus_active_1",
      stripeSubscriptionId: null,
    });
    await expect(
      service.createPortalSession(orgId, { planKey: "starter", priceKey: "monthly" }),
    ).rejects.toThrow(BadRequestException);
  });

  it("ignores foreign/stale subscription webhooks so canceling or renewing a duplicate subscription never overwrites or wipes the active paid plan (QA-010)", async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.STRIPE_WEBHOOK_SECRET = "stripe-unit-webhook-secret-qa010";
    const signPayload = (body: string) => {
      const ts = Math.floor(Date.now() / 1000);
      const sig = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${ts}.${body}`)
        .digest("hex");
      return `t=${ts},v1=${sig}`;
    };

    const activeOrg = {
      ...baseOrg,
      planKey: "growth",
      billingInterval: "month",
      hasHadSubscription: true,
      stripeCustomerId: "cus_dup_1",
      stripeSubscriptionId: "sub_primary_growth",
    };

    // 1) Foreign customer.subscription.deleted -> MUST NOT downgrade active org to free
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const foreignDeletePayload = JSON.stringify({
      id: "evt_foreign_del_1",
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_stale_starter",
          customer: "cus_dup_1",
          status: "canceled",
          metadata: { organizationId: orgId, planKey: "starter" },
        },
      },
    });
    const delRes = await service.handleStripeWebhook(
      Buffer.from(foreignDeletePayload),
      signPayload(foreignDeletePayload),
    );
    expect(delRes.httpStatus).toBe(200);
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 2) Foreign customer.subscription.updated (canceled) -> MUST NOT wipe active org
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const foreignCancelPayload = JSON.stringify({
      id: "evt_foreign_cancel_1",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_stale_starter",
          customer: "cus_dup_1",
          status: "canceled",
          metadata: { organizationId: orgId, planKey: "starter" },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(foreignCancelPayload),
      signPayload(foreignCancelPayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 3) Foreign customer.subscription.updated (active renewal of duplicate Starter) -> MUST NOT overwrite Growth
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const foreignActivePayload = JSON.stringify({
      id: "evt_foreign_active_1",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_stale_starter",
          customer: "cus_dup_1",
          status: "active",
          metadata: { organizationId: orgId, planKey: "starter" },
          items: {
            data: [{ price: { id: "price_catalog_starter_mo", recurring: { interval: "month" } } }],
          },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(foreignActivePayload),
      signPayload(foreignActivePayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 4) Foreign checkout.session.completed (recurring) -> MUST NOT hijack active subscription
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const foreignCheckoutPayload = JSON.stringify({
      id: "evt_foreign_chk_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_foreign_1",
          mode: "subscription",
          payment_status: "paid",
          customer: "cus_dup_1",
          subscription: "sub_stale_starter",
          metadata: { organizationId: orgId, planKey: "starter", billingInterval: "month" },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(foreignCheckoutPayload),
      signPayload(foreignCheckoutPayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 5) Foreign invoice.paid -> MUST NOT reset counters for active subscription
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const foreignInvoicePayload = JSON.stringify({
      id: "evt_foreign_inv_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_dup_1",
          subscription: "sub_stale_starter",
          billing_reason: "subscription_cycle",
          lines: {
            data: [
              {
                price: { id: "price_catalog_starter_mo", recurring: { interval: "month" } },
                period: { start: 1_800_000_000, end: 1_802_592_000 },
              },
            ],
          },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(foreignInvoicePayload),
      signPayload(foreignInvoicePayload),
    );
    expect(txMock.organization.update).not.toHaveBeenCalled();

    // 6) Matching primary subscription deletion still resets org cleanly to default plan
    txMock.organization.findFirst.mockResolvedValueOnce(activeOrg);
    const matchingDeletePayload = JSON.stringify({
      id: "evt_match_del_1",
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_primary_growth",
          customer: "cus_dup_1",
          status: "canceled",
          metadata: { organizationId: orgId, planKey: "growth" },
        },
      },
    });
    await service.handleStripeWebhook(
      Buffer.from(matchingDeletePayload),
      signPayload(matchingDeletePayload),
    );
    expect(txMock.organization.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          planKey: "free",
          stripeSubscriptionId: null,
        }),
      }),
    );
  });
});
