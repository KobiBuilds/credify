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
      "templates:read",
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
      .mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 });
    const listWorkspaceDeliveries = vi
      .fn()
      .mockResolvedValue({ items: [], total: 0, page: 1, limit: 20 });
    const replayDelivery = vi.fn().mockResolvedValue({ id: "del-1", isTest: true });
    const dryRunCredential = vi.fn().mockResolvedValue({ dryRun: true, valid: true });

    const svc = new McpServerService(
      { resolveActiveIssuerDid: vi.fn().mockResolvedValue("did:web:localhost:orgs:acme") } as never,
      {} as never,
      { listCredentialsV1, dryRunCredential } as never,
      {} as never,
      {} as never,
      {} as never,
      { listWorkspaceDeliveries, replayDelivery } as never,
      {} as never,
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

    // list_credentials maps search -> q
    await svc.handleJsonRpcPayload(makePrincipal(), {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "list_credentials",
        arguments: { search: "ada@example.edu", limit: 25 },
      },
    });
    expect(listCredentialsV1).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      expect.objectContaining({ q: "ada@example.edu", limit: 25 }),
      undefined,
      "TEST",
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
    expect(listWorkspaceDeliveries).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      expect.objectContaining({ isTest: true }),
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
});
