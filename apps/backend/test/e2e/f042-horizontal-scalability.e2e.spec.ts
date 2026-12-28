import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RedisClientService, VerifierService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F042 Live E2E: Verifier L1 Cache, Public Portal CDN Headers/ETag/304/CORS & Shared RedisClientService", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let verifier: VerifierService;
  let redisClientService: RedisClientService;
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
    verifier.clearVerificationCachesForTesting();
  }

  async function bootstrapOrg(
    email: string,
    name: string,
    slug: string,
  ): Promise<{ token: string; orgId: string; workspaceId: string }> {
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

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    verifier = live.app.get(VerifierService);
    redisClientService = live.app.get(RedisClientService);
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

  it("AC-1, AC-2 & AC-4: serves portal Cache-Control/ETag/304/CORS, hits L1 verifier cache, invalidates on revocation with 0ms lag, enforces no-store on 404/451, and uses shared RedisClientService", async () => {
    // 1. Shared RedisClientService & /api/health/ready are healthy
    expect(redisClientService).toBeDefined();
    if (process.env.FORCE_REDIS_IN_TESTS === "true") {
      expect(redisClientService.isCommandReady()).toBe(true);
    }
    const readyRes = await request(live.app.getHttpServer()).get("/api/health/ready").expect(200);
    expect(readyRes.body).toMatchObject({
      status: "ok",
      checks: {
        redis: { status: "ok" },
      },
    });

    // 2. Host-context emits private cache header and Vary: Origin, Host, X-Credify-Portal-Host
    const hostCtxRes = await request(live.app.getHttpServer())
      .get("/api/public/portal/host-context")
      .set("Origin", "http://localhost:3000")
      .expect(200);
    expect(hostCtxRes.headers["cache-control"]).toBe("private, max-age=15");
    const hostVary = String(hostCtxRes.headers.vary ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase());
    expect(hostVary).toEqual(expect.arrayContaining(["origin", "host", "x-credify-portal-host"]));

    // 3. Issue live & test credentials
    const org = await bootstrapOrg("f042-owner@acme.edu", "F042 Academy", "f042-academy");
    const dashHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${org.token}`,
      "x-credify-org": org.orgId,
      "x-credify-workspace": org.workspaceId,
    };

    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        name: "Horizontal Scaling Mastery",
        description: "Completed distributed architecture exam.",
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string };

    const liveIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@acme.edu",
        sendRecipientEmail: false,
      }),
    });
    expect(liveIssue.status).toBe(201);
    const liveCred = (await liveIssue.json()) as { id: string; publicCode: string };

    const testIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Grace Sandbox",
        recipientEmail: "grace@acme.edu",
        isTest: true,
        sendRecipientEmail: false,
      }),
    });
    expect(testIssue.status).toBe(201);
    const testCred = (await testIssue.json()) as { id: string; publicCode: string };

    // 4. Preflight CORS allows If-None-Match and exposes ETag on cookie-free portal credential route
    const preflight = await request(live.app.getHttpServer())
      .options(`/api/public/portal/credentials/${liveCred.publicCode}`)
      .set("Origin", "https://partner.example.org")
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "If-None-Match")
      .expect(204);
    expect(preflight.headers["access-control-allow-origin"]).toBe("*");
    expect(String(preflight.headers["access-control-allow-headers"])).toContain("If-None-Match");
    expect(String(preflight.headers["access-control-expose-headers"])).toContain("ETag");

    // 5. First GET -> 200 OK with public 15s + 30s SWR Cache-Control, weak ETag, and cold L1 cache miss
    verifier.clearVerificationCachesForTesting();
    const first = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${liveCred.publicCode}`)
      .set("Origin", "https://partner.example.org")
      .expect(200);
    expect(first.headers["cache-control"]).toBe("public, max-age=15, stale-while-revalidate=30");
    const credVary = String(first.headers.vary ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase());
    expect(credVary).toEqual(expect.arrayContaining(["host", "x-credify-portal-host"]));
    expect(String(first.headers["access-control-expose-headers"])).toContain("ETag");
    const firstEtag = String(first.headers.etag ?? "");
    expect(firstEtag).toMatch(/^W\/"[0-9a-f]{16}"$/);
    expect(first.body.verification.valid).toBe(true);
    expect(verifier.getVerificationCacheStats()).toMatchObject({
      proofHits: 0,
      proofMisses: 1,
      statusListHits: 0,
      statusListMisses: 1,
    });

    // 6. Second GET with matching If-None-Match -> 304 Not Modified + L1 cache HIT
    const conditional = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${liveCred.publicCode}`)
      .set("If-None-Match", firstEtag)
      .expect(304);
    expect(conditional.text).toBe("");
    expect(conditional.headers.etag).toBe(firstEtag);
    expect(conditional.headers["cache-control"]).toBe(
      "public, max-age=15, stale-while-revalidate=30",
    );
    expect(verifier.getVerificationCacheStats()).toMatchObject({
      proofHits: 1,
      proofMisses: 1,
      statusListHits: 1,
      statusListMisses: 1,
    });

    // 7. Test credential gets shorter must-revalidate Cache-Control
    const testRes = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${testCred.publicCode}`)
      .expect(200);
    expect(testRes.headers["cache-control"]).toBe("public, max-age=5, must-revalidate");

    // 8. Revoke live credential -> 0ms staleness on next GET, short must-revalidate, NEW ETag, old If-None-Match returns 200
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${liveCred.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${org.token}`,
        "x-credify-org": org.orgId,
        "x-credify-workspace": org.workspaceId,
      },
      body: JSON.stringify({ reason: "F042 revocation freshness test" }),
    });
    expect(revokeRes.status).toBe(200);

    const afterRevoke = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${liveCred.publicCode}`)
      .set("If-None-Match", firstEtag)
      .expect(200);
    expect(afterRevoke.body.verification.valid).toBe(false);
    expect(afterRevoke.body.verification.status).toBe("REVOKED");
    expect(afterRevoke.headers["cache-control"]).toBe("public, max-age=5, must-revalidate");
    expect(afterRevoke.headers.etag).not.toBe(firstEtag);

    // 9. Missing credential -> 404 with Cache-Control: no-store
    const notFoundRes = await request(live.app.getHttpServer())
      .get("/api/public/portal/credentials/nonexistent-code-f042")
      .expect(404);
    expect(notFoundRes.headers["cache-control"]).toBe("no-store");

    // 10. Quarantined organization -> 451 with Cache-Control: no-store
    await prisma.organization.update({
      where: { id: org.orgId },
      data: {
        suspendedAt: new Date(),
        suspensionReason: "F042 quarantine cache check",
        quarantinePublicPortal: true,
      },
    });
    const quarantinedRes = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${liveCred.publicCode}`)
      .expect(451);
    expect(quarantinedRes.headers["cache-control"]).toBe("no-store");
  });
});
