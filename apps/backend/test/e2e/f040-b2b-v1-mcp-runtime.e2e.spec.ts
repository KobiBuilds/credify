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

describe("F040 B2B API 2027-01-01 Contract, OpenAPI 3.1, MCP Prefixed IDs & Runtime Hardening E2E", () => {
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
    delete process.env.TRY_PLAYGROUND_GLOBAL_RENDERS_PER_MIN;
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
    delete process.env.TRY_PLAYGROUND_GLOBAL_RENDERS_PER_MIN;
    process.env.BILLING_ENABLED = "false";
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOwnerWithKeys() {
    const email = "f040-owner@acme.edu";
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "F040 Owner", password: "Password123!" }),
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
      body: JSON.stringify({ name: "F040 Academy", slug: "f040-academy" }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };

    const fullKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "F040 Full Live Key",
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "designs:read",
          "designs:manage",
          "achievements:read",
          "achievements:manage",
          "webhooks:read",
          "webhooks:manage",
        ],
      }),
    });
    expect(fullKeyRes.status).toBe(201);
    const fullKey = (await fullKeyRes.json()) as { rawKey: string };

    const noRevokeKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "F040 Write Only Key",
        mode: "LIVE",
        scopes: ["credentials:read", "credentials:write"],
      }),
    });
    expect(noRevokeKeyRes.status).toBe(201);
    const noRevokeKey = (await noRevokeKeyRes.json()) as { rawKey: string };

    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      workspaceId: orgJson.defaultWorkspace.id,
      fullKey: fullKey.rawKey,
      noRevokeKey: noRevokeKey.rawKey,
    };
  }

  it("enforces AC-1..AC-4 & AC-6: dedicated /dry-run, 5MB batch body, strict OpenAPI 3.1, Accept negotiation + 406, dual-key webhook rotation, compacted 410 replay, starters?kind, MCP prefixed IDs, and playground global cap", async () => {
    const owner = await bootstrapOwnerWithKeys();
    const v1Headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.fullKey}`,
    };

    // 1. Strict OpenAPI 3.1.0 at /api/v1/openapi.json (zero "nullable" keys)
    const openapiRes = await fetch(`${live.baseUrl}/api/v1/openapi.json`);
    expect(openapiRes.status).toBe(200);
    const openapiRaw = await openapiRes.text();
    expect(openapiRaw).not.toMatch(/"nullable"\s*:/);
    const openapiDoc = JSON.parse(openapiRaw) as {
      openapi: string;
      paths: Record<string, unknown>;
      components: { schemas: Record<string, unknown> };
    };
    expect(openapiDoc.openapi).toBe("3.1.0");
    expect(openapiDoc.paths).toHaveProperty("/api/v1/credentials/dry-run");
    expect(openapiDoc.paths).toHaveProperty("/api/v1/webhooks/{id}/rotate-secret");
    expect(openapiDoc.components.schemas).toHaveProperty("CursorPaginatedWebhookDeliveriesDto");
    expect(openapiDoc.components.schemas).toHaveProperty("RotateWebhookSecretResponseDto");

    // 2. AC-1: Dedicated POST /api/v1/credentials/dry-run + pre-revoked scope enforcement
    const dryOk = await fetch(`${live.baseUrl}/api/v1/credentials/dry-run`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@acme.edu",
        achievementName: "Systems Architect",
        achievementDescription: "Dry run check",
      }),
    });
    expect(dryOk.status).toBe(200);
    const dryOkBody = (await dryOk.json()) as { dryRun: boolean; valid: boolean };
    expect(dryOkBody.dryRun).toBe(true);
    expect(dryOkBody.valid).toBe(true);
    expect(await prisma.issuedCredential.count()).toBe(0);

    const dryPreRevokedDenied = await fetch(`${live.baseUrl}/api/v1/credentials/dry-run`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.noRevokeKey}`,
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@acme.edu",
        achievementName: "Legacy Cert",
        achievementDescription: "Historical import",
        revokedAt: "2024-01-01T00:00:00.000Z",
        revocationReason: "Revoked",
      }),
    });
    expect(dryPreRevokedDenied.status).toBe(403);

    // 3. AC-1: 500-item batch (>100KB, <5MB) passes route-scoped 5mb JSON body parser without 413
    const largeBatchItems = Array.from({ length: 500 }, (_, idx) => ({
      recipientName: `Learner Number ${idx} With Extended Full Name`,
      recipientEmail: `learner-${idx}@f040-academy.example.edu`,
      achievementName: "Distributed Systems Engineering Certificate Program",
      achievementDescription:
        "Awarded upon completion of all distributed systems engineering coursework and capstone project.",
    }));
    const serializedLargeBatch = JSON.stringify({
      items: largeBatchItems,
      sendRecipientEmail: false,
    });
    expect(Buffer.byteLength(serializedLargeBatch, "utf8")).toBeGreaterThan(100 * 1024);

    const largeBatchRes = await fetch(`${live.baseUrl}/api/v1/credentials/batch`, {
      method: "POST",
      headers: { ...v1Headers, "Idempotency-Key": "f040-large-batch-500" },
      body: serializedLargeBatch,
    });
    expect(largeBatchRes.status).toBe(202);

    // 4. AC-4: /api/v1/designs/starters?kind filtering
    const badgeStartersRes = await fetch(`${live.baseUrl}/api/v1/designs/starters?kind=BADGE`, {
      headers: v1Headers,
    });
    expect(badgeStartersRes.status).toBe(200);
    const badgeStarters = (await badgeStartersRes.json()) as {
      items: Array<{ kind: string }>;
    };
    expect(badgeStarters.items.length).toBeGreaterThan(0);
    expect(badgeStarters.items.every((item) => item.kind === "BADGE")).toBe(true);

    const badKindRes = await fetch(`${live.baseUrl}/api/v1/designs/starters?kind=UNKNOWN`, {
      headers: v1Headers,
    });
    expect(badKindRes.status).toBe(400);

    // 5. Create design, achievement, and credential (future validFrom) for AC-3 Accept + MCP tests
    const designRes = await fetch(`${live.baseUrl}/api/v1/designs`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        name: "F040 Badge Design",
        kind: "BADGE",
        starterKey: "badge_tech_hex",
      }),
    });
    expect(designRes.status).toBe(201);
    const design = (await designRes.json()) as { id: string };
    expect(design.id).toMatch(/^dsn_/);

    const achRes = await fetch(`${live.baseUrl}/api/v1/achievements`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        name: "F040 Achievement",
        description: "Verified achievement for F040 E2E",
        badgeDesignId: design.id,
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string };
    expect(ach.id).toMatch(/^ach_/);

    // AC-4: :attachmentId validated via ParseUUIDPipe
    const badAttachDelete = await fetch(
      `${live.baseUrl}/api/v1/achievements/${ach.id}/endorsements/not-a-uuid`,
      { method: "DELETE", headers: v1Headers },
    );
    expect(badAttachDelete.status).toBe(400);

    const futureValidFrom = new Date(Date.now() + 7 * 86_400_000).toISOString();
    const issuedRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: { ...v1Headers, "Idempotency-Key": "f040-issue-1" },
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Grace Hopper",
        recipientEmail: "grace@acme.edu",
        validFrom: futureValidFrom,
        sendRecipientEmail: false,
      }),
    });
    expect(issuedRes.status).toBe(201);
    const cred = (await issuedRes.json()) as { id: string; issuerDid: string; proofFormat: string };
    expect(cred.id).toMatch(/^crd_/);
    expect(cred.issuerDid).toMatch(/^did:web:/);
    expect(cred.proofFormat).toBe("DATA_INTEGRITY");

    // 6. AC-3: Public credential Accept header negotiation + 406
    const acceptVc = await fetch(`${live.baseUrl}/api/public/credentials/${cred.id}`, {
      headers: { Accept: "application/vc+ld+json" },
    });
    expect(acceptVc.status).toBe(200);
    expect(acceptVc.headers.get("content-type")).toContain("application/vc+ld+json");
    expect(acceptVc.headers.get("vary")).toContain("Accept");

    const acceptJson = await fetch(`${live.baseUrl}/api/public/credentials/${cred.id}`, {
      headers: { Accept: "application/json" },
    });
    expect(acceptJson.status).toBe(200);
    expect(acceptJson.headers.get("content-type")).toContain("application/json");

    const acceptXml = await fetch(`${live.baseUrl}/api/public/credentials/${cred.id}`, {
      headers: { Accept: "application/xml" },
    });
    expect(acceptXml.status).toBe(406);

    // 7. AC-3: MCP resources/read resolves dsn_*, ach_*, crd_* and list_credentials supports NOT_YET_VALID
    const mcpHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.fullKey}`,
    };
    const mcpInit = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: mcpHeaders,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    });
    expect(mcpInit.status).toBe(200);
    const sessionId = mcpInit.headers.get("mcp-session-id")!;

    for (const [idx, uri] of [
      `credify://designs/${design.id}`,
      `credify://achievements/${ach.id}`,
      `credify://credentials/${cred.id}`,
    ].entries()) {
      const r = await fetch(`${live.baseUrl}/api/mcp`, {
        method: "POST",
        headers: { ...mcpHeaders, "Mcp-Session-Id": sessionId },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 10 + idx,
          method: "resources/read",
          params: { uri },
        }),
      });
      expect(r.status).toBe(200);
      const body = (await r.json()) as {
        result?: { contents?: Array<{ uri: string; text: string }> };
      };
      expect(body.result?.contents?.[0]?.uri).toBe(uri);
    }

    const mcpListFuture = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: { ...mcpHeaders, "Mcp-Session-Id": sessionId },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 20,
        method: "tools/call",
        params: {
          name: "list_credentials",
          arguments: { status: "NOT_YET_VALID" },
        },
      }),
    });
    expect(mcpListFuture.status).toBe(200);
    const listFutureBody = (await mcpListFuture.json()) as {
      result?: { isError?: boolean; content?: Array<{ text: string }> };
    };
    expect(listFutureBody.result?.isError).not.toBe(true);
    expect(listFutureBody.result?.content?.[0]?.text).toContain(cred.id);

    // 8. AC-4: Webhook creation idempotency, dual-key secret rotation, dual v1= signature delivery & compacted 410 replay
    const receivedHeaders: Array<string | undefined> = [];
    let receivedRawBody = "";
    const receiver = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        receivedRawBody = Buffer.concat(chunks).toString("utf8");
        receivedHeaders.push(req.headers["x-credify-signature"] as string | undefined);
        res.statusCode = 200;
        res.end("ok");
      });
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const port = (receiver.address() as AddressInfo).port;

    try {
      const createHook1 = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
        method: "POST",
        headers: { ...v1Headers, "Idempotency-Key": "f040-hook-create-1" },
        body: JSON.stringify({
          url: `http://127.0.0.1:${port}/hook`,
          events: ["credential.issued"],
        }),
      });
      expect(createHook1.status).toBe(201);
      const hook1 = (await createHook1.json()) as {
        endpoint: Record<string, unknown>;
        secret: string;
      };
      expect(hook1.endpoint).not.toHaveProperty("previousEncryptedSecret");

      const createHookReplay = await fetch(`${live.baseUrl}/api/v1/webhooks`, {
        method: "POST",
        headers: { ...v1Headers, "Idempotency-Key": "f040-hook-create-1" },
        body: JSON.stringify({
          url: `http://127.0.0.1:${port}/hook`,
          events: ["credential.issued"],
        }),
      });
      expect(createHookReplay.status).toBe(201);
      expect(createHookReplay.headers.get("idempotency-replayed")).toBe("true");

      const hookId = String(hook1.endpoint.id);
      const oldSecret = hook1.secret;

      const rotateRes = await fetch(`${live.baseUrl}/api/v1/webhooks/${hookId}/rotate-secret`, {
        method: "POST",
        headers: { ...v1Headers, "Idempotency-Key": "f040-hook-rotate-1" },
        body: JSON.stringify({ gracePeriodHours: 24 }),
      });
      expect(rotateRes.status).toBe(200);
      const rotated = (await rotateRes.json()) as {
        endpoint: Record<string, unknown>;
        secret: string;
        previousSecretExpiresAt: string | null;
      };
      expect(rotated.secret).not.toBe(oldSecret);
      expect(rotated.previousSecretExpiresAt).toBeTruthy();
      expect(rotated.endpoint).not.toHaveProperty("previousEncryptedSecret");

      // Enqueue and deliver attempt -> must carry dual v1= signatures (new AND old)
      const [deliveryId] = await webhooksService.enqueueDeliveriesForEvent({
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        eventType: "credential.issued",
        isTest: false,
        payload: { credentialId: cred.id },
      });
      expect(deliveryId).toBeTruthy();

      const deliveryOutcome = await webhooksService.deliverAttempt(deliveryId!, 1, null);
      expect(deliveryOutcome.delivered).toBe(true);
      const sigHeader = receivedHeaders[0] ?? "";
      const parts = sigHeader.split(",");
      const ts = parts.find((p) => p.startsWith("t="))!.slice(2);
      const v1Sigs = parts.filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
      expect(v1Sigs).toHaveLength(2);

      const expectedNew = createHmac("sha256", rotated.secret)
        .update(`${ts}.${receivedRawBody}`, "utf8")
        .digest("hex");
      const expectedOld = createHmac("sha256", oldSecret)
        .update(`${ts}.${receivedRawBody}`, "utf8")
        .digest("hex");
      expect(v1Sigs).toEqual([expectedNew, expectedOld]);

      // Compacted delivery replay returns 410 WEBHOOK_PAYLOAD_COMPACTED
      await prisma.webhookDelivery.update({
        where: { id: deliveryId! },
        data: { payloadJson: { compacted: true, retainedUntil: "2026-01-01T00:00:00.000Z" } },
      });
      const compactedReplay = await fetch(
        `${live.baseUrl}/api/v1/webhooks/deliveries/${deliveryId}/replay`,
        {
          method: "POST",
          headers: { ...v1Headers, "Idempotency-Key": "f040-replay-compacted" },
        },
      );
      expect(compactedReplay.status).toBe(410);
      const compactedBody = (await compactedReplay.json()) as { code?: string };
      expect(compactedBody.code).toBe("WEBHOOK_PAYLOAD_COMPACTED");
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }

    // 9. AC-6: Playground global rate cap returns 429 PLAYGROUND_GLOBAL_RATE_LIMIT
    process.env.TRY_PLAYGROUND_GLOBAL_RENDERS_PER_MIN = "1";
    await flushE2eRedis();
    const pg1 = await fetch(`${live.baseUrl}/api/public/playground/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        starterKey: "cert_classic_academic",
        recipientName: "Ada Lovelace",
        achievementName: "Global Cap Test",
        issuerName: "F040 Academy",
      }),
    });
    expect(pg1.status).toBe(200);

    const pg2 = await fetch(`${live.baseUrl}/api/public/playground/preview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        starterKey: "cert_classic_academic",
        recipientName: "Grace Hopper",
        achievementName: "Global Cap Test",
        issuerName: "F040 Academy",
      }),
    });
    expect(pg2.status).toBe(429);
    const pg2Body = (await pg2.json()) as { code?: string };
    expect(pg2Body.code).toBe("PLAYGROUND_GLOBAL_RATE_LIMIT");
    expect(pg2.headers.get("retry-after")).toBeTruthy();
  });
});
