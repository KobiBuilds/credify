import { createHash } from "node:crypto";
import { ForbiddenException, UnauthorizedException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  McpOAuthService,
  extractBasicAuthCredentials,
  validateOAuthRedirectUri,
} from "./mcp-oauth.service.js";
import { McpOAuthProtocolException } from "./mcp-oauth.exception.js";

describe("McpOAuthService (F013)", () => {
  it("validates OAuth redirect URIs per RFC 7591 & F013 §3.1", () => {
    expect(validateOAuthRedirectUri("https://claude.ai/api/mcp/auth_callback")).toBe(
      "https://claude.ai/api/mcp/auth_callback",
    );
    expect(validateOAuthRedirectUri("http://127.0.0.1:8787/callback")).toBe(
      "http://127.0.0.1:8787/callback",
    );
    expect(validateOAuthRedirectUri("http://localhost:3001/cb")).toBe("http://localhost:3001/cb");
    expect(validateOAuthRedirectUri("cursor://anysphere.cursor-mcp/oauth")).toBe(
      "cursor://anysphere.cursor-mcp/oauth",
    );
    expect(validateOAuthRedirectUri("claude://callback")).toBe("claude://callback");

    expect(() => validateOAuthRedirectUri("https://claude.ai/callback/*")).toThrow(
      McpOAuthProtocolException,
    );
    expect(() => validateOAuthRedirectUri("https://claude.ai/callback#frag")).toThrow(
      McpOAuthProtocolException,
    );
    expect(() => validateOAuthRedirectUri("http://evil.example/cb")).toThrow(
      McpOAuthProtocolException,
    );
    expect(() => validateOAuthRedirectUri("javascript:alert(1)")).toThrow(
      McpOAuthProtocolException,
    );
  });

  it("extracts RFC 6749 URL-decoded HTTP Basic client credentials", () => {
    const encoded = Buffer.from("mcp_cid_abc:secret%2B123", "utf8").toString("base64");
    expect(extractBasicAuthCredentials(`Basic ${encoded}`)).toEqual({
      clientId: "mcp_cid_abc",
      clientSecret: "secret+123",
    });
    expect(extractBasicAuthCredentials("Bearer xyz")).toBeNull();
  });

  it("emits consistent <API_ORIGIN> metadata across RFC 9728 and RFC 8414", () => {
    const prevApi = process.env.API_BASE_URL;
    const prevFrontend = process.env.FRONTEND_URL;
    process.env.API_BASE_URL = "https://api.example.com/api";
    process.env.FRONTEND_URL = "https://app.example.com";

    try {
      const svc = new McpOAuthService(
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );
      const prm = svc.getProtectedResourceMetadata();
      const asm = svc.getAuthorizationServerMetadata();

      expect(prm.resource).toBe("https://api.example.com/api/mcp");
      expect(prm.authorization_servers).toEqual(["https://api.example.com"]);
      expect(asm.issuer).toBe("https://api.example.com");
      expect(asm.authorization_endpoint).toBe("https://app.example.com/oauth/authorize");
      expect(asm.token_endpoint).toBe("https://api.example.com/api/oauth/token");
      expect(asm.registration_endpoint).toBe("https://api.example.com/api/oauth/register");
    } finally {
      if (prevApi === undefined) delete process.env.API_BASE_URL;
      else process.env.API_BASE_URL = prevApi;
      if (prevFrontend === undefined) delete process.env.FRONTEND_URL;
      else process.env.FRONTEND_URL = prevFrontend;
    }
  });

  it("revokes only the code's tokenFamilyId when a consumed authorization code is replayed", async () => {
    const revokeFamily = vi.fn().mockResolvedValue(1);
    const revokePrincipalSessions = vi.fn().mockResolvedValue(undefined);
    const repo = {
      findActiveClientForAuthByClientId: vi.fn().mockResolvedValue({
        clientId: "mcp_cid_1",
        tokenEndpointAuthMethod: "none",
        clientSecretHash: null,
      }),
      findAuthorizationCodeByHash: vi.fn().mockResolvedValue({
        id: "code-1",
        clientId: "mcp_cid_1",
        redirectUri: "https://claude.ai/cb",
        codeChallenge: createHash("sha256")
          .update("verifier-1234567890123456789012345678901234567890")
          .digest("base64url"),
        usedAt: new Date(),
        tokenFamilyId: "fam-target-2",
        expiresAt: new Date(Date.now() + 60_000),
      }),
      revokeFamily,
    };

    const svc = new McpOAuthService(
      {} as never,
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      { revokePrincipalSessions } as never,
    );

    await expect(
      svc.exchangeToken({
        grant_type: "authorization_code",
        client_id: "mcp_cid_1",
        code: "mcp_code_replayed",
        redirect_uri: "https://claude.ai/cb",
        code_verifier: "verifier-1234567890123456789012345678901234567890",
      }),
    ).rejects.toThrow(McpOAuthProtocolException);

    expect(revokeFamily).toHaveBeenCalledTimes(1);
    expect(revokeFamily).toHaveBeenCalledWith("fam-target-2");
    expect(revokePrincipalSessions).toHaveBeenCalledWith("oauth:fam-target-2");
  });

  it("immediately intersects active OAuth access tokens with downgraded workspace permissions", async () => {
    const repo = {
      findTokenByAccessHash: vi.fn().mockResolvedValue({
        id: "tok-1",
        familyId: "fam-1",
        clientId: "mcp_cid_1",
        userId: "user-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        mode: "LIVE",
        scopes: ["credentials:read", "credentials:write"],
        accessTokenPrefix: "cred_mcp_live_abcd",
        accessExpiresAt: new Date(Date.now() + 3600_000),
        refreshExpiresAt: new Date(Date.now() + 86400_000),
        lastUsedAt: null,
        revokedAt: null,
        replacedByTokenId: null,
      }),
      findActiveClientPublicByClientId: vi.fn().mockResolvedValue({
        clientId: "mcp_cid_1",
        clientName: "Claude",
      }),
      touchTokenLastUsed: vi.fn().mockResolvedValue(undefined),
    };
    const userRepo = {
      findPublicById: vi.fn().mockResolvedValue({ id: "user-1", email: "user@example.edu" }),
    };
    const orgsService = {
      getOrganizationContext: vi.fn().mockResolvedValue({
        organization: { id: "org-1", name: "Acme", slug: "acme" },
        role: { key: "MEMBER" },
        permissions: ["org:read", "workspace:credentials:read", "workspace:credentials:write"],
      }),
    };
    const wsService = {
      resolveWorkspaceContext: vi.fn().mockResolvedValue({
        workspace: { id: "ws-1", name: "Default", slug: "default" },
        effectiveRoleKey: "VIEWER",
        // Downgraded to VIEWER: credentials:write permission removed!
        permissions: ["workspace:read", "workspace:credentials:read"],
      }),
    };

    const svc = new McpOAuthService(
      {} as never,
      repo as never,
      userRepo as never,
      orgsService as never,
      wsService as never,
      {} as never,
    );

    const principal = await svc.authenticateAccessToken("cred_mcp_live_1234567890abcdef");
    expect(principal.scopes).toEqual(["credentials:read"]);

    // If removed from workspace entirely, token authentication fails immediately with 401
    wsService.resolveWorkspaceContext.mockRejectedValueOnce(new ForbiddenException("Removed"));
    await expect(svc.authenticateAccessToken("cred_mcp_live_1234567890abcdef")).rejects.toThrow(
      UnauthorizedException,
    );
  });

  it("commits family and session revocation outside $transaction on concurrent refresh-token reuse", async () => {
    const revokeFamily = vi.fn().mockResolvedValue(1);
    const revokePrincipalSessions = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<boolean>) => fn({})),
    };
    const repo = {
      findActiveClientForAuthByClientId: vi.fn().mockResolvedValue({
        clientId: "mcp_cid_1",
        tokenEndpointAuthMethod: "none",
        clientSecretHash: null,
      }),
      findTokenByRefreshHash: vi.fn().mockResolvedValue({
        id: "tok-1",
        familyId: "fam-race-1",
        clientId: "mcp_cid_1",
        userId: "user-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        mode: "TEST",
        scopes: ["credentials:read"],
        refreshExpiresAt: new Date(Date.now() + 86400_000),
        revokedAt: null,
        replacedByTokenId: null,
      }),
      markTokenReplaced: vi.fn().mockResolvedValue(0),
      revokeFamily,
    };
    const userRepo = {
      findPublicById: vi.fn().mockResolvedValue({ id: "user-1", email: "user@example.edu" }),
    };
    const orgsService = {
      getOrganizationContext: vi.fn().mockResolvedValue({
        organization: { id: "org-1" },
        role: { key: "OWNER" },
        permissions: ["workspace:credentials:read"],
      }),
    };
    const wsService = {
      resolveWorkspaceContext: vi.fn().mockResolvedValue({
        workspace: { id: "ws-1" },
        permissions: ["workspace:credentials:read"],
      }),
    };

    const svc = new McpOAuthService(
      prisma as never,
      repo as never,
      userRepo as never,
      orgsService as never,
      wsService as never,
      { revokePrincipalSessions } as never,
    );

    await expect(
      svc.exchangeToken({
        grant_type: "refresh_token",
        client_id: "mcp_cid_1",
        refresh_token: "cred_mcp_rt_concurrent",
      }),
    ).rejects.toThrow(McpOAuthProtocolException);

    // Revocation was called OUTSIDE the transaction (no tx arg passed) and Redis sessions revoked
    expect(revokeFamily).toHaveBeenCalledTimes(1);
    expect(revokeFamily).toHaveBeenCalledWith("fam-race-1");
    expect(revokePrincipalSessions).toHaveBeenCalledWith("oauth:fam-race-1");
  });

  it("enforces client_id authentication on RFC 7009 revokeToken", async () => {
    const repo = {
      findActiveClientForAuthByClientId: vi.fn().mockResolvedValue(null),
      revokeFamily: vi.fn(),
    };
    const svc = new McpOAuthService(
      {} as never,
      repo as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    await expect(svc.revokeToken({ token: "cred_mcp_rt_any" })).rejects.toThrow(
      McpOAuthProtocolException,
    );
    expect(repo.revokeFamily).not.toHaveBeenCalled();
  });

  it("enforces mcp entitlement across authorize, authorization_code, and refresh_token without revoking the refresh family (F034)", async () => {
    const verifier = "verifier-1234567890123456789012345678901234567890";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const revokeFamily = vi.fn().mockResolvedValue(1);
    const revokePrincipalSessions = vi.fn().mockResolvedValue(undefined);
    const createAuthorizationCode = vi.fn();

    const repo = {
      findActiveClientPublicByClientId: vi.fn().mockResolvedValue({
        clientId: "mcp_cid_1",
        clientName: "Claude",
        redirectUris: ["https://claude.ai/cb"],
      }),
      findActiveClientForAuthByClientId: vi.fn().mockResolvedValue({
        clientId: "mcp_cid_1",
        tokenEndpointAuthMethod: "none",
        clientSecretHash: null,
      }),
      findAuthorizationCodeByHash: vi.fn().mockResolvedValue({
        id: "code-mcp-1",
        clientId: "mcp_cid_1",
        userId: "user-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        mode: "LIVE",
        scopes: ["credentials:read"],
        redirectUri: "https://claude.ai/cb",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        usedAt: null,
        tokenFamilyId: null,
        expiresAt: new Date(Date.now() + 60_000),
      }),
      findTokenByRefreshHash: vi.fn().mockResolvedValue({
        id: "tok-mcp-1",
        familyId: "fam-mcp-downgrade",
        clientId: "mcp_cid_1",
        userId: "user-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        mode: "LIVE",
        scopes: ["credentials:read"],
        refreshExpiresAt: new Date(Date.now() + 86400_000),
        revokedAt: null,
        replacedByTokenId: null,
      }),
      createAuthorizationCode,
      revokeFamily,
    };

    const userRepo = {
      findPublicById: vi.fn().mockResolvedValue({ id: "user-1", email: "user@example.edu" }),
    };
    const orgsService = {
      getOrganizationContext: vi.fn().mockResolvedValue({
        organization: { id: "org-1", name: "Acme", slug: "acme" },
        role: { key: "OWNER" },
        permissions: ["workspace:credentials:read"],
      }),
    };
    const wsService = {
      resolveWorkspaceContext: vi.fn().mockResolvedValue({
        workspace: { id: "ws-1", name: "Default", slug: "default" },
        permissions: ["workspace:credentials:read"],
      }),
    };
    const billingError = Object.assign(new Error("MCP entitlement required"), { status: 402 });
    const billingService = {
      assertEntitlement: vi.fn().mockRejectedValue(billingError),
      getEffectiveEntitlements: vi.fn().mockResolvedValue({ mcp: false }),
    };

    const svc = new McpOAuthService(
      {} as never,
      repo as never,
      userRepo as never,
      orgsService as never,
      wsService as never,
      { revokePrincipalSessions } as never,
      billingService as never,
    );

    // 1) submitAuthorizeDecision rejects with 402
    await expect(
      svc.submitAuthorizeDecision("user-1", {
        decision: "approve",
        clientId: "mcp_cid_1",
        redirectUri: "https://claude.ai/cb",
        codeChallenge: challenge,
        codeChallengeMethod: "S256",
        organizationId: "org-1",
        workspaceId: "ws-1",
        mode: "LIVE",
        scopes: ["credentials:read"],
      }),
    ).rejects.toBe(billingError);
    expect(createAuthorizationCode).not.toHaveBeenCalled();

    // 2) exchangeToken(authorization_code) returns 402 access_denied
    try {
      await svc.exchangeToken({
        grant_type: "authorization_code",
        client_id: "mcp_cid_1",
        code: "mcp_code_valid",
        redirect_uri: "https://claude.ai/cb",
        code_verifier: verifier,
      });
      expect.unreachable("Expected McpOAuthProtocolException");
    } catch (err) {
      expect(err).toBeInstanceOf(McpOAuthProtocolException);
      expect((err as McpOAuthProtocolException).getStatus()).toBe(402);
      expect((err as McpOAuthProtocolException).getResponse()).toMatchObject({
        error: "access_denied",
      });
    }

    // 3) exchangeToken(refresh_token) returns 402 access_denied WITHOUT revoking family!
    try {
      await svc.exchangeToken({
        grant_type: "refresh_token",
        client_id: "mcp_cid_1",
        refresh_token: "cred_mcp_rt_downgraded",
      });
      expect.unreachable("Expected McpOAuthProtocolException");
    } catch (err) {
      expect(err).toBeInstanceOf(McpOAuthProtocolException);
      expect((err as McpOAuthProtocolException).getStatus()).toBe(402);
      expect((err as McpOAuthProtocolException).getResponse()).toMatchObject({
        error: "access_denied",
      });
    }
    expect(revokeFamily).not.toHaveBeenCalled();
    expect(revokePrincipalSessions).not.toHaveBeenCalled();
  });
});
