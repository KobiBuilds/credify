import { readFile } from "node:fs/promises";
import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState } from "./helpers/db-reset";

test.describe("Milestone 8 — F037 PLG /try Playground, 60s Activation Dashboard, Portal Attribution & /integrations Hub E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("executes full PLG journey (/try -> /register -> /onboarding -> /designs -> / -> /c/<code> -> /settings -> /integrations) across light/dark & desktop/mobile with zero WCAG 2.1 AA violations (AC-1..AC-5)", async ({
    page,
  }) => {
    const email = "f037-plg-founder@acme-plg.test";

    // 1. Unauthenticated /try playground (AC-3)
    await page.goto("/try");
    await expect(
      page.getByRole("heading", { name: /Design your first verifiable credential in seconds/i }),
    ).toBeVisible();
    await expect(page.getByTestId("try-watermark-badge")).toContainText("SAMPLE PREVIEW");

    // Static starter thumbnails load with real PNG dimensions
    const firstThumb = page.getByTestId("try-starter-cert_classic_academic").locator("img");
    await expect(firstThumb).toBeVisible();
    await expect
      .poll(async () => firstThumb.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // Switch to Badge tab to verify starter-aware caption, then back to Certificate
    await page.getByTestId("try-tab-badge").click();
    await expect(page.getByTestId("try-badge-fields-note")).toBeVisible();
    await page.getByTestId("try-tab-certificate").click();

    // Pick Teal (#0F766E) brand color swatch & edit org/achievement fields
    await page.getByTestId("try-swatch-0F766E").click();
    await page.getByLabel("Organization / Issuer Name").fill("Acme PLG Labs");
    await page.getByLabel("Achievement / Credential Title").fill("Verified PLG Architect");

    // Wait for debounced live PNG preview to render
    const previewImg = page.getByTestId("try-preview-image");
    await expect(previewImg).toBeVisible({ timeout: 15_000 });
    await expect
      .poll(async () => previewImg.evaluate((el) => (el as HTMLImageElement).naturalWidth))
      .toBeGreaterThan(0);

    // WCAG 2.1 AA on /try (desktop light + mobile dark)
    const tryLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(tryLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const tryMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(tryMobileDarkAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });

    // 2. Click "Save & Issue Free" -> /register?from=try -> /onboarding?from=try -> /designs?from=try
    await page.getByTestId("try-save-issue-cta").click();
    await expect(page).toHaveURL(/\/register\?from=try/);

    const storedDraft = await page.evaluate(() =>
      window.sessionStorage.getItem("credify.tryDraft.v1"),
    );
    expect(storedDraft).toContain("Acme PLG Labs");
    expect(storedDraft).toContain("#0F766E");

    await page.getByLabel("Full name").fill("PLG Founder");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page).toHaveURL(/\/onboarding\?from=try/);
    await expect(page.getByLabel("Organization name")).toHaveValue("Acme PLG Labs");
    await page.getByRole("button", { name: "Create organization" }).click();

    await expect(page).toHaveURL(/\/designs\?from=try/);
    const tryBanner = page.getByTestId("try-draft-banner");
    await expect(tryBanner).toBeVisible();
    await expect(tryBanner).toContainText("Verified PLG Architect");
    await expect(tryBanner).toContainText("#0F766E");

    // 1-click create design consumes & clears credify.tryDraft.v1
    await page.getByTestId("create-from-try-draft-button").click();
    await expect(page).toHaveURL(/\/designs\/dsn_/);
    const clearedDraft = await page.evaluate(() =>
      window.sessionStorage.getItem("credify.tryDraft.v1"),
    );
    expect(clearedDraft).toBeNull();

    // 3. Dashboard Home (/): live 30d KPIs, no RuntimeStatusCard, 60-second checklist (AC-2)
    await page.goto("/");
    await expect(page.getByRole("heading", { name: /Welcome back, PLG Founder/i })).toBeVisible();
    await expect(page.getByTestId("dashboard-kpis")).toBeVisible();
    await expect(page.getByText("Injected dynamically via SSR VariableContext")).toHaveCount(0);

    await expect(page.getByTestId("activation-progress-badge")).toContainText("2 / 4 complete");
    await expect(page.getByTestId("activation-checklist-steps")).toBeVisible();

    // WCAG 2.1 AA on / (desktop light + mobile dark)
    const homeLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(homeLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const homeMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(homeMobileDarkAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });

    // Click 1-click "Send myself a verified credential" (works before email verification!)
    await page.getByTestId("quick-issue-self-button").click();
    await expect(page.getByTestId("activation-progress-badge")).toContainText("3 / 4 complete", {
      timeout: 15_000,
    });
    const openPortalLink = page.getByTestId("activation-open-portal-link");
    await expect(openPortalLink).toBeVisible();
    const portalHref = await openPortalLink.getAttribute("href");
    expect(portalHref).toMatch(/^\/c\/[A-Za-z0-9_-]{8,}$/);

    // 4. Open /c/<code> and verify Platform Host Attribution Matrix & ?embed=1 hiding (AC-1)
    await openPortalLink.click();
    await expect(page).toHaveURL(/\/c\/[A-Za-z0-9_-]{8,}$/);

    const ctaCard = page.getByTestId("portal-plg-cta-card");
    const ctaLink = page.getByTestId("portal-plg-cta-link");
    const poweredByLink = page.getByTestId("portal-powered-by-link");
    await expect(ctaCard).toBeVisible();
    await expect(poweredByLink).toBeVisible();
    await expect(poweredByLink).toContainText("Verified & Powered by Credify");

    const ctaUrl = new URL((await ctaLink.getAttribute("href"))!);
    expect(ctaUrl.searchParams.get("utm_source")).toBe("portal");
    expect(ctaUrl.searchParams.get("utm_medium")).toBe("referral");
    expect(ctaUrl.searchParams.get("utm_campaign")).toBe("cta_card");

    const poweredUrl = new URL((await poweredByLink.getAttribute("href"))!);
    expect(poweredUrl.searchParams.get("utm_source")).toBe("portal");
    expect(poweredUrl.searchParams.get("utm_medium")).toBe("referral");
    expect(poweredUrl.searchParams.get("utm_campaign")).toBe("powered_by");

    // WCAG 2.1 AA on /c/<code> (desktop light + mobile dark)
    const portalLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const portalMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalMobileDarkAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });

    // Reload portal with ?embed=1 -> BOTH attribution footer & CTA card hidden
    await page.goto(`${portalHref!}?embed=1`);
    await expect(page.getByTestId("portal-plg-cta-card")).toHaveCount(0);
    await expect(page.getByTestId("portal-credential-footer")).toHaveCount(0);
    await expect(page.getByTestId("portal-powered-by-link")).toHaveCount(0);

    // 5. Return to / -> checklist is now 4 / 4 complete & auto-collapsed!
    await page.goto("/");
    await expect(page.getByTestId("activation-progress-badge")).toContainText("4 / 4 complete");
    await expect(page.getByTestId("activation-checklist-steps")).toHaveCount(0);

    // 6. Settings: RuntimeStatusCard visible on self-hosted default + brand color #0F766E persisted
    await page.goto("/settings");
    await expect(page.getByRole("heading", { name: "Runtime Diagnostics" })).toBeVisible();
    await expect(page.getByText("Injected dynamically via SSR VariableContext")).toBeVisible();
    await expect(page.getByLabel("Hex", { exact: true })).toHaveValue("#0F766E");

    // 7. /integrations No-Code Hub (AC-4): exact-match nav, Achievement picker, n8n/Make download, signed-in dry-run
    await page.goto("/integrations");
    await expect(page.getByRole("heading", { name: "Integrations Hub" })).toBeVisible();

    const integrationsNav = page.locator(
      'nav[aria-label="Main navigation"] a[href="/integrations"]',
    );
    const lmsNav = page.locator('nav[aria-label="Main navigation"] a[href="/integrations/lms"]');
    await expect(integrationsNav).toHaveAttribute("aria-current", "page");
    await expect(lmsNav).not.toHaveAttribute("aria-current", "page");

    const selectedAchId = await page.getByTestId("integrations-achievement-select").inputValue();
    expect(selectedAchId).toMatch(/^ach_/);

    // Download n8n workflow JSON and assert secret-free structure
    const [n8nDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-n8n-eventbrite").click(),
    ]);
    const n8nPath = await n8nDownload.path();
    expect(n8nPath).toBeTruthy();
    const n8nRaw = await readFile(n8nPath!, "utf8");
    expect(n8nRaw).toContain("YOUR_CREDIFY_API_KEY");
    expect(n8nRaw).toContain(selectedAchId);
    expect(n8nRaw).toContain("2027-01-01");
    expect(n8nRaw).not.toMatch(/cred_(live|test)_/);
    expect(() => JSON.parse(n8nRaw)).not.toThrow();

    // Download Make blueprint JSON and assert secret-free structure
    const [makeDownload] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("download-make-stripe_checkout").click(),
    ]);
    const makePath = await makeDownload.path();
    expect(makePath).toBeTruthy();
    const makeRaw = await readFile(makePath!, "utf8");
    expect(makeRaw).toContain("YOUR_CREDIFY_API_KEY");
    expect(makeRaw).toContain(selectedAchId);
    expect(makeRaw).not.toMatch(/cred_(live|test)_/);
    expect(() => JSON.parse(makeRaw)).not.toThrow();

    // Run signed-in dry-run payload tester (?dry_run=true) without pasting API keys
    await page.getByTestId("run-dry-run-button").click();
    await expect(page.getByTestId("dry-run-result")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("dry-run-result")).toContainText("Dry-run passed");

    // WCAG 2.1 AA on /integrations (desktop light + mobile dark)
    const intLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(intLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const intMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(intMobileDarkAxe.violations).toEqual([]);
  });
});
