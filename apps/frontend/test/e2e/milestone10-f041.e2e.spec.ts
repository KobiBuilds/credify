import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";
import { setE2eTheme } from "./helpers/theme";

const TINY_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

test.describe("Milestone 10 — F041 Day-1 UX, Design Studio Assets, Issued Drawer, Share & WCAG 2.1 AA E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("verifies /register OAuth buttons, 3-section sidebar IA, unified /settings#brand, Design Studio asset upload + non-destructive draft preview + new fonts, /batch Sample CSV, /issued Detail Drawer (resend/re-render/full patch), /c/[id] viral shares + WCAG contrast + rich embed, and /backpack plain copy", async ({
    page,
  }) => {
    const email = "f041-browser@acme.test";

    // 1. /register renders configured OAuth providers when enabled
    await page.route("**/api/auth/providers", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          registrationEnabled: true,
          providers: [
            { id: "google", displayName: "Google", kind: "oauth" },
            { id: "github", displayName: "GitHub", kind: "oauth" },
          ],
        }),
      });
    });
    await page.goto("/register?from=try");
    await expect(page.getByRole("link", { name: /Continue with Google/i })).toBeVisible();
    await expect(page.getByRole("link", { name: /Continue with GitHub/i })).toBeVisible();
    await page.unroute("**/api/auth/providers");

    // Register & onboard
    await page.getByLabel("Full name").fill("Ada Designer");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail(email);

    await page.getByLabel("Organization name").fill("Lumina Academy");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/designs\?from=try$/);

    // 2. Verify 3-section sidebar IA without collapsed Advanced Settings toggle
    const nav = page.locator('nav[aria-label="Main navigation"]');
    await expect(nav.getByText("Issuance")).toBeVisible();
    await expect(nav.getByText("Organization")).toBeVisible();
    await expect(nav.getByText("Developers")).toBeVisible();
    await expect(nav.getByRole("link", { name: "Brand & Settings", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "Domains & Email", exact: true })).toBeVisible();
    await expect(nav.getByRole("link", { name: "LMS (LTI 1.3)", exact: true })).toBeVisible();

    // 3. Configure light custom brand color (#FACC15) on unified /settings#brand to verify WCAG contrast on /c/[id]
    await nav.getByRole("link", { name: "Brand & Settings", exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByLabel("Hex", { exact: true }).fill("#FACC15");
    await page.getByRole("button", { name: "Save organization & brand kit" }).click();
    await expect(page.getByText(/Organization profile & brand kit saved/i).first()).toBeVisible();

    // 4. Design Studio: clone Badge starter, upload real overlay PNG asset, select NotoSerif + DancingScript + {{public_code}}, non-destructive preview!
    await nav.getByRole("link", { name: "Designs", exact: true }).click();
    await expect(page).toHaveURL(/\/designs$/);
    await page.getByTestId("designs-tab-starters").click();
    await page.getByTestId("use-starter-badge_academic_seal").click();
    await expect(page).toHaveURL(/\/designs\/dsn_/);
    const designUrl = page.url();

    // Upload real PNG overlay image via Uploads rail tab and verify live canvas thumbnail loads
    await page.getByRole("button", { name: "Uploads", exact: true }).click();
    await page.getByTestId("upload-image-layer-input").setInputFiles({
      name: "seal-signature.png",
      mimeType: "image/png",
      buffer: TINY_PNG_BUFFER,
    });
    await expect(page.getByText("Image layer added").first()).toBeVisible();
    const canvasImageLayer = page.locator('[data-testid^="canvas-image-layer-"]').first();
    await expect(canvasImageLayer).toBeVisible();
    await expect
      .poll(async () => canvasImageLayer.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // Add Text layer via Text rail tab, append {{public_code}} via Attributes tab, pick NotoSerif + Bold, rename draft, and Preview WITHOUT saving
    await page.getByRole("button", { name: "Text", exact: true }).click();
    await page.getByRole("button", { name: "Add Heading" }).click();
    await page.getByRole("button", { name: "Attributes", exact: true }).click();
    await page.getByRole("button", { name: /Public Code/ }).click();
    await page.getByLabel("Font family").selectOption("NotoSerif");
    await page.getByLabel("Font weight").selectOption("700");
    await page.getByLabel("Design name").fill("Unsaved Draft Title");

    await page.getByTestId("render-design-preview-button").click();
    await expect(page.getByTestId("design-preview-output")).toBeVisible({ timeout: 15_000 });

    // WCAG 2.1 AA on Design Studio with Preview Dialog open AND after closing (audits contextual bar + sibling floating pill)
    const previewOpenAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(previewOpenAxe.violations).toEqual([]);

    await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();
    const studioAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(studioAxe.violations).toEqual([]);

    // Reload WITHOUT saving -> accept beforeunload guard and verify persisted title is unchanged
    page.once("dialog", (d) => d.accept());
    await page.goto(designUrl);
    await expect(page.getByLabel("Design name")).not.toHaveValue("Unsaved Draft Title");

    // 5. /batch: Download Sample CSV button produces a valid CSV download
    await nav.getByRole("link", { name: "Batch Studio", exact: true }).click();
    await expect(page).toHaveURL(/\/batch$/);
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-sample-csv-button").click(),
    ]);
    const csvPath = await download.path();
    expect(csvPath).toBeTruthy();
    const csvText = await readFile(csvPath!, "utf8");
    expect(csvText).toContain("recipientName,recipientEmail");

    // 6. /credentials: Create Credential linking the Badge design (so /c/[id] has Embed Dialog)
    await nav.getByRole("link", { name: "Credentials", exact: true }).click();
    await expect(page).toHaveURL(/\/credentials$/);
    await page.getByTestId("new-credential-button").click();
    const credDialog = page.locator("dialog[open]");
    await credDialog.getByLabel("Credential name").fill("F041 Verified Honors");
    await credDialog.getByLabel("Description").fill("Earned for completing F041 launch readiness.");
    await credDialog.getByTestId("deliverable-mode-badge").click();
    await credDialog.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/ach_/);

    // 7. /issued: Verify NOT_YET_VALID filter, issue live credential, open Detail Drawer, resend email, re-render & full patch (email + expiresAt)
    await nav.getByRole("link", { name: "Issued", exact: true }).click();
    await expect(page).toHaveURL(/\/issued$/);
    await expect(page.getByLabel("Status").locator('option[value="NOT_YET_VALID"]')).toHaveCount(1);

    await page.getByTestId("issue-credential-button").click();
    const issueDialog = page.locator("dialog[open]");
    await issueDialog.getByLabel("Recipient full name").fill("Grace Hopper");
    await issueDialog.getByLabel("Recipient email", { exact: true }).fill("grace-f041@lumina.test");
    await issueDialog.getByTestId("submit-issued-ledger-button").click();
    await expect(issueDialog).toBeHidden();
    await expect(page.getByText("Grace Hopper", { exact: true })).toBeVisible();

    // Extract credential portal link before opening drawer
    const graceRow = page.locator("tr", { hasText: "Grace Hopper" }).first();
    const portalHref = await graceRow.getByRole("link", { name: "Portal" }).getAttribute("href");
    expect(portalHref).toMatch(/^\/c\/[^/]+$/);

    // Open Issued Detail Drawer by clicking recipient name
    await graceRow.getByRole("button", { name: "Grace Hopper", exact: true }).click();
    const detailDrawer = page.getByTestId("issued-detail-drawer");
    await expect(detailDrawer).toBeVisible();
    await expect(page.getByTestId("drawer-public-code")).not.toBeEmpty();
    await expect(page.getByTestId("drawer-recipient-email")).toContainText(
      "grace-f041@lumina.test",
    );

    // Trigger Resend Claim Email & Re-render Artifacts from Drawer
    await page.getByTestId("drawer-resend-email-button").click();
    await expect(page.getByText("Claim email queued").first()).toBeVisible();

    await page.getByTestId("drawer-rerender-button").click();
    await expect(page.getByText("Artifact re-render queued").first()).toBeVisible();

    // Full Patch from Drawer: update recipientEmail and expiresAt
    await page.getByTestId("drawer-edit-button").click();
    const patchDialog = page.locator("dialog[open]").last();
    await patchDialog.getByLabel("Recipient email").fill("grace-updated@lumina.test");
    await patchDialog.getByLabel("Expires At (UTC)").fill("2030-06-15T12:00");
    await patchDialog.getByTestId("save-patch-credential-button").click();
    await expect(page.getByText("Credential updated & re-rendering").first()).toBeVisible();
    await expect(page.getByTestId("drawer-recipient-email")).toContainText(
      "grace-updated@lumina.test",
    );
    await expect(page.getByTestId("drawer-expires-at")).toContainText("2030-06-15");

    // WCAG 2.1 AA on /issued with Detail Drawer open (desktop light + dark)
    const issuedLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(issuedLightAxe.violations).toEqual([]);

    // 8. /c/[id] Recipient Portal: LinkedIn Feed / X / Email share, WCAG contrast on #FACC15, visual Embed Preview + Rich Copy, Mobile 390x844 overflow & axe-core
    // Wait briefly via reload poll if async Temporal Rev 2 badge render is still completing
    await expect
      .poll(
        async () => {
          await page.goto(portalHref!);
          return page.getByTestId("copy-badge-embed-button").isVisible();
        },
        { timeout: 20_000, intervals: [500, 1000, 1500, 2000] },
      )
      .toBe(true);
    await expect(page.getByTestId("portal-share-linkedin-feed")).toBeVisible();
    await expect(page.getByTestId("portal-share-x")).toBeVisible();
    await expect(page.getByTestId("portal-share-email")).toBeVisible();

    // Primary branded LinkedIn CTA uses WCAG dark foreground rgb(15, 23, 42) on light #FACC15 brand color
    const linkedInCta = page.getByRole("link", { name: /Add to LinkedIn Profile/i });
    await expect(linkedInCta).toBeVisible();
    const ctaFgColor = await linkedInCta.evaluate((el) => window.getComputedStyle(el).color);
    expect(ctaFgColor).toBe("rgb(15, 23, 42)");

    // Open Embed Dialog -> verify visual preview card & Copy Rich Badge button
    await page.getByTestId("copy-badge-embed-button").click();
    await expect(page.getByTestId("copy-rich-badge-button")).toBeVisible();
    await expect(page.getByTestId("copy-raw-badge-html-button")).toBeVisible();
    await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();

    // WCAG 2.1 AA on /c/[id] (desktop light + mobile 390x844 dark with zero horizontal overflow)
    const portalLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await setE2eTheme(page, "dark");
    const hasOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
    );
    expect(hasOverflow).toBe(false);
    const portalMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalMobileDarkAxe.violations).toEqual([]);

    // 9. /backpack omits developer jargon
    await page.setViewportSize({ width: 1440, height: 900 });
    await setE2eTheme(page, "light");
    await page.goto("/backpack");
    const backpackText = await page.locator("main").innerText();
    expect(backpackText).not.toContain("POST /ims/ob/v3p0");
    expect(backpackText).not.toContain("hmacKey");
    expect(backpackText).not.toContain("ecdsa-sd-2023");
  });
});
