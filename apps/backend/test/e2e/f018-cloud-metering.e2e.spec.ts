import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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

describe("F018 Live E2E: Dual-Axis Cloud Metering, Law #5 Revocation Free Slot & Stripe Meter Outbox", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let billingService: BillingService;
  let stripeProvider: StripeMeteredProvider;
  const originalEnv = { ...process.env };

  async function resetDbAndRedis(): Promise<void> {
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

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "true";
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
            customDomains: 0,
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
              stripePriceId: "price_e2e_starter",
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
            customDomains: 1,
          },
          overage: { mode: "stripe_metered" },
        },
        growth: {
          label: "Growth",
          summary: "Growth e2e tier.",
          visibility: "public",
          sortOrder: 20,
          prices: {
            monthly: {
              stripePriceId: "price_e2e_growth",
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
            customDomains: 5,
          },
          overage: { mode: "stripe_metered" },
        },
        scale: {
          label: "Scale",
          summary: "Scale e2e tier.",
          visibility: "public",
          sortOrder: 30,
          prices: {
            monthly: {
              stripePriceId: "price_e2e_scale",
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
          overage: { mode: "stripe_metered" },
        },
      },
    });
    delete process.env.BILLING_PLANS_FILE;
    process.env.STRIPE_SECRET_KEY = "stripe-e2e-dummy-key";
    process.env.STRIPE_WEBHOOK_SECRET = "stripe-e2e-dummy-webhook";
    process.env.STRIPE_METER_EVENT_ISSUED = "credify.credentials_issued";
    process.env.STRIPE_METER_EVENT_ACTIVE_HOSTED = "credify.active_hosted_credentials";

    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    billingService = live.app.get(BillingService);
    stripeProvider = live.app.get(StripeMeteredProvider);
  });

  beforeEach(async () => {
    await resetDbAndRedis();
    stripeProvider.setClientForTesting(null);
  });

  afterAll(async () => {
    stripeProvider.setClientForTesting(null);
    await live.close();
    process.env = { ...originalEnv };
  });

  it("AC-1..AC-3: tracks activeHostedCredentials & annualCredentials, frees slots on REVOKED (Law #5), hard-stops FREE (402), and passes paid burst overage with idempotent Stripe meter flush", async () => {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Cloud Owner",
        email: "cloud-owner@acme.edu",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "cloud-owner@acme.edu");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Cloud University", slug: "cloud-university" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    const orgId = orgBody.organization.id;
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
      "x-credify-org": orgId,
      "x-credify-workspace": orgBody.defaultWorkspace.id,
    };

    const liveKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Cloud Live Key",
        mode: "LIVE",
        scopes: ["credentials:read", "credentials:write", "credentials:revoke"],
      }),
    });
    const { rawKey: liveKey } = (await liveKeyRes.json()) as { rawKey: string };

    const testKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "Cloud Test Key",
        mode: "TEST",
        scopes: ["credentials:write"],
      }),
    });
    const { rawKey: testKey } = (await testKeyRes.json()) as { rawKey: string };

    // 1. Issue 3 live credentials -> usage.activeHostedCredentials === 3 & annualCredentials === 3
    const issuedIds: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${liveKey}`,
        },
        body: JSON.stringify({
          recipientName: `Student ${i}`,
          recipientEmail: `student${i}@acme.edu`,
          achievementName: "Cloud Honors",
          achievementDescription: "Completed Cloud Honors.",
          sendRecipientEmail: false,
        }),
      });
      expect(res.status).toBe(201);
      issuedIds.push(((await res.json()) as { id: string }).id);
    }

    const summary1 = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as {
      meteredOverageEnabled: boolean;
      usage: { monthlyIssued: number; annualIssued: number; activeHosted: number };
      availablePlans: Array<{ key: string; prices: Array<Record<string, unknown>> }>;
    };
    expect(summary1.meteredOverageEnabled).toBe(false);
    expect(summary1.usage.activeHosted).toBe(3);
    expect(summary1.usage.annualIssued).toBe(3);
    expect(summary1.usage.monthlyIssued).toBe(3);
    expect(summary1.availablePlans.map((p) => p.key)).toEqual([
      "free",
      "starter",
      "growth",
      "scale",
    ]);
    expect(
      summary1.availablePlans.every((p) => p.prices.every((pr) => !("stripePriceId" in pr))),
    ).toBe(true);

    // 2. Revoke 1 credential (deletedAt === null) + issue 1 isTest credential -> activeHosted === 2
    const revokeRes = await fetch(`${live.baseUrl}/api/v1/credentials/${issuedIds[0]}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey}`,
      },
      body: JSON.stringify({ reason: "Revoked for Law #5 metering check" }),
    });
    expect(revokeRes.status).toBe(200);

    const testRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testKey}`,
      },
      body: JSON.stringify({
        recipientName: "Sandbox Learner",
        recipientEmail: "sandbox@acme.edu",
        achievementName: "Sandbox",
        achievementDescription: "Test only.",
        sendRecipientEmail: false,
      }),
    });
    expect(testRes.status).toBe(201);

    const summary2 = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as { usage: { activeHosted: number } };
    expect(summary2.usage.activeHosted).toBe(2);

    // Revoked credential still serves HTTP 200 REVOKED publicly (Law #5)
    const publicRevoked = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${issuedIds[0]}`,
    );
    expect(publicRevoked.status).toBe(200);
    expect(
      ((await publicRevoked.json()) as { credential: { status: string } }).credential.status,
    ).toBe("REVOKED");

    // 3. free tier hard-stops at 250 with 402 PlanLimitExceededException in PlanGateGuard
    await prisma.organization.update({
      where: { id: orgId },
      data: { periodCredentialsIssued: 250 },
      select: { id: true },
    });
    const freeBlockedRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey}`,
      },
      body: JSON.stringify({
        recipientName: "Blocked Earner",
        recipientEmail: "blocked@acme.edu",
        achievementName: "Blocked",
        achievementDescription: "Should 402 on free.",
        sendRecipientEmail: false,
      }),
    });
    expect(freeBlockedRes.status).toBe(402);

    // 4. Upgrade org to starter (stripe_metered) with active Stripe subscription + exceed 2,500 base cap -> passes PlanGateGuard (201) + creates 1 BillingMeterDelivery
    await prisma.organization.update({
      where: { id: orgId },
      data: {
        planKey: "starter",
        stripeCustomerId: "cus_e2e_starter_1",
        stripeSubscriptionId: "sub_e2e_starter_1",
        periodCredentialsIssued: 2500,
        annualCredentialsIssued: 25_000,
      },
      select: { id: true },
    });

    const summaryStarter = (await (
      await fetch(`${live.baseUrl}/api/orgs/current/billing`, { headers })
    ).json()) as { meteredOverageEnabled: boolean };
    expect(summaryStarter.meteredOverageEnabled).toBe(true);

    const paidBurstRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey}`,
      },
      body: JSON.stringify({
        recipientName: "Graduation Burst",
        recipientEmail: "burst@acme.edu",
        achievementName: "Graduation 2026",
        achievementDescription: "Burst issuance.",
        sendRecipientEmail: false,
      }),
    });
    expect(paidBurstRes.status).toBe(201);
    const burstCred = (await paidBurstRes.json()) as { id: string };

    const meterRows = await prisma.billingMeterDelivery.findMany({
      where: { organizationId: orgId },
      select: {
        id: true,
        meterEventName: true,
        idempotencyIdentifier: true,
        value: true,
        status: true,
      },
    });
    expect(meterRows).toHaveLength(1);
    expect(meterRows[0]).toMatchObject({
      meterEventName: "credify.credentials_issued",
      idempotencyIdentifier: `issue:${burstCred.id}`,
      value: 1,
      status: "PENDING",
    });

    // 5. Flush meter deliveries against mock Stripe client -> REPORTED & zero duplicates on re-run
    const meterCreateSpy = vi.fn().mockResolvedValue({ identifier: "ok" });
    stripeProvider.setClientForTesting({
      billing: { meterEvents: { create: meterCreateSpy } },
    } as never);

    const flush1 = await billingService.flushPendingBillingMeterEvents(50);
    expect(flush1).toEqual({ billingEnabled: true, reportedCount: 1, failedCount: 0 });
    expect(meterCreateSpy).toHaveBeenCalledTimes(1);

    const flush2 = await billingService.flushPendingBillingMeterEvents(50);
    expect(flush2).toEqual({ billingEnabled: true, reportedCount: 0, failedCount: 0 });
    expect(meterCreateSpy).toHaveBeenCalledTimes(1);

    // 6. Revoke remaining active credentials -> snapshotActiveHostedCredentialsMeter emits value: 0 gauge
    for (const id of [issuedIds[1]!, issuedIds[2]!, burstCred.id]) {
      const r = await fetch(`${live.baseUrl}/api/v1/credentials/${id}/revoke`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${liveKey}`,
        },
        body: JSON.stringify({ reason: "Clear active count for gauge test" }),
      });
      expect(r.status).toBe(200);
    }

    const snap = await billingService.snapshotActiveHostedCredentialsMeter("2026-11-29T22");
    expect(snap).toEqual({ billingEnabled: true, snapshotsQueued: 1 });
    const flushSnap = await billingService.flushPendingBillingMeterEvents(50);
    expect(flushSnap).toEqual({ billingEnabled: true, reportedCount: 1, failedCount: 0 });
    expect(meterCreateSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        event_name: "credify.active_hosted_credentials",
        identifier: `active:${orgId}:2026-11-29T22`,
        payload: {
          stripe_customer_id: "cus_e2e_starter_1",
          value: "0",
        },
      }),
    );
  });
});
