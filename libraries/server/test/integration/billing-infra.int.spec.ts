import { createHmac } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  BillingProviderManager,
  BillingService,
  BillingWebhookEventRepository,
  OrgInviteRepository,
  OrgMemberRepository,
  OrganizationRepository,
  PlanLimitExceededException,
  PrismaService,
  RoleRepository,
  RolesService,
  StripeMeteredProvider,
  UnlimitedSelfHostProvider,
  WorkspaceRepository,
} from "../../src/index.js";
import { assertSafeTestDatabaseUrl, resetTestDatabase } from "./helpers/live-stack.js";

describe("F003 Billing & Infra Live Integration (PostgreSQL 18.7)", () => {
  const originalEnv = { ...process.env };
  let prisma: PrismaService;
  let rolesService: RolesService;
  let billingService: BillingService;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(process.env.DATABASE_URL);
    prisma = new PrismaService();
    await prisma.onModuleInit();

    rolesService = new RolesService(new RoleRepository(prisma));
    billingService = new BillingService(
      prisma,
      new BillingProviderManager(new UnlimitedSelfHostProvider(), new StripeMeteredProvider()),
      new OrganizationRepository(prisma),
      new WorkspaceRepository(prisma),
      new OrgMemberRepository(prisma),
      new OrgInviteRepository(prisma),
      new BillingWebhookEventRepository(prisma),
    );
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify({
      schemaVersion: 2,
      defaultPlanKey: "free",
      plans: {
        free: {
          label: "Free",
          summary: "Free test tier.",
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
          overage: { mode: "hard_block" },
        },
        starter: {
          label: "Starter",
          summary: "Starter test tier.",
          visibility: "public",
          sortOrder: 10,
          prices: {
            monthly: {
              stripePriceId: "price_int_starter_mo",
              priceLabel: "$49 / mo",
              interval: "month",
            },
          },
          quotas: {
            monthlyIssued: 2_500,
            annualIssued: 25_000,
            activeHosted: 25_000,
          },
          overage: { mode: "hard_block" },
        },
      },
      creditPacks: {
        pack_100: {
          label: "100 Credit Pack",
          summary: "Top-up pack.",
          credits: 100,
          priceLabel: "$10 one-time",
          stripePriceId: "price_int_pack_100",
          visibility: "public",
          sortOrder: 10,
        },
      },
    });
    delete process.env.BILLING_PLANS_FILE;
    await resetTestDatabase(process.env.DATABASE_URL);
    await rolesService.ensureSystemRoles();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  afterAll(async () => {
    if (prisma) {
      await prisma.onModuleDestroy();
    }
  });

  it("seeds org:billing:read and org:billing:manage exclusively on OWNER and ADMIN roles", async () => {
    const roles = await rolesService.ensureSystemRoles();
    const byKey = new Map(roles.map((r) => [r.key, r.permissions]));

    expect(byKey.get("OWNER")).toContain("org:billing:read");
    expect(byKey.get("OWNER")).toContain("org:billing:manage");
    expect(byKey.get("ADMIN")).toContain("org:billing:read");
    expect(byKey.get("ADMIN")).toContain("org:billing:manage");
    expect(byKey.get("MEMBER")).not.toContain("org:billing:read");
    expect(byKey.get("MEMBER")).not.toContain("org:billing:manage");
    expect(byKey.get("VIEWER")).not.toContain("org:billing:read");
    expect(byKey.get("VIEWER")).not.toContain("org:billing:manage");
  });

  it("atomically reserves credentials quota under concurrent Promise.all without over-allocating (AC-6)", async () => {
    const org = await prisma.organization.create({
      data: {
        id: generatePrefixedId("org"),
        name: "Concurrent Org",
        slug: "concurrent-org",
        planKey: "free",
        extraCredits: 50,
      },
      select: { id: true },
    });

    // Effective free cap = 250 + 50 = 300. Launch 5 concurrent batches of 100 -> exactly 3 succeed, 2 fail with 402.
    const results = await Promise.allSettled(
      Array.from({ length: 5 }, () =>
        prisma.$transaction((tx) => billingService.reserveCredentialsQuota(tx, org.id, 100)),
      ),
    );

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");

    expect(fulfilled).toHaveLength(3);
    expect(rejected).toHaveLength(2);
    for (const r of rejected) {
      expect(r.reason).toBeInstanceOf(PlanLimitExceededException);
    }

    const refreshed = await prisma.organization.findUniqueOrThrow({
      where: { id: org.id },
      select: { periodCredentialsIssued: true },
    });
    expect(refreshed.periodCredentialsIssued).toBe(300);
  });

  it("enforces unique stripeEventId on BillingWebhookEvent", async () => {
    await prisma.billingWebhookEvent.create({
      data: {
        id: generatePrefixedId("bwe"),
        stripeEventId: "evt_unique_test_1",
        type: "invoice.paid",
        status: "PROCESSED",
      },
    });

    await expect(
      prisma.billingWebhookEvent.create({
        data: {
          id: generatePrefixedId("bwe"),
          stripeEventId: "evt_unique_test_1",
          type: "invoice.paid",
          status: "PROCESSED",
        },
      }),
    ).rejects.toThrow();
  });

  it("deduplicates concurrent Stripe webhook deliveries and cross-event credit pack replays atomically without double-crediting extraCredits (F034 AC-4)", async () => {
    process.env.STRIPE_SECRET_KEY = "stripe-int-secret-key";
    process.env.STRIPE_WEBHOOK_SECRET = "stripe-int-webhook-secret";

    const org = await prisma.organization.create({
      data: {
        id: generatePrefixedId("org"),
        name: "Webhook Concurrency Org",
        slug: "webhook-concurrency-org",
        planKey: "free",
        extraCredits: 0,
      },
      select: { id: true },
    });

    const makeSigned = (payload: string) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const sigHex = createHmac("sha256", process.env.STRIPE_WEBHOOK_SECRET!)
        .update(`${timestamp}.${payload}`, "utf8")
        .digest("hex");
      return `t=${timestamp},v1=${sigHex}`;
    };

    const payload = JSON.stringify({
      id: "evt_concurrent_topup_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_int_topup_1",
          mode: "payment",
          payment_status: "paid",
          client_reference_id: org.id,
          customer: "cus_concurrent_1",
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: org.id,
            creditPackKey: "pack_100",
            credits: "100",
          },
        },
      },
    });
    const sigHeader = makeSigned(payload);

    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        billingService.handleStripeWebhook(Buffer.from(payload, "utf8"), sigHeader),
      ),
    );

    const processedCount = results.filter(
      (r) => r.httpStatus === 200 && r.body.received === true && r.body.duplicate !== true,
    ).length;
    const duplicateCount = results.filter(
      (r) => r.httpStatus === 200 && r.body.received === true && r.body.duplicate === true,
    ).length;

    expect(processedCount).toBe(1);
    expect(duplicateCount).toBe(4);

    // Delivering a separate async_payment_succeeded event for the SAME Checkout Session ID must NOT double-credit!
    const asyncReplayPayload = JSON.stringify({
      id: "evt_concurrent_topup_async_2",
      object: "event",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          id: "cs_int_topup_1",
          mode: "payment",
          payment_status: "paid",
          client_reference_id: org.id,
          customer: "cus_concurrent_1",
          metadata: {
            checkoutKind: "credit_pack",
            organizationId: org.id,
            creditPackKey: "pack_100",
            credits: "100",
          },
        },
      },
    });
    const asyncRes = await billingService.handleStripeWebhook(
      Buffer.from(asyncReplayPayload, "utf8"),
      makeSigned(asyncReplayPayload),
    );
    expect(asyncRes.httpStatus).toBe(200);

    const updatedOrg = await prisma.organization.findUniqueOrThrow({
      where: { id: org.id },
      select: { extraCredits: true, hasHadSubscription: true },
    });
    expect(updatedOrg.extraCredits).toBe(100);
    expect(updatedOrg.hasHadSubscription).toBe(false);

    const eventRow = await prisma.billingWebhookEvent.findUniqueOrThrow({
      where: { stripeEventId: "evt_concurrent_topup_1" },
      select: { status: true, organizationId: true },
    });
    expect(eventRow.status).toBe("PROCESSED");
    expect(eventRow.organizationId).toBe(org.id);
  });
});
