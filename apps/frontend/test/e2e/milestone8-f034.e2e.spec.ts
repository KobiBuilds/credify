import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";
import { setE2eTheme } from "./helpers/theme";

test.describe("Milestone 8 — F034 Flexible Billing & Branding Entitlements Browser E2E (AC-8)", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("renders all 7 F034 quota counters on /billing (self-hosted parity) and guards hideCredifyBranding on /domains with WCAG 2.1 AA across desktop, mobile & dark theme", async ({
    page,
  }) => {
    // 1. Register + Onboard org
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Grace Billing");
    await page.getByLabel("Email address").fill("grace-f034@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("grace-f034@acme.test");

    await page.getByLabel("Organization name").fill("F034 Flexible Cloud Org");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Visit /billing and confirm all 7 F034 quota cards render with Self-Hosted · Unlimited parity
    await page.goto("/billing");
    await expect(page.getByText("Self-Hosted · Unlimited").first()).toBeVisible();
    await expect(page.getByText("Active Hosted Credentials")).toBeVisible();
    await expect(page.getByText("Monthly Issuance")).toBeVisible();
    await expect(page.getByText("Annual Issuance")).toBeVisible();
    await expect(page.getByText("Active Designs")).toBeVisible();
    await expect(page.getByText("Active Workspaces")).toBeVisible();
    await expect(page.getByText("Members & Pending Invites")).toBeVisible();
    await expect(page.getByText("Custom Domains")).toBeVisible();
    await expect(page.getByText("Credit Packs")).toHaveCount(0);

    // WCAG 2.1 AA audit on /billing (desktop light)
    const billingLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(billingLightAxe.violations).toEqual([]);

    // 3. Visit /domains -> confirms pointer to unified Brand Kit on /settings#brand
    await page.goto("/domains");
    await expect(page.locator('a[href="/settings#brand"]').first()).toBeVisible();

    // 4. Visit /settings#brand in self-hosted mode -> hideCredifyBranding toggle is enabled
    await page.goto("/settings#brand");
    await expect(
      page.getByRole("heading", { name: "Organization Profile & Brand Kit" }),
    ).toBeVisible();
    const hideCheckbox = page.getByLabel(/Hide .*Powered by Credify/i);
    await expect(hideCheckbox).toBeVisible();
    await expect(hideCheckbox).toBeEnabled();

    // 5. Intercept GET /orgs/current/branding to simulate Cloud canHideCredifyBranding=false
    await page.route("**/api/orgs/current/branding", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            branding: {
              logoUrl: null,
              brandPrimaryColor: null,
              faviconUrl: null,
              hideCredifyBranding: false,
              canHideCredifyBranding: false,
              issuerWebsiteUrl: null,
              portalSupportEmail: null,
              portalFooterText: null,
              linkedinOrganizationId: null,
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.reload();
    await expect(page.getByText("Upgrade Required")).toBeVisible();
    const upgradeLink = page.getByRole("link", { name: "Upgrade on Billing" });
    await expect(upgradeLink).toBeVisible();
    await expect(upgradeLink).toHaveAttribute("href", "/billing?tab=plans");
    await expect(page.getByLabel(/Hide .*Powered by Credify/i)).toBeDisabled();

    // WCAG 2.1 AA audit on /settings (mobile dark mode)
    await page.setViewportSize({ width: 390, height: 844 });
    await setE2eTheme(page, "dark");
    const settingsMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(settingsMobileDarkAxe.violations).toEqual([]);
  });
});
