import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resetFrontendE2eState } from "./helpers/db-reset";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");

const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
] as const;

async function assertRouteAccessibleAndFitsViewport(
  page: Page,
  path: string,
  viewportName: string,
  themeName: "light" | "dark",
): Promise<void> {
  // Use "load" (not "networkidle") because /jobs keeps an active SSE stream open
  await page.goto(path, { waitUntil: "load" });
  await expect(page.locator("h1, main").first()).toBeVisible({ timeout: 15_000 });
  // Allow client SWR initial hydration to settle without waiting on long-lived SSE connections
  await page.waitForTimeout(350);

  // Verify zero horizontal overflow across the viewport
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow detected on ${path} (${viewportName}/${themeName}): scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
  ).toBeLessThanOrEqual(overflow.clientWidth);

  // Run WCAG 2.0/2.1 A + AA accessibility scan
  const axeResults = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();

  const blocking = axeResults.violations.filter(
    (v) => v.impact === "critical" || v.impact === "serious",
  );
  const summary = blocking
    .map(
      (v) =>
        `[${v.impact}] ${v.id}: ${v.help} (${v.nodes
          .slice(0, 3)
          .map((n) => n.target.join(" "))
          .join(", ")})`,
    )
    .join("\n");

  expect(
    blocking,
    `Critical/serious WCAG 2.1 AA violations on ${path} (${viewportName}/${themeName}):\n${summary}`,
  ).toEqual([]);
}

test.describe("F024 Pillar 4 — Accessibility (WCAG 2.1 AA) & Responsive Layout Regression", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("scans auth, public verifier, public /c/[id], dashboard /, /jobs, and /audit-logs across desktop, mobile & themes", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        const url = msg.location().url ?? "";
        const isExpectedUnauthProbe =
          text.includes("401 (Unauthorized)") &&
          (url.endsWith("/api/auth/me") || url.endsWith("/api/auth/refresh"));
        if (!isExpectedUnauthProbe) {
          consoleErrors.push(`${text}${url ? ` (${url})` : ""}`);
        }
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    // 1. Scan unauthenticated public & auth routes across desktop and mobile
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await assertRouteAccessibleAndFitsViewport(page, "/login", vp.name, "light");
      await assertRouteAccessibleAndFitsViewport(page, "/verify", vp.name, "light");
    }

    // 2. Register and onboard as OWNER to authenticate session & issue a real credential
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/register");
    await page.getByLabel("Full name").fill("A11y Auditor");
    await page.getByLabel("Email address").fill("a11y-owner@acme.edu");
    await page.getByLabel("Password").fill("SuperSecret123!");
    await page.getByRole("button", { name: "Create account" }).click();
    await expect(page).toHaveURL(/\/onboarding/);

    await page.getByLabel("Organization name").fill("Accessibility Academy");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: /Welcome back, A11y Auditor/i })).toBeVisible();

    // Retrieve org & workspace via authenticated session cookies and issue a real credential
    const meRes = await page.request.get(`${API_BASE}/auth/me`);
    expect(meRes.status()).toBe(200);
    const meBody = (await meRes.json()) as {
      organizations: Array<{ id: string; workspaces: Array<{ id: string }> }>;
    };
    const orgId = meBody.organizations[0]?.id;
    const workspaceId = meBody.organizations[0]?.workspaces[0]?.id;
    expect(orgId).toBeTruthy();
    expect(workspaceId).toBeTruthy();

    const issueRes = await page.request.post(`${API_BASE}/credentials`, {
      headers: {
        "x-credify-org": orgId!,
        "x-credify-workspace": workspaceId!,
      },
      data: {
        recipientName: "Accessible Learner",
        recipientEmail: "learner-a11y@acme.edu",
        achievementName: "WCAG 2.1 AA Excellence",
        achievementDescription: "Verified digital credential rendered for accessibility audit.",
      },
    });
    expect(issueRes.status()).toBe(201);
    const issuedCred = (await issueRes.json()) as { id: string };
    expect(issuedCred.id).toBeTruthy();

    // 3. Scan authenticated + public credential routes in Light mode across Desktop & Mobile
    const postAuthRoutes = ["/", "/jobs", "/audit-logs", `/c/${issuedCred.id}`];
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of postAuthRoutes) {
        await assertRouteAccessibleAndFitsViewport(page, route, vp.name, "light");
      }
    }

    // 4. Toggle Dark theme via the real UI control and re-scan key authenticated & public routes
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "load" });
    await page.getByRole("button", { name: "Use Dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    for (const route of ["/", "/jobs", "/audit-logs", `/c/${issuedCred.id}`, "/verify"]) {
      await assertRouteAccessibleAndFitsViewport(page, route, "desktop", "dark");
    }

    await page.goto("/", { waitUntil: "load" });
    await page.getByRole("button", { name: "Use Light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    expect(consoleErrors, `Uncaught console errors: ${consoleErrors.join("; ")}`).toEqual([]);
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
  });
});
