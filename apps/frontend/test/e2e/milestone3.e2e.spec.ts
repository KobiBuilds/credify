import { createHash, createHmac, hkdfSync, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");

function signLtiDeepLinkSessionJwtForTest(payload: Record<string, unknown>): string {
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be set (>= 32 chars) for Playwright LTI deep-link test.");
  }
  const derivedKey = Buffer.from(
    hkdfSync("sha256", jwtSecret, "credify-lti-deep-link", "hs256", 32),
  );
  const nowSec = Math.floor(Date.now() / 1000);
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString(
    "base64url",
  );
  const payloadB64 = Buffer.from(
    JSON.stringify({
      ...payload,
      type: "lti-deep-link",
      sub: payload.registrationId,
      iss: "credify",
      aud: "credify-lti",
      jti: randomUUID(),
      iat: nowSec,
      exp: nowSec + 600,
    }),
    "utf8",
  ).toString("base64url");
  const sigB64 = createHmac("sha256", derivedKey)
    .update(`${headerB64}.${payloadB64}`, "utf8")
    .digest("base64url");
  return `${headerB64}.${payloadB64}.${sigB64}`;
}

test.describe("Milestone 3 (F013–F018) Full-Stack Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("F013 OAuth 2.1 consent & Connected AI Agents -> F016 LMS registrations & Deep Link picker -> F017 Apple/Google Wallet portal & embed -> F018 dual-axis /billing", async ({
    browser,
    page,
  }) => {
    // 1. Register + Onboard Milestone 3 University
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Grace Hopper");
    await page.getByLabel("Email address").fill("grace-m3@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("grace-m3@acme.test");

    await page.getByLabel("Organization name").fill("Milestone 3 University");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. F013: Register OAuth 2.1 DCR client, test unauthenticated /oauth/authorize -> /login?returnTo, then approve & revoke on /api-keys
    const dcrRes = await page.request.post(`${API_BASE}/oauth/register`, {
      data: {
        client_name: "Playwright AI Agent",
        redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
    });
    expect(dcrRes.status()).toBe(201);
    const dcrClient = (await dcrRes.json()) as { client_id: string };

    const codeVerifier = randomBytes(32).toString("base64url");
    const codeChallenge = createHash("sha256").update(codeVerifier, "ascii").digest("base64url");
    const authorizeQuery = new URLSearchParams({
      client_id: dcrClient.client_id,
      redirect_uri: "https://claude.ai/api/mcp/auth_callback",
      response_type: "code",
      scope: "credentials:read credentials:write",
      state: "pw-state-123",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
    }).toString();

    // Unauthenticated browser context redirects cleanly to /login?returnTo=...
    const anonContext = await browser.newContext();
    const anonPage = await anonContext.newPage();
    await anonPage.goto(`/oauth/authorize?${authorizeQuery}`);
    await expect(anonPage).toHaveURL(/\/login\?returnTo=/);
    await anonContext.close();

    // Authenticated user approves consent on /oauth/authorize
    await page.route("https://claude.ai/api/mcp/auth_callback*", async (route) => {
      await route.fulfill({ status: 200, contentType: "text/plain", body: "callback-ok" });
    });
    await page.goto(`/oauth/authorize?${authorizeQuery}`);
    await expect(page.getByText("Playwright AI Agent")).toBeVisible();
    await page.getByRole("button", { name: "Approve Access" }).click();
    await expect(page).toHaveURL(/https:\/\/claude\.ai\/api\/mcp\/auth_callback\?.*code=/);

    const callbackUrl = new URL(page.url());
    const authCode = callbackUrl.searchParams.get("code")!;
    expect(authCode).toBeTruthy();

    // Exchange authorization code for access token so grant appears under Connected AI Agents
    const tokenRes = await page.request.post(`${API_BASE}/oauth/token`, {
      form: {
        grant_type: "authorization_code",
        code: authCode,
        client_id: dcrClient.client_id,
        redirect_uri: "https://claude.ai/api/mcp/auth_callback",
        code_verifier: codeVerifier,
      },
    });
    expect(tokenRes.status()).toBe(200);

    // Navigate to /api-keys and revoke the Connected AI Agent grant
    await page.goto("/api-keys");
    await expect(page.getByRole("heading", { name: "Connected AI Agents (MCP)" })).toBeVisible();
    await expect(page.getByText("Playwright AI Agent")).toBeVisible();
    await page
      .locator("tr", { hasText: "Playwright AI Agent" })
      .getByRole("button", { name: "Revoke" })
      .click();
    const revokeAgentDialog = page.locator("dialog[open]");
    await expect(revokeAgentDialog).toBeVisible();
    await revokeAgentDialog.getByRole("button", { name: "Revoke agent" }).click();
    await expect(revokeAgentDialog).toBeHidden();

    // 3. F016 & F030: Create a Credential definition, then create LTI 1.3 Platform Registration + Course Rule on /integrations/lms
    const sessionCookies = await page.context().cookies();
    expect(sessionCookies.length).toBeGreaterThan(0);

    await page.goto("/credentials");
    await page.getByTestId("new-credential-button").click();
    const credDialog = page.locator("dialog[open]");
    await expect(credDialog).toBeVisible();
    await credDialog.getByLabel("Credential name").fill("CS101 Distributed Systems");
    await credDialog
      .getByLabel("Description")
      .fill("Completed CS101 distributed systems coursework.");
    await credDialog.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/[^/]+$/);
    await expect(page.getByRole("heading", { name: "CS101 Distributed Systems" })).toBeVisible();

    await page.getByTestId("sidebar-advanced-toggle").click();
    await page.getByRole("link", { name: "LMS (LTI 1.3)", exact: true }).click();
    await expect(page).toHaveURL(/\/integrations\/lms$/);
    await page.getByRole("button", { name: "Add LMS Registration" }).first().click();

    const regDialog = page.locator("dialog[open]");
    await expect(regDialog).toBeVisible();
    await regDialog.getByLabel("Registration Name").fill("Acme Canvas Prod");
    await regDialog.getByLabel("Platform Issuer URL (iss)").fill("https://canvas.acme.edu");
    await regDialog.getByLabel("Client ID").fill("canvas-client-pw");
    await regDialog
      .getByLabel("OIDC Auth Login URL")
      .fill("https://canvas.acme.edu/api/lti/authorize_redirect");
    await regDialog
      .getByLabel("OAuth2 Token URL (AGS)")
      .fill("https://canvas.acme.edu/login/oauth2/token");
    await regDialog
      .getByLabel("Platform Public JWKS URL")
      .fill("https://canvas.acme.edu/api/lti/security/jwks");
    await regDialog.getByRole("button", { name: "Create Registration" }).click();
    await expect(regDialog).toBeHidden();
    await expect(page.getByRole("heading", { name: "Acme Canvas Prod" })).toBeVisible();

    // Fetch active org/ws & registration id from API via browser context so we can test /lti/deep-link
    const meData = (await (await page.request.get(`${API_BASE}/auth/me`)).json()) as {
      organizations: Array<{ id: string; workspaces: Array<{ id: string }> }>;
    };
    const orgId = meData.organizations[0]!.id;
    const workspaceId = meData.organizations[0]!.workspaces[0]!.id;

    const regsData = (await (
      await page.request.get(`${API_BASE}/lms/registrations`, {
        headers: { "x-credify-org": orgId, "x-credify-workspace": workspaceId },
      })
    ).json()) as { items: Array<{ id: string }> };
    const registrationId = regsData.items[0]!.id;

    // Test /lti/deep-link picker strips #session= fragment and submits uppercase name="JWT"
    const dlSessionJwt = signLtiDeepLinkSessionJwtForTest({
      registrationId,
      organizationId: orgId,
      workspaceId,
      deploymentId: "deploy-pw-1",
      contextId: "course-cs101",
      contextTitle: "CS101 Distributed Systems",
      deepLinkReturnUrl: "https://canvas.acme.edu/deep_link/return",
      deepLinkData: "pw-dl-csrf",
      agsLineItemUrl: null,
    });
    await page.route("https://canvas.acme.edu/deep_link/return", async (route) => {
      const postBody = route.request().postData() ?? "";
      expect(postBody).toContain("JWT=");
      await route.fulfill({ status: 200, contentType: "text/plain", body: "deep-link-returned" });
    });
    await page.goto(`/lti/deep-link#session=${encodeURIComponent(dlSessionJwt)}`);
    await expect(page.getByText("Acme Canvas Prod")).toBeVisible();
    // Fragment was stripped from URL bar
    expect(new URL(page.url()).hash).toBe("");
    await page.getByRole("button", { name: /Attach Credential to Course/i }).click();
    await expect(page).toHaveURL("https://canvas.acme.edu/deep_link/return");

    // 4. F017 + F016 ?embed=1: Issue live credential -> check Wallet buttons + zero duplicate client SHARE beacon + ?embed=1 + REVOKED hides buttons
    const issueRes = await page.request.post(`${API_BASE}/credentials`, {
      headers: { "x-credify-org": orgId, "x-credify-workspace": workspaceId },
      data: {
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-m3@acme.test",
        achievementName: "Milestone 3 Wallet Mastery",
        achievementDescription: "Verified Apple & Google Wallet pass issuance.",
      },
    });
    expect(issueRes.status()).toBe(201);
    const issued = (await issueRes.json()) as { id: string };

    // Track public analytics beacons fired by /c/[id]
    const shareBeacons: unknown[] = [];
    page.on("request", (req) => {
      if (req.url().includes("/public/analytics/events") && req.method() === "POST") {
        try {
          const parsed = JSON.parse(req.postData() ?? "{}") as { eventType?: string };
          if (parsed.eventType === "SHARE") {
            shareBeacons.push(parsed);
          }
        } catch {
          // ignore
        }
      }
    });

    await page.goto(`/c/${issued.id}`);
    await expect(page.getByTestId("wallet-apple-button")).toBeVisible();
    await expect(page.getByTestId("wallet-google-button")).toBeVisible();
    expect(shareBeacons).toHaveLength(0);

    // Check F016 ?embed=1 renders "Open Full Credential in New Tab"
    await page.goto(`/c/${issued.id}?embed=1`);
    await expect(page.getByRole("link", { name: "Open Full Credential in New Tab" })).toBeVisible();

    // Revoke credential -> reload /c/[id] -> wallet buttons hidden while REVOKED banner renders
    const revokeRes = await page.request.post(`${API_BASE}/credentials/${issued.id}/revoke`, {
      headers: { "x-credify-org": orgId, "x-credify-workspace": workspaceId },
      data: { reason: "Revoked in Playwright E2E" },
    });
    expect(revokeRes.status()).toBe(200);

    await page.goto(`/c/${issued.id}`);
    await expect(page.getByRole("alert").filter({ hasText: "REVOKED" })).toBeVisible();
    await expect(page.getByTestId("wallet-apple-button")).toBeHidden();
    await expect(page.getByTestId("wallet-google-button")).toBeHidden();

    // 5. F018: Navigate to /billing and verify Self-Hosted Unlimited parity + Active Hosted & Annual Issuance counters
    await page.goto("/billing");
    await expect(page.getByText("Self-Hosted · Unlimited").first()).toBeVisible();
    await expect(page.getByText("Active Hosted Credentials")).toBeVisible();
    await expect(page.getByText("Annual Issuance")).toBeVisible();
    await expect(page.getByRole("button", { name: /Upgrade to Starter/i })).toHaveCount(0);
  });
});
