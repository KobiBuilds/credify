import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";

test.describe("Milestone 8 — F032 Scheduled validFrom & Opt-In Suspension Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("configures Status List Mode on Achievement, issues future validFrom & SUSPENDED credentials, verifies portal containment banners and WCAG 2.1 AA, and reinstates cleanly", async ({
    page,
  }) => {
    // 1. Register + Onboard org
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Ada Lovelace");
    await page.getByLabel("Email address").fill("ada-f032@acme.test");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("ada-f032@acme.test");

    await page.getByLabel("Organization name").fill("F032 Licensing Board");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // 2. Create Credential & set Status List Mode to REVOCATION_AND_SUSPENSION
    await page.goto("/credentials");
    await page.getByTestId("new-credential-button").click();
    const createDialog = page.locator("dialog[open]");
    await expect(createDialog).toBeVisible();
    await createDialog.getByLabel("Credential name").fill("Board License");
    await createDialog.getByLabel("Description").fill("Renewable professional board license.");
    await createDialog.getByTestId("submit-new-credential-button").click();
    await expect(page).toHaveURL(/\/credentials\/ach_[0-7][0-9a-hjkmnp-tv-z]{25}$/);

    await page.getByTestId("credential-hub-tab-delivery").click();
    await page.getByLabel("Status List Mode").selectOption("REVOCATION_AND_SUSPENSION");
    await page.getByTestId("save-achievement-button").click();
    await expect(page.getByText("Credential settings saved").first()).toBeVisible();

    // 3. Open /issued and issue a future validFrom credential
    await page.goto("/issued");
    await page.getByTestId("issue-credential-button").click();
    const issueDialog = page.locator("dialog[open]");
    await expect(issueDialog).toBeVisible();
    await issueDialog.getByLabel("Recipient full name").fill("Future Earner");
    await issueDialog.getByLabel("Recipient email").fill("future@example.org");
    await issueDialog.getByTestId("issue-advanced-options-toggle").click();
    await issueDialog.getByLabel("Valid From (Scheduled Start, UTC)").fill("2030-06-15T14:30");
    await issueDialog.getByTestId("submit-issued-ledger-button").click();
    await expect(issueDialog).toBeHidden();

    // Open future credential's public portal link and assert NOT_YET_VALID banner & containment
    const futureRow = page.locator("tr", { hasText: "Future Earner" });
    await expect(futureRow.getByText("NOT YET VALID")).toBeVisible();
    const futurePortalHref = await futureRow
      .getByRole("link", { name: "Portal" })
      .getAttribute("href");
    expect(futurePortalHref).toMatch(/^\/c\/[A-Za-z0-9_-]{8,}$/);

    await page.goto(futurePortalHref!);
    const notYetValidBanner = page.getByTestId("portal-not-yet-valid-banner");
    await expect(notYetValidBanner).toBeVisible();
    await expect(notYetValidBanner).toContainText("NOT YET VALID");
    await expect(notYetValidBanner).toContainText("June 15, 2030");
    await expect(notYetValidBanner).toContainText("UTC");
    await expect(page.getByRole("link", { name: "OBv3 JSON-LD" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Add to LinkedIn Profile/i })).toHaveCount(0);

    // 4. Return to /issued, issue an active credential, suspend it, verify portal SUSPENDED banner & a11y, then reinstate
    await page.goto("/issued");
    await page.getByTestId("issue-credential-button").click();
    const secondIssueDialog = page.locator("dialog[open]");
    await expect(secondIssueDialog).toBeVisible();
    await secondIssueDialog.getByLabel("Recipient full name").fill("Grace Hopper");
    await secondIssueDialog.getByLabel("Recipient email").fill("grace-f032@example.org");
    await secondIssueDialog.getByTestId("submit-issued-ledger-button").click();
    await expect(secondIssueDialog).toBeHidden();

    const graceRow = page.locator("tr", { hasText: "Grace Hopper" });
    await expect(graceRow).toBeVisible();
    const gracePortalHref = await graceRow
      .getByRole("link", { name: "Portal" })
      .getAttribute("href");
    expect(gracePortalHref).toMatch(/^\/c\/[A-Za-z0-9_-]{8,}$/);

    // Click Suspend button on Grace Hopper's row
    await graceRow.getByRole("button", { name: "Suspend credential for Grace Hopper" }).click();
    const suspendDialog = page.locator("dialog[open]");
    await expect(suspendDialog).toBeVisible();
    await suspendDialog.getByLabel("Suspension reason (optional)").fill("Pending CE audit");
    await suspendDialog.getByRole("button", { name: "Suspend Credential" }).click();
    await expect(suspendDialog).toBeHidden();
    await expect(graceRow.getByText("SUSPENDED")).toBeVisible();

    // Open Grace Hopper's portal and verify SUSPENDED warning banner + WCAG 2.1 AA
    await page.goto(gracePortalHref!);
    const suspendedBanner = page.getByTestId("portal-suspended-banner");
    await expect(suspendedBanner).toBeVisible();
    await expect(suspendedBanner).toContainText("SUSPENDED");
    await expect(suspendedBanner).toContainText("Pending CE audit");
    await expect(page.getByRole("link", { name: "OBv3 JSON-LD" })).toBeVisible();
    await expect(page.getByRole("link", { name: /Add to LinkedIn Profile/i })).toHaveCount(0);

    const axeResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(axeResults.violations).toEqual([]);

    // Return to /issued and reinstate Grace Hopper's credential
    await page.goto("/issued");
    const graceRowAgain = page.locator("tr", { hasText: "Grace Hopper" });
    await graceRowAgain
      .getByRole("button", { name: "Reinstate credential for Grace Hopper" })
      .click();
    await expect(graceRowAgain.getByText("ACTIVE")).toBeVisible();
  });
});
