import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import pg from "pg";
import {
  assertSafeE2eDatabaseUrl,
  resetFrontendE2eState,
  seedFrontendE2eVerificationToken,
} from "./helpers/db-reset";

test.describe("Milestone 8 — F036 Email Verification Soft-Gate, Trust Badge Wizard & Verified Domain Portal E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("shows unverified email banner with resend, verifies email via /verify-email, displays Trust Badge wizard on /domains and Verified Domain vs Self-Declared Issuer on /c/<code> across light/dark & desktop/mobile with zero WCAG 2.1 AA violations", async ({
    page,
  }) => {
    const email = "f036-founder@acme-trust.test";

    // 1. Register new password user -> lands on /onboarding -> create org -> lands on /
    await page.goto("/register");
    await page.getByLabel("Full name").fill("F036 Trust Founder");
    await page.getByLabel("Email address").fill(email);
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);

    await page.getByLabel("Organization name").fill("Acme Trust University");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Non-blocking unverified email banner is visible with 1-click resend button
    const banner = page.getByTestId("unverified-email-banner");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText(email);
    await page.getByTestId("resend-verification-button").click();
    await expect(page.getByText(/Verification email sent/i)).toBeVisible();

    // 3. Seed a real verification token and complete /verify-email?token=...
    const rawToken = await seedFrontendE2eVerificationToken(email);
    await page.goto(`/verify-email?token=${encodeURIComponent(rawToken)}`);
    await expect(page.getByTestId("verify-email-success")).toBeVisible();

    // WCAG 2.1 AA check on /verify-email (desktop light)
    const verifyAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(verifyAxe.violations).toEqual([]);

    // Returning to dashboard hides the verification banner!
    await page.getByRole("link", { name: "Open dashboard" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("unverified-email-banner")).toHaveCount(0);

    // 4. Open /domains -> Trust Badge wizard shows Self-Declared Issuer & generates DNS TXT token
    await page.goto("/domains");
    await expect(page.getByTestId("org-domain-verification-card")).toBeVisible();
    await expect(page.getByTestId("trust-badge-unverified-status")).toContainText(
      "Self-Declared Issuer",
    );

    await page.getByLabel("Organization domain to verify").fill("acme-trust.edu");
    await page.getByTestId("init-trust-domain-button").click();
    await expect(page.getByTestId("trust-domain-pending-dns")).toBeVisible();
    await expect(page.getByTestId("trust-domain-pending-dns")).toContainText(
      "_credify-org-verify.acme-trust.edu",
    );

    // WCAG 2.1 AA on /domains (desktop light + mobile dark)
    const domainsLightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(domainsLightAxe.violations).toEqual([]);

    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => {
      document.documentElement.classList.add("dark");
      document.documentElement.dataset.theme = "dark";
    });
    const domainsMobileDarkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(domainsMobileDarkAxe.violations).toEqual([]);

    // Restore desktop light
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.classList.remove("dark");
      document.documentElement.dataset.theme = "light";
    });

    // 5. Issue a live external credential (now unlocked!) & check /c/<code> before & after domain verification
    await page.goto("/credentials");
    await page.getByTestId("new-credential-button").click();
    const createDialog = page.locator("dialog[open]");
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("Credential name").fill("Trust Verified Diploma");
    await createDialog.getByLabel("Description").fill("Validates F036 portal domain trust badge.");
    await createDialog.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/ach_/);

    await page.goto("/issued");
    await page.getByTestId("issue-credential-button").click();
    const issueDialog = page.locator("dialog[open]");
    await expect(issueDialog).toBeVisible();
    await issueDialog.getByLabel("Recipient full name").fill("Trust Recipient");
    await issueDialog.getByLabel("Recipient email").fill("learner-trust@external.test");
    await issueDialog.getByTestId("submit-issued-ledger-button").click();
    await expect(issueDialog).toBeHidden();

    const row = page.locator("tr", { hasText: "Trust Recipient" });
    await expect(row).toBeVisible();
    const portalHref = await row.getByRole("link", { name: "Portal" }).getAttribute("href");
    expect(portalHref).toMatch(/^\/c\/[A-Za-z0-9_-]{8,}$/);

    // Before domain verification: portal shows Self-Declared Issuer
    await page.goto(portalHref!);
    await expect(page.getByTestId("issuer-self-declared-badge")).toContainText(
      "Self-Declared Issuer",
    );
    await expect(page.getByTestId("issuer-domain-verified-badge")).toHaveCount(0);

    // Mark organization domain verified in credify_test (simulating completed DNS propagation)
    const safeUrl = assertSafeE2eDatabaseUrl();
    const client = new pg.Client({ connectionString: safeUrl });
    await client.connect();
    try {
      await client.query(
        `UPDATE organizations
            SET verified_domain = 'acme-trust.edu',
                verified_domain_source = 'dns_txt',
                domain_verified_at = NOW(),
                pending_domain_verification_host = NULL,
                pending_domain_verification_token = NULL`,
      );
    } finally {
      await client.end();
    }

    // After domain verification: portal shows emerald Verified Domain · acme-trust.edu
    await page.reload();
    await expect(page.getByTestId("issuer-domain-verified-badge")).toContainText(
      "Verified Domain · acme-trust.edu",
    );
    await expect(page.getByTestId("issuer-self-declared-badge")).toHaveCount(0);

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
  });
});
