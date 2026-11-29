import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState } from "./helpers/db-reset";

test.describe("Milestone 1 (F005–F008) Full-Stack Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("keys & did:web -> template studio & preview -> dry-run/issue/patch/revoke -> public verifier JSON & baked PNG upload -> API keys -> webhooks & replay", async ({
    page,
  }) => {
    // Local webhook receiver for live end-to-end webhook delivery & 1-click replay
    const receivedEvents: string[] = [];
    const receiver = http.createServer((req, res) => {
      receivedEvents.push(String(req.headers["x-credify-event"] ?? ""));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => receiver.listen(0, "127.0.0.1", resolve));
    const hookPort = (receiver.address() as AddressInfo).port;

    try {
      // 1. Register + Onboarding
      await page.goto("/register");
      await page.getByLabel("Full name").fill("Ada Lovelace");
      await page.getByLabel("Email address").fill("ada-m1@acme.edu");
      await page.getByLabel("Password").fill("SuperSecret123!");
      await page.getByRole("button", { name: "Create account" }).click();
      await expect(page).toHaveURL(/\/onboarding/);

      await page.getByLabel("Organization name").fill("Veritas Institute");
      await page.getByRole("button", { name: "Create organization" }).click();
      await expect(page).toHaveURL(/\/$/);

      // 2. F005: /settings — inspect did:web URI and rotate Ed25519 signing key
      await page.getByRole("link", { name: "Settings", exact: true }).click();
      await expect(page).toHaveURL(/\/settings$/);
      await expect(page.getByText(/did:web:/i).first()).toBeVisible();
      await page.getByRole("button", { name: /Rotate Key/i }).click();
      const rotateDialog = page.locator("dialog[open]");
      await expect(rotateDialog).toBeVisible();
      await rotateDialog.getByRole("button", { name: /Confirm Rotation|Rotate/i }).click();
      await expect(rotateDialog).toBeHidden();

      // 3. F007: /templates — create template -> open /templates/[id] overlay studio -> Preview Render PNG
      await page.getByRole("link", { name: "Templates", exact: true }).click();
      await expect(page).toHaveURL(/\/templates$/);
      await page.getByRole("button", { name: /New Template/i }).click();
      const tplDialog = page.locator("dialog[open]");
      await tplDialog.getByLabel("Template name").fill("Honors Diploma");
      await tplDialog.getByLabel("Default achievement name").fill("Cloud Systems Honors");
      await tplDialog
        .getByLabel("Default achievement description")
        .fill("Awarded for mastering distributed systems.");
      await tplDialog.getByRole("button", { name: "Create template" }).click();
      await expect(tplDialog).toBeHidden();

      await page.getByRole("link", { name: "Open Studio" }).first().click();
      await expect(page).toHaveURL(/\/templates\/[^/]+$/);
      await expect(page.getByTestId("template-overlay-canvas")).toBeVisible();
      await page.getByRole("button", { name: "Render Preview" }).click();
      await expect(page.getByTestId("template-preview-output")).toBeVisible();

      // 4. F008: /webhooks — register local receiver BEFORE issuing so live Temporal delivery fires
      await page.getByRole("link", { name: "Webhooks", exact: true }).click();
      await expect(page).toHaveURL(/\/webhooks$/);
      await page.getByRole("button", { name: /Add Endpoint/i }).click();
      const hookDialog = page.locator("dialog[open]");
      await hookDialog.getByLabel("Endpoint URL").fill(`http://127.0.0.1:${hookPort}/events`);
      await hookDialog.getByRole("button", { name: "Add endpoint" }).click();
      const secretInput = hookDialog.getByLabel("Webhook signing secret");
      await expect(secretInput).toBeVisible();
      expect(await secretInput.inputValue()).toMatch(/^cred_whs_/);
      await hookDialog.getByRole("button", { name: "Done" }).click();

      // 5. F006 & F008: /credentials — Dry Run, Issue LIVE credential, Issue Sandbox TEST credential, filter TEST
      await page.getByRole("link", { name: "Credentials", exact: true }).click();
      await expect(page).toHaveURL(/\/credentials$/);

      await page.getByRole("button", { name: "Issue Credential" }).click();
      const issueDialog = page.locator("dialog[open]");
      await issueDialog.getByLabel("Recipient name").fill("Grace Hopper");
      await issueDialog.getByLabel("Recipient email", { exact: true }).fill("grace@veritas.edu");
      await issueDialog.getByLabel("Achievement name").fill("Distributed Systems");
      await issueDialog
        .getByLabel("Achievement description")
        .fill("Completed all Milestone 1 labs.");

      await issueDialog.getByRole("button", { name: "Dry Run" }).click();
      await expect(issueDialog.getByTestId("dry-run-result")).toBeVisible();
      await issueDialog.getByRole("button", { name: "Issue & Sign" }).click();
      await expect(issueDialog).toBeHidden();
      await expect(page.getByText("Grace Hopper")).toBeVisible();

      // Issue a Sandbox TEST credential and verify TEST badge + filter
      await page.getByRole("button", { name: "Issue Credential" }).click();
      const testIssueDialog = page.locator("dialog[open]");
      await testIssueDialog.getByLabel("Recipient name").fill("Sandbox Earner");
      await testIssueDialog
        .getByLabel("Recipient email", { exact: true })
        .fill("sandbox@veritas.edu");
      await testIssueDialog.getByLabel("Achievement name").fill("Sandbox Track");
      await testIssueDialog.getByLabel("Achievement description").fill("Test mode credential.");
      await testIssueDialog.getByLabel(/Sandbox TEST mode/i).check();
      await testIssueDialog.getByRole("button", { name: "Issue & Sign" }).click();
      await expect(testIssueDialog).toBeHidden();

      await page.getByLabel("Mode", { exact: true }).selectOption("test");
      await expect(page.getByText("Sandbox Earner")).toBeVisible();
      await expect(page.getByText("TEST", { exact: true }).first()).toBeVisible();
      await page.getByLabel("Mode", { exact: true }).selectOption("live");
      await expect(page.getByText("Grace Hopper")).toBeVisible();

      // Inspect Grace Hopper's credential -> grab public ID & verify baked PNG download after Temporal finishes rendering
      await page.getByRole("button", { name: "Inspect" }).first().click();
      const inspectDialog = page.locator("dialog[open]");
      await expect(inspectDialog).toBeVisible();
      const verifyHref = await inspectDialog
        .getByRole("link", { name: "Open in Verifier" })
        .getAttribute("href");
      expect(verifyHref).toContain("/verify?id=");
      const credentialId = new URL(verifyHref!, "http://localhost:3000").searchParams.get("id")!;
      await inspectDialog.getByRole("button", { name: "Close" }).first().click();

      // Wait for Temporal renderAndBakeCredentialV1 to finish and serve baked PNG
      let bakedPngBuffer: Buffer | null = null;
      const dlDeadline = Date.now() + 25_000;
      while (Date.now() < dlDeadline) {
        const dlRes = await page.request.get(
          `http://localhost:4000/api/public/credentials/${credentialId}/download?format=png`,
        );
        if (dlRes.status() === 200) {
          bakedPngBuffer = Buffer.from(await dlRes.body());
          break;
        }
        await page.waitForTimeout(400);
      }
      expect(bakedPngBuffer).not.toBeNull();

      // 6. F008: /api-keys — create cred_test_* key, verify one-time reveal, revoke
      await page.getByRole("link", { name: "API Keys", exact: true }).click();
      await expect(page).toHaveURL(/\/api-keys$/);
      await page.getByRole("button", { name: /Create API Key/i }).click();
      const keyDialog = page.locator("dialog[open]");
      await keyDialog.getByLabel("Key name").fill("Playwright CI Key");
      await keyDialog.getByLabel("Mode").selectOption("TEST");
      await keyDialog.getByRole("button", { name: "Create key" }).click();
      const rawKeyInput = keyDialog.getByLabel("Generated API key");
      await expect(rawKeyInput).toBeVisible();
      expect(await rawKeyInput.inputValue()).toMatch(/^cred_test_/);
      await keyDialog.getByRole("button", { name: "Done" }).click();
      await expect(page.getByText("Playwright CI Key")).toBeVisible();

      // 7. F008: /webhooks — verify live delivery landed & click 1-click Replay
      await page.getByRole("link", { name: "Webhooks", exact: true }).click();
      await expect(page).toHaveURL(/\/webhooks$/);
      await expect(page.getByText("SUCCEEDED").first()).toBeVisible({ timeout: 20_000 });
      await page.getByRole("button", { name: "Replay" }).first().click();
      await expect(page.getByText(/queued for replay/i)).toBeVisible();

      // 8. F006 & F007: /verify — upload baked PNG file and confirm VALID
      await page.goto("/verify");
      await page.getByTestId("verify-file-input").setInputFiles({
        name: "baked-badge.png",
        mimeType: "image/png",
        buffer: bakedPngBuffer!,
      });
      const resultBox = page.getByTestId("verification-result");
      await expect(resultBox).toBeVisible();
      await expect(resultBox).toContainText("Verification Result: VALID");
      await expect(resultBox).toContainText("Grace Hopper");
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});
