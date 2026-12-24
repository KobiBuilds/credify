import { createHash } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  CredentialArtifactService,
  PrismaService,
  generateCredentialClaimToken,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F012 Live E2E: Privacy Analytics, Claims, HKDF Learner Auth Isolation & Public Backpack", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let artifactService: CredentialArtifactService;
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
  }

  async function bootstrapOrg(
    email: string,
    name: string,
    slug: string,
  ): Promise<{
    token: string;
    orgId: string;
    workspaceId: string;
  }> {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${name} Owner`,
        email,
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    return {
      token: accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
    };
  }

  function extractCookieValue(
    setCookieHeaders: string[] | string | undefined,
    name: string,
  ): string {
    const list = Array.isArray(setCookieHeaders)
      ? setCookieHeaders
      : setCookieHeaders
        ? [setCookieHeaders]
        : [];
    for (const raw of list) {
      const match = raw.match(new RegExp(`^${name}=([^;]+)`));
      if (match) return match[1];
    }
    return "";
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    artifactService = live.app.get(CredentialArtifactService);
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

  it("AC-1..AC-4: tracks deduped views, bots, idempotent claims, server-side downloads, shares, verifies, overview KPIs & formula-safe CSV", async () => {
    const acme = await bootstrapOrg("analytics@acme.edu", "Acme Academy", "acme-analytics");

    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acme.token}`,
        "x-credify-org": acme.orgId,
        "x-credify-workspace": acme.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "=SUM(A1)",
        recipientEmail: "ada@acme.edu",
        achievementName: "Privacy Engineering",
        achievementDescription: "Completed privacy track.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const cred = (await issueRes.json()) as { id: string };
    await artifactService.renderAndBakeAndStore({
      organizationId: acme.orgId,
      workspaceId: acme.workspaceId,
      credentialId: cred.id,
      revision: 1,
    });

    const internalCred = await prisma.issuedCredential.findUniqueOrThrow({
      where: { id: cred.id },
      select: { id: true, identitySalt: true },
    });
    const validClaimToken = generateCredentialClaimToken(
      internalCred.id,
      internalCred.identitySalt,
    );

    // 1. Bot UA ignored; real visitor dedupes uniqueViewsCount via live Redis 8
    const botRes = await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .set("User-Agent", "LinkedInBot/1.0")
      .send({ credentialId: cred.id, eventType: "VIEW" })
      .expect(202);
    expect(botRes.body.accepted).toBe(false);

    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .set("User-Agent", "Mozilla/5.0 Chrome/130")
      .send({ credentialId: cred.id, eventType: "VIEW" })
      .expect(202);
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .set("User-Agent", "Mozilla/5.0 Chrome/130")
      .send({ credentialId: cred.id, eventType: "VIEW" })
      .expect(202);

    // 2. CLAIM: wrong-length invalid token returns 403 (never 500), valid token is idempotent once
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "CLAIM", claimToken: "short-invalid" })
      .expect(403);

    const claim1 = await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "CLAIM", claimToken: validClaimToken })
      .expect(202);
    expect(claim1.body).toEqual({ accepted: true, claimed: true });

    const claim2 = await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "CLAIM", claimToken: validClaimToken })
      .expect(202);
    expect(claim2.body).toEqual({ accepted: true, claimed: false });

    // 3. DOWNLOAD: real PDF download increments server-side; client beacon rejects pdf (400) and accepts jsonld
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${cred.id}/download?format=pdf`)
      .expect(200);
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "DOWNLOAD", format: "pdf" })
      .expect(400);
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "DOWNLOAD", format: "jsonld" })
      .expect(202);

    // 4. SHARE + VERIFY beacons
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "SHARE", channel: "linkedin" })
      .expect(202);
    await request(live.app.getHttpServer())
      .post("/api/public/analytics/events")
      .send({ credentialId: cred.id, eventType: "VERIFY" })
      .expect(202);

    // 5. Overview KPIs + credential detail + formula-safe CSV export
    const overviewRes = await request(live.app.getHttpServer())
      .get("/api/analytics/overview")
      .set("Authorization", `Bearer ${acme.token}`)
      .set("x-credify-org", acme.orgId)
      .set("x-credify-workspace", acme.workspaceId)
      .expect(200);
    expect(overviewRes.body.kpis.totalIssued).toBe(1);
    expect(overviewRes.body.kpis.totalClaimed).toBe(1);
    expect(overviewRes.body.kpis.claimRatePct).toBe(100);
    expect(overviewRes.body.kpis.totalViews).toBe(2);
    expect(overviewRes.body.kpis.totalUniqueViews).toBe(1);
    expect(overviewRes.body.kpis.downloadsByFormat.pdf).toBe(1);
    expect(overviewRes.body.kpis.downloadsByFormat.jsonld).toBe(1);
    expect(overviewRes.body.kpis.sharesByChannel.linkedin).toBe(1);
    expect(overviewRes.body.kpis.totalVerifies).toBe(1);

    const detailRes = await request(live.app.getHttpServer())
      .get(`/api/analytics/credentials/${cred.id}`)
      .set("Authorization", `Bearer ${acme.token}`)
      .set("x-credify-org", acme.orgId)
      .set("x-credify-workspace", acme.workspaceId)
      .expect(200);
    expect(detailRes.body.firstViewedAt).toBeTruthy();
    expect(detailRes.body.claimedAt).toBeTruthy();

    const csvRes = await request(live.app.getHttpServer())
      .get("/api/analytics/export.csv")
      .set("Authorization", `Bearer ${acme.token}`)
      .set("x-credify-org", acme.orgId)
      .set("x-credify-workspace", acme.workspaceId)
      .expect(200)
      .expect("Content-Type", /text\/csv/);
    expect(csvRes.text).toContain("'=SUM(A1)");
  });

  it("AC-5..AC-7: enforces magic-link auth, bidirectional Issuer<->Learner JWT isolation, custom-domain portfolio scoping, revoked exclusion & clean delete + re-signup", async () => {
    const acme = await bootstrapOrg("bp-acme@acme.edu", "Acme Academy", "bp-acme");
    const other = await bootstrapOrg("bp-other@other.org", "Other Org", "bp-other");

    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acme.token}`,
        "x-credify-org": acme.orgId,
        "x-credify-workspace": acme.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-learner@acme.edu",
        achievementName: "Quantum Computing",
        achievementDescription: "Completed quantum track.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const cred = (await issueRes.json()) as { id: string };

    // 1. Seed a known magic link token directly to verify end-to-end verification flow
    const rawToken = "e2e-learner-magic-link-token-0123456789abcdef";
    await prisma.learnerMagicLinkToken.create({
      data: {
        id: generatePrefixedId("lml"),
        email: "ada-learner@acme.edu",
        tokenHash: createHash("sha256").update(rawToken, "utf8").digest("hex"),
        contextCredentialId: cred.id,
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });

    const verifyRes = await request(live.app.getHttpServer())
      .post("/api/learner/auth/verify-magic-link")
      .send({ token: rawToken })
      .expect(200);
    const firstProfileId = verifyRes.body.profile.id as string;
    const learnerCookie = extractCookieValue(
      verifyRes.headers["set-cookie"],
      "credify_learner_session",
    );
    expect(learnerCookie.length).toBeGreaterThan(20);

    // Reusing single-use magic link fails with 401
    await request(live.app.getHttpServer())
      .post("/api/learner/auth/verify-magic-link")
      .send({ token: rawToken })
      .expect(401);

    // 2. Bidirectional Issuer <-> Learner JWT cryptographic isolation (cookie + Bearer)
    await request(live.app.getHttpServer())
      .get("/api/orgs")
      .set("Authorization", `Bearer ${learnerCookie}`)
      .expect(401);
    await request(live.app.getHttpServer())
      .get("/api/orgs")
      .set("Cookie", `access_token=${learnerCookie}`)
      .expect(401);
    await request(live.app.getHttpServer())
      .get("/api/learner/backpack")
      .set("Authorization", `Bearer ${acme.token}`)
      .expect(401);
    await request(live.app.getHttpServer())
      .get("/api/learner/backpack")
      .set("Cookie", `credify_learner_session=${acme.token}`)
      .expect(401);

    // 3. Learner updates handle & opts credential into public visibility
    await request(live.app.getHttpServer())
      .patch("/api/learner/profile")
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .send({ username: "admin" })
      .expect(400);

    await request(live.app.getHttpServer())
      .patch("/api/learner/profile")
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .send({
        username: "ada-lovelace",
        headline: "Analytical Engine Architect",
        isPublic: true,
      })
      .expect(200);

    await request(live.app.getHttpServer())
      .patch(`/api/learner/credentials/${cred.id}/visibility`)
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .send({ isVisible: true })
      .expect(200);

    // 4. Public profile omits email, supports case-insensitive username, scopes custom domains
    const pubRes = await request(live.app.getHttpServer())
      .get("/api/public/profiles/ADA-LOVELACE")
      .expect(200);
    expect(JSON.stringify(pubRes.body)).not.toContain("ada-learner@acme.edu");
    expect(pubRes.body.credentials).toHaveLength(1);
    expect(pubRes.body.credentials[0].id).toBe(cred.id);

    // Custom domain for Acme succeeds; custom domain for Other Org returns 404 (0 visible creds)
    await prisma.customDomain.createMany({
      data: [
        {
          id: generatePrefixedId("dom"),
          organizationId: acme.orgId,
          hostname: "certs.acme.test",
          isPrimary: true,
          provider: "caddy",
          status: "ACTIVE",
          cnameTarget: "domains.credify.test",
          dnsRecordsJson: [],
          verificationToken: "tok-a",
          verifiedAt: new Date(),
        },
        {
          id: generatePrefixedId("dom"),
          organizationId: other.orgId,
          hostname: "certs.other.test",
          isPrimary: true,
          provider: "caddy",
          status: "ACTIVE",
          cnameTarget: "domains.credify.test",
          dnsRecordsJson: [],
          verificationToken: "tok-o",
          verifiedAt: new Date(),
        },
      ],
    });

    const acmeDomainProfile = await request(live.app.getHttpServer())
      .get("/api/public/profiles/ada-lovelace")
      .set("Host", "certs.acme.test")
      .expect(200);
    expect(acmeDomainProfile.body.isCustomDomain).toBe(true);
    expect(acmeDomainProfile.body.credentials).toHaveLength(1);

    await request(live.app.getHttpServer())
      .get("/api/public/profiles/ada-lovelace")
      .set("Host", "certs.other.test")
      .expect(404);

    // 5. DELETE /api/learner/profile immediately invalidates existing 7-day JWT & allows clean re-signup with fresh ID
    await request(live.app.getHttpServer())
      .delete("/api/learner/profile")
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .expect(200);

    // Pre-deletion JWT immediately rejected with 401
    await request(live.app.getHttpServer())
      .get("/api/learner/backpack")
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .expect(401);

    // IssuedCredential still exists untouched!
    const stillExists = await prisma.issuedCredential.findUnique({
      where: { id: cred.id },
      select: { id: true, deletedAt: true },
    });
    expect(stillExists?.deletedAt).toBeNull();

    // Re-signing up with same email creates a brand-new LearnerProfile.id; old JWT remains 401!
    const rawToken2 = "e2e-learner-magic-link-token-second-signup-98765";
    await prisma.learnerMagicLinkToken.create({
      data: {
        id: generatePrefixedId("lml"),
        email: "ada-learner@acme.edu",
        tokenHash: createHash("sha256").update(rawToken2, "utf8").digest("hex"),
        expiresAt: new Date(Date.now() + 15 * 60_000),
      },
    });
    const reSignupRes = await request(live.app.getHttpServer())
      .post("/api/learner/auth/verify-magic-link")
      .send({ token: rawToken2 })
      .expect(200);
    expect(reSignupRes.body.profile.id).not.toBe(firstProfileId);
    expect(reSignupRes.body.profile.headline).toBeNull();

    // Old pre-deletion JWT STILL fails 401 even after re-signup!
    await request(live.app.getHttpServer())
      .get("/api/learner/backpack")
      .set("Cookie", `credify_learner_session=${learnerCookie}`)
      .expect(401);

    // 6. Cross-workspace 404 on GET /api/analytics/credentials/:id (AC-4)
    await request(live.app.getHttpServer())
      .get(`/api/analytics/credentials/${cred.id}`)
      .set("Authorization", `Bearer ${other.token}`)
      .set("x-credify-org", other.orgId)
      .set("x-credify-workspace", other.workspaceId)
      .expect(404);

    // 7. POST /api/learner/auth/magic-link enforces anti-enumeration 200 and pre-lookup per-email 429 on 4th request (AC-5)
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const mlRes = await request(live.app.getHttpServer())
        .post("/api/learner/auth/magic-link")
        .send({ email: "nobody-rate-limit@example.com" })
        .expect(200);
      expect(mlRes.body.sent).toBe(true);
    }
    await request(live.app.getHttpServer())
      .post("/api/learner/auth/magic-link")
      .send({ email: "nobody-rate-limit@example.com" })
      .expect(429);

    // 8. REVOKED credentials are excluded from public /api/public/profiles/:username (AC-7)
    const reSignupCookie = String(reSignupRes.headers["set-cookie"] ?? "").match(
      /credify_learner_session=([^;]+)/,
    )?.[1];
    expect(reSignupCookie).toBeTruthy();

    await request(live.app.getHttpServer())
      .patch("/api/learner/profile")
      .set("Cookie", `credify_learner_session=${reSignupCookie}`)
      .send({ username: "ada-revoked-check", isPublic: true })
      .expect(200);
    await request(live.app.getHttpServer())
      .patch(`/api/learner/credentials/${cred.id}/visibility`)
      .set("Cookie", `credify_learner_session=${reSignupCookie}`)
      .send({ isVisible: true })
      .expect(200);

    // Revoke cred -> must disappear from public profile while profile remains 200 on platform host
    await request(live.app.getHttpServer())
      .post(`/api/credentials/${cred.id}/revoke`)
      .set("Authorization", `Bearer ${acme.token}`)
      .set("x-credify-org", acme.orgId)
      .set("x-credify-workspace", acme.workspaceId)
      .send({ reason: "Revoked in E2E profile test" })
      .expect(200);

    const pubAfterRevoke = await request(live.app.getHttpServer())
      .get("/api/public/profiles/ada-revoked-check")
      .expect(200);
    expect(pubAfterRevoke.body.credentials).toHaveLength(0);
  });
});
