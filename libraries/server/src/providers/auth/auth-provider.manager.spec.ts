import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthProviderManager } from "./auth-provider.manager.js";
import { LocalScryptProvider } from "./local-scrypt.provider.js";
import { GoogleOidcProvider } from "./google-oidc.provider.js";
import { GitHubOAuthProvider } from "./github-oauth.provider.js";
import { GenericOidcProvider } from "./generic-oidc.provider.js";

describe("AuthProviderManager & OAuth Providers", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = { ...originalEnv };
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.GITHUB_CLIENT_ID;
    delete process.env.GITHUB_CLIENT_SECRET;
    delete process.env.GENERIC_OIDC_ENABLED;
    delete process.env.GENERIC_OIDC_ISSUER_URL;
    delete process.env.GENERIC_OIDC_CLIENT_ID;
    delete process.env.GENERIC_OIDC_CLIENT_SECRET;
    delete process.env.GENERIC_OIDC_DISPLAY_NAME;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("lists only enabled providers based on environment variables", () => {
    const manager = new AuthProviderManager(
      new LocalScryptProvider(),
      new GoogleOidcProvider(),
      new GitHubOAuthProvider(),
      new GenericOidcProvider(),
    );

    expect(manager.listEnabledProviders().map((p) => p.id)).toEqual(["local"]);

    process.env.GOOGLE_CLIENT_ID = "g-id";
    process.env.GOOGLE_CLIENT_SECRET = "g-secret";
    process.env.GITHUB_CLIENT_ID = "gh-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-secret";
    process.env.GENERIC_OIDC_ENABLED = "true";
    process.env.GENERIC_OIDC_DISPLAY_NAME = "Okta SSO";
    process.env.GENERIC_OIDC_ISSUER_URL = "https://idp.example.com";
    process.env.GENERIC_OIDC_CLIENT_ID = "oidc-id";
    process.env.GENERIC_OIDC_CLIENT_SECRET = "oidc-secret";

    const enabled = manager.listEnabledProviders();
    expect(enabled).toEqual([
      { id: "local", kind: "credentials", displayName: "Email & Password" },
      { id: "google", kind: "oauth", displayName: "Google" },
      { id: "github", kind: "oauth", displayName: "GitHub" },
      { id: "generic-oidc", kind: "oauth", displayName: "Okta SSO" },
    ]);
  });

  it("throws 404 when requesting an unknown or disabled OAuth provider", () => {
    const manager = new AuthProviderManager(
      new LocalScryptProvider(),
      new GoogleOidcProvider(),
      new GitHubOAuthProvider(),
      new GenericOidcProvider(),
    );

    expect(() => manager.getOAuthProvider("google")).toThrow(/not available/);
    expect(() => manager.getOAuthProvider("unknown")).toThrow(/not available/);
    expect(() => manager.getOAuthProvider("local")).toThrow(/not available/);
  });

  it("GitHubOAuthProvider builds PKCE URL and strictly selects primary+verified email", async () => {
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    const github = new GitHubOAuthProvider();

    const authUrl = await github.createAuthorizationUrl({
      state: "state-123",
      codeVerifier: "verifier-abc",
      nonce: "nonce-xyz",
      redirectUri: "http://localhost:4000/api/auth/oauth/github/callback",
    });

    const parsed = new URL(authUrl);
    expect(parsed.origin).toBe("https://github.com");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.get("state")).toBe("state-123");

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "mock-github-access-token" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 42,
            login: "octocat",
            name: "Octo Cat",
            avatar_url: "https://avatars.githubusercontent.com/u/42",
            email: "unverified@example.com",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([
            { email: "secondary@example.com", primary: false, verified: true },
            { email: "Primary@Example.com", primary: true, verified: true },
          ]),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const profile = await github.exchangeCallback({
      callbackUrl: new URL(
        "http://localhost:4000/api/auth/oauth/github/callback?code=code-1&state=state-123",
      ),
      expectedState: "state-123",
      codeVerifier: "verifier-abc",
      expectedNonce: "nonce-xyz",
      redirectUri: "http://localhost:4000/api/auth/oauth/github/callback",
    });

    expect(profile).toEqual({
      provider: "github",
      providerAccountId: "42",
      email: "primary@example.com",
      emailVerified: true,
      name: "Octo Cat",
      avatarUrl: "https://avatars.githubusercontent.com/u/42",
    });
  });

  it("GitHubOAuthProvider marks emailVerified=false when primary email is unverified", async () => {
    process.env.GITHUB_CLIENT_ID = "gh-client-id";
    process.env.GITHUB_CLIENT_SECRET = "gh-client-secret";
    const github = new GitHubOAuthProvider();

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ access_token: "mock-github-access-token" }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 99,
            login: "unverifieduser",
            name: null,
            email: "Unverified@Example.com",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify([{ email: "Unverified@Example.com", primary: true, verified: false }]),
          { status: 200 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);

    const profile = await github.exchangeCallback({
      callbackUrl: new URL(
        "http://localhost:4000/api/auth/oauth/github/callback?code=code-2&state=state-456",
      ),
      expectedState: "state-456",
      codeVerifier: "verifier-def",
      expectedNonce: "nonce-xyz",
      redirectUri: "http://localhost:4000/api/auth/oauth/github/callback",
    });

    expect(profile.email).toBe("unverified@example.com");
    expect(profile.emailVerified).toBe(false);
  });
});
