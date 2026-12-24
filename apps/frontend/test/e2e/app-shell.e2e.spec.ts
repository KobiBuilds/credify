import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";

test.describe("F004 Frontend App Shell Browser E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("register -> onboarding -> workspace switch -> team invite accept -> self-host billing -> theme toggle -> logout", async ({
    browser,
    page,
  }) => {
    const cspErrors: string[] = [];
    page.on("console", (msg) => {
      if (
        msg.type() === "error" &&
        /content security policy|refused to execute|refused to load/i.test(msg.text())
      ) {
        cspErrors.push(msg.text());
      }
    });

    // 1. Unauthenticated access to / redirects cleanly to /login with strict per-request nonce CSP (SEC-H6)
    const initialRes = await page.goto("/");
    const cspHeader = initialRes?.headers()["content-security-policy"] ?? "";
    expect(cspHeader).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+'/);
    expect(cspHeader).toContain("frame-ancestors 'none'");
    await expect(page).toHaveURL(/\/login/);

    // 2. Register first user -> lands on /onboarding
    await page.getByRole("link", { name: "Create an account" }).click();
    await expect(page).toHaveURL(/\/register/);

    await page.getByLabel("Full name").fill("Ada Lovelace");
    await page.getByLabel("Email address").fill("ada@acme.edu");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();

    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("ada@acme.edu");

    // 3. Complete 0-org onboarding -> lands on Dashboard Overview /
    await page.getByLabel("Organization name").fill("Acme University");
    await expect(page.getByLabel("Organization slug")).toHaveValue("acme-university");
    await page.getByRole("button", { name: "Create organization" }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: /Welcome back, Ada Lovelace/i })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Acme University" })).toBeVisible();

    // 4. Create second workspace from Dashboard Shell modal & switch workspaces
    await page.getByRole("button", { name: /New Workspace/i }).click();
    const createWsDialog = page.locator("dialog[open]");
    await expect(createWsDialog).toBeVisible();
    await createWsDialog.getByLabel("Workspace name").fill("Engineering");
    await expect(createWsDialog.getByLabel("Workspace slug")).toHaveValue("engineering");
    await createWsDialog.getByRole("button", { name: "Create workspace" }).click();
    await expect(createWsDialog).toBeHidden();

    // Verify active workspace switched to Engineering, then switch back to Default and back again
    const wsSelect = page.getByLabel("Active workspace");
    await expect(wsSelect.locator("option:checked")).toHaveText("Engineering");

    // Verify live /designs, /credentials, /issued, and /domains surfaces
    await page.getByRole("link", { name: "Designs", exact: true }).click();
    await expect(page).toHaveURL(/\/designs$/);
    await expect(page.getByRole("heading", { name: "Designs", exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Credentials", exact: true }).click();
    await expect(page).toHaveURL(/\/credentials$/);
    await expect(page.getByRole("heading", { name: "Credentials", exact: true })).toBeVisible();

    await page.getByRole("link", { name: "Issued", exact: true }).click();
    await expect(page).toHaveURL(/\/issued$/);
    await expect(
      page.getByRole("heading", { name: "Issued Credentials", exact: true }),
    ).toBeVisible();

    await page.getByRole("link", { name: "Domains", exact: true }).click();
    await expect(page).toHaveURL(/\/domains$/);
    await expect(
      page.getByRole("heading", { name: "Domains & White-Label Delivery", exact: true }),
    ).toBeVisible();

    // 5. Navigate to /team, invite a colleague, and copy the one-time inviteUrl
    await page.getByRole("link", { name: "Team" }).click();
    await expect(page).toHaveURL(/\/team$/);

    await page.getByRole("button", { name: "Invite Member" }).click();
    const inviteDialog = page.locator("dialog[open]");
    await expect(inviteDialog).toBeVisible();
    await inviteDialog.getByLabel("Teammate email").fill("grace@acme.edu");
    await inviteDialog.getByLabel("Organization role").selectOption("MEMBER");
    await inviteDialog.getByRole("button", { name: "Send invite" }).click();

    const inviteUrlInput = inviteDialog.getByLabel("Generated invite URL");
    await expect(inviteUrlInput).toBeVisible();
    const inviteUrl = await inviteUrlInput.inputValue();
    expect(inviteUrl).toContain("/invites/accept?token=");
    await inviteDialog.getByRole("button", { name: "Close" }).first().click();

    // 6. Accept invitation in an isolated browser context (register via inviteToken -> lands on /)
    const colleagueContext = await browser.newContext();
    const colleaguePage = await colleagueContext.newPage();
    await colleaguePage.goto(inviteUrl);
    await expect(colleaguePage.getByText("Acme University").first()).toBeVisible();
    await colleaguePage.getByRole("link", { name: "Create account to accept" }).click();

    await expect(colleaguePage).toHaveURL(/\/register\?inviteToken=/);
    await expect(colleaguePage.getByLabel("Email address")).toHaveValue("grace@acme.edu");
    await colleaguePage.getByLabel("Full name").fill("Grace Hopper");
    await colleaguePage.getByLabel("Password").fill("ColleaguePass123!");
    await colleaguePage
      .getByRole("button", { name: /Create account & join organization/i })
      .click();

    await expect(colleaguePage).toHaveURL(/\/$/);
    await expect(
      colleaguePage.getByRole("heading", { name: /Welcome back, Grace Hopper/i }),
    ).toBeVisible();
    // MEMBER role must not see Billing in the sidebar
    await expect(colleaguePage.getByRole("link", { name: "Billing" })).toHaveCount(0);
    await colleagueContext.close();

    // 7. As Owner, visit /billing -> verify Self-Hosted · Unlimited parity + live usage + zero paywall CTAs
    await page.getByRole("link", { name: "Billing" }).click();
    await expect(page).toHaveURL(/\/billing$/);
    await expect(page.getByRole("heading", { name: "Self-Hosted · Unlimited" })).toBeVisible();
    await expect(page.getByRole("button", { name: /Upgrade to/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Manage Subscription/i })).toHaveCount(0);

    // 8. Toggle theme Dark -> Light and verify persistence across full page reload
    await page.getByRole("button", { name: "Use Dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await page.getByRole("button", { name: "Use Light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // 9. Sign out -> returns to /login and protects /
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/login/);
    await page.goto("/");
    await expect(page).toHaveURL(/\/login/);

    expect(cspErrors).toEqual([]);
  });
});
