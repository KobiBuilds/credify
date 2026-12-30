import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import pg from "pg";
import {
  assertSafeE2eDatabaseUrl,
  resetFrontendE2eState,
  verifyFrontendE2eUserEmail,
} from "./helpers/db-reset";

function computeClaimTokenForTest(credentialId: string, identitySalt: string): string {
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (!jwtSecret || jwtSecret.length < 32) {
    throw new Error("JWT_SECRET must be set (>= 32 chars) to generate claim token in E2E test.");
  }
  return createHmac("sha256", jwtSecret)
    .update(`credify:claim:v1:${credentialId}:${identitySalt}`, "utf8")
    .digest("base64url");
}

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

test.describe("Milestone 2 (F009–F012) Full-Stack Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("F009 branding & custom domain -> F010 fuzzy CSV batch studio -> F011 white-label recipient portal & revocation -> F012 claim/analytics & learner backpack portfolio", async ({
    browser,
    page,
  }) => {
    // 1. Register + Onboard Acme Academy
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Ada Issuer");
    await page.getByLabel("Email address").fill("issuer-m2@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("issuer-m2@acme.test");

    await page.getByLabel("Organization name").fill("Acme Academy");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. F009 + F041: /domains (Custom Domain CRUD + pointer to /settings#brand) & /settings#brand (Unified Brand Kit incl. LinkedIn Org ID)
    await page.getByRole("link", { name: "Domains & Email", exact: true }).click();
    await expect(page).toHaveURL(/\/domains$/);
    await expect(
      page.getByRole("heading", { name: "Domains & White-Label Delivery", exact: true }),
    ).toBeVisible();

    await page.getByLabel("Custom domain hostname").fill("certs.acme.test");
    await page.getByRole("button", { name: "Add Domain" }).click();
    await expect(page.getByText("certs.acme.test").first()).toBeVisible();

    const brandKitPointer = page.locator('a[href="/settings#brand"]').first();
    await expect(brandKitPointer).toBeVisible();
    await brandKitPointer.click();
    await expect(page).toHaveURL(/\/settings#brand$/);

    await page.getByLabel("Issuer Website URL").fill("https://acme.example");
    await page.getByLabel("Portal Support Email").fill("support@acme.example");
    await page.getByLabel("Hex", { exact: true }).fill("#0f766e");
    await page.getByLabel("Portal Footer Text").fill("Verified by Acme Academy");
    await page.getByLabel("LinkedIn Organization ID (Optional)").fill("1441");
    await page.getByRole("button", { name: "Save organization & brand kit" }).click();
    await expect(
      page
        .getByText(/Organization profile & brand kit saved|Branding saved|Branding updated/i)
        .first(),
    ).toBeVisible();

    // Mark certs.acme.test ACTIVE + primary in DB so live Chromium host-resolver tests white-label SSR
    await withTestDb(async (client) => {
      await client.query(
        `UPDATE custom_domains
            SET status = 'ACTIVE', is_primary = true, verified_at = NOW()
          WHERE hostname = 'certs.acme.test'`,
      );
    });

    // 3. F010: /batch — Upload messy CSV, inspect fuzzy mappings, inline fix invalid row, dispatch live Temporal V2 batch
    await page.getByRole("link", { name: "Batch Studio", exact: true }).click();
    await expect(page).toHaveURL(/\/batch$/);
    await expect(page.getByRole("heading", { name: "Batch Studio", exact: true })).toBeVisible();

    const csvPayload = [
      "Learner Name,E-Mail Address,Course Title,Course Details",
      "Ada Lovelace,ada-learner@acme.test,Distributed Systems Honors,Completed all distributed consensus labs.",
      "Grace Hopper,invalid-email-address,Compilers Honors,Built an optimizing compiler.",
    ].join("\n");

    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles({
      name: "cohort-m2.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csvPayload, "utf8"),
    });
    await page.getByRole("button", { name: "Analyze Roster" }).click();

    // Step 2: Fuzzy Column Mapping + manual column override
    await expect(
      page.getByRole("heading", { name: /Step 2 — Fuzzy Column Mapping/i }),
    ).toBeVisible();
    await expect(page.getByLabel("Map column Learner Name")).toHaveValue("recipientName");
    await expect(page.getByLabel("Map column E-Mail Address")).toHaveValue("recipientEmail");
    await page.getByLabel("Map column Course Details").selectOption("achievementDescription");
    await expect(page.getByText("Column mapping updated").first()).toBeVisible();

    // Step 3: Review & Inline Row Fix
    await page.getByRole("button", { name: /Continue to Review/i }).click();
    await page.getByRole("button", { name: "ERROR", exact: true }).click();
    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();

    await page
      .locator("tr", { hasText: "Grace Hopper" })
      .getByRole("button", { name: "Edit" })
      .click();
    const editDialog = page.locator("dialog[open]");
    await expect(editDialog).toBeVisible();
    await editDialog.getByLabel("Recipient Email").fill("grace-learner@acme.test");
    await editDialog.getByRole("button", { name: "Save Row Fix" }).click();
    await expect(editDialog).toBeHidden();

    // Step 4: Dispatch Batch & wait for live Temporal issueBatchWorkflowV2 completion
    await page.getByRole("button", { name: "Continue to Dispatch" }).click();
    await page.getByRole("button", { name: "Dispatch Batch" }).click();
    await expect(page.getByText("COMPLETED").first()).toBeVisible({ timeout: 30_000 });

    // Fetch the two issued credentials from PostgreSQL
    const issuedCreds = await withTestDb(async (client) => {
      const res = await client.query<{
        id: string;
        recipient_email: string;
        recipient_name: string;
        identity_salt: string;
      }>(
        `SELECT id, recipient_email, recipient_name, identity_salt
           FROM issued_credentials
          WHERE deleted_at IS NULL
          ORDER BY recipient_name ASC`,
      );
      return res.rows;
    });
    expect(issuedCreds).toHaveLength(2);
    const adaCred = issuedCreds.find((c) => c.recipient_email === "ada-learner@acme.test");
    const graceCred = issuedCreds.find((c) => c.recipient_email === "grace-learner@acme.test");
    expect(adaCred).toBeDefined();
    expect(graceCred).toBeDefined();

    // 4. F011 + F012: Visit unauthenticated /c/[id]?claim=<token> on platform host
    const claimToken = computeClaimTokenForTest(adaCred!.id, adaCred!.identity_salt);
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();

    await publicPage.goto(`/c/${adaCred!.id}?claim=${encodeURIComponent(claimToken)}`);
    await expect(publicPage.getByRole("heading", { name: "Ada Lovelace" })).toBeVisible();
    await expect(publicPage.getByText("Credential claimed")).toBeVisible();
    // F012 AC-2: ?claim= parameter MUST be stripped from URL bar immediately
    await expect(publicPage).toHaveURL(new RegExp(`/c/${adaCred!.id}$`));

    // F011 AC-1 & AC-2: Platform-host issuer branding (--credify-brand) & SSR OpenGraph tags
    const brandedWrapper = publicPage.locator('[style*="--credify-brand"]').first();
    await expect(brandedWrapper).toHaveAttribute("style", /#0f766e/i);
    const ogTitle = await publicPage.locator('meta[property="og:title"]').getAttribute("content");
    expect(ogTitle).toContain("Distributed Systems Honors");
    const ogImage = await publicPage.locator('meta[property="og:image"]').getAttribute("content");
    expect(ogImage).toContain(`/public/credentials/${adaCred!.id}/og-image`);

    // F011 AC-4: LinkedIn Add-to-Profile link includes saved organizationId=1441
    const linkedInHref = await publicPage
      .getByRole("link", { name: "Add to LinkedIn Profile" })
      .getAttribute("href");
    expect(linkedInHref).toContain("organizationId=1441");

    // F011 AC-5 + F012 + F045: Open Proof Drawer, expand technical details, and click Re-verify Live
    await publicPage.getByRole("button", { name: "Inspect Cryptographic Proof" }).click();
    const proofDialog = publicPage.locator("dialog[open]");
    await expect(proofDialog).toBeVisible();
    await expect(proofDialog.getByTestId("portal-verification-story")).toBeVisible();
    await proofDialog.getByTestId("proof-technical-details").locator("summary").click();
    await expect(proofDialog.getByText("proof_signature")).toBeVisible();
    await proofDialog.getByRole("button", { name: "Re-verify Live" }).click();
    await expect(proofDialog.getByText("VALID", { exact: true }).first()).toBeVisible();
    await proofDialog.getByRole("button", { name: "Close dialog" }).click();

    // F012 §4.6: Save to Backpack link visible on platform host
    await expect(publicPage.getByRole("link", { name: "Save to Backpack" })).toBeVisible();

    // 5. F011 Custom-Domain SSR White-Label Portal via real Chromium host-resolver-rules
    await publicPage.goto("http://certs.acme.test:3000/");
    await expect(publicPage.getByRole("heading", { name: /Acme Academy/i }).first()).toBeVisible();
    await publicPage.goto(`http://certs.acme.test:3000/c/${adaCred!.id}`);
    await expect(publicPage.getByRole("heading", { name: "Ada Lovelace" })).toBeVisible();
    await expect(publicPage.getByText("Verified by Acme Academy")).toBeVisible();
    // Custom-domain allowlist blocks /analytics with 404
    const blockedResp = await publicPage.goto("http://certs.acme.test:3000/analytics");
    expect(blockedResp?.status()).toBe(404);

    // 6. F011 AC-6: Revoke Grace's credential via /issued dashboard and verify REVOKED banner & disabled PDF download
    await page.getByRole("link", { name: "Issued", exact: true }).click();
    await expect(page).toHaveURL(/\/issued$/);
    const graceRow = page.locator("tr", { hasText: "Grace Hopper" }).first();
    await graceRow.getByRole("button", { name: "Revoke credential for Grace Hopper" }).click();
    const revokeDialog = page.locator("dialog[open]");
    await expect(revokeDialog).toBeVisible();
    await revokeDialog.getByLabel("Revocation reason").fill("Revoked in Milestone 2 QA");
    await revokeDialog.getByRole("button", { name: "Revoke Credential" }).click();
    await expect(revokeDialog).toBeHidden();
    await expect(graceRow.getByText("REVOKED", { exact: true })).toBeVisible();

    await publicPage.goto(`/c/${graceCred!.id}`);
    await expect(
      publicPage.getByRole("alert").filter({ hasText: "This credential has been REVOKED" }),
    ).toBeVisible();
    await expect(publicPage.locator('meta[property="og:image"]')).toHaveCount(0);
    await expect(publicPage.getByRole("button", { name: "PDF Certificate" })).toBeDisabled();
    await expect(publicPage.getByRole("link", { name: "Raw OBv3 JSON-LD" })).toBeVisible();

    // 7. F012 AC-8: Issuer /analytics dashboard renders live KPIs, native SVG chart, and Top Credentials
    await page.getByRole("link", { name: "Analytics", exact: true }).click();
    await expect(page).toHaveURL(/\/analytics$/);
    await expect(
      page.getByRole("heading", { name: "Engagement Analytics", exact: true }),
    ).toBeVisible();
    await expect(page.locator('svg[role="img"] polyline').first()).toBeVisible();
    await expect(page.getByText("Ada Lovelace").first()).toBeVisible();

    // 8. F012 AC-5..AC-8: Learner Backpack magic-link sign-in, handle setup, opt-in visibility, and /p/[username]
    await publicPage.goto("/backpack");
    await publicPage.getByLabel("Recipient email address").fill("ada-learner@acme.test");
    await publicPage.getByRole("button", { name: "Send magic sign-in link" }).click();
    await expect(publicPage.getByText("Sign-in link requested")).toBeVisible();

    // Insert a deterministic one-time magic-link token for ada-learner@acme.test to complete /backpack/verify
    const rawMagicToken = randomBytes(32).toString("base64url");
    const tokenHash = createHash("sha256").update(rawMagicToken, "utf8").digest("hex");
    await withTestDb(async (client) => {
      await client.query(
        `INSERT INTO learner_magic_link_tokens (id, email, token_hash, expires_at, created_at)
         VALUES ($1, $2, $3, NOW() + INTERVAL '15 minutes', NOW())`,
        [randomUUID(), "ada-learner@acme.test", tokenHash],
      );
    });

    await publicPage.goto(`/backpack/verify?token=${encodeURIComponent(rawMagicToken)}`);
    await expect(publicPage).toHaveURL(/\/backpack$/);
    await expect(publicPage.getByText("ada-learner@acme.test")).toBeVisible();

    await publicPage.getByLabel("Display Name").fill("Ada Lovelace");
    await publicPage.getByLabel("Portfolio Handle (/p/username)").fill("ada-m2");
    await publicPage.getByLabel("Headline").fill("Distributed Systems Researcher");
    await publicPage.getByLabel(/Enable public portfolio page/i).check();
    await publicPage.getByRole("button", { name: "Save profile" }).click();
    await expect(publicPage.getByText(/Profile saved/i).first()).toBeVisible();

    // Opt-in visibility toggle: Private -> Public
    await publicPage.getByRole("button", { name: "Private" }).first().click();
    await expect(publicPage.getByRole("button", { name: "Public" }).first()).toBeVisible();
    await publicContext.close();

    // Visit /p/ada-m2 unauthenticated on both platform host and verified custom domain
    const visitorContext = await browser.newContext();
    const visitorPage = await visitorContext.newPage();

    await visitorPage.goto("/p/ada-m2");
    await expect(visitorPage.getByRole("heading", { name: "Ada Lovelace" })).toBeVisible();
    await expect(visitorPage.getByText("@ada-m2")).toBeVisible();
    await expect(visitorPage.getByText("Distributed Systems Honors")).toBeVisible();
    await expect(visitorPage.locator("body")).not.toContainText("ada-learner@acme.test");

    await visitorPage.goto("http://certs.acme.test:3000/p/ada-m2");
    await expect(
      visitorPage.getByText("Showing verified credentials issued by Acme Academy"),
    ).toBeVisible();
    await expect(visitorPage.getByText("Distributed Systems Honors")).toBeVisible();
    await visitorContext.close();
  });
});
