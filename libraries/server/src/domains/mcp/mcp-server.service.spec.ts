import { describe, expect, it, vi } from "vitest";
import type { AuthenticatedMcpPrincipal } from "./mcp-oauth.service.js";
import { McpServerService } from "./mcp-server.service.js";

function makePrincipal(overrides?: Partial<AuthenticatedMcpPrincipal>): AuthenticatedMcpPrincipal {
  return {
    authType: "oauth",
    principalKey: "oauth:fam-1",
    mode: "TEST",
    scopes: [
      "credentials:read",
      "credentials:write",
      "designs:read",
      "achievements:read",
      "rosters:write",
      "webhooks:read",
      "webhooks:manage",
      "analytics:read",
    ],
    orgContext: {
      organization: { id: "org-1", name: "Acme", slug: "acme" } as never,
      role: { key: "OWNER" } as never,
      permissions: [],
    },
    workspaceContext: {
      workspace: { id: "ws-1", name: "Default", slug: "default" } as never,
      effectiveRoleKey: "OWNER",
      permissions: [],
    },
    userId: "user-1",
    apiKeyId: null,
    oauthFamilyId: "fam-1",
    oauthClientId: "mcp_cid_1",
    ...overrides,
  };
}

describe("McpServerService (F013)", () => {
  it("handles initialize and returns notification-only 202 for notifications/initialized", async () => {
    const svc = new McpServerService(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const initRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2025-03-26", _meta: { client: "cursor" } },
    });
    expect(initRes.isInitialize).toBe(true);
    expect(initRes.isNotificationOnly).toBe(false);
    expect(initRes.response).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { protocolVersion: "2025-03-26" },
    });

    const notifRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    expect(notifRes.isNotificationOnly).toBe(true);
    expect(notifRes.response).toBeNull();
  });

  it("enforces scope checks, search->q mapping, >100 batch cap, and TEST webhook isolation", async () => {
    const listCredentialsV1 = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const listWorkspaceDeliveriesCursor = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const listDesignsCursor = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const listAchievementsCursor = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const listJobsCursor = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const listEndorsementsCursor = vi
      .fn()
      .mockResolvedValue({ data: [], nextCursor: null, hasMore: false });
    const replayDelivery = vi.fn().mockResolvedValue({ id: "del-1", isTest: true });
    const dryRunCredential = vi.fn().mockResolvedValue({ dryRun: true, valid: true });

    const svc = new McpServerService(
      { resolveActiveIssuerDid: vi.fn().mockResolvedValue("did:web:localhost:orgs:acme") } as never,
      { listDesignsCursor } as never,
      { listAchievementsCursor } as never,
      { listCredentialsV1, dryRunCredential } as never,
      {} as never,
      {} as never,
      {} as never,
      { listWorkspaceDeliveriesCursor, replayDelivery } as never,
      {} as never,
      { listJobsCursor } as never,
      { listEndorsementsCursor } as never,
    );

    // Missing credentials:revoke scope -> isError: true with 403
    const revokeRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "revoke_credential",
        arguments: { credentialId: "11111111-1111-4111-8111-111111111111", reason: "Mistake" },
      },
    });
    expect((revokeRes.response as { result: { isError?: boolean } }).result.isError).toBe(true);

    // list_credentials maps search -> q and passes cursor + default MCP limit 20
    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "list_credentials",
        arguments: { search: "ada@example.edu", limit: 25, cursor: "cur_crd" },
      },
    });
    expect(listCredentialsV1).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      expect.objectContaining({ q: "ada@example.edu", limit: 25, cursor: "cur_crd" }),
      undefined,
      "TEST",
      20,
    );

    // list_designs, list_achievements, list_endorsements, and list_jobs forward cursor + limit
    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: { name: "list_designs", arguments: { cursor: "cur_dsn", limit: 10, kind: "BADGE" } },
    });
    expect(listDesignsCursor).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      { cursor: "cur_dsn", limit: 10, kind: "BADGE" },
      20,
    );

    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 31,
      method: "tools/call",
      params: { name: "list_achievements", arguments: { cursor: "cur_ach", limit: 15 } },
    });
    expect(listAchievementsCursor).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      { cursor: "cur_ach", limit: 15 },
      20,
    );

    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 32,
      method: "tools/call",
      params: { name: "list_endorsements", arguments: { cursor: "cur_end", limit: 12 } },
    });
    expect(listEndorsementsCursor).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      expect.objectContaining({ cursor: "cur_end", limit: 12 }),
      "TEST",
      20,
    );

    await svc.handleJsonRpcPayload(makePrincipal({ scopes: ["jobs:read"] }), {
      jsonrpc: "2.0",
      id: 33,
      method: "tools/call",
      params: { name: "list_jobs", arguments: { cursor: "cur_job", limit: 8 } },
    });
    expect(listJobsCursor).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-1", workspaceId: "ws-1", apiKeyMode: "TEST" }),
      expect.objectContaining({ cursor: "cur_job", limit: 8 }),
      20,
    );

    // >100 batch cap rejected with guidance to preflight_roster_csv
    const bigItems = Array.from({ length: 101 }, (_, i) => ({
      recipientName: `Learner ${i}`,
      recipientEmail: `l${i}@example.edu`,
    }));
    const batchRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "issue_credentials_batch", arguments: { items: bigItems } },
    });
    const batchResult = (
      batchRes.response as { result: { isError: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(batchResult.isError).toBe(true);
    expect(batchResult.content[0]?.text).toContain("preflight_roster_csv");

    // TEST mode isolates webhook delivery reads and replays to isTest=true
    await svc.handleJsonRpcPayload(makePrincipal({ mode: "TEST" }), {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "list_webhook_deliveries", arguments: {} },
    });
    expect(listWorkspaceDeliveriesCursor).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      expect.objectContaining({ isTest: true }),
      20,
    );

    await svc.handleJsonRpcPayload(makePrincipal({ mode: "TEST" }), {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "replay_webhook_delivery", arguments: { deliveryId: "del-1" } },
    });
    expect(replayDelivery).toHaveBeenCalledWith("org-1", "ws-1", "del-1", true);

    // dryRun=true invokes dryRunCredential
    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: {
        name: "issue_credential",
        arguments: {
          dryRun: true,
          recipientName: "Ada Lovelace",
          recipientEmail: "ada@example.edu",
          achievementName: "CS101",
          achievementDescription: "Completed CS101",
        },
      },
    });
    expect(dryRunCredential).toHaveBeenCalledTimes(1);
  });

  it("wraps mutating tool calls with IdempotencyService when idempotencyKey is supplied", async () => {
    const issueCredentialV1 = vi.fn().mockResolvedValue({ id: "cred-1", status: "ACTIVE" });
    const lookupReadOnly = vi
      .fn()
      .mockResolvedValueOnce({ kind: "NONE" })
      .mockResolvedValueOnce({
        kind: "REPLAY",
        statusCode: 200,
        responseJson: {
          content: [{ type: "text", text: JSON.stringify({ id: "cred-1", status: "ACTIVE" }) }],
          structuredContent: { id: "cred-1", status: "ACTIVE" },
        },
      });
    const acquireInFlightLock = vi.fn().mockResolvedValue({ recordId: "idem-1" });
    const commitResponse = vi.fn().mockResolvedValue(undefined);

    const svc = new McpServerService(
      {} as never,
      {} as never,
      {} as never,
      { issueCredentialV1 } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { lookupReadOnly, acquireInFlightLock, commitResponse, rollbackInFlight: vi.fn() } as never,
    );

    const payload = {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "issue_credential",
        arguments: {
          idempotencyKey: "mcp-idem-001",
          recipientName: "Ada Lovelace",
          recipientEmail: "ada@example.edu",
          achievementName: "CS101",
          achievementDescription: "Completed CS101",
        },
      },
    };

    await svc.handleJsonRpcPayload(makePrincipal(), payload);
    await svc.handleJsonRpcPayload(makePrincipal(), payload);

    expect(issueCredentialV1).toHaveBeenCalledTimes(1);
    expect(commitResponse).toHaveBeenCalledTimes(1);
  });

  it("caps JSON-RPC batches at 20, validates tool DTOs, and sanitizes internal 5xx errors (SEC-M4)", async () => {
    const issueCredentialV1 = vi.fn().mockRejectedValue(new Error("Prisma P2025 internal schema"));
    const getDesign = vi.fn().mockRejectedValue(new Error("SELECT * FROM secrets failed"));

    const svc = new McpServerService(
      {} as never,
      { getDesign } as never,
      {} as never,
      { issueCredentialV1 } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    // 1. JSON-RPC batch > 20 rejected with -32600
    const oversizedBatch = Array.from({ length: 21 }, (_, idx) => ({
      jsonrpc: "2.0",
      id: idx + 1,
      method: "ping",
    }));
    const oversizedRes = await svc.handleJsonRpcPayload(makePrincipal(), oversizedBatch);
    expect(oversizedRes.response).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: expect.stringContaining("maximum of 20") },
    });

    // 2. Invalid DTO arguments rejected before invoking B2bCredentialsService
    const badEmailRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "issue_credential",
        arguments: {
          recipientName: "Ada",
          recipientEmail: "not-an-email",
          achievementImageUrl: "javascript:alert(1)",
        },
      },
    });
    const badEmailTool = (
      badEmailRes.response as { result: { isError: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(badEmailTool.isError).toBe(true);
    expect(badEmailTool.content[0]?.text).toContain("INVALID_ARGUMENTS");
    expect(issueCredentialV1).not.toHaveBeenCalled();

    // 3. Non-HttpException tool failure is sanitized to "Internal server error."
    const crashRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "issue_credential",
        arguments: {
          recipientName: "Ada Lovelace",
          recipientEmail: "ada@example.edu",
          achievementName: "CS101",
          achievementDescription: "Completed CS101",
        },
      },
    });
    const crashTool = (
      crashRes.response as { result: { isError: boolean; content: Array<{ text: string }> } }
    ).result;
    expect(crashTool.isError).toBe(true);
    expect(crashTool.content[0]?.text).toContain("Internal server error.");
    expect(crashTool.content[0]?.text).not.toContain("Prisma");

    // 4. Non-HttpException resource read error is sanitized in JSON-RPC error (prefixed dsn_* ID)
    const legacyUuidRes = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 119,
      method: "resources/read",
      params: { uri: "credify://designs/11111111-1111-4111-8111-111111111111" },
    });
    expect(legacyUuidRes.response).toMatchObject({
      jsonrpc: "2.0",
      id: 119,
      error: { code: -32004 },
    });

    const resCrash = await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 12,
      method: "resources/read",
      params: { uri: "credify://designs/dsn_0196f8a2b3c47abc8def012345" },
    });
    expect(resCrash.response).toMatchObject({
      jsonrpc: "2.0",
      id: 12,
      error: { code: -32603, message: "Internal server error." },
    });
    expect(JSON.stringify(resCrash.response)).not.toContain("SELECT * FROM");

    // 5. Missing scope on resource read still returns explicit 403 ForbiddenException message
    const forbiddenRes = await svc.handleJsonRpcPayload(makePrincipal({ scopes: [] }), {
      jsonrpc: "2.0",
      id: 13,
      method: "resources/read",
      params: { uri: "credify://designs" },
    });
    expect(forbiddenRes.response).toMatchObject({
      jsonrpc: "2.0",
      id: 13,
      error: {
        code: -32003,
        message: "Missing required scope: designs:read.",
        data: { statusCode: 403 },
      },
    });

    // 6. Non-string cursor on MCP list tools fails closed with 400 INVALID_CURSOR
    const nonStringCursorRes = await svc.handleJsonRpcPayload(
      makePrincipal({ scopes: ["credentials:read"] }),
      {
        jsonrpc: "2.0",
        id: 14,
        method: "tools/call",
        params: {
          name: "list_credentials",
          arguments: { cursor: 12345 },
        },
      },
    );
    const nonStringCursorTool = (
      nonStringCursorRes.response as {
        result: { isError: boolean; content: Array<{ text: string }> };
      }
    ).result;
    expect(nonStringCursorTool.isError).toBe(true);
    expect(nonStringCursorTool.content[0]?.text).toContain("INVALID_CURSOR");
  });
});
