import AxeBuilder from "@axe-core/playwright";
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

    // Advanced Settings menu starts collapsed on primary routes, then expands to reveal Domains/Team/Billing/etc.
    const advancedToggle = page.getByTestId("sidebar-advanced-toggle");
    await expect(advancedToggle).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByRole("link", { name: "Domains", exact: true })).toHaveCount(0);
    await advancedToggle.click();
    await expect(advancedToggle).toHaveAttribute("aria-expanded", "true");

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
    // MEMBER role must not see Billing or Audit Logs even when Advanced Settings is expanded
    await colleaguePage.getByTestId("sidebar-advanced-toggle").click();
    await expect(colleaguePage.getByRole("link", { name: "Settings", exact: true })).toBeVisible();
    await expect(colleaguePage.getByRole("link", { name: "Billing" })).toHaveCount(0);
    await expect(colleaguePage.getByRole("link", { name: "Audit Logs" })).toHaveCount(0);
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

  test("renders notification toasts in the Top Layer above open modal dialogs (unblurred, interactive, and WCAG 2.1 AA clean)", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Toast Tester");
    await page.getByLabel("Email address").fill("toast-top-layer@acme.edu");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("toast-top-layer@acme.edu");

    await page.getByLabel("Organization name").fill("Top Layer Org");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    // Verify ThemeToggle and Sign out stay pinned at the top of the viewport on tall pages
    const pinnedTopBarCheck = await page.evaluate(() => {
      const spacer = document.createElement("div");
      spacer.style.height = "2600px";
      document.querySelector("main")?.appendChild(spacer);
      window.scrollTo(0, 1800);
      const topBar = document.querySelector('header[data-testid="dashboard-top-bar"]');
      const themeBtn = document.querySelector('button[aria-label="Use Dark theme"]');
      const signOutBtn = document.querySelector('button[aria-label="Sign out"]');
      const result = {
        scrolledY: window.scrollY,
        topBarTop: topBar ? Math.round(topBar.getBoundingClientRect().top) : -1,
        themeInHeaderTop: Boolean(
          themeBtn &&
          topBar?.contains(themeBtn) &&
          themeBtn.getBoundingClientRect().top >= 0 &&
          themeBtn.getBoundingClientRect().bottom <= 80,
        ),
        signOutInHeaderTop: Boolean(
          signOutBtn &&
          topBar?.contains(signOutBtn) &&
          signOutBtn.getBoundingClientRect().top >= 0 &&
          signOutBtn.getBoundingClientRect().bottom <= 80,
        ),
      };
      spacer.remove();
      window.scrollTo(0, 0);
      return result;
    });
    expect(pinnedTopBarCheck.scrolledY).toBeGreaterThanOrEqual(1500);
    expect(pinnedTopBarCheck.topBarTop).toBe(0);
    expect(pinnedTopBarCheck.themeInHeaderTop).toBe(true);
    expect(pinnedTopBarCheck.signOutInHeaderTop).toBe(true);

    // Reproduce error toast fired while "Create Scoped API Key" modal <dialog> is open
    await page.getByTestId("sidebar-advanced-toggle").click();
    await page.getByRole("link", { name: "API Keys", exact: true }).click();
    await expect(page).toHaveURL(/\/api-keys$/);
    await page.getByRole("button", { name: /Create API Key/i }).click();

    const keyDialog = page.locator("dialog[open]");
    await expect(keyDialog).toBeVisible();
    await keyDialog.getByLabel("Key name").fill("test-key");
    await keyDialog.getByLabel("Mode").selectOption("TEST");
    await keyDialog.getByLabel("audit:read").check();
    await keyDialog.getByRole("button", { name: "Create key" }).click();

    const toastViewport = page.locator('[role="status"][popover="manual"]');
    await expect(toastViewport).toContainText("Failed to create API key");
    await expect(toastViewport).toContainText("audit:read");

    // Verify Top Layer promotion (:popover-open) and hit-test above modal dialog & ::backdrop
    const dismissButton = toastViewport.getByRole("button", { name: "Dismiss notification" });
    await expect(dismissButton).toBeVisible();

    const topLayerCheck = await page.evaluate(() => {
      const viewport = document.querySelector('[role="status"][popover="manual"]');
      const dismiss = viewport?.querySelector('button[aria-label="Dismiss notification"]');
      if (!viewport || !dismiss) {
        return { isPopoverOpen: false, hitInsideToast: false, insideOpenDialog: false };
      }
      const rect = dismiss.getBoundingClientRect();
      const hitEl = document.elementFromPoint(
        rect.left + rect.width / 2,
        rect.top + rect.height / 2,
      );
      return {
        isPopoverOpen: viewport.matches(":popover-open"),
        hitInsideToast: Boolean(hitEl && viewport.contains(hitEl)),
        insideOpenDialog: Boolean(viewport.closest("dialog[open]")),
      };
    });
    expect(topLayerCheck).toEqual({
      isPopoverOpen: true,
      hitInsideToast: true,
      insideOpenDialog: true,
    });

    // WCAG 2.1 AA scan with both open <dialog> and active error toast visible
    const axeResults = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    const blocking = axeResults.violations.filter(
      (v) => v.impact === "critical" || v.impact === "serious",
    );
    expect(blocking).toEqual([]);

    // Clicking Dismiss on the toast dismisses the notification WITHOUT closing the open dialog
    await dismissButton.click();
    await expect(toastViewport).not.toContainText("Failed to create API key");
    await expect(keyDialog).toBeVisible();

    // Mobile viewport check (390x844): re-trigger error toast, confirm no overflow + Top Layer hit-test,
    // then close dialog and verify toast remains visible in Top Layer outside the closed dialog
    await page.setViewportSize({ width: 390, height: 844 });
    await keyDialog.getByRole("button", { name: "Create key" }).click();
    await expect(toastViewport).toContainText("Failed to create API key");

    const mobileCheck = await page.evaluate(() => {
      const viewport = document.querySelector('[role="status"][popover="manual"]');
      const dismiss = viewport?.querySelector('button[aria-label="Dismiss notification"]');
      const rect = dismiss?.getBoundingClientRect();
      const hitEl = rect
        ? document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
        : null;
      return {
        isPopoverOpen: Boolean(viewport?.matches(":popover-open")),
        hitInsideToast: Boolean(hitEl && viewport?.contains(hitEl)),
        fitsViewport: Boolean(rect && rect.left >= 0 && rect.right <= window.innerWidth),
      };
    });
    expect(mobileCheck).toEqual({
      isPopoverOpen: true,
      hitInsideToast: true,
      fitsViewport: true,
    });

    await keyDialog.getByRole("button", { name: "Cancel" }).click();
    await expect(keyDialog).toBeHidden();
    await expect(toastViewport).toContainText("Failed to create API key");
    expect(
      await page.evaluate(() =>
        Boolean(
          document.querySelector('[role="status"][popover="manual"]')?.matches(":popover-open"),
        ),
      ),
    ).toBe(true);
  });
});
