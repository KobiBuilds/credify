import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";

test.describe("Milestone 1 (F005–F008) Full-Stack Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("keys & did:web -> design studios & starter gallery -> paired credential -> dry-run/issue/test -> portal switcher & embed -> dual baked PNG verify -> API keys & webhooks", async ({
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
      await verifyFrontendE2eUserEmail("ada-m1@acme.edu");

      await page.getByLabel("Organization name").fill("Veritas Institute");
      await page.getByRole("button", { name: "Create organization" }).click();
      await expect(page).toHaveURL(/\/$/);

      // 2. F005: /settings — inspect did:web URI and rotate Ed25519 signing key
      await page.getByRole("link", { name: "Brand & Settings", exact: true }).click();
      await expect(page).toHaveURL(/\/settings$/);
      await page.getByTestId("settings-tab-keys").click();
      await expect(page).toHaveURL(/\/settings\?tab=keys$/);
      await expect(page.getByText(/did:web:/i).first()).toBeVisible();
      await page.getByRole("button", { name: /Rotate Key/i }).click();
      const rotateDialog = page.locator("dialog[open]");
      await expect(rotateDialog).toBeVisible();
      await rotateDialog.getByRole("button", { name: /Confirm Rotation|Rotate/i }).click();
      await expect(rotateDialog).toBeHidden();

      // 3. F007 & F030: /designs — browse Starter Gallery, create Certificate Design + Badge Design, verify Studios
      await page.getByRole("link", { name: "Designs", exact: true }).click();
      await expect(page).toHaveURL(/\/designs$/);
      await page.getByTestId("designs-tab-starters").click();
      await expect(page.getByTestId("use-starter-cert_classic_academic")).toBeVisible();
      await expect(page.getByTestId("use-starter-badge_academic_seal")).toBeVisible();

      // 1-click clone Classic Academic Certificate starter -> opens Certificate Studio directly
      await page.getByTestId("use-starter-cert_classic_academic").click();
      await expect(page).toHaveURL(/\/designs\/[^/]+$/);
      await expect(page.getByTestId("design-overlay-canvas")).toBeVisible();
      await page.getByTestId("render-design-preview-button").click();
      await expect(page.getByTestId("design-preview-output")).toBeVisible();
      await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();

      // 1-click clone Academic Seal Badge starter -> opens Badge Studio with 64/160/512px legibility strip
      await page.getByRole("link", { name: "Designs", exact: true }).click();
      await expect(page).toHaveURL(/\/designs$/);
      await page.getByTestId("designs-tab-starters").click();
      await page.getByTestId("use-starter-badge_academic_seal").click();
      await expect(page).toHaveURL(/\/designs\/[^/]+$/);
      await expect(page.getByTestId("design-overlay-canvas")).toBeVisible();
      await expect(page.getByTestId("badge-legibility-strip")).toBeVisible();
      await page.getByTestId("render-design-preview-button").click();
      await expect(page.getByTestId("design-preview-output")).toBeVisible();
      await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();

      // 4. F030: /credentials — create a Paired Credential linking Certificate + Badge designs
      await page.getByRole("link", { name: "Credentials", exact: true }).click();
      await expect(page).toHaveURL(/\/credentials$/);
      await page.getByTestId("new-credential-button").click();
      const credDialog = page.locator("dialog[open]");
      await expect(credDialog).toBeVisible();
      await credDialog.getByLabel("Credential name").fill("Distributed Systems Honors");
      await credDialog.getByLabel("Description").fill("Awarded for mastering distributed systems.");
      await credDialog.getByTestId("deliverable-mode-both").click();
      await credDialog.getByTestId("submit-new-credential-button").click();
      await expect(page).toHaveURL(/\/credentials\/[^/]+$/);
      await expect(page.getByRole("heading", { name: "Distributed Systems Honors" })).toBeVisible();

      // 5. F008: /webhooks — register local receiver BEFORE issuing so live Temporal delivery fires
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

      // 6. F006, F008 & F030: /issued — Dry Run, Issue LIVE paired credential, Issue Sandbox TEST credential, filter TEST
      await page.getByRole("link", { name: "Issued", exact: true }).click();
      await expect(page).toHaveURL(/\/issued$/);

      await page.getByTestId("issue-credential-button").click();
      const issueDialog = page.locator("dialog[open]");
      await issueDialog.getByLabel("Recipient full name").fill("Grace Hopper");
      await issueDialog.getByLabel("Recipient email", { exact: true }).fill("grace@veritas.edu");

      await issueDialog.getByRole("button", { name: "Dry Run" }).click();
      await expect(issueDialog.getByTestId("dry-run-result")).toBeVisible();
      await issueDialog.getByTestId("submit-issued-ledger-button").click();
      await expect(issueDialog).toBeHidden();
      await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();

      // Issue a Sandbox TEST credential and verify TEST badge + filter
      await page.getByTestId("issue-credential-button").click();
      const testIssueDialog = page.locator("dialog[open]");
      await testIssueDialog.getByLabel("Recipient full name").fill("Sandbox Earner");
      await testIssueDialog
        .getByLabel("Recipient email", { exact: true })
        .fill("sandbox@veritas.edu");
      await testIssueDialog.getByLabel(/Sandbox TEST mode/i).check();
      await testIssueDialog.getByTestId("submit-issued-ledger-button").click();
      await expect(testIssueDialog).toBeHidden();

      await page.getByLabel("Mode", { exact: true }).selectOption("test");
      await expect(page.getByText("Sandbox Earner", { exact: true })).toBeVisible();
      await expect(page.getByText("Sandbox", { exact: true }).first()).toBeVisible();
      await page.getByLabel("Mode", { exact: true }).selectOption("live");
      await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();

      // Extract Grace Hopper's credential ID from the Portal link
      const graceRow = page.locator("tr", { hasText: "Grace Hopper" }).first();
      const portalHref = await graceRow.getByRole("link", { name: "Portal" }).getAttribute("href");
      expect(portalHref).toMatch(/^\/c\/[^/]+$/);
      const credentialId = portalHref!.replace("/c/", "");

      // Wait for Temporal issueCredentialWorkflow to finish baking BOTH Certificate PNG and Badge PNG
      let bakedCertPngBuffer: Buffer | null = null;
      let bakedBadgePngBuffer: Buffer | null = null;
      const dlDeadline = Date.now() + 30_000;
      while (Date.now() < dlDeadline && (!bakedCertPngBuffer || !bakedBadgePngBuffer)) {
        if (!bakedCertPngBuffer) {
          const certRes = await page.request.get(
            `http://localhost:4000/api/public/credentials/${credentialId}/download?artifact=certificate&format=png`,
          );
          if (certRes.status() === 200) {
            bakedCertPngBuffer = Buffer.from(await certRes.body());
          }
        }
        if (!bakedBadgePngBuffer) {
          const badgeRes = await page.request.get(
            `http://localhost:4000/api/public/credentials/${credentialId}/download?artifact=badge&format=png`,
          );
          if (badgeRes.status() === 200) {
            bakedBadgePngBuffer = Buffer.from(await badgeRes.body());
          }
        }
        if (!bakedCertPngBuffer || !bakedBadgePngBuffer) {
          await page.waitForTimeout(400);
        }
      }
      expect(bakedCertPngBuffer).not.toBeNull();
      expect(bakedBadgePngBuffer).not.toBeNull();

      // 7. F008: /api-keys — create cred_test_* key, verify one-time reveal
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

      // 8. F008: /webhooks — verify live delivery landed & click 1-click Replay
      await page.getByRole("link", { name: "Webhooks", exact: true }).click();
      await expect(page).toHaveURL(/\/webhooks$/);
      await expect(page.getByText("SUCCEEDED").first()).toBeVisible({ timeout: 20_000 });
      await page.getByRole("button", { name: "Replay" }).first().click();
      await expect(page.getByText(/queued for replay/i)).toBeVisible();

      // 9. F030: /c/[id] — verify paired Certificate | Digital Badge switcher & HTML Embed dialog
      await page.goto(`/c/${credentialId}`);
      await expect(page.getByTestId("portal-tab-certificate")).toBeVisible();
      await expect(page.getByTestId("portal-tab-badge")).toBeVisible();
      await page.getByTestId("portal-tab-badge").click();
      await expect(page.getByTestId("portal-badge-stage")).toBeVisible();
      await page.getByTestId("copy-badge-embed-button").click();
      const embedDialog = page.locator("dialog[open]");
      await expect(embedDialog).toBeVisible();
      await expect(embedDialog).toContainText("<a href=");
      await embedDialog.getByRole("button", { name: "Close dialog" }).click();

      // 10. F006, F007 & F030: /verify — upload baked Certificate PNG and baked Badge PNG, confirm both VALID
      await page.goto("/verify");
      await page.getByTestId("verify-file-input").setInputFiles({
        name: "baked-certificate.png",
        mimeType: "image/png",
        buffer: bakedCertPngBuffer!,
      });
      const resultBox = page.getByTestId("verification-result");
      await expect(resultBox).toBeVisible();
      await expect(resultBox).toContainText("Verification Result: VALID");
      await expect(resultBox).toContainText("Grace Hopper");

      await page.getByTestId("verify-file-input").setInputFiles({
        name: "baked-badge.png",
        mimeType: "image/png",
        buffer: bakedBadgePngBuffer!,
      });
      await expect(resultBox).toContainText("Verification Result: VALID");
      await expect(resultBox).toContainText("Grace Hopper");
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});
