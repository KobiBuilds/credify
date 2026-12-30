import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService, hashSuppressedEmail } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  verifyE2eUserEmail,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

describe("F045 Live E2E: EmailDeliveries API, Clones, Single-Issue Parity & Analytics Funnel", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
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
    await prisma.$executeRawUnsafe(`DELETE FROM "${schema}"."roles" WHERE "is_system" = false`);
    await flushE2eRedis();
  }

  async function bootstrapOrg(
    email: string,
    name: string,
    slug: string,
  ): Promise<{ token: string; userId: string; orgId: string; workspaceId: string }> {
    const reg = await request(live.app.getHttpServer())
      .post("/api/auth/register")
      .send({ name: `${name} Owner`, email, password: "SuperSecretPassword123!" })
      .expect(201);
    await verifyE2eUserEmail(live.app, email);
    const token = String(reg.body.accessToken);
    const userId = String(reg.body.user.id);

    const orgRes = await request(live.app.getHttpServer())
      .post("/api/orgs")
      .set("Authorization", `Bearer ${token}`)
      .send({ name, slug })
      .expect(201);

    return {
      token,
      userId,
      orgId: String(orgRes.body.organization.id),
      workspaceId: String(orgRes.body.defaultWorkspace.id),
    };
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.FRONTEND_URL = "http://localhost:3000";
    await resetDbAndRedis();
  });

  it("AC-2 & AC-3: GET /api/credentials/:id/email-deliveries enforces workspace isolation & projection hygiene; GET /api/analytics/overview returns emailFunnel & previousPeriodKpis", async () => {
    const tenant = await bootstrapOrg("ops@f045.test", "F045 Academy", "f045-academy");
    const otherTenant = await bootstrapOrg("other@f045.test", "Other Org", "other-org-f045");
    const headers = {
      Authorization: `Bearer ${tenant.token}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    const secondWs = await request(live.app.getHttpServer())
      .post("/api/workspaces")
      .set({ Authorization: `Bearer ${tenant.token}`, "x-credify-org": tenant.orgId })
      .send({ name: "Second Workspace", slug: "second-ws" })
      .expect(201);

    const credRes = await request(live.app.getHttpServer())
      .post("/api/credentials")
      .set(headers)
      .send({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.test",
        achievementName: "Analytical Engine Fellowship",
        achievementDescription: "Mastery of algorithmic engines.",
        sendRecipientEmail: false,
        externalId: "ext-f045-001",
      })
      .expect(201);

    const credId = String(credRes.body.id);
    expect(credRes.body.sendRecipientEmail).toBe(false);
    expect(credRes.body.externalId).toBe("ext-f045-001");

    // Replaying same externalId returns existing credential idempotently
    const replayRes = await request(live.app.getHttpServer())
      .post("/api/credentials")
      .set(headers)
      .send({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@example.test",
        achievementName: "Analytical Engine Fellowship",
        achievementDescription: "Mastery of algorithmic engines.",
        sendRecipientEmail: false,
        externalId: "ext-f045-001",
      })
      .expect(201);
    expect(replayRes.body.id).toBe(credId);

    const emailHash = hashSuppressedEmail("ada@example.test");
    const now = new Date();
    const todayKey = now.toISOString().slice(0, 10);
    const yesterday = new Date(now.getTime() - 86_400_000);
    const yesterdayKey = yesterday.toISOString().slice(0, 10);

    // Seed EmailDelivery rows: 1 OPENED INITIAL_CLAIM, 1 TEST (excluded from funnel)
    await prisma.emailDelivery.createMany({
      data: [
        {
          id: generatePrefixedId("emd"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: credId,
          recipientEmailHash: emailHash,
          kind: "INITIAL_CLAIM",
          provider: "console",
          providerMessageId: "secret-provider-msg-id-123",
          status: "OPENED",
          sentAt: now,
          deliveredAt: now,
          openedAt: now,
        },
        {
          id: generatePrefixedId("emd"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: credId,
          recipientEmailHash: emailHash,
          kind: "TEST",
          provider: "console",
          providerMessageId: "secret-test-msg-id-456",
          status: "DELIVERED",
          sentAt: now,
          deliveredAt: now,
        },
      ],
    });

    const deliveriesRes = await request(live.app.getHttpServer())
      .get(`/api/credentials/${credId}/email-deliveries`)
      .set(headers)
      .expect(200);

    expect(deliveriesRes.body.items).toHaveLength(2);
    for (const item of deliveriesRes.body.items as Array<Record<string, unknown>>) {
      expect("recipientEmailHash" in item).toBe(false);
      expect("providerMessageId" in item).toBe(false);
      expect("organizationId" in item).toBe(false);
      expect("workspaceId" in item).toBe(false);
      expect("credentialId" in item).toBe(false);
    }

    // Cross-workspace isolation within same org -> 404
    await request(live.app.getHttpServer())
      .get(`/api/credentials/${credId}/email-deliveries`)
      .set({
        Authorization: `Bearer ${tenant.token}`,
        "x-credify-org": tenant.orgId,
        "x-credify-workspace": String(secondWs.body.id),
      })
      .expect(404);

    // Cross-org isolation -> 404
    await request(live.app.getHttpServer())
      .get(`/api/credentials/${credId}/email-deliveries`)
      .set({
        Authorization: `Bearer ${otherTenant.token}`,
        "x-credify-org": otherTenant.orgId,
        "x-credify-workspace": otherTenant.workspaceId,
      })
      .expect(404);

    // Seed analytics daily rows for previous period (yesterday) and current period (today)
    await prisma.credentialAnalyticsDaily.createMany({
      data: [
        {
          id: generatePrefixedId("cad"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: credId,
          date: new Date(`${yesterdayKey}T00:00:00.000Z`),
          viewsCount: 4,
          uniqueViewsCount: 3,
          downloadsPdfCount: 1,
          sharesLinkedinCount: 1,
          ctaClicksCount: 2,
        },
        {
          id: generatePrefixedId("cad"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: credId,
          date: new Date(`${todayKey}T00:00:00.000Z`),
          viewsCount: 10,
          uniqueViewsCount: 7,
          downloadsPdfCount: 2,
          sharesLinkedinCount: 3,
          sharesLinkedinProfileCount: 2,
          sharesLinkedinFeedCount: 1,
          ctaClicksCount: 5,
        },
      ],
    });

    const overviewRes = await request(live.app.getHttpServer())
      .get(`/api/analytics/overview?from=${todayKey}&to=${todayKey}`)
      .set(headers)
      .expect(200);

    // Funnel excludes TEST delivery
    expect(overviewRes.body.emailFunnel).toEqual({
      total: 1,
      sent: 1,
      delivered: 1,
      opened: 1,
      clicked: 0,
      softBounced: 0,
      hardBounced: 0,
      complained: 0,
      suppressed: 0,
      failed: 0,
    });
    expect(overviewRes.body.previousPeriodKpis).toMatchObject({
      totalViews: 4,
      totalUniqueViews: 3,
      totalDownloads: 1,
      totalShares: 1,
      totalCtaClicks: 2,
    });
  });

  it("AC-4: POST /api/designs/:id/clone reserves activeDesignsCount and POST /api/achievements/:id/clone clears soft-deleted designs & attachedEndorsements", async () => {
    const tenant = await bootstrapOrg("clone@f045.test", "Clone Guild", "clone-guild");
    const headers = {
      Authorization: `Bearer ${tenant.token}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    const designRes = await request(live.app.getHttpServer())
      .post("/api/designs")
      .set(headers)
      .send({
        name: "Gold Seal Certificate",
        kind: "CERTIFICATE",
        starterKey: "cert_classic_academic",
      })
      .expect(201);
    const designId = String(designRes.body.id);

    const badgeRes = await request(live.app.getHttpServer())
      .post("/api/designs")
      .set(headers)
      .send({
        name: "Guild Badge",
        kind: "BADGE",
        starterKey: "badge_hex_modern",
      })
      .expect(201);
    const badgeId = String(badgeRes.body.id);

    const orgBefore = await prisma.organization.findUniqueOrThrow({
      where: { id: tenant.orgId },
      select: { activeDesignsCount: true },
    });

    const clonedDesign = await request(live.app.getHttpServer())
      .post(`/api/designs/${designId}/clone`)
      .set(headers)
      .send({})
      .expect(201);

    expect(clonedDesign.body.id).not.toBe(designId);
    expect(clonedDesign.body.name).toBe("Gold Seal Certificate (Copy)");
    expect(clonedDesign.body.starterKey).toBe("cert_classic_academic");

    const orgAfter = await prisma.organization.findUniqueOrThrow({
      where: { id: tenant.orgId },
      select: { activeDesignsCount: true },
    });
    expect(orgAfter.activeDesignsCount).toBe(orgBefore.activeDesignsCount + 1);

    // Create achievement linked to both designs + F043 settings
    const achRes = await request(live.app.getHttpServer())
      .post("/api/achievements")
      .set(headers)
      .send({
        name: "Guild Fellowship",
        description: "Fellowship program",
        certificateDesignId: designId,
        badgeDesignId: badgeId,
        defaultVisibility: "UNLISTED_NOINDEX",
        preventDuplicateRecipientEmail: true,
        searchEngineIndexing: false,
        enrollUrl: "https://guild.example.org/enroll",
      })
      .expect(201);
    const achId = String(achRes.body.id);

    // Soft-delete the certificate design to verify clone nulls stale design links
    await request(live.app.getHttpServer())
      .delete(`/api/designs/${designId}`)
      .set(headers)
      .expect(200);

    const clonedAch = await request(live.app.getHttpServer())
      .post(`/api/achievements/${achId}/clone`)
      .set(headers)
      .send({ name: "Guild Fellowship Cohort 2" })
      .expect(201);

    expect(clonedAch.body.id).not.toBe(achId);
    expect(clonedAch.body.name).toBe("Guild Fellowship Cohort 2");
    expect(clonedAch.body.certificateDesignId).toBeNull();
    expect(clonedAch.body.badgeDesignId).toBe(badgeId);
    expect(clonedAch.body.attachedEndorsements).toEqual([]);
    expect(clonedAch.body.defaultVisibility).toBe("UNLISTED_NOINDEX");
    expect(clonedAch.body.preventDuplicateRecipientEmail).toBe(true);
    expect(clonedAch.body.searchEngineIndexing).toBe(false);
    expect(clonedAch.body.enrollUrl).toBe("https://guild.example.org/enroll");
  });
});
