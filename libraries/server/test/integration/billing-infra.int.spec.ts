import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
        name: "Concurrent Org",
        slug: "concurrent-org",
        planTier: "FREE",
        extraCredits: 50,
      },
      select: { id: true },
    });

    // Effective FREE cap = 250 + 50 = 300. Launch 5 concurrent batches of 100 -> exactly 3 succeed, 2 fail with 402.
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
        stripeEventId: "evt_unique_test_1",
        type: "invoice.paid",
        status: "PROCESSED",
      },
    });

    await expect(
      prisma.billingWebhookEvent.create({
        data: {
          stripeEventId: "evt_unique_test_1",
          type: "invoice.paid",
          status: "PROCESSED",
        },
      }),
    ).rejects.toThrow();
  });
});
