import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ALL_API_KEY_SCOPES,
  CREDIFY_API_VERSION,
  encodeKeysetCursor,
  encodeRowIndexCursor,
  generatePrefixedId,
} from "@credify/helpers";
import { CertifierCompatClient, CredifyClient } from "@credify/sdk";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function makePkce(verifier: string): string {
  return createHash("sha256").update(verifier, "utf8").digest("base64url");
}

function parseLinkHeaderUrl(linkHeader: string | null): URL {
  expect(linkHeader).toBeTruthy();
  const match = /^<([^>]+)>;\s*rel="next"$/.exec(linkHeader ?? "");
  expect(match).not.toBeNull();
  return new URL(match![1]!);
}

describe("F033 Live E2E: B2B API 2027-01-01, Keyset Cursor Pagination, Internal Offset Routes, MCP & SDK", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  const originalEnv = { ...process.env };

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    live = await createLiveBackendApp();
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> '_prisma_migrations'`,
    );
    if (tables.length > 0) {
      const joined = tables
        .map((t) => `${quotedSchema}."${t.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${joined} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    Object.assign(process.env, originalEnv);
    if (live) {
      await live.close();
    }
  });

  async function bootstrapTenant(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: `Owner ${slug}`, password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regJson = (await reg.json()) as { accessToken: string; user: { id: string } };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };

    const jwtHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${regJson.accessToken}`,
      "x-credify-org": orgJson.organization.id,
      "x-credify-workspace": orgJson.defaultWorkspace.id,
    };

    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: jwtHeaders,
      body: JSON.stringify({
        name: "Full Live Key",
        mode: "LIVE",
        scopes: [...ALL_API_KEY_SCOPES],
      }),
    });
    expect(keyRes.status).toBe(201);
    const keyJson = (await keyRes.json()) as {
      apiKey: { id: string; apiVersion: string };
      rawKey: string;
    };

    return {
      accessToken: regJson.accessToken,
      userId: regJson.user.id,
      orgId: orgJson.organization.id,
      workspaceId: orgJson.defaultWorkspace.id,
      jwtHeaders,
      apiKeyId: keyJson.apiKey.id,
      apiKeyVersion: keyJson.apiKey.apiVersion,
      apiKey: keyJson.rawKey,
      apiHeaders: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${keyJson.rawKey}`,
      },
    };
  }

  it("AC-1: enforces Credify-Version 2027-01-01, drops 2026-11-01, defaults ApiKey.apiVersion, and safely falls back on unrecognized stored versions", async () => {
    expect(CREDIFY_API_VERSION).toBe("2027-01-01");

    // OpenAPI version is 2027-01-01 and echoed when omitted
    const openApiRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`);
    expect(openApiRes.status).toBe(200);
    expect(openApiRes.headers.get("credify-version")).toBe("2027-01-01");
    const openApi = (await openApiRes.json()) as { info: { version: string } };
    expect(openApi.info.version).toBe("2027-01-01");

    // Deprecated 2026-11-01 header is strictly rejected with 400 UNSUPPORTED_API_VERSION
    const deprecatedRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`, {
      headers: { "Credify-Version": "2026-11-01" },
    });
    expect(deprecatedRes.status).toBe(400);
    const deprecatedBody = (await deprecatedRes.json()) as { code?: string };
    expect(deprecatedBody.code).toBe("UNSUPPORTED_API_VERSION");

    // Explicit 2027-01-01 header succeeds
    const explicitRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`, {
      headers: { "Credify-Version": "2027-01-01" },
    });
    expect(explicitRes.status).toBe(200);
    expect(explicitRes.headers.get("credify-version")).toBe("2027-01-01");

    const tenant = await bootstrapTenant("ac1@f033.test", "f033-ac1");
    expect(tenant.apiKeyVersion).toBe("2027-01-01");

    // Simulate an unrecognized legacy api_version persisted in DB -> safe fallback to 2027-01-01
    await prisma.apiKey.update({
      where: { id: tenant.apiKeyId },
      data: { apiVersion: "2026-11-01" },
    });
    const fallbackRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      headers: tenant.apiHeaders,
    });
    expect(fallbackRes.status).toBe(200);
    expect(fallbackRes.headers.get("credify-version")).toBe("2027-01-01");
  });

  it("AC-2 & AC-4: cursor-paginates all 10 /v1/* endpoints with Link + CORS, rejects ?page= & bad cursors, keeps /designs/starters as { items }, and preserves internal dashboard offset endpoints", async () => {
    const tenant = await bootstrapTenant("ac2@f033.test", "f033-ac2");
    const expectedOrigin = new URL(process.env.API_BASE_URL!).origin;

    // 1. Seed 3 achievements, 3 designs, 3 credentials (plus 2 test credentials), 3 endorsements,
    //    3 webhooks + 3 webhook deliveries, 3 issuance batches, 3 async jobs, 3+ audit logs, and a 3-row roster
    const achievementIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/achievements`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          name: `Achievement ${i}`,
          description: `Description ${i}`,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      achievementIds.push(body.id);
    }

    const designIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/designs`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          name: `Design ${i}`,
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      designIds.push(body.id);
    }

    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          recipientName: `Live Learner ${i}`,
          recipientEmail: `live-${i}@f033.test`,
          achievementId: achievementIds[0],
        }),
      });
      expect(res.status).toBe(201);
    }

    for (let i = 1; i <= 2; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: tenant.jwtHeaders,
        body: JSON.stringify({
          recipientName: `Test Learner ${i}`,
          recipientEmail: `test-${i}@f033.test`,
          achievementId: achievementIds[0],
          isTest: true,
        }),
      });
      expect(res.status).toBe(201);
    }

    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/endorsements`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          name: `Endorsement ${i}`,
          endorsedTargetId: `https://example.org/targets/${i}`,
          endorsedTargetType: "ACHIEVEMENT",
          endorsementComment: `Verified cohort ${i}`,
        }),
      });
      expect(res.status).toBe(201);
    }

    const webhookIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          url: `http://127.0.0.1:49999/hook-${i}`,
          events: ["credential.issued"],
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { endpoint: { id: string } };
      webhookIds.push(body.endpoint.id);
    }

    for (let i = 1; i <= 3; i++) {
      await prisma.webhookDelivery.create({
        data: {
          id: generatePrefixedId("whd"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          webhookEndpointId: webhookIds[0]!,
          eventId: `evt_${i}`,
          eventType: "credential.issued",
          payloadJson: { index: i },
          status: "SUCCEEDED",
          httpStatus: 200,
          createdAt: new Date(Date.now() + i * 10),
        },
      });
    }

    for (let i = 1; i <= 3; i++) {
      const batchId = generatePrefixedId("bat");
      await prisma.issuanceBatch.create({
        data: {
          id: batchId,
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          achievementId: achievementIds[0]!,
          status: "COMPLETED",
          totalCount: 5,
          processedCount: 5,
          failedCount: 0,
          itemsStorageKey: `batches/${tenant.orgId}/${batchId}/items.json`,
          isTest: false,
          createdAt: new Date(Date.now() + i * 10),
        },
      });
    }

    for (let i = 1; i <= 3; i++) {
      await prisma.asyncJob.create({
        data: {
          id: generatePrefixedId("job"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          type: "BATCH_ISSUANCE",
          status: "SUCCEEDED",
          resourceType: "batch",
          resourceId: generatePrefixedId("bat"),
          title: `Batch Job ${i}`,
          progressCurrent: 5,
          progressTotal: 5,
          failedCount: 0,
          createdAt: new Date(Date.now() + i * 10),
        },
      });
    }

    for (let i = 1; i <= 3; i++) {
      await prisma.auditLog.create({
        data: {
          id: generatePrefixedId("aud"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          actorType: "API_KEY",
          actorId: tenant.apiKeyId,
          action: "credential.issued",
          resourceType: "credential",
          resourceId: generatePrefixedId("crd"),
          createdAt: new Date(Date.now() + i * 10),
        },
      });
    }

    const rosterRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: tenant.apiHeaders,
      body: JSON.stringify({
        fileName: "cohort.csv",
        achievementId: achievementIds[0],
        csvText: [
          "recipientName,recipientEmail",
          "Row Zero,row0@f033.test",
          "Row One,row1@f033.test",
          "Row Two,row2@f033.test",
        ].join("\n"),
      }),
    });
    expect(rosterRes.status).toBe(201);
    const roster = (await rosterRes.json()) as { id: string };

    // Helper to walk any descending keyset /v1/* list endpoint and assert contract invariants
    const entityRoutes: Array<{
      path: string;
      wrongCursorPrefix: "crd" | "ach";
      extraQuery?: string;
    }> = [
      { path: "/credentials", wrongCursorPrefix: "ach", extraQuery: "status=ACTIVE" },
      { path: "/achievements", wrongCursorPrefix: "crd" },
      { path: "/designs", wrongCursorPrefix: "crd" },
      { path: "/batches", wrongCursorPrefix: "crd" },
      { path: "/endorsements", wrongCursorPrefix: "crd" },
      { path: "/webhooks", wrongCursorPrefix: "crd" },
      { path: `/webhooks/${webhookIds[0]}/deliveries`, wrongCursorPrefix: "crd" },
      { path: "/jobs", wrongCursorPrefix: "crd", extraQuery: "type=BATCH_ISSUANCE" },
      { path: "/audit-logs", wrongCursorPrefix: "crd" },
    ];

    for (const route of entityRoutes) {
      // Reject ?page=1 with 400
      const pageRejected = await fetch(`${live.baseUrl}/api/v1${route.path}?page=1`, {
        headers: tenant.apiHeaders,
      });
      expect(pageRejected.status, `${route.path} should reject ?page=1`).toBe(400);

      // Reject malformed cursor, >256-char cursor, and wrong-prefix cursor with 400 INVALID_CURSOR
      const wrongPrefixCursor = encodeKeysetCursor(
        new Date(),
        generatePrefixedId(route.wrongCursorPrefix),
      );
      for (const badCursor of ["not-a-cursor!!!", "x".repeat(257), wrongPrefixCursor]) {
        const badRes = await fetch(
          `${live.baseUrl}/api/v1${route.path}?cursor=${encodeURIComponent(badCursor)}`,
          { headers: tenant.apiHeaders },
        );
        expect(badRes.status, `${route.path} bad cursor`).toBe(400);
        const badBody = (await badRes.json()) as { code?: string };
        expect(badBody.code, `${route.path} INVALID_CURSOR`).toBe("INVALID_CURSOR");
      }

      // Walk with limit=2 across pages; verify Link header origin, preserved filters, and CORS Expose-Headers
      const seenIds: string[] = [];
      let cursor: string | null = null;
      let pageCount = 0;

      do {
        const qs = new URLSearchParams({ limit: "2" });
        if (route.extraQuery) {
          const [k, v] = route.extraQuery.split("=");
          qs.set(k!, v!);
        }
        if (cursor) {
          qs.set("cursor", cursor);
        }
        const res = await fetch(`${live.baseUrl}/api/v1${route.path}?${qs.toString()}`, {
          headers: {
            ...tenant.apiHeaders,
            Origin: "http://localhost:3000",
          },
        });
        expect(res.status, `${route.path} page ${pageCount + 1}`).toBe(200);
        expect(res.headers.get("credify-version")).toBe("2027-01-01");
        const exposed = res.headers.get("access-control-expose-headers") ?? "";
        expect(exposed).toContain("Link");

        const body = (await res.json()) as {
          data: Array<{ id: string }>;
          nextCursor: string | null;
          hasMore: boolean;
        };
        expect(Array.isArray(body.data)).toBe(true);
        expect(body).not.toHaveProperty("items");
        expect(body).not.toHaveProperty("total");

        for (const item of body.data) {
          seenIds.push(item.id);
        }

        if (body.hasMore) {
          expect(body.nextCursor).toBeTruthy();
          const linkUrl = parseLinkHeaderUrl(res.headers.get("link"));
          expect(linkUrl.origin).toBe(expectedOrigin);
          expect(linkUrl.pathname).toBe(`/api/v1${route.path}`);
          expect(linkUrl.searchParams.get("cursor")).toBe(body.nextCursor);
          expect(linkUrl.searchParams.get("limit")).toBe("2");
          if (route.extraQuery) {
            const [k, v] = route.extraQuery.split("=");
            expect(linkUrl.searchParams.get(k!)).toBe(v);
          }
        } else {
          expect(body.nextCursor).toBeNull();
          expect(res.headers.get("link")).toBeNull();
        }

        cursor = body.nextCursor;
        pageCount += 1;
      } while (cursor);

      expect(pageCount).toBeGreaterThanOrEqual(2);
      expect(new Set(seenIds).size).toBe(seenIds.length);
      expect(seenIds.length).toBeGreaterThanOrEqual(3);
    }

    // 10th /v1/* route: GET /api/v1/rosters/:id/rows (ascending rowIndex >= 0, accepts r === 0!)
    const rosterPageRejected = await fetch(
      `${live.baseUrl}/api/v1/rosters/${roster.id}/rows?page=1`,
      {
        headers: tenant.apiHeaders,
      },
    );
    expect(rosterPageRejected.status).toBe(400);

    const rosterBadCursor = await fetch(
      `${live.baseUrl}/api/v1/rosters/${roster.id}/rows?cursor=${encodeURIComponent(encodeKeysetCursor(new Date(), generatePrefixedId("crd")))}`,
      { headers: tenant.apiHeaders },
    );
    expect(rosterBadCursor.status).toBe(400);
    expect(((await rosterBadCursor.json()) as { code?: string }).code).toBe("INVALID_CURSOR");

    // Walk all 3 roster rows with limit=1 (page 1 returns rowIndex 0 with cursor r=0!)
    const rPage1Res = await fetch(`${live.baseUrl}/api/v1/rosters/${roster.id}/rows?limit=1`, {
      headers: tenant.apiHeaders,
    });
    expect(rPage1Res.status).toBe(200);
    const rPage1 = (await rPage1Res.json()) as {
      preflightId: string;
      data: Array<{ rowIndex: number; recipientEmail: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(rPage1.preflightId).toBe(roster.id);
    expect(rPage1.data).toHaveLength(1);
    expect(rPage1.data[0]?.rowIndex).toBe(0);
    expect(rPage1.hasMore).toBe(true);
    expect(rPage1.nextCursor).toBe(encodeRowIndexCursor(0));
    const rLink1 = parseLinkHeaderUrl(rPage1Res.headers.get("link"));
    expect(rLink1.origin).toBe(expectedOrigin);
    expect(rLink1.searchParams.get("cursor")).toBe(rPage1.nextCursor);

    const rPage2Res = await fetch(
      `${live.baseUrl}/api/v1/rosters/${roster.id}/rows?limit=1&cursor=${encodeURIComponent(rPage1.nextCursor!)}`,
      { headers: tenant.apiHeaders },
    );
    expect(rPage2Res.status).toBe(200);
    const rPage2 = (await rPage2Res.json()) as {
      preflightId: string;
      data: Array<{ rowIndex: number }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(rPage2.data.map((r) => r.rowIndex)).toEqual([1]);
    expect(rPage2.hasMore).toBe(true);

    const rPage3Res = await fetch(
      `${live.baseUrl}/api/v1/rosters/${roster.id}/rows?limit=1&cursor=${encodeURIComponent(rPage2.nextCursor!)}`,
      { headers: tenant.apiHeaders },
    );
    expect(rPage3Res.status).toBe(200);
    const rPage3 = (await rPage3Res.json()) as {
      data: Array<{ rowIndex: number }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(rPage3.data.map((r) => r.rowIndex)).toEqual([2]);
    expect(rPage3.hasMore).toBe(false);
    expect(rPage3.nextCursor).toBeNull();
    expect(rPage3Res.headers.get("link")).toBeNull();

    // Explicitly exempt static starter gallery stays { items }
    const startersRes = await fetch(`${live.baseUrl}/api/v1/designs/starters`, {
      headers: tenant.apiHeaders,
    });
    expect(startersRes.status).toBe(200);
    const starters = (await startersRes.json()) as { items: unknown[] };
    expect(Array.isArray(starters.items)).toBe(true);
    expect(starters.items.length).toBeGreaterThan(0);

    // AC-4: Internal dashboard offset endpoints retain { items, total, page, limit }
    const liveCredsInternal = await fetch(
      `${live.baseUrl}/api/credentials?isTest=false&page=1&limit=5`,
      { headers: tenant.jwtHeaders },
    );
    expect(liveCredsInternal.status).toBe(200);
    const liveCredsBody = (await liveCredsInternal.json()) as {
      items: Array<{ isTest: boolean }>;
      total: number;
      page: number;
      limit: number;
    };
    expect(liveCredsBody.total).toBe(3);
    expect(liveCredsBody.page).toBe(1);
    expect(liveCredsBody.limit).toBe(5);
    expect(liveCredsBody.items.every((c) => c.isTest === false)).toBe(true);

    const testCredsInternal = await fetch(
      `${live.baseUrl}/api/credentials?isTest=true&page=1&limit=5`,
      { headers: tenant.jwtHeaders },
    );
    expect(testCredsInternal.status).toBe(200);
    const testCredsBody = (await testCredsInternal.json()) as {
      items: Array<{ isTest: boolean }>;
      total: number;
    };
    expect(testCredsBody.total).toBe(2);
    expect(testCredsBody.items.every((c) => c.isTest === true)).toBe(true);

    const batchesInternal = await fetch(`${live.baseUrl}/api/batches?page=1&limit=2`, {
      headers: tenant.jwtHeaders,
    });
    expect(batchesInternal.status).toBe(200);
    const batchesBody = (await batchesInternal.json()) as {
      items: unknown[];
      total: number;
      page: number;
      limit: number;
    };
    expect(batchesBody.total).toBe(3);
    expect(batchesBody.items).toHaveLength(2);
    expect(batchesBody.page).toBe(1);
    expect(batchesBody.limit).toBe(2);

    const rowsInternal = await fetch(
      `${live.baseUrl}/api/rosters/${roster.id}/rows?page=1&limit=2`,
      { headers: tenant.jwtHeaders },
    );
    expect(rowsInternal.status).toBe(200);
    const rowsBody = (await rowsInternal.json()) as {
      preflightId: string;
      items: Array<{ rowIndex: number }>;
      total: number;
      page: number;
      limit: number;
    };
    expect(rowsBody.preflightId).toBe(roster.id);
    expect(rowsBody.total).toBe(3);
    expect(rowsBody.items.map((r) => r.rowIndex)).toEqual([0, 1]);
  });

  it("AC-3: guarantees zero duplicates and zero skips under concurrent credential writes and enforces cross-tenant cursor isolation", async () => {
    const tenantA = await bootstrapTenant("ac3-a@f033.test", "f033-ac3-a");
    const tenantB = await bootstrapTenant("ac3-b@f033.test", "f033-ac3-b");

    const achRes = await fetch(`${live.baseUrl}/api/v1/achievements`, {
      method: "POST",
      headers: tenantA.apiHeaders,
      body: JSON.stringify({ name: "Stability Course", description: "Concurrency check" }),
    });
    expect(achRes.status).toBe(201);
    const { id: achievementId } = (await achRes.json()) as { id: string };

    // Issue 12 baseline credentials
    const baselineIds: string[] = [];
    for (let i = 1; i <= 12; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: tenantA.apiHeaders,
        body: JSON.stringify({
          recipientName: `Baseline ${i}`,
          recipientEmail: `base-${i}@f033.test`,
          achievementId,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      baselineIds.push(body.id);
    }

    // Fetch page 1 (limit=5)
    const p1Res = await fetch(`${live.baseUrl}/api/v1/credentials?limit=5`, {
      headers: tenantA.apiHeaders,
    });
    expect(p1Res.status).toBe(200);
    const p1 = (await p1Res.json()) as {
      data: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(p1.data).toHaveLength(5);
    expect(p1.hasMore).toBe(true);
    expect(p1.nextCursor).toBeTruthy();

    // Concurrently issue 3 new credentials AFTER page 1 was read
    const concurrentIds = new Set<string>();
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: tenantA.apiHeaders,
        body: JSON.stringify({
          recipientName: `Concurrent ${i}`,
          recipientEmail: `conc-${i}@f033.test`,
          achievementId,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { id: string };
      concurrentIds.add(body.id);
    }

    // Walk remaining pages using nextCursor -> MUST visit all 12 baseline IDs exactly once!
    const visitedIds: string[] = p1.data.map((item) => item.id);
    let cursor = p1.nextCursor;
    while (cursor) {
      const res = await fetch(
        `${live.baseUrl}/api/v1/credentials?limit=5&cursor=${encodeURIComponent(cursor)}`,
        { headers: tenantA.apiHeaders },
      );
      expect(res.status).toBe(200);
      const page = (await res.json()) as {
        data: Array<{ id: string }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
      visitedIds.push(...page.data.map((item) => item.id));
      cursor = page.nextCursor;
    }

    expect(visitedIds).toHaveLength(12);
    expect(new Set(visitedIds)).toEqual(new Set(baselineIds));
    for (const id of concurrentIds) {
      expect(visitedIds).not.toContain(id);
    }

    // Cross-tenant isolation: tenant B passing tenant A's cursor receives zero tenant A rows
    const crossTenantRes = await fetch(
      `${live.baseUrl}/api/v1/credentials?limit=5&cursor=${encodeURIComponent(p1.nextCursor!)}`,
      { headers: tenantB.apiHeaders },
    );
    expect(crossTenantRes.status).toBe(200);
    const crossTenantBody = (await crossTenantRes.json()) as {
      data: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(crossTenantBody.data).toEqual([]);
    expect(crossTenantBody.hasMore).toBe(false);
    expect(crossTenantBody.nextCursor).toBeNull();
  });

  it("AC-5 & AC-6: cursor-paginates all 6 MCP list tools over Streamable HTTP and verifies live @credify/sdk iterate() & CertifierCompatClient page emulation", async () => {
    const tenant = await bootstrapTenant("ac5@f033.test", "f033-ac5");

    // Seed 3 records of every MCP list tool entity
    const achievementIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/achievements`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({ name: `MCP Ach ${i}`, description: `Desc ${i}` }),
      });
      expect(res.status).toBe(201);
      achievementIds.push(((await res.json()) as { id: string }).id);
    }

    const designIds: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/designs`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          name: `MCP Design ${i}`,
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
        }),
      });
      expect(res.status).toBe(201);
      designIds.push(((await res.json()) as { id: string }).id);
    }

    const credentialIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/credentials`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          recipientName: `SDK User ${i}`,
          recipientEmail: `sdk-${i}@f033.test`,
          achievementId: achievementIds[0],
        }),
      });
      expect(res.status).toBe(201);
      credentialIds.push(((await res.json()) as { id: string }).id);
    }

    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${live.baseUrl}/api/v1/endorsements`, {
        method: "POST",
        headers: tenant.apiHeaders,
        body: JSON.stringify({
          name: `MCP Endorsement ${i}`,
          endorsedTargetId: `https://example.org/mcp-targets/${i}`,
          endorsedTargetType: "ACHIEVEMENT",
        }),
      });
      expect(res.status).toBe(201);
    }

    const whRes = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: tenant.apiHeaders,
      body: JSON.stringify({
        url: "http://127.0.0.1:49999/mcp-hook",
        events: ["credential.issued"],
      }),
    });
    expect(whRes.status).toBe(201);
    const { endpoint: wh } = (await whRes.json()) as { endpoint: { id: string } };

    for (let i = 1; i <= 3; i++) {
      await prisma.webhookDelivery.create({
        data: {
          id: generatePrefixedId("whd"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          webhookEndpointId: wh.id,
          eventId: `mcp_evt_${i}`,
          eventType: "credential.issued",
          payloadJson: { i },
          status: "SUCCEEDED",
          httpStatus: 200,
          createdAt: new Date(Date.now() + i * 10),
        },
      });
      await prisma.asyncJob.create({
        data: {
          id: generatePrefixedId("job"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          type: "BATCH_ISSUANCE",
          status: "SUCCEEDED",
          resourceType: "batch",
          resourceId: generatePrefixedId("bat"),
          title: `MCP Job ${i}`,
          progressCurrent: 1,
          progressTotal: 1,
          failedCount: 0,
          createdAt: new Date(Date.now() + i * 10),
        },
      });
    }

    // Mint an OAuth 2.1 LIVE MCP grant for all 6 list tools
    const dcrRes = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "F033 MCP Client",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "client_secret_basic",
      }),
    });
    expect(dcrRes.status).toBe(201);
    const client = (await dcrRes.json()) as { client_id: string; client_secret: string };
    const verifier = "f033-mcp-pkce-verifier-12345678901234567890123456789012";
    const challenge = makePkce(verifier);

    const decRes = await fetch(`${live.baseUrl}/api/oauth/authorize/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tenant.accessToken}`,
      },
      body: JSON.stringify({
        clientId: client.client_id,
        redirectUri: "https://claude.ai/api/mcp/auth_callback",
        state: "s1",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        decision: "approve",
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "designs:read",
          "achievements:read",
          "webhooks:read",
          "jobs:read",
        ],
      }),
    });
    expect(decRes.status).toBe(200);
    const { redirectTo } = (await decRes.json()) as { redirectTo: string };
    const code = new URL(redirectTo).searchParams.get("code")!;

    const tokRes = await fetch(`${live.baseUrl}/api/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        code_verifier: verifier,
      }),
    });
    expect(tokRes.status).toBe(200);
    const { access_token: mcpToken } = (await tokRes.json()) as { access_token: string };

    // Initialize MCP session
    const initRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${mcpToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "f033-e2e", version: "1.0.0" },
        },
      }),
    });
    expect(initRes.status).toBe(200);
    const sessionId = initRes.headers.get("mcp-session-id")!;
    expect(sessionId).toBeTruthy();

    async function callMcpTool(name: string, args: Record<string, unknown>, id: number) {
      const res = await fetch(`${live.baseUrl}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcpToken}`,
          "Mcp-Session-Id": sessionId,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        result: { isError?: boolean; content: Array<{ text: string }> };
      };
      return {
        isError: Boolean(rpc.result.isError),
        payload: JSON.parse(rpc.result.content[0]!.text) as Record<string, unknown>,
      };
    }

    // AC-5: Walk all 6 paginated MCP list tools with limit=2
    const mcpTools = [
      "list_credentials",
      "list_achievements",
      "list_designs",
      "list_endorsements",
      "list_webhook_deliveries",
      "list_jobs",
    ] as const;

    let rpcId = 10;
    for (const toolName of mcpTools) {
      const seenIds: string[] = [];
      let cursor: string | null = null;
      let pages = 0;

      do {
        const res = await callMcpTool(
          toolName,
          cursor ? { limit: 2, cursor } : { limit: 2 },
          rpcId++,
        );
        expect(res.isError, `${toolName} page ${pages + 1} should succeed`).toBe(false);
        const page = res.payload as {
          data: Array<{ id: string }>;
          nextCursor: string | null;
          hasMore: boolean;
        };
        expect(Array.isArray(page.data)).toBe(true);
        seenIds.push(...page.data.map((d) => d.id));
        cursor = page.nextCursor;
        pages += 1;
      } while (cursor);

      expect(pages, `${toolName} should span >= 2 pages`).toBeGreaterThanOrEqual(2);
      expect(new Set(seenIds).size, `${toolName} zero duplicates`).toBe(seenIds.length);
      expect(seenIds.length).toBeGreaterThanOrEqual(3);

      // Malformed cursor surfaces structured INVALID_CURSOR error
      const invalid = await callMcpTool(toolName, { cursor: "bad-cursor!!" }, rpcId++);
      expect(invalid.isError).toBe(true);
      expect(invalid.payload["error"]).toBe("INVALID_CURSOR");
    }

    // Static MCP resources stay { items }
    for (const uri of ["credify://designs", "credify://achievements"]) {
      const res = await fetch(`${live.baseUrl}/api/mcp`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${mcpToken}`,
          "Mcp-Session-Id": sessionId,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: rpcId++,
          method: "resources/read",
          params: { uri },
        }),
      });
      expect(res.status).toBe(200);
      const rpc = (await res.json()) as {
        result: { contents: Array<{ text: string }> };
      };
      const parsed = JSON.parse(rpc.result.contents[0]!.text) as { items: unknown[] };
      expect(Array.isArray(parsed.items)).toBe(true);
      expect(parsed.items.length).toBe(3);
    }

    // AC-6: Real @credify/sdk CredifyClient.iterate() & CertifierCompatClient page emulation against live HTTP
    const sdk = new CredifyClient({
      apiKey: tenant.apiKey,
      baseUrl: `${live.baseUrl}/api/v1`,
    });

    const iteratedCredIds: string[] = [];
    for await (const cred of sdk.credentials.iterate({ limit: 2 })) {
      iteratedCredIds.push(cred.id);
    }
    expect(iteratedCredIds).toHaveLength(5);
    expect(new Set(iteratedCredIds)).toEqual(new Set(credentialIds));

    const iteratedDesignIds: string[] = [];
    for await (const design of sdk.designs.iterate({ limit: 1 })) {
      iteratedDesignIds.push(design.id);
    }
    expect(iteratedDesignIds).toHaveLength(3);
    expect(new Set(iteratedDesignIds)).toEqual(new Set(designIds));

    // CertifierCompatClient preserves page emulation internally without sending ?page= to /v1/*
    const compat = new CertifierCompatClient({
      apiKey: tenant.apiKey,
      baseUrl: `${live.baseUrl}/api/v1`,
    });
    const compatCredPage1 = await compat.credentials.list({ limit: 2, page: 1 });
    const compatCredPage2 = await compat.credentials.list({ limit: 2, page: 2 });
    expect(compatCredPage1.data).toHaveLength(2);
    expect(compatCredPage1.hasMore).toBe(true);
    expect(compatCredPage2.data).toHaveLength(2);
    expect(compatCredPage2.hasMore).toBe(true);
    expect(compatCredPage2.data[0]?.id).not.toBe(compatCredPage1.data[0]?.id);

    const compatDesignPage2 = await compat.designs.list({ limit: 1, page: 2 });
    expect(compatDesignPage2.data).toHaveLength(1);
    expect(compatDesignPage2.hasMore).toBe(true);
  });
});
