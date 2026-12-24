import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService, RolesService, WebhooksService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

function makePkce(verifier: string): string {
  return createHash("sha256").update(verifier, "utf8").digest("base64url");
}

describe("F013 Production MCP Server & OAuth 2.1 DCR Live E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let webhooksService: WebhooksService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    live = await createLiveBackendApp();
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    webhooksService = live.app.get(WebhooksService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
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
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOwner(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "MCP Owner", password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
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
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    return {
      accessToken: regJson.accessToken,
      userId: regJson.user.id,
      orgId: orgJson.organization.id,
      workspaceId: orgJson.defaultWorkspace.id,
    };
  }

  it("serves RFC 9728 / RFC 8414 metadata with cookie-free CORS and 401 WWW-Authenticate on /api/mcp", async () => {
    const unauthMcp = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
    });
    expect(unauthMcp.status).toBe(401);
    const wwwAuth = unauthMcp.headers.get("www-authenticate") ?? "";
    expect(wwwAuth).toContain(`${live.baseUrl}/.well-known/oauth-protected-resource`);

    const optRes = await fetch(`${live.baseUrl}/.well-known/oauth-protected-resource`, {
      method: "OPTIONS",
      headers: { Origin: "https://claude.ai" },
    });
    expect(optRes.status).toBe(204);
    expect(optRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(optRes.headers.get("access-control-allow-credentials")).toBeNull();

    const prmRes = await fetch(`${live.baseUrl}/.well-known/oauth-protected-resource`, {
      headers: { Origin: "https://claude.ai" },
    });
    expect(prmRes.status).toBe(200);
    expect(prmRes.headers.get("access-control-allow-origin")).toBe("*");
    expect(prmRes.headers.get("access-control-allow-credentials")).toBeNull();
    const prm = (await prmRes.json()) as { resource: string; authorization_servers: string[] };
    expect(prm.resource).toBe(`${live.baseUrl}/api/mcp`);
    expect(prm.authorization_servers).toEqual([live.baseUrl]);

    const asmRes = await fetch(`${live.baseUrl}/.well-known/oauth-authorization-server`);
    expect(asmRes.status).toBe(200);
    const asm = (await asmRes.json()) as { issuer: string; registration_endpoint: string };
    expect(asm.issuer).toBe(live.baseUrl);
    expect(asm.registration_endpoint).toBe(`${live.baseUrl}/api/oauth/register`);
  });

  it("executes full RFC 7591 DCR, PKCE S256, Basic auth, refresh rotation, targeted auth-code replay revocation, Streamable HTTP, and Redis SSE", async () => {
    const owner = await bootstrapOwner("mcp-owner@example.edu", "mcp-acme");

    // 1. Register confidential OAuth client with unknown RFC 7591 metadata (software_id, contacts)
    const dcrBad = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Bad Client",
        redirect_uris: ["https://claude.ai/cb/*"],
      }),
    });
    expect(dcrBad.status).toBe(400);
    const dcrBadJson = (await dcrBad.json()) as { error: string };
    expect(dcrBadJson.error).toBe("invalid_redirect_uri");

    const dcrRes = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Claude Desktop",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        token_endpoint_auth_method: "client_secret_basic",
        software_id: "claude-desktop-test",
        contacts: ["security@anthropic.example"],
      }),
    });
    expect(dcrRes.status).toBe(201);
    const client = (await dcrRes.json()) as { client_id: string; client_secret: string };
    expect(client.client_id).toMatch(/^mcp_cid_/);
    expect(client.client_secret).toMatch(/^mcp_cs_/);

    const basicHeader = `Basic ${Buffer.from(`${client.client_id}:${client.client_secret}`).toString("base64")}`;

    // Helper to approve an OAuth grant
    async function mintGrant(mode: "TEST" | "LIVE", verifier: string, scopes: string[]) {
      const challenge = makePkce(verifier);
      const ctxRes = await fetch(
        `${live.baseUrl}/api/oauth/authorize/context?client_id=${encodeURIComponent(client.client_id)}&redirect_uri=${encodeURIComponent("https://claude.ai/api/mcp/auth_callback")}&response_type=code&code_challenge=${encodeURIComponent(challenge)}&code_challenge_method=S256&state=st1`,
        { headers: { Authorization: `Bearer ${owner.accessToken}` } },
      );
      expect(ctxRes.status).toBe(200);

      const decRes = await fetch(`${live.baseUrl}/api/oauth/authorize/decision`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${owner.accessToken}`,
        },
        body: JSON.stringify({
          clientId: client.client_id,
          redirectUri: "https://claude.ai/api/mcp/auth_callback",
          state: "st1",
          codeChallenge: challenge,
          codeChallengeMethod: "S256",
          decision: "approve",
          organizationId: owner.orgId,
          workspaceId: owner.workspaceId,
          mode,
          scopes,
        }),
      });
      expect(decRes.status).toBe(200);
      const { redirectTo } = (await decRes.json()) as { redirectTo: string };
      const code = new URL(redirectTo).searchParams.get("code")!;
      expect(code).toMatch(/^mcp_code_/);

      const tokRes = await fetch(`${live.baseUrl}/api/oauth/token`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: basicHeader,
        },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: "https://claude.ai/api/mcp/auth_callback",
          code_verifier: verifier,
        }),
      });
      expect(tokRes.status).toBe(200);
      const tokens = (await tokRes.json()) as {
        access_token: string;
        refresh_token: string;
        scope: string;
      };
      return { code, tokens };
    }

    const grant1 = await mintGrant("TEST", "grant1-verifier-123456789012345678901234567890123456", [
      "credentials:read",
      "credentials:write",
      "credentials:revoke",
      "designs:read",
      "achievements:read",
      "rosters:write",
      "webhooks:read",
      "webhooks:manage",
    ]);

    // Rotate refresh token for grant1 -> GET /api/mcp/grants must show exactly 1 active head grant
    const refreshRes = await fetch(`${live.baseUrl}/api/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: grant1.tokens.refresh_token,
      }),
    });
    expect(refreshRes.status).toBe(200);
    const rotated1 = (await refreshRes.json()) as { access_token: string; refresh_token: string };

    const grantsAfterRotate = await fetch(`${live.baseUrl}/api/mcp/grants`, {
      headers: {
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
    });
    expect(grantsAfterRotate.status).toBe(200);
    const grantsJson1 = (await grantsAfterRotate.json()) as { items: Array<{ familyId: string }> };
    expect(grantsJson1.items).toHaveLength(1);

    // Mint a second grant and replay its consumed auth code -> revokes ONLY grant2, leaving grant1 active!
    const grant2 = await mintGrant("TEST", "grant2-verifier-123456789012345678901234567890123456", [
      "credentials:read",
    ]);
    const replayCodeRes = await fetch(`${live.baseUrl}/api/oauth/token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: basicHeader,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: grant2.code,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        code_verifier: "grant2-verifier-123456789012345678901234567890123456",
      }),
    });
    expect(replayCodeRes.status).toBe(400);

    const grant2Call = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${grant2.tokens.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(grant2Call.status).toBe(401);

    // 2. Streamable HTTP round-trip on grant1 rotated token (headless, no Origin header)
    const initRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    });
    expect(initRes.status).toBe(200);
    const mcpSessionId = initRes.headers.get("mcp-session-id")!;
    expect(mcpSessionId).toMatch(/^mcp_sess_/);

    // Notification returns 202 with empty body
    const notifRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(notifRes.status).toBe(202);

    // Issue credential dryRun=true then real TEST credential with idempotencyKey
    const dryRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "issue_credential",
          arguments: {
            dryRun: true,
            recipientName: "Ada Lovelace",
            recipientEmail: "ada@example.edu",
            achievementName: "MCP Mastery",
            achievementDescription: "Verified MCP integration.",
          },
        },
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as {
      result: { structuredContent: { dryRun: boolean } };
    };
    expect(dryBody.result.structuredContent.dryRun).toBe(true);

    const issueArgs = {
      idempotencyKey: "mcp-e2e-issue-1",
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.edu",
      achievementName: "MCP Mastery",
      achievementDescription: "Verified MCP integration.",
    };
    const issueRes1 = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "issue_credential", arguments: issueArgs },
      }),
    });
    expect(issueRes1.status).toBe(200);
    const issuedId = ((await issueRes1.json()) as { result: { structuredContent: { id: string } } })
      .result.structuredContent.id;

    // Replay same idempotencyKey -> returns identical credential id
    const issueRes2 = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "issue_credential", arguments: issueArgs },
      }),
    });
    const issuedId2 = (
      (await issueRes2.json()) as { result: { structuredContent: { id: string } } }
    ).result.structuredContent.id;
    expect(issuedId2).toBe(issuedId);

    // >150KB CSV payload on preflight_roster_csv succeeds via 10mb route parser
    const bigCsvRows = ["recipient_name,recipient_email,achievement_name,achievement_description"];
    for (let i = 0; i < 1600; i += 1) {
      bigCsvRows.push(
        `Learner Number ${i},learner${i}@example.edu,Cloud Cert,Completed the Cloud Certification Module ${i}`,
      );
    }
    const bigCsv = bigCsvRows.join("\n");
    expect(Buffer.byteLength(bigCsv, "utf8")).toBeGreaterThan(150_000);

    const preflightRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: {
          name: "preflight_roster_csv",
          arguments: { csvText: bigCsv, fileName: "large-cohort.csv" },
        },
      }),
    });
    expect(preflightRes.status).toBe(200);
    const preflightJson = (await preflightRes.json()) as {
      result: { isError?: boolean; structuredContent: { summary: { totalRows: number } } };
    };
    expect(preflightJson.result.isError).toBeUndefined();
    expect(preflightJson.result.structuredContent.summary.totalRows).toBe(1600);

    // Streamable HTTP GET /api/mcp returns 200 + Mcp-Session-Id header before flushing SSE
    const streamGetAbort = new AbortController();
    const streamGetRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      signal: streamGetAbort.signal,
    });
    expect(streamGetRes.status).toBe(200);
    expect(streamGetRes.headers.get("mcp-session-id")).toBe(mcpSessionId);
    expect(streamGetRes.headers.get("content-type")).toContain("text/event-stream");
    streamGetAbort.abort();

    // Create a LIVE webhook delivery and verify TEST MCP token and TEST API key cannot list or replay it
    const createdEndpoint = await webhooksService.createEndpoint(owner.orgId, owner.workspaceId, {
      url: "http://127.0.0.1:19999/hook",
      events: ["credential.issued"],
    });
    const liveDeliveryIds = await webhooksService.enqueueDeliveriesForEvent({
      organizationId: owner.orgId,
      workspaceId: owner.workspaceId,
      eventType: "credential.issued",
      isTest: false,
      payload: { credentialId: "live-secret-cred" },
    });
    expect(liveDeliveryIds).toHaveLength(1);

    // Mint a TEST mode-locked API key and confirm V1 webhook endpoints isolate LIVE deliveries + cross-principal Mcp-Session-Id returns 403
    const testKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        name: "Test Mode Isolation Key",
        mode: "TEST",
        scopes: ["webhooks:read", "webhooks:manage", "credentials:read"],
      }),
    });
    expect(testKeyRes.status).toBe(201);
    const testApiKey = ((await testKeyRes.json()) as { rawKey: string }).rawKey;

    const v1ListLiveRes = await fetch(
      `${live.baseUrl}/api/v1/webhooks/${createdEndpoint.endpoint.id}/deliveries`,
      {
        headers: { Authorization: `Bearer ${testApiKey}` },
      },
    );
    expect(v1ListLiveRes.status).toBe(200);
    expect(((await v1ListLiveRes.json()) as { data: unknown[] }).data).toHaveLength(0);

    const v1ReplayLiveRes = await fetch(
      `${live.baseUrl}/api/v1/webhooks/deliveries/${liveDeliveryIds[0]}/replay`,
      {
        method: "POST",
        headers: { Authorization: `Bearer ${testApiKey}` },
      },
    );
    expect(v1ReplayLiveRes.status).toBe(404);

    // Cross-principal Mcp-Session-Id rejected with 403
    const crossSessionRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${testApiKey}`,
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 98, method: "ping" }),
    });
    expect(crossSessionRes.status).toBe(403);

    // DELETE /api/mcp terminates session -> subsequent GET returns 404
    const delSessionRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
    });
    expect(delSessionRes.status).toBe(204);

    const deletedGetRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${rotated1.access_token}`,
        "Mcp-Session-Id": mcpSessionId,
      },
    });
    expect(deletedGetRes.status).toBe(404);

    const listHookRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "list_webhook_deliveries", arguments: {} },
      }),
    });
    const listHookJson = (await listHookRes.json()) as {
      result: {
        structuredContent: { data: unknown[]; nextCursor: string | null; hasMore: boolean };
      };
    };
    expect(listHookJson.result.structuredContent.data).toHaveLength(0);
    expect(listHookJson.result.structuredContent.hasMore).toBe(false);

    const replayLiveRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: {
          name: "replay_webhook_delivery",
          arguments: { deliveryId: liveDeliveryIds[0] },
        },
      }),
    });
    const replayLiveJson = (await replayLiveRes.json()) as { result: { isError?: boolean } };
    expect(replayLiveJson.result.isError).toBe(true);

    // Revoke credential via MCP -> status REVOKED, deletedAt === null (Law #5)
    const revokeRes = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 8,
        method: "tools/call",
        params: {
          name: "revoke_credential",
          arguments: { credentialId: issuedId, reason: "MCP E2E revocation" },
        },
      }),
    });
    expect(revokeRes.status).toBe(200);
    const dbCred = await prisma.issuedCredential.findUnique({
      where: { id: issuedId },
      select: { status: true, deletedAt: true },
    });
    expect(dbCred?.status).toBe("REVOKED");
    expect(dbCred?.deletedAt).toBeNull();

    // 3. Legacy SSE round-trip over live Redis pub/sub (/api/mcp/sse + /api/mcp/messages)
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${live.baseUrl}/api/mcp/sse`, {
      headers: { Authorization: `Bearer ${rotated1.access_token}` },
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();

    let sseBuffer = "";
    let messageEndpoint = "";
    while (!messageEndpoint) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      const match = sseBuffer.match(/event: endpoint\ndata: ([^\n]+)\n/);
      if (match) {
        messageEndpoint = match[1].trim();
      }
    }
    expect(messageEndpoint).toContain("/api/mcp/messages?sessionId=mcp_sess_");

    const postMsgRes = await fetch(`${live.baseUrl}${messageEndpoint}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping" }),
    });
    expect(postMsgRes.status).toBe(202);

    let gotPingReply = false;
    while (!gotPingReply) {
      const { value, done } = await reader.read();
      if (done) break;
      sseBuffer += decoder.decode(value, { stream: true });
      if (sseBuffer.includes('"id":99') && sseBuffer.includes('"result":{}')) {
        gotPingReply = true;
      }
    }
    expect(gotPingReply).toBe(true);
    sseAbort.abort();

    // 4. Revoke grant via DELETE /api/mcp/grants/:familyId -> token immediately returns 401
    const familyId = grantsJson1.items[0].familyId;
    const delGrantRes = await fetch(`${live.baseUrl}/api/mcp/grants/${familyId}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
    });
    expect(delGrantRes.status).toBe(200);

    const postRevokeMcp = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rotated1.access_token}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 100, method: "ping" }),
    });
    expect(postRevokeMcp.status).toBe(401);
  });

  it("blocks VIEWER scope escalation (403) and enforces live workspace role downgrade on existing MCP tokens (AC-3)", async () => {
    const owner = await bootstrapOwner("mcp-owner2@example.edu", "mcp-rbac");

    // Register a second user and add them as MEMBER in org + ISSUER in workspace
    const memberReg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "mcp-issuer@example.edu",
        name: "MCP Issuer",
        password: "Password123!",
      }),
    });
    expect(memberReg.status).toBe(201);
    const memberJson = (await memberReg.json()) as { accessToken: string; user: { id: string } };

    const roles = await prisma.role.findMany({
      where: { key: { in: ["MEMBER", "VIEWER"] } },
      select: { id: true, key: true },
    });
    const roleMap = new Map(roles.map((r) => [r.key, r.id]));

    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: owner.orgId,
        userId: memberJson.user.id,
        roleId: roleMap.get("MEMBER")!,
      },
    });
    const wsMember = await prisma.workspaceMember.create({
      data: {
        id: generatePrefixedId("wm"),
        workspaceId: owner.workspaceId,
        userId: memberJson.user.id,
        roleId: roleMap.get("MEMBER")!,
      },
    });

    // Register public PKCE client
    const dcrRes = await fetch(`${live.baseUrl}/api/oauth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: "Cursor Agent",
        redirect_uris: ["http://127.0.0.1:43210/callback"],
        token_endpoint_auth_method: "none",
      }),
    });
    expect(dcrRes.status).toBe(201);
    const client = (await dcrRes.json()) as { client_id: string };

    const verifier = "issuer-pkce-verifier-1234567890123456789012345678901234";
    const challenge = makePkce(verifier);

    const approveRes = await fetch(`${live.baseUrl}/api/oauth/authorize/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${memberJson.accessToken}`,
      },
      body: JSON.stringify({
        clientId: client.client_id,
        redirectUri: "http://127.0.0.1:43210/callback",
        state: "s-rbac",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        decision: "approve",
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        mode: "TEST",
        scopes: ["credentials:read", "credentials:write"],
      }),
    });
    expect(approveRes.status).toBe(200);
    const { redirectTo } = (await approveRes.json()) as { redirectTo: string };
    const code = new URL(redirectTo).searchParams.get("code")!;

    const tokenRes = await fetch(`${live.baseUrl}/api/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: client.client_id,
        code,
        redirect_uri: "http://127.0.0.1:43210/callback",
        code_verifier: verifier,
      }),
    });
    expect(tokenRes.status).toBe(200);
    const { access_token } = (await tokenRes.json()) as { access_token: string };

    // Downgrade user's workspace role from MEMBER -> VIEWER live
    await prisma.workspaceMember.update({
      where: { id: wsMember.id },
      data: { roleId: roleMap.get("VIEWER")! },
    });

    // 1. Existing token can no longer execute issue_credential (live permission intersection!)
    const issueAttempt = await fetch(`${live.baseUrl}/api/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${access_token}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "issue_credential",
          arguments: {
            recipientName: "Blocked User",
            recipientEmail: "blocked@example.edu",
            achievementName: "Should Fail",
            achievementDescription: "Downgraded user cannot issue.",
          },
        },
      }),
    });
    expect(issueAttempt.status).toBe(200);
    const issueAttemptJson = (await issueAttempt.json()) as {
      result: { isError?: boolean; content: Array<{ text: string }> };
    };
    expect(issueAttemptJson.result.isError).toBe(true);
    expect(issueAttemptJson.result.content[0].text).toContain("credentials:write");

    // 2. VIEWER attempting new consent approval for credentials:write is rejected with 403
    const escalateRes = await fetch(`${live.baseUrl}/api/oauth/authorize/decision`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${memberJson.accessToken}`,
      },
      body: JSON.stringify({
        clientId: client.client_id,
        redirectUri: "http://127.0.0.1:43210/callback",
        state: "s-escalate",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        decision: "approve",
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        mode: "TEST",
        scopes: ["credentials:write"],
      }),
    });
    expect(escalateRes.status).toBe(403);
  });
});
