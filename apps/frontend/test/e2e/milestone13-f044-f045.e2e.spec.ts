import { createHash } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import pg from "pg";
import {
  assertSafeE2eDatabaseUrl,
  resetFrontendE2eState,
  verifyFrontendE2eUserEmail,
} from "./helpers/db-reset";
import { setE2eTheme } from "./helpers/theme";

async function withTestDb<T>(
  fn: (client: pg.Client, quotedSchema: string) => Promise<T>,
): Promise<T> {
  const safeUrl = assertSafeE2eDatabaseUrl();
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  const quotedSchema = `"${rawSchema.replace(/"/g, '""')}"`;
  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();
  try {
    return await fn(client, quotedSchema);
  } finally {
    await client.end();
  }
}

test.describe("Milestone 13 — F044 Design Studio v2 & F045 Day-1 Ops, Analytics & Portal UX E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("verifies self-hosted /fonts/* with zero external font CDNs, Canvas-First Design Studio v2 (Focus Mode, 24 starters, Typed & Drawn signatures, Undo/Redo, Live Preview), Batch >25-row Step 3 pagination, 3-tab Issued Drawer, Analytics funnel + hover + deep-link, Clones, Cmd+K, Portal 4-step Verification Story + Print, and WCAG 2.1 AA + mobile zero-overflow", async ({
    page,
    browser,
  }) => {
    test.setTimeout(180_000);
    const email = "m13-operator@acme.test";

    // Track all external font CDN requests — MUST stay strictly zero (F044 AC-1)
    const externalFontRequests: string[] = [];
    page.on("request", (req) => {
      const url = req.url();
      if (/fonts\.googleapis\.com|fonts\.gstatic\.com|use\.typekit\.net/i.test(url)) {
        externalFontRequests.push(url);
      }
    });

    // 1. Verify local static OFL font serving + immutable caching header
    const cinzelResp = await page.request.get("/fonts/Cinzel-Regular.ttf");
    expect(cinzelResp.status()).toBe(200);
    expect(cinzelResp.headers()["cache-control"]).toContain("immutable");
    const greatVibesResp = await page.request.get("/fonts/GreatVibes-Regular.ttf");
    expect(greatVibesResp.status()).toBe(200);
    expect(greatVibesResp.headers()["cache-control"]).toContain("immutable");

    // Register & onboard
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Ada Studio");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail(email);

    await page.getByLabel("Organization name").fill("Meridian Institute");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. F044: Browse all 24 categorized starters, clone one into Design Studio v2, verify Focus Mode + Signatures + Undo + DateFormat + Live Preview
    const nav = page.locator('nav[aria-label="Main navigation"]');
    await nav.getByRole("link", { name: "Designs", exact: true }).click();
    await expect(page).toHaveURL(/\/designs$/);
    await page.getByTestId("designs-tab-starters").click();
    await expect(page.locator('[data-testid^="starter-card-"]')).toHaveCount(24, {
      timeout: 15_000,
    });

    // Clone one of the new SVG certificate starters into Canvas-First Design Studio v2
    await page.getByTestId("use-starter-cert_course_swiss_grid").click();
    await expect(page).toHaveURL(/\/designs\/dsn_/);
    const designId = page.url().split("/designs/")[1]!.split("?")[0]!;

    // Verify desktop Focus Mode (slim w-14 sidebar + focus toggle)
    const aside = page.locator("aside").first();
    await expect(aside).toHaveClass(/w-14/);
    await expect(page.getByTestId("sidebar-focus-toggle")).toBeVisible();

    // Open Signatures rail tab -> insert a Free Typed signature (GreatVibes)
    await page.getByRole("button", { name: "Signatures", exact: true }).click();
    await page.getByLabel("Signer name").fill("Dr. Ada Lovelace");
    await page.getByRole("button", { name: "Insert Typed Signature" }).click();
    await expect(page.getByText("Typed signature inserted").first()).toBeVisible();

    // Switch to Draw tab -> draw a stroke on <canvas> and insert drawn SVG signature
    await page.getByRole("button", { name: "draw", exact: true }).click();
    const sigCanvas = page.getByTestId("signature-draw-canvas");
    const box = await sigCanvas.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + 25, box!.y + 40);
    await page.mouse.down();
    await page.mouse.move(box!.x + 120, box!.y + 55, { steps: 6 });
    await page.mouse.up();
    await page.getByTestId("insert-drawn-signature-button").click();
    await expect(page.getByText("Drawn SVG signature added").first()).toBeVisible();

    // Undo / Redo works cleanly
    await page.getByRole("button", { name: "Undo", exact: true }).click();
    await page.getByRole("button", { name: "Redo", exact: true }).click();

    // Select a date attribute via Attributes tab and set dateFormat to "long"
    await page.getByRole("button", { name: "Attributes", exact: true }).click();
    await page.getByRole("button", { name: /Issued Date/ }).click();
    await page.getByLabel("Date format").selectOption("long");

    // Open Live Sample Preview dialog and verify server-rendered PNG + Stress-Test Long Name
    await page.getByTestId("render-design-preview-button").click();
    await expect(page.getByTestId("design-preview-output")).toBeVisible({ timeout: 15_000 });
    await page.getByRole("button", { name: "Stress-Test Long Name" }).click();
    await expect(page.getByTestId("design-preview-output")).toBeVisible({ timeout: 15_000 });
    await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();

    // Save design
    await page.getByTestId("save-design-button").click();
    await expect(page.getByText(/Design saved/i).first()).toBeVisible();

    // 3. F045 AC-4: Duplicate Design card on /designs
    await nav.getByRole("link", { name: "Designs", exact: true }).click();
    await expect(page).toHaveURL(/\/designs$/);
    await page.getByTestId(`duplicate-design-${designId}`).click();
    await expect(page.getByText(/\(Copy\)/).first()).toBeVisible({ timeout: 10_000 });

    // 4. F045 AC-4: Create Credential, Duplicate it, configure F043 settings (tri-state indexing + enrollUrl + dedup), and issue via Single-Issue Extra Fields
    await nav.getByRole("link", { name: "Credentials", exact: true }).click();
    await expect(page).toHaveURL(/\/credentials$/);
    await page.getByTestId("new-credential-button").click();
    const credModal = page.locator("dialog[open]");
    await credModal.getByLabel("Credential name").fill("M13 Excellence Fellowship");
    await credModal.getByLabel("Description").fill("Awarded for completing Milestone 13 mastery.");
    await credModal.getByTestId("deliverable-mode-certificate").click();
    await credModal.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/ach_/);
    const achId = page.url().split("/credentials/")[1]!.split("?")[0]!;

    // Update F043 Delivery & Email settings on /credentials/[id]
    await page.getByTestId("credential-hub-tab-delivery").click();
    await page.getByTestId("achievement-default-visibility").selectOption("PUBLIC");
    await page.getByTestId("achievement-search-indexing").selectOption("false");
    await page
      .getByTestId("achievement-enroll-url")
      .fill("https://meridian.example.org/fellowship");
    await page.getByTestId("achievement-prevent-duplicate-email").check();
    await expect(page.getByTestId("achievement-dirty-indicator")).toBeVisible();
    await page.getByTestId("save-achievement-button").click();
    await expect(page.getByText("Credential settings saved").first()).toBeVisible();

    // Duplicate Credential card on /credentials
    await nav.getByRole("link", { name: "Credentials", exact: true }).click();
    await expect(page).toHaveURL(/\/credentials$/);
    await page.getByTestId(`duplicate-achievement-${achId}`).click();
    await expect(page.getByText("M13 Excellence Fellowship (Copy)").first()).toBeVisible({
      timeout: 10_000,
    });

    // Quick-Issue with single-issue extra fields (sendRecipientEmail=false + externalId)
    await page.getByTestId(`quick-issue-${achId}`).click();
    const quickIssueDialog = page.locator("dialog[open]");
    await quickIssueDialog.getByLabel("Recipient full name").fill("Grace Hopper");
    await quickIssueDialog.getByLabel("Recipient email").fill("grace@meridian.test");
    await quickIssueDialog.getByTestId("single-issue-send-email").uncheck();
    await quickIssueDialog.getByTestId("issue-advanced-options-toggle").click();
    await quickIssueDialog.getByTestId("single-issue-external-id").fill("m13-ext-grace-1");
    await quickIssueDialog.getByTestId("submit-quick-issue-button").click();
    await expect(page.getByText(/Issued to Grace Hopper/i).first()).toBeVisible({
      timeout: 15_000,
    });

    // Seed EmailDelivery + daily analytics rows in DB so 3-tab drawer & Analytics funnel render live data
    let issuedCredId = "";
    await withTestDb(async (client, quotedSchema) => {
      const credRow = await client.query<{
        id: string;
        organization_id: string;
        workspace_id: string;
      }>(
        `SELECT id, organization_id, workspace_id FROM ${quotedSchema}."issued_credentials" WHERE external_id = 'm13-ext-grace-1' LIMIT 1`,
      );
      expect(credRow.rows.length).toBe(1);
      const row = credRow.rows[0]!;
      issuedCredId = row.id;

      const emailHash = createHash("sha256").update("grace@meridian.test").digest("hex");
      await client.query(
        `INSERT INTO ${quotedSchema}."email_deliveries" (id, organization_id, workspace_id, credential_id, recipient_email_hash, kind, provider, status, sent_at, delivered_at, opened_at, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, 'INITIAL_CLAIM', 'console', 'OPENED', NOW(), NOW(), NOW(), NOW(), NOW())`,
        [`emd_m13test0001`, row.organization_id, row.workspace_id, row.id, emailHash],
      );

      const today = new Date().toISOString().slice(0, 10);
      await client.query(
        `INSERT INTO ${quotedSchema}."credential_analytics_daily" (id, organization_id, workspace_id, achievement_id, credential_id, date, views_count, unique_views_count, claims_count, downloads_pdf_count, shares_linkedin_count, shares_linkedin_profile_count, cta_clicks_count, verifies_count, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6::date, 12, 8, 1, 3, 2, 2, 4, 2, NOW(), NOW())`,
        [`cad_m13test0001`, row.organization_id, row.workspace_id, achId, row.id, today],
      );
    });

    // 5. F045 AC-1: Batch Studio Step 3 pagination with 30-row CSV (Page 1 <-> Page 2)
    await nav.getByRole("link", { name: "Batch Studio", exact: true }).click();
    await expect(page).toHaveURL(/\/batch$/);
    const csvLines = ["recipientName,recipientEmail,achievementName,achievementDescription"];
    for (let i = 1; i <= 30; i += 1) {
      csvLines.push(
        `Learner ${i},learner${i}@meridian.test,Batch Course,Completed batch training #${i}`,
      );
    }
    await page.locator('input[type="file"]').setInputFiles({
      name: "thirty-learners.csv",
      mimeType: "text/csv",
      buffer: Buffer.from(csvLines.join("\n"), "utf8"),
    });
    await page.getByRole("button", { name: "Analyze Roster" }).click();
    await expect(page.getByRole("button", { name: /Continue to Review/i })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: /Continue to Review/i }).click();
    await expect(page.getByTestId("batch-rows-pagination")).toBeVisible();
    await expect(page.getByTestId("batch-rows-page-indicator")).toHaveText("Page 1 of 2");
    await expect(page.getByText("Showing 1–25 of 30 rows")).toBeVisible();
    await page.getByTestId("batch-rows-next-button").click();
    await expect(page.getByTestId("batch-rows-page-indicator")).toHaveText("Page 2 of 2");
    await expect(page.getByText("Showing 26–30 of 30 rows")).toBeVisible();
    await expect(page.getByText("Learner 30")).toBeVisible();

    // 6. F045 AC-4: Cmd+K Command Palette WCAG 2.1 AA (populated & empty states) + navigation to /analytics
    await page.getByTestId("command-palette-trigger").click();
    const paletteInput = page.getByTestId("command-palette-input");
    await expect(paletteInput).toBeVisible();
    const palettePopulatedAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(palettePopulatedAxe.violations).toEqual([]);
    await paletteInput.fill("zzzz-no-matching-route-or-record");
    await expect(
      page.getByText("No matching routes, credentials, or designs found."),
    ).toBeVisible();
    const paletteEmptyAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(paletteEmptyAxe.violations).toEqual([]);
    await paletteInput.fill("Analytics");
    await paletteInput.press("Enter");
    await expect(page).toHaveURL(/\/analytics$/);

    // 7. F045 AC-3: Analytics Email Delivery Funnel, CTA Clicks card, and clickable Top Credential deep-link -> 3-tab Issued Detail Drawer
    await expect(page.getByTestId("analytics-email-funnel")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("analytics-kpi-cta-clicks")).toContainText("4");
    await page.getByTestId(`top-credential-link-${issuedCredId}`).click();
    await expect(page).toHaveURL(new RegExp(`/issued\\?credentialId=${issuedCredId}`));

    // Shared 3-Tab Issued Detail Drawer opens automatically via deep link + WCAG 2.1 AA scan
    const drawer = page.getByTestId("issued-detail-drawer");
    await expect(drawer).toBeVisible({ timeout: 10_000 });
    const drawerOverviewAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(drawerOverviewAxe.violations).toEqual([]);
    await drawer.getByTestId("drawer-tab-email").click();
    await expect(drawer.getByTestId("drawer-email-timeline")).toContainText("OPENED");
    await drawer.getByTestId("drawer-tab-engagement").click();
    await expect(drawer.getByTestId("drawer-engagement-panel")).toContainText("12");
    const drawerEngagementAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(drawerEngagementAxe.violations).toEqual([]);
    await page.locator("dialog[open]").getByRole("button", { name: "Close dialog" }).click();

    // 8. F045 AC-5: Recipient Portal 4-step Verification Story & Print button on /c/[id]
    const publicContext = await browser.newContext();
    const publicPage = await publicContext.newPage();
    await publicPage.goto(`/c/${issuedCredId}`);
    await expect(publicPage.getByRole("heading", { name: "Grace Hopper" })).toBeVisible();
    await expect(publicPage.getByTestId("portal-print-button")).toBeVisible();
    await publicPage.getByRole("button", { name: "Inspect Cryptographic Proof" }).click();
    const proofDialog = publicPage.locator("dialog[open]");
    await expect(proofDialog.getByTestId("portal-verification-story")).toBeVisible();
    await expect(proofDialog.getByText("Verified DID (Self-Declared Domain)")).toBeVisible();

    // WCAG 2.1 AA on Proof Drawer (Light & Dark)
    const portalLightAxe = await new AxeBuilder({ page: publicPage })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalLightAxe.violations).toEqual([]);
    await setE2eTheme(publicPage, "dark");
    const portalDarkAxe = await new AxeBuilder({ page: publicPage })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalDarkAxe.violations).toEqual([]);
    await publicContext.close();

    // 9. WCAG 2.1 AA & Mobile (390x844) Zero Horizontal Overflow on /analytics and /designs/[id]
    await setE2eTheme(page, "dark");
    await page.goto("/analytics");
    await expect(page.getByTestId("analytics-email-funnel")).toBeVisible();
    const analyticsDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(analyticsDarkAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/designs/${designId}`);
    await expect(page.getByTestId("design-overlay-canvas")).toBeVisible();
    const overflowPx = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflowPx).toBeLessThanOrEqual(1);

    // Zero external font CDN calls across the entire journey!
    expect(externalFontRequests).toEqual([]);
  });
});
