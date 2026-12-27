import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";

const VALID_PNG_BUFFER = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

async function expectZeroBlockingAxeViolations(
  page: import("@playwright/test").Page,
  label: string,
) {
  // Wait for any in-flight CSS color transitions (e.g. inline theme toggle) to finish
  // before measuring WCAG contrast ratios so axe never samples mid-interpolation colors.
  await page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const transitions = document
      .getAnimations()
      .filter((anim) => typeof CSSTransition !== "undefined" && anim instanceof CSSTransition);
    if (transitions.length > 0) {
      await Promise.race([
        Promise.allSettled(transitions.map((anim) => anim.finished)),
        new Promise<void>((resolve) => setTimeout(resolve, 1000)),
      ]);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  });
  const results = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  const blocking = results.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  expect(
    blocking,
    `Expected zero critical/serious WCAG 2.1 AA violations on ${label}, got: ${JSON.stringify(
      blocking.map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.length })),
    )}`,
  ).toEqual([]);
}

test.describe("F038 Account Menu Dropdown, Inline Appearance & Personal /account E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("exercises Account Menu, inline theme toggle, /account Profile/Avatar/Password/Sessions tabs, WCAG 2.1 AA across desktop & mobile, and re-login with new password", async ({
    browser,
    page,
  }) => {
    const unexpectedConsoleErrors: string[] = [];
    const pageErrors: string[] = [];
    let refreshRequests = 0;
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        if (!text.includes("status of 401 (Unauthorized)")) {
          unexpectedConsoleErrors.push(text);
        }
      }
    });
    page.on("request", (req) => {
      if (req.url().includes("/api/auth/refresh")) {
        refreshRequests += 1;
      }
    });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/register");
    await page.getByLabel("Full name").fill("Marie Curie");
    await page.getByLabel("Email address").fill("marie@acme.edu");
    await page.getByLabel("Password").fill("InitialPass123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);
    await verifyFrontendE2eUserEmail("marie@acme.edu");

    await page.getByLabel("Organization name").fill("Curie Institute");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);

    const trigger = page.getByTestId("account-menu-trigger");
    await expect(trigger).toBeVisible();
    await expect(trigger).toContainText("Marie Curie");
    await trigger.click();

    const panel = page.getByTestId("account-menu-panel");
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("marie@acme.edu");
    await expect(panel).toContainText("Verified");
    await expectZeroBlockingAxeViolations(page, "Account Menu popover (desktop light)");

    await panel.getByRole("button", { name: "Use Dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect(panel).toBeVisible();
    await expectZeroBlockingAxeViolations(page, "Account Menu popover (desktop dark)");

    await panel.getByRole("button", { name: "Use Light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await panel.getByRole("menuitem", { name: /Profile & Preferences/i }).click();
    await expect(page).toHaveURL(/\/account$/);
    await expect(page.getByRole("heading", { name: "Account Settings" })).toBeVisible();
    await expectZeroBlockingAxeViolations(page, "/account Profile tab (desktop light)");

    await page.getByTestId("account-name-input").fill("Dr. Marie Curie");
    await page.getByTestId("account-save-profile-btn").click();
    await expect(page.getByTestId("account-menu-trigger")).toContainText("Dr. Marie Curie");

    await page.getByTestId("account-avatar-input").setInputFiles({
      name: "avatar.png",
      mimeType: "image/png",
      buffer: VALID_PNG_BUFFER,
    });
    await expect(page.getByTestId("account-avatar-remove-btn")).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("account-menu-trigger").locator("img")).toBeVisible();

    await page.getByTestId("account-avatar-remove-btn").click();
    await expect(page.getByTestId("account-avatar-remove-btn")).toHaveCount(0);
    await expect(page.getByTestId("account-menu-trigger").locator("img")).toHaveCount(0);

    // Open 2 extra browser sessions so we can verify both single-session Revoke and Sign out other devices <Dialog>
    const secondContext = await browser.newContext();
    const secondPage = await secondContext.newPage();
    await secondPage.goto("/login");
    await secondPage.getByLabel("Email address").fill("marie@acme.edu");
    await secondPage.getByLabel("Password").fill("InitialPass123!");
    await secondPage.getByRole("button", { name: "Sign in" }).click();
    await expect(secondPage).toHaveURL(/\/$/);

    const thirdContext = await browser.newContext();
    const thirdPage = await thirdContext.newPage();
    await thirdPage.goto("/login");
    await thirdPage.getByLabel("Email address").fill("marie@acme.edu");
    await thirdPage.getByLabel("Password").fill("InitialPass123!");
    await thirdPage.getByRole("button", { name: "Sign in" }).click();
    await expect(thirdPage).toHaveURL(/\/$/);

    await page.getByTestId("account-tab-sessions").click();
    await expect(page).toHaveURL(/\/account\?tab=sessions/);
    await expect(page.getByTestId("account-sessions-list")).toContainText("This device");
    await expect(page.getByTestId("account-revoke-other-sessions-btn")).toContainText("(2)");
    await expectZeroBlockingAxeViolations(page, "/account Active Sessions tab (desktop light)");

    // Exercise individual session Revoke button -> count drops from 2 to 1
    await page.locator('[data-testid^="account-revoke-session-"]').first().click();
    await expect(page.getByTestId("account-revoke-other-sessions-btn")).toContainText("(1)");

    // Exercise "Sign out other devices" native <Dialog> confirmation -> revokes remaining other session
    await page.getByTestId("account-revoke-other-sessions-btn").click();
    await expect(page.locator("dialog[open]")).toBeVisible();
    await page.getByTestId("confirm-revoke-other-sessions-btn").click();
    await expect(page.getByTestId("account-revoke-other-sessions-btn")).toHaveCount(0);
    await secondContext.close();
    await thirdContext.close();

    // Open one fresh remote session to verify password rotation revokes other active sessions too
    const fourthContext = await browser.newContext();
    const fourthPage = await fourthContext.newPage();
    await fourthPage.goto("/login");
    await fourthPage.getByLabel("Email address").fill("marie@acme.edu");
    await fourthPage.getByLabel("Password").fill("InitialPass123!");
    await fourthPage.getByRole("button", { name: "Sign in" }).click();
    await expect(fourthPage).toHaveURL(/\/$/);

    await page.getByTestId("account-tab-security").click();
    await expect(page).toHaveURL(/\/account\?tab=security/);
    await expectZeroBlockingAxeViolations(page, "/account Password & Security tab (desktop light)");

    const refreshBeforeWrongPwd = refreshRequests;
    await page.getByTestId("account-current-password-input").fill("WrongPassword!");
    await page.getByTestId("account-new-password-input").fill("RotatedPass456!");
    await page.getByTestId("account-confirm-password-input").fill("RotatedPass456!");
    await page.getByTestId("account-save-password-btn").click();
    await expect(page.getByTestId("account-password-error")).toContainText(
      /Current password is incorrect/i,
    );
    await expect(page).toHaveURL(/\/account\?tab=security/);
    expect(refreshRequests).toBe(refreshBeforeWrongPwd);

    await page.getByTestId("account-current-password-input").fill("InitialPass123!");
    await page.getByTestId("account-new-password-input").fill("RotatedPass456!");
    await page.getByTestId("account-confirm-password-input").fill("RotatedPass456!");
    await page.getByTestId("account-save-password-btn").click();
    await expect(page.getByTestId("account-current-password-input")).toHaveValue("");

    await page.getByTestId("account-tab-sessions").click();
    await expect(page.getByTestId("account-revoke-other-sessions-btn")).toHaveCount(0);
    await fourthContext.close();

    // Scan Desktop Dark across all 3 /account tabs
    await page.getByTestId("account-menu-trigger").click();
    await page
      .getByTestId("account-menu-panel")
      .getByRole("button", { name: "Use Dark theme" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.keyboard.press("Escape");

    await expectZeroBlockingAxeViolations(page, "/account Active Sessions tab (desktop dark)");
    await page.getByTestId("account-tab-security").click();
    await expectZeroBlockingAxeViolations(page, "/account Password & Security tab (desktop dark)");
    await page.getByTestId("account-tab-profile").click();
    await expectZeroBlockingAxeViolations(page, "/account Profile tab (desktop dark)");

    // Scan Mobile (390x844) Dark & Light across all 3 /account tabs and open AccountMenu popover
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [tabId, label] of [
      ["account-tab-profile", "/account Profile tab (mobile dark)"],
      ["account-tab-security", "/account Security tab (mobile dark)"],
      ["account-tab-sessions", "/account Sessions tab (mobile dark)"],
    ] as const) {
      await page.getByTestId(tabId).click();
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBeLessThanOrEqual(1);
      await expectZeroBlockingAxeViolations(page, label);
    }

    await page.getByTestId("account-menu-trigger").click();
    await expect(page.getByTestId("account-menu-panel")).toBeVisible();
    const mobilePopoverOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(mobilePopoverOverflow).toBeLessThanOrEqual(1);
    await expectZeroBlockingAxeViolations(page, "Account Menu popover (mobile 390px dark)");

    await page
      .getByTestId("account-menu-panel")
      .getByRole("button", { name: "Use Light theme" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    await expectZeroBlockingAxeViolations(page, "Account Menu popover (mobile 390px light)");

    await page.getByTestId("account-menu-signout").click();
    await expect(page).toHaveURL(/\/login/);

    await page.getByLabel("Email address").fill("marie@acme.edu");
    await page.getByLabel("Password").fill("RotatedPass456!");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByTestId("account-menu-trigger")).toContainText("Dr. Marie Curie");

    expect(pageErrors).toEqual([]);
    expect(unexpectedConsoleErrors).toEqual([]);
  });
});
