import { createHmac } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService, WebhooksService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F008 Idempotent B2B API (/api/v1/*), Scoped Keys, Batch Quota Guard, Webhooks & OpenAPI E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let webhooksService: WebhooksService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    webhooksService = live.app.get(WebhooksService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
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
    process.env.BILLING_ENABLED = "false";
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOwner(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "B2B Owner", password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regJson = (await reg.json()) as { accessToken: string };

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
    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      orgSlug: orgJson.organization.slug,
      workspaceId: orgJson.defaultWorkspace.id,
    };
  }

  it("serves OpenAPI 3.1 at /api/v1/openapi.json, enforces Credify-Version, scoped LIVE/TEST keys, ?dry_run=true, Idempotency-Key replay/conflict/400-cleanup, atomic batch quota guard & signed webhook delivery/replay", async () => {
    // 1. OpenAPI 3.1 endpoint
    const openapiRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`);
    expect(openapiRes.status).toBe(200);
    expect(openapiRes.headers.get("credify-version")).toBe("2027-01-01");
    const openapiDoc = (await openapiRes.json()) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<string, unknown>;
      components: {
        schemas: Record<string, { properties?: Record<string, unknown> }>;
      };
    };
    expect(openapiDoc.openapi).toBe("3.1.0");
    expect(openapiDoc.servers[0]?.url).toBe("/");
    expect(Object.keys(openapiDoc.paths)).toContain("/api/v1/credentials");
    expect(Object.keys(openapiDoc.paths)).toContain("/api/v1/credentials/batch");
    expect(Object.keys(openapiDoc.paths).every((p) => p.startsWith("/api/v1/"))).toBe(true);
    expect(openapiDoc.components.schemas["IssueV1CredentialDto"]?.properties).toHaveProperty(
      "recipientName",
    );

    // Unsupported Credify-Version -> 400
    const badVerRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`, {
      headers: { "Credify-Version": "1999-01-01" },
    });
    expect(badVerRes.status).toBe(400);

    const owner = await bootstrapOwner("owner@f008.test", "b2b-corp");
    const jwtHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.token}`,
      "x-credify-org": owner.orgId,
      "x-credify-workspace": owner.workspaceId,
    };

    // 2. Create LIVE API key (read-only first, then full-scope LIVE & TEST keys)
    const roKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: jwtHeaders,
      body: JSON.stringify({
        name: "Read Only Key",
        mode: "LIVE",
        scopes: ["credentials:read"],
      }),
    });
    expect(roKeyRes.status).toBe(201);
    const roKey = (await roKeyRes.json()) as { apiKey: { id: string }; rawKey: string };
    expect(roKey.rawKey.startsWith("cred_live_")).toBe(true);

    // Scope enforcement: read-only key gets 403 on POST /api/v1/credentials
    const forbiddenWrite = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${roKey.rawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Ada",
        recipientEmail: "ada@example.org",
        achievementName: "Test",
        achievementDescription: "Test",
      }),
    });
    expect(forbiddenWrite.status).toBe(403);

    const liveKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: jwtHeaders,
      body: JSON.stringify({
        name: "Live Issuer Key",
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "designs:read",
          "webhooks:read",
          "webhooks:manage",
        ],
      }),
    });
    const liveKey = (await liveKeyRes.json()) as { apiKey: { id: string }; rawKey: string };

    const testKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: jwtHeaders,
      body: JSON.stringify({
        name: "Sandbox Test Key",
        mode: "TEST",
        scopes: ["credentials:read", "credentials:write", "credentials:revoke"],
      }),
    });
    const testKey = (await testKeyRes.json()) as { apiKey: { id: string }; rawKey: string };
    expect(testKey.rawKey.startsWith("cred_test_")).toBe(true);

    // 3. POST /api/v1/credentials/dry-run preflight writes zero DB rows and consumes zero quota
    process.env.BILLING_ENABLED = "true";
    const dryRunRes = await fetch(`${live.baseUrl}/api/v1/credentials/dry-run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Dry Run User",
        recipientEmail: "dry@example.org",
        achievementName: "Dry Run Badge",
        achievementDescription: "Zero side effects check",
      }),
    });
    expect(dryRunRes.status).toBe(200);
    const dryRunBody = (await dryRunRes.json()) as {
      dryRun: boolean;
      valid: boolean;
      issuerDid: string;
    };
    expect(dryRunBody.dryRun).toBe(true);
    expect(dryRunBody.valid).toBe(true);
    expect(dryRunBody.issuerDid).toMatch(/^did:web:/);
    expect(await prisma.issuedCredential.count()).toBe(0);

    // 4. Idempotency-Key: 400 validation failure cleans up in-flight lock so retry succeeds
    const badPayloadRetry = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
        "Idempotency-Key": "idem-cleanup-key-1",
      },
      body: JSON.stringify({
        recipientName: "Missing Email",
        recipientEmail: "not-an-email",
      }),
    });
    expect(badPayloadRetry.status).toBe(400);

    const validPayload = {
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@b2b.test",
      achievementName: "B2B Systems Architect",
      achievementDescription: "Passed all idempotency checks.",
    };
    const firstIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
        "Idempotency-Key": "idem-cleanup-key-1",
      },
      body: JSON.stringify(validPayload),
    });
    expect(firstIssue.status).toBe(201);
    const firstCred = (await firstIssue.json()) as { id: string; isTest: boolean };
    expect(firstCred.isTest).toBe(false);

    // Cross-mode Idempotency-Key reuse (cred_test_* reusing LIVE key's Idempotency-Key) -> 409 Conflict
    const crossModeIdem = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testKey.rawKey}`,
        "Idempotency-Key": "idem-cleanup-key-1",
      },
      body: JSON.stringify(validPayload),
    });
    expect(crossModeIdem.status).toBe(409);

    // Reusing key with DIFFERENT payload -> 409 Conflict
    const conflictIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
        "Idempotency-Key": "idem-cleanup-key-1",
      },
      body: JSON.stringify({ ...validPayload, recipientName: "Different Person" }),
    });
    expect(conflictIssue.status).toBe(409);

    // Push org quota right to FREE cap (250) and verify idempotent replay STILL succeeds with 201 + Idempotency-Replayed: true
    await prisma.organization.update({
      where: { id: owner.orgId },
      data: { periodCredentialsIssued: 250 },
    });

    const replayIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
        "Idempotency-Key": "idem-cleanup-key-1",
      },
      body: JSON.stringify(validPayload),
    });
    expect(replayIssue.status).toBe(201);
    expect(replayIssue.headers.get("idempotency-replayed")).toBe("true");
    const replayCred = (await replayIssue.json()) as { id: string };
    expect(replayCred.id).toBe(firstCred.id);

    // 5. cred_test_* sandbox key issues isTest: true with ZERO quota deduction even when org is at 250/250!
    const testIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testKey.rawKey}`,
      },
      body: JSON.stringify({
        recipientName: "Sandbox Earner",
        recipientEmail: "sandbox@b2b.test",
        achievementName: "Sandbox Badge",
        achievementDescription: "Zero quota check",
      }),
    });
    expect(testIssue.status).toBe(201);
    const testCred = (await testIssue.json()) as { id: string; isTest: boolean };
    expect(testCred.isTest).toBe(true);

    // Cross-mode isolation: cred_test_* cannot read LIVE credential, and cred_live_* cannot read TEST credential
    const testReadsLive = await fetch(`${live.baseUrl}/api/v1/credentials/${firstCred.id}`, {
      headers: { Authorization: `Bearer ${testKey.rawKey}` },
    });
    expect(testReadsLive.status).toBe(404);

    const liveReadsTest = await fetch(`${live.baseUrl}/api/v1/credentials/${testCred.id}`, {
      headers: { Authorization: `Bearer ${liveKey.rawKey}` },
    });
    expect(liveReadsTest.status).toBe(404);

    // 6. Atomic upfront batch quota guard: reset usage to 0; 300-item batch on FREE (250 cap) -> 402 with 0 batches created
    await prisma.organization.update({
      where: { id: owner.orgId },
      data: { periodCredentialsIssued: 0 },
    });
    const tooLargeItems = Array.from({ length: 300 }, (_, i) => ({
      recipientName: `Earner ${i}`,
      recipientEmail: `earner${i}@b2b.test`,
      achievementName: "Batch Honor",
      achievementDescription: "Batch test",
    }));
    const overBatchRes = await fetch(`${live.baseUrl}/api/v1/credentials/batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
      },
      body: JSON.stringify({ items: tooLargeItems }),
    });
    expect(overBatchRes.status).toBe(402);
    expect(await prisma.issuanceBatch.count()).toBe(0);

    // Valid 2-item batch succeeds with 202 and reserves quota atomically
    const okBatchRes = await fetch(`${live.baseUrl}/api/v1/credentials/batch`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
      },
      body: JSON.stringify({ items: tooLargeItems.slice(0, 2) }),
    });
    expect(okBatchRes.status).toBe(202);
    const okBatch = (await okBatchRes.json()) as {
      batchId: string;
      status: string;
      totalCount: number;
    };
    expect(okBatch.status).toBe("QUEUED");
    expect(okBatch.totalCount).toBe(2);

    const batchStatusRes = await fetch(`${live.baseUrl}/api/v1/batches/${okBatch.batchId}`, {
      headers: { Authorization: `Bearer ${liveKey.rawKey}` },
    });
    expect(batchStatusRes.status).toBe(200);

    // 7. Webhooks SSRF validation, HMAC signing, delivery & replay preserving eventId
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "false";
    const blockedHook = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${liveKey.rawKey}`,
      },
      body: JSON.stringify({
        url: "http://127.0.0.1:9999/blocked",
        events: ["credential.issued"],
      }),
    });
    expect(blockedHook.status).toBe(400);

    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        received.push({ headers: req.headers, body: Buffer.concat(chunks).toString("utf8") });
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ received: true }));
      });
    });

    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const createHookRes = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${liveKey.rawKey}`,
        },
        body: JSON.stringify({
          url: `http://127.0.0.1:${port}/webhook`,
          events: ["credential.issued"],
        }),
      });
      expect(createHookRes.status).toBe(201);
      const hookCreated = (await createHookRes.json()) as {
        endpoint: { id: string };
        secret: string;
      };
      expect(hookCreated.secret.startsWith("cred_whs_")).toBe(true);

      const deliveryIds = await webhooksService.enqueueDeliveriesForEvent({
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        eventType: "credential.issued",
        isTest: false,
        payload: { credentialId: firstCred.id },
      });
      expect(deliveryIds).toHaveLength(1);

      const attempt = await webhooksService.deliverAttempt(deliveryIds[0]!, 1, null);
      expect(attempt.delivered).toBe(true);
      expect(attempt.httpStatus).toBe(200);
      expect(received).toHaveLength(1);

      // Verify X-Credify-Signature HMAC-SHA256 matches signing secret
      const sigHeader = String(received[0]!.headers["x-credify-signature"] ?? "");
      const match = sigHeader.match(/^t=(\d+),v1=([a-f0-9]+)$/);
      expect(match).not.toBeNull();
      const expectedMac = createHmac("sha256", hookCreated.secret)
        .update(`${match![1]}.${received[0]!.body}`, "utf8")
        .digest("hex");
      expect(match![2]).toBe(expectedMac);

      // Replay via API preserves eventId
      const replayHookRes = await fetch(
        `${live.baseUrl}/api/v1/webhooks/deliveries/${deliveryIds[0]}/replay`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${liveKey.rawKey}` },
        },
      );
      expect(replayHookRes.status).toBe(202);
      const replayed = (await replayHookRes.json()) as {
        id: string;
        eventId: string;
        replayedFromDeliveryId: string;
      };
      expect(replayed.replayedFromDeliveryId).toBe(deliveryIds[0]);

      const deliveriesListRes = await fetch(
        `${live.baseUrl}/api/v1/webhooks/${hookCreated.endpoint.id}/deliveries`,
        {
          headers: { Authorization: `Bearer ${liveKey.rawKey}` },
        },
      );
      expect(deliveriesListRes.status).toBe(200);
      const deliveriesList = (await deliveriesListRes.json()) as {
        data: Array<{ id: string; eventId: string }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
      expect(deliveriesList.data).toHaveLength(2);
      expect(deliveriesList.data[0]!.eventId).toBe(deliveriesList.data[1]!.eventId);
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }

    // 8. Revoking API key immediately returns 401
    const revokeKeyRes = await fetch(`${live.baseUrl}/api/api-keys/${liveKey.apiKey.id}`, {
      method: "DELETE",
      headers: jwtHeaders,
    });
    expect(revokeKeyRes.status).toBe(200);

    const afterRevokeRes = await fetch(`${live.baseUrl}/api/v1/designs`, {
      headers: { Authorization: `Bearer ${liveKey.rawKey}` },
    });
    expect(afterRevokeRes.status).toBe(401);
  });
});
