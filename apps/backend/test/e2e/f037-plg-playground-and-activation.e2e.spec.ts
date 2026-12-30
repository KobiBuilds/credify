import { randomBytes } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService } from "@credify/server";
import { createLiveBackendApp, flushE2eRedis, type LiveBackendApp } from "./helpers/e2e-app.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("F037 PLG Public /try Playground & 60-Second Workspace Activation E2E (AC-2, AC-3)", () => {
  const runId = randomBytes(4).toString("hex");
  let ctx: LiveBackendApp;
  let prisma: PrismaService;

  beforeAll(async () => {
    ctx = await createLiveBackendApp();
    prisma = ctx.app.get(PrismaService);
  });

  beforeEach(async () => {
    await flushE2eRedis();
  });

  afterAll(async () => {
    await ctx.close();
  });

  async function registerUser(
    email: string,
    name: string,
  ): Promise<{ cookie: string; userId: string }> {
    const res = await fetch(`${ctx.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, name, password: "StrongPassword123!" }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { user: { id: string } };
    const setCookies = res.headers.getSetCookie();
    const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
    return { cookie, userId: body.user.id };
  }

  it("serves 24 public playground starters, cached PNG thumbnails, and watermarked ephemeral PNG previews with zero DB writes and custom-domain 404/CORS isolation (AC-3)", async () => {
    const startersRes = await fetch(`${ctx.baseUrl}/api/public/playground/starters`);
    expect(startersRes.status).toBe(200);
    const startersBody = (await startersRes.json()) as {
      items: Array<{
        key: string;
        name: string;
        kind: string;
        category: string;
        thumbnailUrl: string;
        defaultAccentColorHex: string;
      }>;
    };
    expect(startersBody.items).toHaveLength(24);
    expect(startersBody.items[0]?.thumbnailUrl).toBe(
      `/api/public/playground/starters/${startersBody.items[0]?.key}/thumbnail`,
    );

    // Static raw thumbnail endpoint returns valid PNG + cache/CORP/nosniff headers
    const thumbRes = await fetch(
      `${ctx.baseUrl}/api/public/playground/starters/cert_classic_academic/thumbnail`,
    );
    expect(thumbRes.status).toBe(200);
    expect(thumbRes.headers.get("content-type")).toBe("image/png");
    expect(thumbRes.headers.get("cache-control")).toBe("public, max-age=86400");
    expect(thumbRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(thumbRes.headers.get("x-content-type-options")).toBe("nosniff");
    const thumbBuf = Buffer.from(await thumbRes.arrayBuffer());
    expect(thumbBuf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);

    // Unknown starter key returns 404
    const unknownThumb = await fetch(
      `${ctx.baseUrl}/api/public/playground/starters/does_not_exist/thumbnail`,
    );
    expect(unknownThumb.status).toBe(404);

    // Count DB tables before preview render
    const [designsBefore, achievementsBefore, credsBefore] = await Promise.all([
      prisma.designTemplate.count(),
      prisma.achievement.count(),
      prisma.issuedCredential.count(),
    ]);

    // Live ephemeral PNG preview render
    const previewRes = await fetch(`${ctx.baseUrl}/api/public/playground/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        starterKey: "cert_classic_academic",
        accentColorHex: "#0F766E",
        issuerName: "Acme Playground University",
        achievementName: "Verified Cloud Systems Architect",
        achievementDescription: "Completed ephemeral playground render test.",
        recipientName: "Ada Lovelace",
      }),
    });
    expect(previewRes.status).toBe(200);
    expect(previewRes.headers.get("content-type")).toBe("image/png");
    expect(previewRes.headers.get("cache-control")).toBe("no-store");
    expect(previewRes.headers.get("x-content-type-options")).toBe("nosniff");
    const previewBuf = Buffer.from(await previewRes.arrayBuffer());
    expect(previewBuf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(previewBuf.length).toBeGreaterThan(2_000);

    // Zero database rows persisted by ephemeral preview
    const [designsAfter, achievementsAfter, credsAfter] = await Promise.all([
      prisma.designTemplate.count(),
      prisma.achievement.count(),
      prisma.issuedCredential.count(),
    ]);
    expect(designsAfter).toBe(designsBefore);
    expect(achievementsAfter).toBe(achievementsBefore);
    expect(credsAfter).toBe(credsBefore);

    // Rejects invalid starterKey / oversized fields with 400
    const badPreviewRes = await fetch(`${ctx.baseUrl}/api/public/playground/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        starterKey: "invalid_key",
        issuerName: "Acme",
        achievementName: "Test",
        recipientName: "Ada",
      }),
    });
    expect(badPreviewRes.status).toBe(400);

    // Rate limiting honors TRY_PLAYGROUND_RENDERS_PER_IP_MIN dynamically
    // (2 requests above already incremented the in-process test bucket; limit=3 allows 1 more, then 429)
    const prevLimit = process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN;
    process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN = "3";
    try {
      const thirdOk = await fetch(`${ctx.baseUrl}/api/public/playground/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          starterKey: "badge_crest_shield",
          accentColorHex: "#4F46E5",
          issuerName: "Rate Test Org",
          achievementName: "Shield Badge",
          recipientName: "Grace Hopper",
        }),
      });
      expect(thirdOk.status).toBe(200);

      const limited = await fetch(`${ctx.baseUrl}/api/public/playground/preview`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          starterKey: "badge_crest_shield",
          accentColorHex: "#4F46E5",
          issuerName: "Rate Test Org",
          achievementName: "Shield Badge",
          recipientName: "Grace Hopper",
        }),
      });
      expect(limited.status).toBe(429);
    } finally {
      if (prevLimit === undefined) {
        delete process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN;
      } else {
        process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN = prevLimit;
      }
    }

    // Custom-domain isolation: seed an active CustomDomain and assert 404 on all 3 routes + CORS rejection
    const owner = await registerUser(`f037-cd-${runId}@example.test`, "Custom Domain Owner");
    const orgRes = await fetch(`${ctx.baseUrl}/api/orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({ name: "White Label Corp", slug: `white-label-${runId}` }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as { organization: { id: string } };
    const customHost = `creds.whitelabel-${runId}.test`;

    await prisma.customDomain.create({
      data: {
        id: generatePrefixedId("dom"),
        organizationId: orgBody.organization.id,
        hostname: customHost,
        provider: "caddy_on_demand",
        cnameTarget: "portal.credify.test",
        dnsRecordsJson: [],
        status: "ACTIVE",
        verificationToken: `verify-f037-${runId}`,
        verifiedAt: new Date(),
      },
    });

    await flushE2eRedis();

    // Forwarded custom host via Host header (verified custom domain) returns 404 on all 3 playground endpoints
    const [cdStarters, cdThumb, cdPreview] = await Promise.all([
      request(ctx.app.getHttpServer())
        .get("/api/public/playground/starters")
        .set("Host", customHost),
      request(ctx.app.getHttpServer())
        .get("/api/public/playground/starters/cert_classic_academic/thumbnail")
        .set("Host", customHost),
      request(ctx.app.getHttpServer())
        .post("/api/public/playground/preview")
        .set("Host", customHost)
        .send({
          starterKey: "cert_classic_academic",
          issuerName: "Blocked",
          achievementName: "Blocked",
          recipientName: "Blocked",
        }),
    ]);
    expect(cdStarters.status).toBe(404);
    expect(cdThumb.status).toBe(404);
    expect(cdPreview.status).toBe(404);

    // Custom-domain CORS must NOT allow /api/public/playground/* even from a verified custom domain Origin
    const corsRes = await request(ctx.app.getHttpServer())
      .get("/api/public/playground/starters")
      .set("Origin", `https://${customHost}`);
    expect(corsRes.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("persists optional brandPrimaryColor on org creation, computes live activation status, quick-issues 1 live self-credential even before email verification, and blocks VIEWER (AC-2)", async () => {
    const owner = await registerUser(`f037-founder-${runId}@acme-plg.test`, "PLG Founder");

    // Invalid hex color rejected with 400
    const badOrgRes = await fetch(`${ctx.baseUrl}/api/orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        name: "Bad Color Org",
        slug: `bad-color-${runId}`,
        brandPrimaryColor: "teal",
      }),
    });
    expect(badOrgRes.status).toBe(400);

    // Valid brandPrimaryColor persisted during onboarding
    const orgRes = await fetch(`${ctx.baseUrl}/api/orgs`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: owner.cookie },
      body: JSON.stringify({
        name: "Acme PLG Academy",
        slug: `acme-plg-${runId}`,
        brandPrimaryColor: "#0F766E",
      }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const orgId = orgBody.organization.id;
    const workspaceId = orgBody.defaultWorkspace.id;
    const authHeaders = {
      cookie: owner.cookie,
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
      "content-type": "application/json",
    };

    // Confirm brandPrimaryColor normalized and persisted on org branding
    const brandingRes = await fetch(`${ctx.baseUrl}/api/orgs/current/branding`, {
      headers: authHeaders,
    });
    expect(brandingRes.status).toBe(200);
    const brandingBody = (await brandingRes.json()) as {
      branding: { brandPrimaryColor: string | null };
    };
    expect(brandingBody.branding.brandPrimaryColor).toBe("#0F766E");

    // Initial activation status: branding set (1/4)
    const status1Res = await fetch(`${ctx.baseUrl}/api/workspaces/current/activation-status`, {
      headers: authHeaders,
    });
    expect(status1Res.status).toBe(200);
    const status1 = (await status1Res.json()) as {
      hasBranding: boolean;
      hasDesign: boolean;
      hasAchievement: boolean;
      hasIssuedCredential: boolean;
      hasViewedPortal: boolean;
      firstCredentialPublicCode: string | null;
      completedSteps: number;
      totalSteps: number;
    };
    expect(status1).toEqual({
      hasBranding: true,
      hasDesign: false,
      hasAchievement: false,
      hasIssuedCredential: false,
      hasViewedPortal: false,
      firstCredentialPublicCode: null,
      completedSteps: 1,
      totalSteps: 4,
    });

    // 1-click quick-issue-self succeeds for UNVERIFIED owner (self-email soft-gate)
    const quickRes = await fetch(
      `${ctx.baseUrl}/api/workspaces/current/activation/quick-issue-self`,
      {
        method: "POST",
        headers: authHeaders,
      },
    );
    expect(quickRes.status).toBe(201);
    const quickBody = (await quickRes.json()) as {
      credentialId: string;
      publicCode: string;
      portalUrl: string;
    };
    expect(quickBody.credentialId).toMatch(/^crd_/);
    expect(quickBody.publicCode.length).toBeGreaterThanOrEqual(8);
    expect(quickBody.portalUrl).toContain(`/c/${quickBody.publicCode}`);

    // Activation status advances to 3/4 (branding + design + issued)
    const status2Res = await fetch(`${ctx.baseUrl}/api/workspaces/current/activation-status`, {
      headers: authHeaders,
    });
    expect(status2Res.status).toBe(200);
    const status2 = (await status2Res.json()) as typeof status1;
    expect(status2).toEqual({
      hasBranding: true,
      hasDesign: true,
      hasAchievement: true,
      hasIssuedCredential: true,
      hasViewedPortal: false,
      firstCredentialPublicCode: quickBody.publicCode,
      completedSteps: 3,
      totalSteps: 4,
    });

    // Opening the public portal + recording its VIEW beacon sets firstViewedAt -> 4/4 complete!
    const portalRes = await fetch(
      `${ctx.baseUrl}/api/public/portal/credentials/${encodeURIComponent(quickBody.publicCode)}`,
    );
    expect(portalRes.status).toBe(200);

    const viewRes = await fetch(`${ctx.baseUrl}/api/public/analytics/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credentialId: quickBody.credentialId, eventType: "VIEW" }),
    });
    expect(viewRes.status).toBe(202);

    const status3Res = await fetch(`${ctx.baseUrl}/api/workspaces/current/activation-status`, {
      headers: authHeaders,
    });
    expect(status3Res.status).toBe(200);
    const status3 = (await status3Res.json()) as typeof status1;
    expect(status3.hasViewedPortal).toBe(true);
    expect(status3.completedSteps).toBe(4);
    expect(status3.totalSteps).toBe(4);

    // Second quick-issue-self reuses existing achievement/design without duplicating starter templates
    const [designCountBefore, achievementCountBefore] = await Promise.all([
      prisma.designTemplate.count({ where: { workspaceId, deletedAt: null } }),
      prisma.achievement.count({ where: { workspaceId, deletedAt: null } }),
    ]);
    const quickRes2 = await fetch(
      `${ctx.baseUrl}/api/workspaces/current/activation/quick-issue-self`,
      {
        method: "POST",
        headers: authHeaders,
      },
    );
    expect(quickRes2.status).toBe(201);
    const [designCountAfter, achievementCountAfter] = await Promise.all([
      prisma.designTemplate.count({ where: { workspaceId, deletedAt: null } }),
      prisma.achievement.count({ where: { workspaceId, deletedAt: null } }),
    ]);
    expect(designCountAfter).toBe(designCountBefore);
    expect(achievementCountAfter).toBe(achievementCountBefore);

    // VIEWER role can read activation-status (200) but is forbidden from quick-issue-self (403)
    const viewerEmail = `f037-viewer-${runId}@acme-plg.test`;
    const viewer = await registerUser(viewerEmail, "Workspace Viewer");
    const viewerRole = await prisma.role.findFirstOrThrow({
      where: { key: "VIEWER" },
      select: { id: true },
    });
    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: orgId,
        userId: viewer.userId,
        roleId: viewerRole.id,
      },
    });
    const addWsMember = await fetch(`${ctx.baseUrl}/api/workspaces/current/members`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ userId: viewer.userId, roleKey: "VIEWER" }),
    });
    expect(addWsMember.status).toBe(201);

    const viewerHeaders = {
      cookie: viewer.cookie,
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
    };
    const viewerStatus = await fetch(`${ctx.baseUrl}/api/workspaces/current/activation-status`, {
      headers: viewerHeaders,
    });
    expect(viewerStatus.status).toBe(200);

    const viewerQuickIssue = await fetch(
      `${ctx.baseUrl}/api/workspaces/current/activation/quick-issue-self`,
      {
        method: "POST",
        headers: viewerHeaders,
      },
    );
    expect(viewerQuickIssue.status).toBe(403);
  });
});
