import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import pg from "pg";
import {
  assertSafeE2eDatabaseUrl,
  resetFrontendE2eState,
  verifyFrontendE2eUserEmail,
} from "./helpers/db-reset";

test.describe("Milestone 8 — F035 Quotas Disclosure, Over-Quota Banner & Quarantined Portal E2E (AC-7, AC-8)", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("renders over-quota banner, primary progress bars, collapsible Technical & Safety Limits on /billing, and neutral Unavailable — Under Review on quarantined /c/<code> across light/dark & desktop/mobile with zero WCAG 2.1 AA violations", async ({
    page,
  }) => {
    // 1. Register + Onboard org
    await page.goto("/register");
    await page.getByLabel("Full name").fill("F035 Safety Admin");
    await page.getByLabel("Email address").fill("f035-admin@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("f035-admin@acme.test");

    await page.getByLabel("Organization name").fill("F035 Safety Org");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Intercept GET /orgs/current/billing to verify Cloud 25-dimension UI with overQuotaMetrics=["designs"]
    await page.route("**/api/orgs/current/billing", async (route) => {
      if (route.request().method() === "GET") {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            billingEnabled: true,
            mode: "cloud",
            planKey: "free",
            planLabel: "Sandbox",
            billingInterval: null,
            isHiddenPlan: false,
            isTrialActive: false,
            trialPlanKey: null,
            trialEndsAt: null,
            hasBillingCustomer: false,
            hasActiveSubscription: false,
            meteredOverageEnabled: false,
            inGraceBuffer: false,
            extraCredits: 0,
            storageUsedBytes: 2_621_440,
            overQuotaMetrics: ["designs"],
            overage: { mode: "hard_block" },
            quotas: {
              monthlyIssued: 100,
              annualIssued: 1000,
              activeHosted: 1000,
              testCredentialsMonthly: 200,
              maxBatchSize: 50,
              maxConcurrentBatches: 2,
              rerendersPerDay: 50,
              dsarExportsPerDay: 5,
              designs: 2,
              achievements: 10,
              workspaces: 1,
              members: 5,
              customDomains: 0,
              apiKeys: 5,
              webhooks: 5,
              lmsRegistrations: 1,
              lmsCourseRules: 10,
              signingKeys: 10,
              stagedRosters: 5,
              storageMb: 100,
              emailsPerDay: 500,
              webhookDeliveriesPerDay: 1000,
              apiRateLimitPerMin: 60,
              mcpRateLimitPerMin: 60,
              auditLogRetentionDays: 30,
            },
            usage: {
              monthlyIssued: 12,
              annualIssued: 40,
              activeHosted: 40,
              testCredentialsMonthly: 4,
              maxBatchSize: 0,
              maxConcurrentBatches: 0,
              rerendersPerDay: 1,
              dsarExportsPerDay: 0,
              designs: 4,
              achievements: 2,
              workspaces: 1,
              members: 1,
              customDomains: 0,
              apiKeys: 1,
              webhooks: 0,
              lmsRegistrations: 0,
              lmsCourseRules: 0,
              signingKeys: 1,
              stagedRosters: 0,
              storageMb: 2.5,
              emailsPerDay: 3,
              webhookDeliveriesPerDay: 0,
              apiRateLimitPerMin: 0,
              mcpRateLimitPerMin: 0,
              auditLogRetentionDays: 0,
            },
            entitlements: {
              hideCredifyBranding: false,
              customEmail: false,
              sso: false,
              walletPasses: true,
              lms: true,
              mcp: true,
            },
            availablePlans: [],
            availableCreditPacks: [],
            billingPeriodStart: new Date().toISOString(),
            billingPeriodEnd: new Date(Date.now() + 30 * 86_400_000).toISOString(),
          }),
        });
        return;
      }
      await route.continue();
    });

    await page.goto("/billing");
    await expect(page.getByText(/Over Quota — Read-Only for New Items/i)).toBeVisible();
    await expect(page.getByText("Active Designs").first()).toBeVisible();
    await expect(page.getByText("Storage Used").first()).toBeVisible();

    // Primary commercial progress bars render (including over-quota designs at 100%)
    const progressBars = page.getByRole("progressbar");
    await expect(progressBars.first()).toBeVisible();
    expect(await progressBars.count()).toBeGreaterThanOrEqual(7);
    const designsProgress = page.getByRole("progressbar", { name: "Active Designs" });
    await expect(designsProgress).toHaveAttribute("aria-valuenow", "4");
    await expect(designsProgress).toHaveAttribute("aria-valuemax", "2");

    // Collapsible Technical & Safety Limits disclosure starts collapsed and expands accessibly
    const disclosureBtn = page.getByRole("button", { name: /Technical & Safety Limits/i });
    await expect(disclosureBtn).toBeVisible();
    await expect(disclosureBtn).toHaveAttribute("aria-expanded", "false");
    await disclosureBtn.click();
    await expect(disclosureBtn).toHaveAttribute("aria-expanded", "true");
    await expect(page.getByText("B2B API Rate Limit")).toBeVisible();
    await expect(page.getByText("MCP Rate Limit")).toBeVisible();
    await expect(page.getByText("Active Signing Keys")).toBeVisible();

    // WCAG 2.1 AA on /billing (desktop light)
    const billingLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(billingLightAxe.violations).toEqual([]);

    // WCAG 2.1 AA on /billing (mobile dark)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const billingMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(billingMobileDarkAxe.violations).toEqual([]);

    // Restore desktop light viewport & issue a credential via dashboard UI to get a real publicCode
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });

    await page.goto("/credentials");
    await page.getByTestId("new-credential-button").click();
    const createDialog = page.locator("dialog[open]");
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("Credential name").fill("Quarantine Test Credential");
    await createDialog.getByLabel("Description").fill("Verifies neutral 451 quarantine portal.");
    await createDialog.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/ach_/);

    await page.goto("/issued");
    await page.getByTestId("issue-credential-button").click();
    const issueDialog = page.locator("dialog[open]");
    await expect(issueDialog).toBeVisible();
    await issueDialog.getByLabel("Recipient full name").fill("Quarantined Learner");
    await issueDialog.getByLabel("Recipient email").fill("learner-f035@acme.test");
    await issueDialog.getByTestId("submit-issued-ledger-button").click();
    await expect(issueDialog).toBeHidden();

    const learnerRow = page.locator("tr", { hasText: "Quarantined Learner" });
    await expect(learnerRow).toBeVisible();
    const portalHref = await learnerRow.getByRole("link", { name: "Portal" }).getAttribute("href");
    expect(portalHref).toMatch(/^\/c\/[A-Za-z0-9_-]{8,}$/);

    // Quarantine the organization in credify_test
    const safeUrl = assertSafeE2eDatabaseUrl();
    const client = new pg.Client({ connectionString: safeUrl });
    await client.connect();
    try {
      const credRows = await client.query<{ organization_id: string }>(
        "SELECT organization_id FROM issued_credentials ORDER BY created_at DESC LIMIT 1",
      );
      expect(credRows.rows.length).toBe(1);
      const orgId = credRows.rows[0]!.organization_id;

      await client.query(
        "UPDATE organizations SET suspended_at = NOW(), suspension_reason = 'E2E quarantine', quarantine_public_portal = true WHERE id = $1",
        [orgId],
      );
    } finally {
      await client.end();
    }

    // Visit /c/<publicCode> -> neutral Unavailable — Under Review without issuer artwork or download buttons
    await page.goto(portalHref!);
    await expect(page.getByRole("heading", { name: "Unavailable — Under Review" })).toBeVisible();
    await expect(page.getByText("F035 Safety Org")).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Download/i })).toHaveCount(0);

    // WCAG 2.1 AA on quarantined /c/<code> (desktop light + mobile dark)
    const portalLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const portalDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(portalDarkAxe.violations).toEqual([]);
  });
});
