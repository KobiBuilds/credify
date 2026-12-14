import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import { assertSafeE2eDatabaseUrl, resetFrontendE2eState } from "./helpers/db-reset";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");
const API_ORIGIN = API_BASE.replace(/\/api$/, "");

async function withTestDb<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const safeUrl = assertSafeE2eDatabaseUrl(process.env.DATABASE_URL);
  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

test.describe("Milestone 5 (F025–F028) OB 3.0 Host OAuth & ecdsa-sd-2023 Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("P-256 key rotation, Template Studio ecdsa-sd-2023 toggle, OB 3.0 OAuth consent + returnTo, Backpack Share Redacted Copy & /verify derived proof badge", async ({
    browser,
    page,
  }) => {
    // 1. Register + Onboard Milestone 5 Academy
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Ada Lovelace");
    await page.getByLabel("Email address").fill("ada-m5@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);

    await page.getByLabel("Organization name").fill("Milestone 5 Academy");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Settings: Generate / Rotate a P-256 key for ecdsa-sd-2023 selective disclosure
    await page.goto("/settings");
    await expect(
      page.getByRole("heading", { name: /Signing Keys & did:web Identity/i }),
    ).toBeVisible();
    await page.getByRole("button", { name: /Generate \/ Rotate Key/i }).click();
    const rotateDialog = page.locator("dialog[open]");
    await expect(rotateDialog).toBeVisible();
    await rotateDialog.getByLabel("Key Algorithm").selectOption("P-256");
    await rotateDialog.getByLabel("Key fragment (optional)").fill("p256-m5-key");
    await rotateDialog.getByRole("button", { name: "Rotate Key" }).click();
    await expect(rotateDialog).toBeHidden();
    await expect(page.getByText("P-256 (ecdsa-sd-2023)")).toBeVisible();

    // 3. Create a template and enable ecdsa-sd-2023 in Template Studio
    await page.goto("/templates");
    await page.getByRole("button", { name: /New Template/i }).click();
    const createTplDialog = page.locator("dialog[open]");
    await expect(createTplDialog).toBeVisible();
    await createTplDialog.getByLabel("Template name").fill("Privacy Micro-Credential");
    await createTplDialog.getByLabel("Default achievement name").fill("Privacy Micro-Credential");
    await createTplDialog
      .getByLabel("Default achievement description")
      .fill("Selective disclosure achievement credential.");
    await createTplDialog.getByRole("button", { name: "Create Template" }).click();
    await expect(createTplDialog).toBeHidden();

    await page
      .getByRole("link", { name: /Open Studio/i })
      .first()
      .click();
    await expect(page).toHaveURL(/\/templates\/[0-9a-f-]+$/);
    await page.getByTestId("template-obv3-toggle").click();
    await page.getByTestId("template-selective-disclosure-toggle").check();
    await page.getByRole("button", { name: /Save/i }).first().click();
    await expect(page.getByText("Template saved").first()).toBeVisible();

    // 4. Issue an ecdsa-sd-2023 credential for learner@m5.test via backend API
    const orgRow = await withTestDb(async (client) => {
      const res = await client.query<{ org_id: string; ws_id: string }>(
        `SELECT o.id AS org_id, w.id AS ws_id
           FROM organizations o
           JOIN workspaces w ON w.organization_id = o.id
          LIMIT 1`,
      );
      return res.rows[0];
    });
    const learnerEmail = "learner-m5@example.org";
    const issueRes = await page.request.post(`${API_BASE}/credentials`, {
      headers: {
        "x-credify-org": orgRow.org_id,
        "x-credify-workspace": orgRow.ws_id,
      },
      data: {
        recipientName: "Grace Hopper",
        recipientEmail: learnerEmail,
        achievementName: "Privacy Micro-Credential",
        achievementDescription: "Selective disclosure achievement credential.",
        cryptosuite: "ecdsa-sd-2023",
        subjectMetadata: {
          role: "Cryptography Lead",
          creditsEarned: 6,
        },
        evidence: [
          {
            id: "https://evidence.example.org/lab-1",
            name: "Zero-Knowledge Lab",
            narrative: "Passed privacy review.",
          },
        ],
      },
    });
    expect(issueRes.status()).toBe(201);
    const issuedCred = (await issueRes.json()) as { id: string };

    // 5. Register OB 3.0 OAuth client, sign in learner via magic-link with returnTo, approve consent & verify Connected App
    const dcrRes = await page.request.post(`${API_ORIGIN}/ims/ob/v3p0/oauth/register`, {
      data: {
        client_name: "Playwright OB3 Wallet",
        client_uri: "https://wallet.example.org",
        redirect_uris: ["https://wallet.example.org/cb"],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "client_secret_basic",
      },
    });
    expect(dcrRes.status()).toBe(201);
    const obv3Client = (await dcrRes.json()) as { client_id: string; client_secret: string };

    const pkceVerifier = randomBytes(32).toString("base64url");
    const pkceChallenge = createHash("sha256").update(pkceVerifier, "ascii").digest("base64url");
    const authorizeQuery = new URLSearchParams({
      client_id: obv3Client.client_id,
      redirect_uri: "https://wallet.example.org/cb",
      response_type: "code",
      scope: "https://purl.imsglobal.org/spec/ob/v3p0/scope/credential.readonly offline_access",
      state: "m5-state-99",
      code_challenge: pkceChallenge,
      code_challenge_method: "S256",
    }).toString();

    const learnerCtx = await browser.newContext();
    const learnerPage = await learnerCtx.newPage();

    // Unauthenticated learner sees integrated magic-link sign-in screen
    await learnerPage.goto(`/backpack/oauth/authorize?${authorizeQuery}`);
    await expect(
      learnerPage.getByRole("heading", { name: /Sign in to connect your Credify Backpack/i }),
    ).toBeVisible();

    // Complete magic-link verification with safe returnTo pointing back to /backpack/oauth/authorize?...
    const rawMagicToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawMagicToken, "utf8").digest("hex");
    await withTestDb(async (client) => {
      await client.query(
        `INSERT INTO learner_magic_link_tokens (id, email, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '15 minutes', NOW())`,
        [randomUUID(), learnerEmail, tokenHash],
      );
    });

    const returnTo = `/backpack/oauth/authorize?${authorizeQuery}`;
    await learnerPage.goto(
      `/backpack/verify?token=${encodeURIComponent(rawMagicToken)}&returnTo=${encodeURIComponent(returnTo)}`,
    );
    await expect(learnerPage).toHaveURL(/\/backpack\/oauth\/authorize\?/);
    await expect(learnerPage.getByTestId("obv3-oauth-consent-card")).toBeVisible();
    await expect(learnerPage.getByText("Authorize Playwright OB3 Wallet")).toBeVisible();

    await learnerPage.route("https://wallet.example.org/cb*", async (route) => {
      await route.fulfill({ status: 200, contentType: "text/plain", body: "obv3-cb-ok" });
    });
    await learnerPage.getByRole("button", { name: "Approve Access" }).click();
    await expect(learnerPage).toHaveURL(/https:\/\/wallet\.example\.org\/cb\?.*code=/);
    const cbUrl = new URL(learnerPage.url());
    const authCode = cbUrl.searchParams.get("code") ?? "";
    expect(authCode).toMatch(/^cred_obv3_code_/);

    // Exchange code so Connected OB 3.0 App grant is active
    const basicHeader = `Basic ${Buffer.from(`${obv3Client.client_id}:${obv3Client.client_secret}`).toString("base64")}`;
    const tokRes = await learnerPage.request.post(`${API_ORIGIN}/ims/ob/v3p0/oauth/token`, {
      headers: { Authorization: basicHeader },
      form: {
        grant_type: "authorization_code",
        code: authCode,
        redirect_uri: "https://wallet.example.org/cb",
        code_verifier: pkceVerifier,
      },
    });
    expect(tokRes.status()).toBe(200);

    // 6. Backpack UI: see Connected OB 3.0 App + derive redacted copy via Share Redacted Copy modal
    await learnerPage.goto("/backpack");
    await expect(learnerPage.getByTestId("backpack-connected-apps")).toContainText(
      "Playwright OB3 Wallet",
    );
    await learnerPage.getByTestId(`share-redacted-${issuedCred.id}`).click();
    const deriveDialog = learnerPage.locator("dialog[open]");
    await expect(deriveDialog).toBeVisible();
    await deriveDialog.getByLabel("/credentialSubject/role").check();
    await deriveDialog.getByRole("button", { name: /Derive Redacted Copy/i }).click();
    const derivedPre = deriveDialog.getByTestId("derived-credential-json");
    await expect(derivedPre).toBeVisible();
    const derivedJsonText = (await derivedPre.textContent()) ?? "";
    expect(derivedJsonText).toContain("Cryptography Lead");
    expect(derivedJsonText).not.toContain("Zero-Knowledge Lab");

    // 7. Public /verify page: paste derived JSON-LD and assert VALID + Selective Disclosure badge
    await learnerPage.goto("/verify");
    await learnerPage.locator("#verify-json-textarea").fill(derivedJsonText);
    await learnerPage.getByRole("button", { name: "Verify Credential" }).click();
    await expect(learnerPage.getByTestId("verification-result")).toBeVisible();
    await expect(learnerPage.getByTestId("verification-selective-disclosure-badge")).toContainText(
      "Selective Disclosure (ecdsa-sd-2023) · Derived",
    );
    await expect(learnerPage.getByText("Verification Result: VALID")).toBeVisible();
    await learnerCtx.close();
  });
});
