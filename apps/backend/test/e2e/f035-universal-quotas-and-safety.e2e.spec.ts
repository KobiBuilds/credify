import { createHmac, randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AUDIT_ACTIONS, PLAN_QUOTA_KEYS, type BillingCatalogV2 } from "@credify/helpers";
import {
  BillingService,
  MaintenanceCleanupService,
  MetricsService,
  OrganizationRepository,
  PrismaService,
  RolesService,
  UserRepository,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

const F035_E2E_CATALOG: BillingCatalogV2 = {
  schemaVersion: 2,
  defaultPlanKey: "free",
  plans: {
    free: {
      key: "free",
      label: "Sandbox",
      summary: "Free tier with strict F035 quotas.",
      visibility: "public",
      sortOrder: 0,
      quotas: {
        monthlyIssued: 10,
        annualIssued: 100,
        activeHosted: 100,
        testCredentialsMonthly: 1,
        maxBatchSize: 10,
        maxConcurrentBatches: 1,
        rerendersPerDay: 5,
        dsarExportsPerDay: 2,
        designs: 1,
        achievements: 1,
        workspaces: 1,
        members: 3,
        customDomains: 0,
        apiKeys: 5,
        webhooks: 2,
        lmsRegistrations: 1,
        lmsCourseRules: 2,
        signingKeys: 5,
        stagedRosters: 2,
        storageMb: 10,
        emailsPerDay: 20,
        webhookDeliveriesPerDay: 50,
        apiRateLimitPerMin: 2,
        mcpRateLimitPerMin: 2,
        auditLogRetentionDays: 30,
      },
      entitlements: {
        hideCredifyBranding: false,
        customEmail: false,
        sso: false,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "hard_block" },
    },
    pro_v2: {
      key: "pro_v2",
      label: "Pro V2",
      summary: "Paid tier for downgrade & multi-org verification.",
      visibility: "public",
      sortOrder: 10,
      prices: {
        monthly: {
          stripePriceId: "price_f035_pro_mo",
          priceLabel: "$49 / mo",
          interval: "month",
        },
      },
      quotas: {
        monthlyIssued: 1000,
        annualIssued: 10000,
        activeHosted: 10000,
        testCredentialsMonthly: 500,
        designs: 10,
        achievements: 10,
        workspaces: 5,
        members: 20,
        customDomains: 2,
        storageMb: 500,
        apiRateLimitPerMin: 120,
        mcpRateLimitPerMin: 120,
        auditLogRetentionDays: 365,
      },
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      overage: { mode: "hard_block" },
    },
  },
};

const TEST_LOGO_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64"><rect width="64" height="64" fill="#0f172a"/></svg>';

describe("F035 Universal Resource Quotas & Anti-Abuse Safety Engine Live E2E (PG 18.7 + Redis 8)", () => {
  const originalEnv = { ...process.env };
  const stripeWebhookSecret = `whsec_${randomBytes(16).toString("hex")}`;

  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let billingService: BillingService;
  let maintenanceCleanup: MaintenanceCleanupService;
  let metricsService: MetricsService;
  let orgRepo: OrganizationRepository;
  let userRepo: UserRepository;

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
        name: "F035 Owner",
        email,
        password: "SuperSecretPassword123!",
      }),
    });
    expect(regRes.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regBody = (await regRes.json()) as {
      accessToken: string;
      user: { id: string };
    };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBody.accessToken}`,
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
      Authorization: `Bearer ${regBody.accessToken}`,
      "x-credify-org": orgBody.organization.id,
      "x-credify-workspace": orgBody.defaultWorkspace.id,
    };

    return {
      userId: regBody.user.id,
      accessToken: regBody.accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
      headers,
    };
  }

  async function createApiKey(headers: Record<string, string>, mode: "LIVE" | "TEST" = "LIVE") {
    const res = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: `F035 ${mode} Key`,
        mode,
        scopes: [
          "credentials:read",
          "credentials:write",
          "designs:read",
          "designs:manage",
          "achievements:read",
          "achievements:manage",
        ],
      }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { rawKey: string };
    expect(body.rawKey).toBeTruthy();
    return body.rawKey;
  }

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify(F035_E2E_CATALOG);
    delete process.env.BILLING_PLANS_FILE;
    process.env.STRIPE_SECRET_KEY = "stripe-f035-e2e-dummy-key";
    process.env.STRIPE_WEBHOOK_SECRET = stripeWebhookSecret;
    process.env.FRONTEND_URL = "https://app.credify.test";
    process.env.MAX_FREE_ORGS_PER_USER = "1";
    process.env.MAX_OAUTH_DCR_CLIENTS_PER_IP_DAY = "2";
    process.env.TEST_CREDENTIAL_RETENTION_DAYS = "30";

    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    billingService = live.app.get(BillingService);
    maintenanceCleanup = live.app.get(MaintenanceCleanupService);
    metricsService = live.app.get(MetricsService);
    orgRepo = live.app.get(OrganizationRepository);
    userRepo = live.app.get(UserRepository);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "true";
    process.env.BILLING_PLANS_JSON = JSON.stringify(F035_E2E_CATALOG);
    process.env.MAX_FREE_ORGS_PER_USER = "1";
    process.env.MAX_OAUTH_DCR_CLIENTS_PER_IP_DAY = "2";
    process.env.TEST_CREDENTIAL_RETENTION_DAYS = "30";
    await resetDbAndRedis();
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  it("AC-1 & AC-2: enforces all 25 dimensions, self-hosted parity, 402/429 headers, CORS X-RateLimit-Reset, shared DCR daily cap, and Prometheus counter", async () => {
    const { headers } = await bootstrapOwner("f035-ac1@acme.test", "f035-ac1");

    // 1. Self-hosted mode exposes all 25 dimensions with null commercial quotas + active safety defaults
    process.env.BILLING_ENABLED = "false";
    const selfHostedRes = await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers });
    expect(selfHostedRes.status).toBe(200);
    const selfHostedBody = (await selfHostedRes.json()) as {
      quotas: Record<string, number | null>;
    };
    expect(Object.keys(selfHostedBody.quotas).sort()).toEqual([...PLAN_QUOTA_KEYS].sort());
    expect(selfHostedBody.quotas.achievements).toBeNull();
    expect(selfHostedBody.quotas.designs).toBeNull();
    expect(selfHostedBody.quotas.apiKeys).toBe(200);
    expect(selfHostedBody.quotas.signingKeys).toBe(20);
    expect(selfHostedBody.quotas.apiRateLimitPerMin).toBe(1200);
    expect(selfHostedBody.quotas.mcpRateLimitPerMin).toBe(600);

    // 2. Cloud mode enforces commercial achievement cap -> 402 PLAN_LIMIT_EXCEEDED
    process.env.BILLING_ENABLED = "true";
    const ach1 = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Achievement One",
        description: "First allowed achievement.",
      }),
    });
    expect(ach1.status).toBe(201);

    const ach2 = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Achievement Two",
        description: "Exceeds free limit of 1.",
      }),
    });
    expect(ach2.status).toBe(402);
    const ach2Body = (await ach2.json()) as Record<string, unknown>;
    expect(ach2Body).toMatchObject({
      statusCode: 402,
      code: "PLAN_LIMIT_EXCEEDED",
      metric: "achievements",
      planKey: "free",
      currentUsage: 1,
      effectiveLimit: 1,
      upgradeUrl: "/billing",
    });

    // 3. Per-org /api/v1/* rate limit -> 429 RATE_LIMIT_EXCEEDED + X-RateLimit-Reset + CORS header
    const apiKey = await createApiKey(headers, "LIVE");
    const v1Headers = {
      Authorization: `Bearer ${apiKey}`,
      Origin: "https://app.credify.test",
    };

    const rl1 = await fetch(`${live.baseUrl}/api/v1/credentials`, { headers: v1Headers });
    expect(rl1.status).toBe(200);
    expect(rl1.headers.get("x-ratelimit-reset")).toBeTruthy();
    expect(rl1.headers.get("access-control-expose-headers")).toContain("X-RateLimit-Reset");

    const rl2 = await fetch(`${live.baseUrl}/api/v1/credentials`, { headers: v1Headers });
    expect(rl2.status).toBe(200);

    const rl3 = await fetch(`${live.baseUrl}/api/v1/credentials`, { headers: v1Headers });
    expect(rl3.status).toBe(429);
    expect(rl3.headers.get("retry-after")).toBeTruthy();
    expect(rl3.headers.get("x-ratelimit-limit")).toBe("2");
    expect(rl3.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(rl3.headers.get("x-ratelimit-reset")).toBeTruthy();
    const rl3Body = (await rl3.json()) as Record<string, unknown>;
    expect(rl3Body).toMatchObject({
      statusCode: 429,
      code: "RATE_LIMIT_EXCEEDED",
      metric: "apiRateLimitPerMin",
    });

    // 4. Shared OAuth DCR daily IP cap across /api/oauth/register and /ims/ob/v3p0/oauth/register
    const dcrPayload = {
      client_name: "F035 DCR Client",
      redirect_uris: ["https://client.example.com/callback"],
    };
    const dcr1 = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dcrPayload),
    });
    expect(dcr1.status).toBe(201);

    const dcr2 = await fetch(`${live.baseUrl}/ims/ob/v3p0/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "F035 OBv3 DCR Client",
        client_uri: "https://client.example.com",
        redirect_uris: ["https://client.example.com/obv3/callback"],
        grant_types: ["authorization_code"],
        response_types: ["code"],
      }),
    });
    expect(dcr2.status).toBe(201);

    const dcr3 = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dcrPayload),
    });
    expect(dcr3.status).toBe(429);
    expect(dcr3.headers.get("retry-after")).toBeTruthy();
    const dcr3Body = (await dcr3.json()) as Record<string, unknown>;
    expect(dcr3Body.error).toBe("temporarily_unavailable");

    // 5. Prometheus counter credify_quota_rejections_total records both 402 and 429 rejections
    const metricsText = await metricsService.registry.metrics();
    expect(metricsText).toContain(
      'credify_quota_rejections_total{code="PLAN_LIMIT_EXCEEDED",metric="achievements"} 1',
    );
    expect(metricsText).toContain(
      'credify_quota_rejections_total{code="RATE_LIMIT_EXCEEDED",metric="apiRateLimitPerMin"} 1',
    );
  });

  it("AC-3: serializes concurrent POST /api/orgs via User row lock under MAX_FREE_ORGS_PER_USER=1 and unlocks after upgrading", async () => {
    const regRes = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Multi Org User",
        email: "f035-multiorg@acme.test",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(regRes.status).toBe(201);
    const { accessToken } = (await regRes.json()) as { accessToken: string };

    // Fire 2 concurrent Free org creation requests
    const [r1, r2] = await Promise.all([
      fetch(`${live.baseUrl}/api/orgs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ name: "Race Org One", slug: "race-org-one" }),
      }),
      fetch(`${live.baseUrl}/api/orgs`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ name: "Race Org Two", slug: "race-org-two" }),
      }),
    ]);

    const statuses = [r1.status, r2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 402]);

    const createdRes = r1.status === 201 ? r1 : r2;
    const blockedRes = r1.status === 402 ? r1 : r2;
    const createdBody = (await createdRes.json()) as { organization: { id: string } };
    const blockedBody = (await blockedRes.json()) as Record<string, unknown>;
    expect(blockedBody).toMatchObject({
      code: "PLAN_LIMIT_EXCEEDED",
      metric: "freeOrganizationsPerUser",
    });

    // Upgrade first org to paid pro_v2 -> user can now create another Free org
    await billingService.adminSetOrganizationPlan(createdBody.organization.id, "pro_v2", true);

    const r3 = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Second Org After Upgrade", slug: "second-org-ok" }),
    });
    expect(r3.status).toBe(201);
  });

  it("AC-4 & AC-5: enforces testCredentialsMonthly, prunes aged isTest=true credentials only, tracks storageUsedBytes, and reconciles drift", async () => {
    const { orgId, headers } = await bootstrapOwner("f035-test-storage@acme.test", "f035-storage");
    const testKey = await createApiKey(headers, "TEST");
    const testHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${testKey}`,
    };

    // 1. Test credential quota = 1 -> 1st test credential succeeds, 2nd returns 402
    const testCred1 = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: testHeaders,
      body: JSON.stringify({
        recipientName: "Test Learner 1",
        recipientEmail: "t1@acme.test",
        achievementName: "Sandbox Badge",
        achievementDescription: "Test issuance.",
      }),
    });
    expect(testCred1.status).toBe(201);
    const testCred1Body = (await testCred1.json()) as { id: string };

    const testCred2 = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: testHeaders,
      body: JSON.stringify({
        recipientName: "Test Learner 2",
        recipientEmail: "t2@acme.test",
        achievementName: "Sandbox Badge",
        achievementDescription: "Exceeds test quota.",
      }),
    });
    expect(testCred2.status).toBe(402);
    expect(((await testCred2.json()) as { metric: string }).metric).toBe("testCredentialsMonthly");

    // Dry-run on /api/v1/credentials/dry-run with TEST key still bypasses quota cleanly (reset Redis per-min rl first)
    await flushE2eRedis();
    const dryRunRes = await fetch(`${live.baseUrl}/api/v1/credentials/dry-run`, {
      method: "POST",
      headers: testHeaders,
      body: JSON.stringify({
        recipientName: "Dry Run Learner",
        recipientEmail: "dry@acme.test",
        achievementName: "Dry Run Badge",
        achievementDescription: "Should not count against test quota.",
      }),
    });
    expect(dryRunRes.status).toBe(200);

    // 2. Issue 1 live (isTest: false) credential and backdate BOTH > 30 days -> cleanup prunes ONLY isTest=true
    const liveCred = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Live Learner",
        recipientEmail: "live@acme.test",
        achievementName: "Live Diploma",
        achievementDescription: "Never auto-pruned.",
      }),
    });
    expect(liveCred.status).toBe(201);
    const liveCredBody = (await liveCred.json()) as { id: string };

    const fortyDaysAgo = new Date(Date.now() - 40 * 86_400_000);
    await prisma.issuedCredential.updateMany({
      where: { id: { in: [testCred1Body.id, liveCredBody.id] } },
      data: { createdAt: fortyDaysAgo },
    });

    // 3. Upload org logo -> verifies OrgStorageAccountingService + StorageObjectStat + drift reconciliation
    const logoRes = await fetch(`${live.baseUrl}/api/orgs/current/branding/logo`, {
      method: "POST",
      headers,
      body: JSON.stringify({ svg: TEST_LOGO_SVG }),
    });
    expect(logoRes.status).toBe(200);

    const orgAfterUpload = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { storageUsedBytes: true },
    });
    expect(orgAfterUpload.storageUsedBytes).toBeGreaterThan(0n);
    const expectedBytes = orgAfterUpload.storageUsedBytes;

    // Introduce artificial drift and run maintenance cleanup
    await prisma.organization.update({
      where: { id: orgId },
      data: { storageUsedBytes: 987654321n },
    });

    const cleanupRes = await maintenanceCleanup.runCleanup({ dryRun: false, batchSize: 100 });
    expect(cleanupRes.testCredentialsPruned).toBe(1);
    expect(cleanupRes.storageOrgsReconciled).toBeGreaterThanOrEqual(1);

    const testRow = await prisma.issuedCredential.findUnique({ where: { id: testCred1Body.id } });
    const liveRow = await prisma.issuedCredential.findUnique({ where: { id: liveCredBody.id } });
    expect(testRow).toBeNull();
    expect(liveRow).not.toBeNull();

    const orgReconciled = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { storageUsedBytes: true },
    });
    expect(orgReconciled.storageUsedBytes).toBe(expectedBytes);
  });

  it("AC-6: downgrades gracefully without deleting existing designs or breaking /c/<code>, populates overQuotaMetrics, and logs audit event", async () => {
    const { orgId, headers } = await bootstrapOwner("f035-downgrade@acme.test", "f035-downgrade");

    // Upgrade to pro_v2 and bind stripe customer/subscription
    await billingService.adminSetOrganizationPlan(orgId, "pro_v2", true);
    await prisma.organization.update({
      where: { id: orgId },
      data: {
        stripeCustomerId: "cus_f035_dg_1",
        stripeSubscriptionId: "sub_f035_dg_1",
      },
    });

    // Create 2 designs (exceeds free limit of 1) and issue 1 credential
    for (const name of ["Design Alpha", "Design Beta"]) {
      const dRes = await fetch(`${live.baseUrl}/api/designs`, {
        method: "POST",
        headers,
        body: JSON.stringify({ name, kind: "BADGE", starterKey: "badge_tech_hex" }),
      });
      expect(dRes.status).toBe(201);
    }

    const credRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Downgrade Learner",
        recipientEmail: "dg@acme.test",
        achievementName: "Kept Online",
        achievementDescription: "Stays verifiable after downgrade.",
      }),
    });
    expect(credRes.status).toBe(201);
    const credBody = (await credRes.json()) as { publicCode: string };

    // Simulate Stripe subscription cancellation webhook -> downgrades back to free
    const webhookRes = await postStripeWebhook({
      id: "evt_f035_sub_deleted",
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_f035_dg_1",
          customer: "cus_f035_dg_1",
          status: "canceled",
          metadata: { organizationId: orgId },
        },
      },
    });
    expect(webhookRes.status).toBe(200);

    // Existing designs preserved & portal stays 200
    const designsCount = await prisma.designTemplate.count({
      where: { organizationId: orgId, deletedAt: null },
    });
    expect(designsCount).toBe(2);

    const portalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${credBody.publicCode}`,
    );
    expect(portalRes.status).toBe(200);

    // Billing summary reports overQuotaMetrics=["designs"]
    const summaryRes = await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers });
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as { planKey: string; overQuotaMetrics: string[] };
    expect(summary.planKey).toBe("free");
    expect(summary.overQuotaMetrics).toContain("designs");

    // Audit log recorded billing.downgraded_over_quota
    const auditRow = await prisma.auditLog.findFirst({
      where: { organizationId: orgId, action: AUDIT_ACTIONS.BILLING_DOWNGRADED_OVER_QUOTA },
    });
    expect(auditRow).not.toBeNull();

    // New design creation is blocked with 402
    const design3 = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Design Gamma", kind: "BADGE", starterKey: "badge_tech_hex" }),
    });
    expect(design3.status).toBe(402);
  });

  it("AC-7: enforces org:suspend --quarantine-portal and user:suspend across dashboard, /v1, /api/mcp (403 not 401), portal (451), while preserving Law #5 crypto endpoints (200)", async () => {
    const { userId, orgId, accessToken, headers } = await bootstrapOwner(
      "f035-suspend@acme.test",
      "f035-suspend",
    );
    const apiKey = await createApiKey(headers, "LIVE");

    // Upload logo & issue 1 live credential so public visual & crypto endpoints exist
    const logoRes = await fetch(`${live.baseUrl}/api/orgs/current/branding/logo`, {
      method: "POST",
      headers,
      body: JSON.stringify({ svg: TEST_LOGO_SVG }),
    });
    expect(logoRes.status).toBe(200);

    const credRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        recipientName: "Crypto Learner",
        recipientEmail: "crypto@acme.test",
        achievementName: "Cryptographic Proof",
        achievementDescription: "Must stay verifiable even during quarantine.",
      }),
    });
    expect(credRes.status).toBe(201);
    const credBody = (await credRes.json()) as { id: string; publicCode: string };

    // Attach an active custom domain so we also verify host-context quarantine (Blocker #2)
    await prisma.customDomain.create({
      data: {
        id: "dom_0196f8a2b3c47abc8def012345",
        organizationId: orgId,
        hostname: "certs.quarantine-f035.test",
        provider: "caddy",
        status: "ACTIVE",
        isPrimary: true,
        verificationToken: `verify-${randomBytes(8).toString("hex")}`,
        verifiedAt: new Date(),
        cnameTarget: "portal.credify.test",
        dnsRecordsJson: [],
      },
    });

    // 1. Suspend org with quarantinePublicPortal=true
    await orgRepo.suspendOrganization(orgId, "Phishing test", true);

    // Dashboard JWT org-scoped call -> 403 ORGANIZATION_SUSPENDED
    const dashRes = await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers });
    expect(dashRes.status).toBe(403);
    expect(((await dashRes.json()) as { code: string }).code).toBe("ORGANIZATION_SUSPENDED");

    // /api/v1 with API key -> 403 ORGANIZATION_SUSPENDED
    const v1Res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    expect(v1Res.status).toBe(403);
    expect(((await v1Res.json()) as { code: string }).code).toBe("ORGANIZATION_SUSPENDED");

    // /api/mcp with API key -> MUST be 403 (never swallowed into 401!)
    const mcpRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test", version: "1.0.0" },
        },
      }),
    });
    expect(mcpRes.status).toBe(403);

    // Quarantined public visual/portal/storage routes -> 451 CREDENTIAL_PORTAL_QUARANTINED
    const hostContextRes = await request(live.app.getHttpServer())
      .get("/api/public/portal/host-context")
      .set("Host", "certs.quarantine-f035.test");
    expect(hostContextRes.status).toBe(451);
    expect((hostContextRes.body as { code: string }).code).toBe("CREDENTIAL_PORTAL_QUARANTINED");

    const portalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${credBody.publicCode}`,
    );
    expect(portalRes.status).toBe(451);
    expect(((await portalRes.json()) as { code: string }).code).toBe(
      "CREDENTIAL_PORTAL_QUARANTINED",
    );

    const logoPublicRes = await fetch(`${live.baseUrl}/api/public/orgs/${orgId}/logo`);
    expect(logoPublicRes.status).toBe(451);

    const previewRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${credBody.publicCode}/preview`,
    );
    expect(previewRes.status).toBe(451);

    const storagePublicRes = await fetch(
      `${live.baseUrl}/api/storage/public/orgs/${orgId}/logo.png`,
    );
    expect(storagePublicRes.status).toBe(451);

    // Law #5 Cryptographic & JSON-LD audit endpoints stay 200 (even on quarantined custom domain)!
    const jsonLdRes = await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credBody.publicCode}`)
      .set("Host", "certs.quarantine-f035.test");
    expect(jsonLdRes.status).toBe(200);
    const jsonLd = jsonLdRes.body as Record<string, unknown>;

    const didRes = await fetch(`${live.baseUrl}/orgs/${orgId}/did.json`);
    expect(didRes.status).toBe(200);

    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: jsonLd, skipRefresh: true }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyBody = (await verifyRes.json()) as { valid: boolean; status: string };
    expect(verifyBody.valid).toBe(true);
    expect(verifyBody.status).toBe("VALID");

    // Unsuspend org restores normal access
    await orgRepo.unsuspendOrganization(orgId);
    const dashRestored = await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers });
    expect(dashRestored.status).toBe(200);

    // 2. Suspend user -> blocks login, forgot-password, and active JWT with 403 USER_SUSPENDED
    await userRepo.suspendUser(userId, "Compromised account");

    const loginBlocked = await fetch(`${live.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "f035-suspend@acme.test",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(loginBlocked.status).toBe(403);
    expect(((await loginBlocked.json()) as { code: string }).code).toBe("USER_SUSPENDED");

    const forgotBlocked = await fetch(`${live.baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "f035-suspend@acme.test" }),
    });
    expect(forgotBlocked.status).toBe(403);
    expect(((await forgotBlocked.json()) as { code: string }).code).toBe("USER_SUSPENDED");

    const jwtBlocked = await fetch(`${live.baseUrl}/api/orgs`, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    expect(jwtBlocked.status).toBe(403);
    expect(((await jwtBlocked.json()) as { code: string }).code).toBe("USER_SUSPENDED");

    // Unsuspend user restores login
    await userRepo.unsuspendUser(userId);
    const loginOk = await fetch(`${live.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "f035-suspend@acme.test",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(loginOk.status).toBe(200);
  });
});
