import "reflect-metadata";
import { createHmac, randomBytes } from "node:crypto";
import * as fs from "node:fs/promises";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import type { AddressInfo } from "node:net";
import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService, RolesService, StorageService } from "@credify/server";
import { AppModule } from "../../src/app.module.js";
import {
  assertSafeE2eDatabaseUrl,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F003 Pluggable Infra & Self-Host Billing Live E2E (AppModule + PG 18.7 + Redis 8)", () => {
  const originalEnv = { ...process.env };
  let app: INestApplication;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let storageService: StorageService;
  let baseUrl: string;
  let uploadDir: string;

  const stripeSecretKey = "stripe-e2e-secret-key";
  const stripeWebhookSecret = "stripe-e2e-webhook-secret";
  const starterPriceId = "price_e2e_starter";
  const growthPriceId = "price_e2e_growth";
  const scalePriceId = "price_e2e_scale";

  async function api(
    method: string,
    apiPath: string,
    options: {
      headers?: Record<string, string>;
      body?: unknown;
      rawBody?: string;
    } = {},
  ): Promise<{
    status: number;
    headers: Headers;
    text: string;
    json: Record<string, unknown>;
  }> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    let bodyPayload: string | undefined;
    if (options.rawBody !== undefined) {
      headers["content-type"] ??= "application/json";
      bodyPayload = options.rawBody;
    } else if (options.body !== undefined) {
      headers["content-type"] ??= "application/json";
      bodyPayload = JSON.stringify(options.body);
    }

    const res = await fetch(`${baseUrl}/api${apiPath}`, {
      method,
      headers,
      body: bodyPayload,
      redirect: "manual",
    });

    const text = await res.text();
    let json: Record<string, unknown>;
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }

    return { status: res.status, headers: res.headers, text, json };
  }

  async function resetDatabaseAndSeedRoles(): Promise<void> {
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = $1
          AND tablename <> '_prisma_migrations'`,
      schema,
    );

    if (tables.length > 0) {
      const quoted = tables
        .map((row) => `${quotedSchema}."${row.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }

    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  }

  async function registerAndCreateOrg(
    email: string,
    slug: string,
  ): Promise<{
    accessToken: string;
    orgId: string;
  }> {
    const reg = await api("POST", "/auth/register", {
      body: { email, password: "Password123!", name: "E2E User" },
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(app, email);
    const accessToken = String(reg.json.accessToken);

    const orgRes = await api("POST", "/orgs", {
      headers: { Authorization: `Bearer ${accessToken}` },
      body: { name: `Org ${slug}`, slug },
    });
    expect(orgRes.status).toBe(201);
    const orgId = String((orgRes.json.organization as { id: string }).id);
    return { accessToken, orgId };
  }

  beforeAll(async () => {
    assertSafeE2eDatabaseUrl();
    uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), "credify-e2e-uploads-"));

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      process.env.JWT_SECRET = randomBytes(32).toString("hex");
    }
    if (
      !process.env.ENCRYPTION_LOCAL_KEY ||
      process.env.ENCRYPTION_LOCAL_KEY.trim().length !== 64
    ) {
      process.env.ENCRYPTION_LOCAL_KEY = randomBytes(32).toString("hex");
    }

    process.env.FRONTEND_URL ??= "http://localhost:3000";
    process.env.STORAGE_PROVIDER = "local";
    process.env.UPLOAD_DIRECTORY = uploadDir;
    process.env.EMAIL_PROVIDER = "console";
    process.env.BILLING_ENABLED = "false";
    process.env.DISABLE_REGISTRATION = "false";

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.use(cookieParser());
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
    process.env.API_BASE_URL = `${baseUrl}/api`;

    prisma = app.get(PrismaService);
    rolesService = app.get(RolesService);
    storageService = app.get(StorageService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.BILLING_PLANS_JSON = JSON.stringify({
      schemaVersion: 2,
      defaultPlanKey: "free",
      plans: {
        free: {
          label: "Free",
          summary: "Free e2e tier.",
          visibility: "public",
          sortOrder: 0,
          quotas: {
            monthlyIssued: 250,
            annualIssued: 1_000,
            activeHosted: 1_000,
            designs: 5,
            workspaces: 2,
            members: 5,
            customDomains: 1,
          },
          overage: { mode: "hard_block" },
        },
        starter: {
          label: "Starter",
          summary: "Starter e2e tier.",
          visibility: "public",
          sortOrder: 10,
          prices: {
            monthly: {
              stripePriceId: starterPriceId,
              priceLabel: "E2E Starter",
              interval: "month",
            },
          },
          quotas: {
            monthlyIssued: 2_500,
            annualIssued: 25_000,
            activeHosted: 25_000,
            designs: null,
            workspaces: null,
            members: null,
            customDomains: 3,
          },
          overage: { mode: "hard_block" },
        },
        growth: {
          label: "Growth",
          summary: "Growth e2e tier.",
          visibility: "public",
          sortOrder: 20,
          prices: {
            monthly: {
              stripePriceId: growthPriceId,
              priceLabel: "E2E Growth",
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
            customDomains: 10,
          },
          overage: { mode: "hard_block" },
        },
        scale: {
          label: "Scale",
          summary: "Scale e2e tier.",
          visibility: "public",
          sortOrder: 30,
          prices: {
            monthly: {
              stripePriceId: scalePriceId,
              priceLabel: "E2E Scale",
              interval: "month",
            },
          },
          quotas: {
            monthlyIssued: 100_000,
            annualIssued: 1_000_000,
            activeHosted: 1_000_000,
            designs: null,
            workspaces: null,
            members: null,
            customDomains: null,
          },
          overage: { mode: "hard_block" },
        },
      },
    });
    delete process.env.BILLING_PLANS_FILE;
    process.env.STORAGE_PROVIDER = "local";
    process.env.UPLOAD_DIRECTORY = uploadDir;
    process.env.API_BASE_URL = `${baseUrl}/api`;
    process.env.STRIPE_SECRET_KEY = stripeSecretKey;
    process.env.STRIPE_WEBHOOK_SECRET = stripeWebhookSecret;

    await resetDatabaseAndSeedRoles();
  });

  afterEach(async () => {
    const entries = await fs.readdir(uploadDir);
    await Promise.all(
      entries.map((entry) => fs.rm(path.join(uploadDir, entry), { recursive: true, force: true })),
    );
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    if (app) {
      await app.close();
    }
    await fs.rm(uploadDir, { recursive: true, force: true });
  });

  it("serves public/* with CSP sandbox and enforces HMAC ACL on private/* via GET /api/storage/* (AC-3)", async () => {
    const svg = Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>`,
    );
    await storageService.upload({
      key: "public/badges/logo.svg",
      body: svg,
      contentType: "image/svg+xml",
    });

    const pub = await api("GET", "/storage/public/badges/logo.svg");
    expect(pub.status).toBe(200);
    expect(pub.headers.get("content-security-policy")).toContain("sandbox");
    expect(pub.headers.get("x-content-type-options")).toBe("nosniff");
    expect(pub.text).toBe(svg.toString("utf8"));

    await storageService.upload({
      key: "private/rosters/import.csv",
      body: Buffer.from("email\nalice@example.com"),
      contentType: "text/csv",
    });

    const denied = await api("GET", "/storage/private/rosters/import.csv");
    expect(denied.status).toBe(403);

    const signedUrl = await storageService.getUrl("private/rosters/import.csv", {
      expiresInSeconds: 60,
    });
    const parsedSigned = new URL(signedUrl);
    const allowed = await fetch(parsedSigned.toString());
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toContain("alice@example.com");

    const traversalStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: Number(new URL(baseUrl).port),
          method: "GET",
          path: "/api/storage/public/%2e%2e/secret.txt",
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(traversalStatus).toBe(400);
  });

  it("permits unlimited workspaces in self-host mode and disables Checkout/Portal (AC-5)", async () => {
    const { accessToken, orgId } = await registerAndCreateOrg(
      "selfhost@example.com",
      "selfhost-org",
    );

    // Default + 2nd + 3rd workspace succeed with BILLING_ENABLED=false
    for (const slug of ["ws-2", "ws-3"]) {
      const ws = await api("POST", "/workspaces", {
        headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
        body: { name: slug, slug },
      });
      expect(ws.status).toBe(201);
    }

    const summary = await api("GET", "/orgs/current/billing", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
    });
    expect(summary.status).toBe(200);
    expect(summary.json.billingEnabled).toBe(false);
    expect(summary.json.mode).toBe("self-hosted");
    expect(summary.json.quotas).toEqual({
      monthlyIssued: null,
      annualIssued: null,
      activeHosted: null,
      testCredentialsMonthly: null,
      maxBatchSize: 5000,
      maxConcurrentBatches: 10,
      rerendersPerDay: 1000,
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
      emailsPerDay: 10000,
      webhookDeliveriesPerDay: 50000,
      apiRateLimitPerMin: 1200,
      mcpRateLimitPerMin: 600,
      auditLogRetentionDays: null,
    });
    expect(summary.json).not.toHaveProperty("stripeCustomerId");
    expect(summary.json).not.toHaveProperty("stripeSubscriptionId");

    const checkout = await api("POST", "/orgs/current/billing/checkout", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: { planKey: "starter" },
    });
    expect(checkout.status).toBe(400);

    const portal = await api("POST", "/orgs/current/billing/portal", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: {},
    });
    expect(portal.status).toBe(400);

    const hook = await api("POST", "/webhooks/stripe", {
      rawBody: "{}",
      headers: { "stripe-signature": "t=1,v1=invalid" },
    });
    expect(hook.status).toBe(200);
    expect(hook.json).toEqual({ received: false, ignored: "billing_disabled" });
  });

  it("enforces Cloud quotas, RBAC, and idempotent Stripe webhooks end-to-end (AC-6, AC-7, AC-8)", async () => {
    process.env.BILLING_ENABLED = "true";
    const { accessToken, orgId } = await registerAndCreateOrg("cloud@example.com", "cloud-org");

    // Second workspace succeeds (2 total on free cap 2)
    const ws2 = await api("POST", "/workspaces", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: { name: "Second", slug: "second" },
    });
    expect(ws2.status).toBe(201);

    // Third workspace blocked with 402 PLAN_LIMIT_EXCEEDED
    const ws3 = await api("POST", "/workspaces", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: { name: "Third", slug: "third" },
    });
    expect(ws3.status).toBe(402);
    expect(ws3.json.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(ws3.json.metric).toBe("workspaces");

    // 4 invites + 1 owner = 5 members on free cap 5; 5th invite blocked with 402
    for (let i = 1; i <= 4; i++) {
      const inv = await api("POST", "/orgs/current/invites", {
        headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
        body: { email: `member${i}@example.com`, roleKey: "MEMBER" },
      });
      expect(inv.status).toBe(201);
    }
    const blockedInv = await api("POST", "/orgs/current/invites", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: { email: "member5@example.com", roleKey: "MEMBER" },
    });
    expect(blockedInv.status).toBe(402);
    expect(blockedInv.json.metric).toBe("members");

    // Non-billing RBAC user (VIEWER) gets 403 on billing endpoints
    const memberReg = await api("POST", "/auth/register", {
      body: { email: "viewer@example.com", password: "Password123!", name: "Viewer" },
    });
    const viewerToken = String(memberReg.json.accessToken);
    const viewerRole = await prisma.role.findFirstOrThrow({
      where: { key: "VIEWER", organizationId: null },
    });
    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: orgId,
        userId: String((memberReg.json.user as { id: string }).id),
        roleId: viewerRole.id,
      },
    });
    const forbiddenBilling = await api("GET", "/orgs/current/billing", {
      headers: { Authorization: `Bearer ${viewerToken}`, "x-credify-org": orgId },
    });
    expect(forbiddenBilling.status).toBe(403);

    // Invalid Stripe webhook signature -> 400 with zero DB writes
    const badSigHook = await api("POST", "/webhooks/stripe", {
      rawBody: JSON.stringify({
        id: "evt_bad_sig",
        type: "checkout.session.completed",
        data: { object: {} },
      }),
      headers: { "stripe-signature": "t=1,v1=deadbeef" },
    });
    expect(badSigHook.status).toBe(400);
    expect(await prisma.billingWebhookEvent.count()).toBe(0);

    // Signed checkout.session.completed upgrades org to starter
    const sendSignedWebhook = async (eventObj: Record<string, unknown>) => {
      const payload = JSON.stringify(eventObj);
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", stripeWebhookSecret)
        .update(`${timestamp}.${payload}`, "utf8")
        .digest("hex");
      const header = `t=${timestamp},v1=${signature}`;
      return api("POST", "/webhooks/stripe", {
        rawBody: payload,
        headers: { "stripe-signature": header },
      });
    };

    const checkoutEvent = {
      id: "evt_e2e_checkout_1",
      object: "event",
      type: "checkout.session.completed",
      data: {
        object: {
          mode: "subscription",
          payment_status: "paid",
          client_reference_id: orgId,
          customer: "cus_e2e_1",
          subscription: "sub_e2e_1",
          metadata: { organizationId: orgId, planKey: "starter" },
        },
      },
    };

    const hookOk = await sendSignedWebhook(checkoutEvent);
    expect(hookOk.status).toBe(200);
    expect(hookOk.json).toEqual({ received: true });

    // Replay same event -> duplicate: true
    const hookDup = await sendSignedWebhook(checkoutEvent);
    expect(hookDup.status).toBe(200);
    expect(hookDup.json).toEqual({ received: true, duplicate: true });

    // Now 3rd workspace succeeds under starter
    const ws3Unlocked = await api("POST", "/workspaces", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
      body: { name: "Third", slug: "third" },
    });
    expect(ws3Unlocked.status).toBe(201);

    // invoice.paid cycle rollover resets periodCredentialsIssued & deducts overage from extraCredits
    await prisma.organization.update({
      where: { id: orgId },
      data: {
        extraCredits: 400,
        periodCredentialsIssued: 2600,
        billingInterval: "month",
        billingPeriodStart: new Date("2026-10-01T00:00:00.000Z"),
      },
    });
    const invoiceRes = await sendSignedWebhook({
      id: "evt_e2e_invoice_1",
      object: "event",
      type: "invoice.paid",
      data: {
        object: {
          customer: "cus_e2e_1",
          billing_reason: "subscription_cycle",
          period_start: 1793491200,
          period_end: 1796083200,
        },
      },
    });
    expect(invoiceRes.status).toBe(200);

    const postInvoiceSummary = await api("GET", "/orgs/current/billing", {
      headers: { Authorization: `Bearer ${accessToken}`, "x-credify-org": orgId },
    });
    expect(postInvoiceSummary.status).toBe(200);
    expect(postInvoiceSummary.json.extraCredits).toBe(300);
    expect((postInvoiceSummary.json.usage as { monthlyIssued: number }).monthlyIssued).toBe(0);
    expect(postInvoiceSummary.json.hasBillingCustomer).toBe(true);
    expect(postInvoiceSummary.json.hasActiveSubscription).toBe(true);
    expect(postInvoiceSummary.json).not.toHaveProperty("stripeCustomerId");

    // customer.subscription.deleted downgrades non-destructively to free without deleting workspaces
    const cancelRes = await sendSignedWebhook({
      id: "evt_e2e_cancel_1",
      object: "event",
      type: "customer.subscription.deleted",
      data: {
        object: {
          id: "sub_e2e_1",
          customer: "cus_e2e_1",
          metadata: { organizationId: orgId },
        },
      },
    });
    expect(cancelRes.status).toBe(200);

    const activeWorkspaces = await prisma.workspace.count({
      where: { organizationId: orgId, deletedAt: null },
    });
    expect(activeWorkspaces).toBe(3);

    const orgAfterCancel = await prisma.organization.findUniqueOrThrow({
      where: { id: orgId },
      select: { planKey: true, stripeSubscriptionId: true },
    });
    expect(orgAfterCancel.planKey).toBe("free");
    expect(orgAfterCancel.stripeSubscriptionId).toBeNull();
  });
});
