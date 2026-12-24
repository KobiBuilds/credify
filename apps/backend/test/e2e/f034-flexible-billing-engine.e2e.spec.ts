import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AUDIT_ACTIONS, type BillingCatalogV2 } from "@credify/helpers";
import {
  BillingService,
  PrismaService,
  RolesService,
  StripeMeteredProvider,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

const F034_E2E_CATALOG: BillingCatalogV2 = {
  schemaVersion: 2,
  defaultPlanKey: "free",
  plans: {
    free: {
      key: "free",
      label: "Sandbox",
      summary: "Free tier with strict Cloud entitlements.",
      visibility: "public",
      sortOrder: 0,
      quotas: {
        monthlyIssued: 10,
        annualIssued: 100,
        activeHosted: 100,
        designs: 2,
        workspaces: 2,
        members: 5,
        customDomains: 1,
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
    pro_grace: {
      key: "pro_grace",
      label: "Pro Grace",
      summary: "Pro plan with 10% grace buffer and 14-day trial.",
      visibility: "public",
      sortOrder: 10,
      badge: "Most Popular",
      trialDays: 14,
      allowPromoCodes: true,
      prices: {
        monthly: {
          stripePriceId: "price_f034_pro_mo",
          priceLabel: "$49 / mo",
          interval: "month",
        },
        annual: {
          stripePriceId: "price_f034_pro_yr",
          priceLabel: "$490 / yr",
          interval: "year",
        },
      },
      quotas: {
        monthlyIssued: 10,
        annualIssued: 100,
        activeHosted: 100,
        designs: 10,
        workspaces: 5,
        members: 10,
        customDomains: 1,
      },
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "grace_buffer", gracePercent: 10 },
    },
    legacy_founder: {
      key: "legacy_founder",
      label: "Legacy Founder",
      summary: "Grandfathered hidden cohort.",
      visibility: "hidden",
      sortOrder: 5,
      prices: {
        monthly: {
          stripePriceId: "price_f034_legacy_mo",
          priceLabel: "$19 / mo",
          interval: "month",
        },
      },
      quotas: {
        monthlyIssued: 500,
      },
      overage: { mode: "hard_block" },
    },
    edu_cohort_q4: {
      key: "edu_cohort_q4",
      label: "Edu Cohort Q4",
      summary: "Contact-sales custom university cohort.",
      visibility: "contact_sales",
      sortOrder: 30,
      contactUrl: "https://credify.example.com/edu-sales",
      quotas: {
        monthlyIssued: null,
        annualIssued: 50_000,
      },
      overage: { mode: "hard_block" },
    },
  },
  creditPacks: {
    pack_5: {
      key: "pack_5",
      label: "5 Credit Boost",
      summary: "Small one-time issuance top-up.",
      credits: 5,
      priceLabel: "$5 one-time",
      stripePriceId: "price_f034_pack_5",
      visibility: "public",
      sortOrder: 10,
    },
    pack_vip_hidden: {
      key: "pack_vip_hidden",
      label: "VIP Private Pack",
      summary: "Hidden credit pack.",
      credits: 50,
      priceLabel: "$20 one-time",
      stripePriceId: "price_f034_pack_hidden",
      visibility: "hidden",
      sortOrder: 20,
    },
  },
};

describe("F034 Experiment-Ready Flexible Billing Engine Live E2E (PostgreSQL 18.7 + Redis 8)", () => {
  const originalEnv = { ...process.env };
  const stripeWebhookSecret = `whsec_${randomBytes(16).toString("hex")}`;

  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let billingService: BillingService;
  let stripeProvider: StripeMeteredProvider;

  async function resetDbAndRedis() {
    const schema = resolveE2eDatabaseSchema();
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename NOT IN ('_prisma_migrations', 'roles')`,
    );
    if (tables.length > 0) {
      const quoted = tables.map((t) => `"${schema}"."${t.tablename}"`).join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  }

  function signStripeWebhook(payload: string): string {
    const ts = Math.floor(Date.now() / 1000);
    const sig = createHmac("sha256", stripeWebhookSecret)
      .update(`${ts}.${payload}`, "utf8")
      .digest("hex");
    return `t=${ts},v1=${sig}`;
  }

  async function postStripeWebhook(eventObj: Record<string, unknown>) {
    const rawBody = JSON.stringify(eventObj);
    const res = await fetch(`${live.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "stripe-signature": signStripeWebhook(rawBody),
      },
      body: rawBody,
    });
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  }

  async function bootstrapOwner(email: string, slug: string) {
    const regRes = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "F034 Owner",
        email,
        password: "SuperSecretPassword123!",
      }),
    });
    expect(regRes.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const { accessToken } = (await regRes.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      "x-credify-org": orgBody.organization.id,
      "x-credify-workspace": orgBody.defaultWorkspace.id,
    };

    return {
      accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
      headers,
    };
  }

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify(F034_E2E_CATALOG);
    delete process.env.BILLING_PLANS_FILE;
    process.env.STRIPE_SECRET_KEY = "stripe-f034-e2e-dummy-key";
    process.env.STRIPE_WEBHOOK_SECRET = stripeWebhookSecret;
    process.env.FRONTEND_URL = "https://app.credify.test";

    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    billingService = live.app.get(BillingService);
    stripeProvider = live.app.get(StripeMeteredProvider);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify(F034_E2E_CATALOG);
    stripeProvider.setClientForTesting(null);
    await resetDbAndRedis();
  });

  afterAll(async () => {
    stripeProvider.setClientForTesting(null);
    await live.close();
    process.env = { ...originalEnv };
  });

  it("AC-1, AC-3, AC-4: enforces hidden plans, credit-pack trial preservation, cross-event credit pack dedup, rolling 30d settlement, and activeDesignsCount", async () => {
    const { orgId, headers } = await bootstrapOwner("f034-packs@acme.test", "f034-packs");

    // 1. Summary omits hidden plans & hidden credit packs, strips stripePriceId
    const summaryRes = await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers });
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as {
      planKey: string;
      availablePlans: Array<{ key: string; prices: Array<Record<string, unknown>> }>;
      availableCreditPacks: Array<{ key: string }>;
    };
    expect(summary.planKey).toBe("free");
    expect(summary.availablePlans.map((p) => p.key)).toEqual([
      "free",
      "pro_grace",
      "edu_cohort_q4",
    ]);
    expect(summary.availableCreditPacks.map((p) => p.key)).toEqual(["pack_5"]);
    for (const plan of summary.availablePlans) {
      for (const price of plan.prices) {
        expect(price).not.toHaveProperty("stripePriceId");
      }
    }

    // 2. Hidden & contact_sales plans reject self-serve checkout with 400 PLAN_NOT_SELF_SERVE
    const hiddenCheckout = await fetch(`${live.baseUrl}/api/orgs/current/billing/checkout`, {
      method: "POST",
      headers,
      body: JSON.stringify({ planKey: "legacy_founder" }),
    });
    expect(hiddenCheckout.status).toBe(400);
    expect(((await hiddenCheckout.json()) as { code: string }).code).toBe("PLAN_NOT_SELF_SERVE");

    const salesCheckout = await fetch(`${live.baseUrl}/api/orgs/current/billing/checkout`, {
      method: "POST",
      headers,
      body: JSON.stringify({ planKey: "edu_cohort_q4" }),
    });
    expect(salesCheckout.status).toBe(400);
    expect(((await salesCheckout.json()) as { code: string }).code).toBe("PLAN_NOT_SELF_SERVE");

    // 3. Hidden credit pack rejects with 400 CREDIT_PACK_NOT_SELF_SERVE
    const hiddenPack = await fetch(
      `${live.baseUrl}/api/orgs/current/billing/credit-packs/checkout`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ creditPackKey: "pack_vip_hidden" }),
      },
    );
    expect(hiddenPack.status).toBe(400);
    expect(((await hiddenPack.json()) as { code: string }).code).toBe("CREDIT_PACK_NOT_SELF_SERVE");

    // 4. Public credit pack creates Stripe payment session & webhook adds credits exactly once across completed + async_payment_succeeded
    const createSessionSpy = vi.fn().mockResolvedValue({
      id: "cs_f034_pack_1",
      url: "https://checkout.stripe.com/pay/cs_f034_pack_1",
    });
    stripeProvider.setClientForTesting({
      checkout: { sessions: { create: createSessionSpy } },
    } as never);

    const packCheckout = await fetch(
      `${live.baseUrl}/api/orgs/current/billing/credit-packs/checkout`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ creditPackKey: "pack_5" }),
      },
    );
    expect(packCheckout.status).toBe(201);
    expect(createSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "payment",
        allow_promotion_codes: true,
        line_items: [{ price: "price_f034_pack_5", quantity: 1 }],
      }),
    );

    // Restore default Stripe SDK client so webhook signature verification works cleanly
    stripeProvider.setClientForTesting(null);

    const packCompleted = await postStripeWebhook({
      id: "evt_f034_pack_completed",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_f034_pack_1",
          mode: "payment",
          payment_status: "paid",
          client_reference_id: orgId,
          customer: "cus_pack_buyer_1",
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: orgId,
            creditPackKey: "pack_5",
            credits: "5",
          },
        },
      },
    });
    expect(packCompleted.status).toBe(200);

    // Deliver async_payment_succeeded for SAME session id -> must NOT double-credit!
    const packAsyncDup = await postStripeWebhook({
      id: "evt_f034_pack_async_dup",
      object: "event",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          id: "cs_f034_pack_1",
          mode: "payment",
          payment_status: "paid",
          client_reference_id: orgId,
          customer: "cus_pack_buyer_1",
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: orgId,
            creditPackKey: "pack_5",
            credits: "5",
          },
        },
      },
    });
    expect(packAsyncDup.status).toBe(200);

    const afterPack = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { extraCredits: true, hasHadSubscription: true, stripeCustomerId: true },
    });
    expect(afterPack.extraCredits).toBe(5);
    expect(afterPack.stripeCustomerId).toBe("cus_pack_buyer_1");
    expect(afterPack.hasHadSubscription).toBe(false);

    // 5. Credit-pack buyer STILL gets trialDays=14 on first subscription checkout!
    createSessionSpy.mockClear();
    stripeProvider.setClientForTesting({
      checkout: { sessions: { create: createSessionSpy } },
    } as never);
    const firstSubCheckout = await fetch(`${live.baseUrl}/api/orgs/current/billing/checkout`, {
      method: "POST",
      headers,
      body: JSON.stringify({ planKey: "pro_grace", priceKey: "monthly" }),
    });
    expect(firstSubCheckout.status).toBe(201);
    expect(createSessionSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        subscription_data: expect.objectContaining({ trial_period_days: 14 }),
      }),
    );

    // 6. Hidden legacy_founder subscription renews cleanly via Stripe webhook & sets hasHadSubscription=true
    stripeProvider.setClientForTesting(null);
    const legacyRenew = await postStripeWebhook({
      id: "evt_f034_legacy_sub",
      object: "event",
      type: "customer.subscription.updated",
      data: {
        object: {
          id: "sub_legacy_f034",
          customer: "cus_pack_buyer_1",
          status: "active",
          current_period_start: Math.floor(Date.now() / 1000),
          current_period_end: Math.floor(Date.now() / 1000) + 30 * 86_400,
          items: { data: [{ price: { id: "price_f034_legacy_mo" } }] },
          metadata: { organizationId: orgId },
        },
      },
    });
    expect(legacyRenew.status).toBe(200);

    const legacySummary = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as { planKey: string; isHiddenPlan: boolean; hasHadSubscription: boolean };
    expect(legacySummary.planKey).toBe("legacy_founder");
    expect(legacySummary.isHiddenPlan).toBe(true);
    expect(legacySummary.hasHadSubscription).toBe(true);

    // Cancel subscription -> reverts to free, preserves hasHadSubscription=true so next checkout omits trial_period_days
    const cancelHook = await postStripeWebhook({
      id: "evt_f034_legacy_cancel",
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_legacy_f034",
          customer: "cus_pack_buyer_1",
          metadata: { organizationId: orgId },
        },
      },
    });
    expect(cancelHook.status).toBe(200);

    createSessionSpy.mockClear();
    stripeProvider.setClientForTesting({
      checkout: { sessions: { create: createSessionSpy } },
    } as never);
    const repeatSubCheckout = await fetch(`${live.baseUrl}/api/orgs/current/billing/checkout`, {
      method: "POST",
      headers,
      body: JSON.stringify({ planKey: "pro_grace", priceKey: "annual" }),
    });
    expect(repeatSubCheckout.status).toBe(201);
    const repeatArgs = createSessionSpy.mock.calls[0]?.[0] as {
      subscription_data?: Record<string, unknown>;
    };
    expect(repeatArgs.subscription_data?.trial_period_days).toBeUndefined();
    stripeProvider.setClientForTesting(null);

    // 7. Rolling 30d window: expired billingPeriodEnd on free org settles overflow against extraCredits cleanly
    await prisma.organization.update({
      where: { id: orgId },
      data: {
        planKey: "free",
        extraCredits: 5,
        periodCredentialsIssued: 13, // 3 over base free cap (10) -> should settle 3 credits leaving 2!
        billingPeriodStart: new Date(Date.now() - 45 * 86_400_000),
        billingPeriodEnd: new Date(Date.now() - 15 * 86_400_000),
      },
    });

    const rolledIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Rolled Over Earner",
        recipientEmail: "rolled@acme.test",
        achievementName: "Rolling Window Badge",
        achievementDescription: "Verifies 30d rolling settlement.",
      }),
    });
    expect(rolledIssue.status).toBe(201);

    const postRollOrg = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { periodCredentialsIssued: true, extraCredits: true },
    });
    expect(postRollOrg.periodCredentialsIssued).toBe(1);
    expect(postRollOrg.extraCredits).toBe(2);

    // 8. Designs quota (activeDesignsCount) enforces cap=2 on free and releases on soft-delete
    const designIds: string[] = [];
    for (let i = 1; i <= 2; i += 1) {
      const dRes = await fetch(`${live.baseUrl}/api/designs`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          name: `Design ${i}`,
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
        }),
      });
      expect(dRes.status).toBe(201);
      designIds.push(((await dRes.json()) as { id: string }).id);
    }
    const designBlocked = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Design 3 Blocked",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
      }),
    });
    expect(designBlocked.status).toBe(402);
    expect(((await designBlocked.json()) as { metric: string }).metric).toBe("designs");

    // Delete 1 design -> releases slot so creating another succeeds
    const delDesign = await fetch(`${live.baseUrl}/api/designs/${designIds[0]}`, {
      method: "DELETE",
      headers,
    });
    expect(delDesign.status).toBe(200);

    const designAllowedAgain = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Design 3 Reopened",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
      }),
    });
    expect(designAllowedAgain.status).toBe(201);
  });

  it("AC-5: enforces grace_buffer math (Math.ceil(base*1.1)+extraCredits), dispatches post-commit audit log, blocks past hardCeiling, and keeps structural customDomains hard-capped", async () => {
    const { orgId, headers } = await bootstrapOwner("f034-grace@acme.test", "f034-grace");

    // Put org on pro_grace (monthlyIssued=10, gracePercent=10) with extraCredits=5
    // softLimit = 15, hardCeiling = Math.ceil(10 * 1.1) + 5 = 11 + 5 = 16.
    await prisma.organization.update({
      where: { id: orgId },
      data: {
        planKey: "pro_grace",
        extraCredits: 5,
        periodCredentialsIssued: 15,
        annualCredentialsIssued: 15,
        billingPeriodStart: new Date(Date.now() - 86_400_000),
        billingPeriodEnd: new Date(Date.now() + 29 * 86_400_000),
      },
    });

    // 16th issuance enters grace buffer (succeeds 201) and records billing.quota_grace_entered audit log post-commit
    const graceIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Grace Earner",
        recipientEmail: "grace@acme.test",
        achievementName: "Grace Badge",
        achievementDescription: "Issued inside grace buffer.",
      }),
    });
    expect(graceIssue.status).toBe(201);

    const graceSummary = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as { inGraceBuffer: boolean; overage: { mode: string; gracePercent?: number } };
    expect(graceSummary.inGraceBuffer).toBe(true);
    expect(graceSummary.overage).toEqual({ mode: "grace_buffer", gracePercent: 10 });

    const graceAudit = await prisma.auditLog.findFirst({
      where: { organizationId: orgId, action: AUDIT_ACTIONS.BILLING_QUOTA_GRACE_ENTERED },
      select: { action: true, metadataJson: true },
    });
    expect(graceAudit).not.toBeNull();

    // 17th issuance exceeds hardCeiling (16) -> 402 PLAN_LIMIT_EXCEEDED with upgradeUrl
    const hardBlocked = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Hard Ceiling Earner",
        recipientEmail: "hard@acme.test",
        achievementName: "Hard Blocked",
        achievementDescription: "Past hard ceiling.",
      }),
    });
    expect(hardBlocked.status).toBe(402);
    const hardBody = (await hardBlocked.json()) as {
      code: string;
      metric: string;
      effectiveLimit: number;
      upgradeUrl: string;
    };
    expect(hardBody.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(hardBody.metric).toBe("monthlyIssued");
    expect(hardBody.effectiveLimit).toBe(16);
    expect(hardBody.upgradeUrl).toBe("/billing");

    // Structural customDomains cap=1 is NOT inflated by grace_buffer
    const dom1 = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers,
      body: JSON.stringify({ hostname: "certs1.f034-grace.example" }),
    });
    expect(dom1.status).toBe(201);

    const dom2 = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers,
      body: JSON.stringify({ hostname: "certs2.f034-grace.example" }),
    });
    expect(dom2.status).toBe(402);
    expect(((await dom2.json()) as { metric: string }).metric).toBe("customDomains");
  });

  it("AC-6: enforces all Cloud entitlements (hideCredifyBranding, customEmail, walletPasses 403, lms, mcp 402 outside try/catch) and unlocks all in self-hosted mode", async () => {
    const { orgId, headers } = await bootstrapOwner("f034-ent@acme.test", "f034-ent");

    // Issue 1 credential & create 1 live API key while on free plan
    const credRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Portal Learner",
        recipientEmail: "learner@acme.test",
        achievementName: "Entitlement Check",
        achievementDescription: "Tests portal attribution & walletPasses.",
      }),
    });
    expect(credRes.status).toBe(201);
    const cred = (await credRes.json()) as { id: string; publicCode: string };

    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "MCP Test Key",
        mode: "LIVE",
        scopes: ["credentials:read"],
      }),
    });
    expect(keyRes.status).toBe(201);
    const { rawKey } = (await keyRes.json()) as { rawKey: string };

    // 1. hideCredifyBranding entitlement
    const getBranding = await fetch(`${live.baseUrl}/api/orgs/current/branding`, { headers });
    expect(getBranding.status).toBe(200);
    expect(
      ((await getBranding.json()) as { branding: { canHideCredifyBranding: boolean } }).branding
        .canHideCredifyBranding,
    ).toBe(false);

    const patchBranding = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ hideCredifyBranding: true }),
    });
    expect(patchBranding.status).toBe(402);
    expect(((await patchBranding.json()) as { code: string }).code).toBe(
      "PLAN_ENTITLEMENT_REQUIRED",
    );

    // Even if org previously stored hideCredifyBranding=true before downgrade, portal forces false!
    await prisma.organization.update({
      where: { id: orgId },
      data: { hideCredifyBranding: true },
    });
    const portalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${cred.publicCode}`,
    );
    expect(portalRes.status).toBe(200);
    const portalBody = (await portalRes.json()) as {
      issuer: { hideCredifyBranding: boolean };
      shareActions: Array<{ provider: string }>;
    };
    expect(portalBody.issuer.hideCredifyBranding).toBe(false);
    // 2. walletPasses entitlement = false -> omits apple/google wallet shareActions and returns 403 (never 402!)
    expect(
      portalBody.shareActions.some(
        (a) => a.provider === "apple_wallet" || a.provider === "google_wallet",
      ),
    ).toBe(false);

    const walletApple = await fetch(
      `${live.baseUrl}/api/public/credentials/${cred.publicCode}/wallet/apple`,
    );
    expect(walletApple.status).toBe(403);
    expect(((await walletApple.json()) as { code?: string }).code).toBe(
      "WALLET_PASSES_UNAVAILABLE",
    );

    const walletGoogle = await fetch(
      `${live.baseUrl}/api/public/credentials/${cred.publicCode}/wallet/google`,
      { redirect: "manual" },
    );
    expect(walletGoogle.status).toBe(403);
    expect(((await walletGoogle.json()) as { code?: string }).code).toBe(
      "WALLET_PASSES_UNAVAILABLE",
    );

    // 3. customEmail entitlement = false -> PUT smtp returns 402, GET & revert-default stay 200
    const smtpPut = await fetch(`${live.baseUrl}/api/orgs/current/email-config/smtp`, {
      method: "PUT",
      headers,
      body: JSON.stringify({
        smtpHost: "smtp.acme.test",
        smtpPort: 587,
        smtpSecure: false,
        fromName: "Acme",
        fromAddress: "no-reply@acme.test",
      }),
    });
    expect(smtpPut.status).toBe(402);
    expect(((await smtpPut.json()) as { entitlement: string }).entitlement).toBe("customEmail");

    const emailGet = await fetch(`${live.baseUrl}/api/orgs/current/email-config`, { headers });
    expect(emailGet.status).toBe(200);
    const emailRevert = await fetch(
      `${live.baseUrl}/api/orgs/current/email-config/revert-default`,
      {
        method: "POST",
        headers,
        body: JSON.stringify({ clearSavedConfig: false }),
      },
    );
    expect(emailRevert.status).toBe(200);

    // 4. lms entitlement = false -> POST /api/lms/registrations returns 402
    const lmsPost = await fetch(`${live.baseUrl}/api/lms/registrations`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        provider: "CANVAS",
        displayName: "Canvas Prod",
        issuer: "https://canvas.acme.test",
        clientId: "client-1",
        deploymentId: "dep-1",
        authLoginUrl: "https://canvas.acme.test/login",
        authTokenUrl: "https://canvas.acme.test/token",
        jwksUrl: "https://canvas.acme.test/jwks",
      }),
    });
    expect(lmsPost.status).toBe(402);
    expect(((await lmsPost.json()) as { entitlement: string }).entitlement).toBe("lms");

    // 5. mcp entitlement = false -> POST /api/mcp returns 402 PLAN_ENTITLEMENT_REQUIRED (NEVER 401!)
    const mcpRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: {},
      }),
    });
    expect(mcpRes.status).toBe(402);
    expect((await mcpRes.json()) as { code: string; entitlement: string }).toMatchObject({
      code: "PLAN_ENTITLEMENT_REQUIRED",
      entitlement: "mcp",
    });

    // 6. Self-hosted parity (BILLING_ENABLED=false) unlocks ALL entitlements unconditionally
    process.env.BILLING_ENABLED = "false";
    const selfHostBranding = await fetch(`${live.baseUrl}/api/orgs/current/branding`, { headers });
    expect(
      ((await selfHostBranding.json()) as { branding: { canHideCredifyBranding: boolean } })
        .branding.canHideCredifyBranding,
    ).toBe(true);

    const selfHostPatch = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ hideCredifyBranding: true }),
    });
    expect(selfHostPatch.status).toBe(200);

    const selfHostMcp = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${rawKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    expect(selfHostMcp.status).toBe(200);
  });

  it("AC-7: executes all 5 operator admin billing operations with --force protection and SYSTEM AuditLog entries", async () => {
    const { orgId, headers } = await bootstrapOwner("f034-admin@acme.test", "f034-admin");

    // Simulate active Stripe subscription so set-plan without force rejects
    await prisma.organization.update({
      where: { id: orgId },
      data: { stripeSubscriptionId: "sub_active_guard" },
    });

    await expect(
      billingService.adminSetOrganizationPlan(orgId, "edu_cohort_q4", false),
    ).rejects.toThrow(/--force/);

    const forced = await billingService.adminSetOrganizationPlan(orgId, "edu_cohort_q4", true);
    expect(forced.planKey).toBe("edu_cohort_q4");

    const overridden = await billingService.adminSetOrganizationOverrides(orgId, {
      quotas: { customDomains: 5 },
      entitlements: { mcp: true },
      note: "University pilot exception",
    });
    expect(overridden.effectiveQuotas.customDomains).toBe(5);
    expect(overridden.effectiveEntitlements.mcp).toBe(true);

    // Ensure non-admin billing summary NEVER leaks planOverridesJson.note or stripeCustomerId
    const publicSummary = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as Record<string, unknown>;
    expect(JSON.stringify(publicSummary)).not.toContain("University pilot exception");
    expect(publicSummary).not.toHaveProperty("planOverridesJson");

    const granted = await billingService.adminGrantOrganizationCredits(
      orgId,
      250,
      "Launch partner credit grant",
    );
    expect(granted.extraCredits).toBe(250);

    const trialed = await billingService.adminSetOrganizationTrial(orgId, "pro_grace", 14);
    expect(trialed.trialEndsAt).not.toBeNull();
    expect(trialed.effectiveOverage).toEqual({ mode: "grace_buffer", gracePercent: 10 });

    const shown = await billingService.adminShowOrganizationBilling(orgId);
    expect(shown.organizationId).toBe(orgId);
    expect(shown.extraCredits).toBe(250);

    // Verify all 4 mutation audit actions were recorded with actorType: SYSTEM
    const auditLogs = await prisma.auditLog.findMany({
      where: { organizationId: orgId, actorType: "SYSTEM" },
      select: { action: true },
    });
    const actions = new Set(auditLogs.map((a) => a.action));
    expect(actions.has(AUDIT_ACTIONS.BILLING_PLAN_UPDATED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.BILLING_OVERRIDES_UPDATED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.BILLING_CREDITS_GRANTED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.BILLING_TRIAL_UPDATED)).toBe(true);
  });
});
