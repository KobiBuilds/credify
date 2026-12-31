import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";
import { isExpectedUnauthConsoleError } from "./live/live-safety.util";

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

  // Wait for SWR-hydrated domain controls so axe scans real UI instead of loading skeletons
  if (path === "/designs") {
    await expect(
      page.getByRole("link", { name: /Open (Certificate|Badge) Studio/ }).first(),
    ).toBeVisible({
      timeout: 15_000,
    });
  } else if (path.startsWith("/designs/")) {
    await expect(page.getByTestId("design-overlay-canvas")).toBeVisible({
      timeout: 15_000,
    });
  } else if (path === "/credentials") {
    await expect(page.getByTestId("new-credential-button")).toBeVisible({
      timeout: 15_000,
    });
  } else if (path.startsWith("/credentials/")) {
    await expect(page.getByTestId("save-achievement-button")).toBeVisible({
      timeout: 15_000,
    });
  } else if (path === "/issued") {
    await expect(page.getByTestId("issue-credential-button")).toBeVisible({
      timeout: 15_000,
    });
  } else if (path === "/billing") {
    await expect(page.getByText(/Self-Hosted · Unlimited/i).first()).toBeVisible({
      timeout: 15_000,
    });
  } else if (path === "/jobs") {
    await expect(page.locator('button[aria-label^="Timeline for "]').first()).toBeVisible({
      timeout: 15_000,
    });
  } else {
    await page.waitForTimeout(350);
  }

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

  test("scans auth, public verifier, public /c/[id], dashboard /, /designs, /designs/[id], /credentials, /credentials/[id], /issued, /billing, /jobs, and /audit-logs across desktop, mobile & themes", async ({
    page,
  }) => {
    test.slow();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        const url = msg.location().url ?? "";
        if (!isExpectedUnauthConsoleError(text, url)) {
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
    await verifyFrontendE2eUserEmail("a11y-owner@acme.edu");

    await page.getByLabel("Organization name").fill("Accessibility Academy");
    await page.getByRole("button", { name: "Create organization" }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole("heading", { name: /Welcome back, A11y Auditor/i })).toBeVisible();

    // Retrieve org & workspace via authenticated session cookies and create Certificate + Badge designs, Achievement & Credential
    const meRes = await page.request.get(`${API_BASE}/auth/me`);
    expect(meRes.status()).toBe(200);
    const meBody = (await meRes.json()) as {
      organizations: Array<{ id: string; workspaces: Array<{ id: string }> }>;
    };
    const orgId = meBody.organizations[0]?.id;
    const workspaceId = meBody.organizations[0]?.workspaces[0]?.id;
    expect(orgId).toBeTruthy();
    expect(workspaceId).toBeTruthy();

    const tenantHeaders = {
      "x-credify-org": orgId!,
      "x-credify-workspace": workspaceId!,
    };

    const certDesignRes = await page.request.post(`${API_BASE}/designs`, {
      headers: tenantHeaders,
      data: {
        name: "WCAG Regression Certificate",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        starterKey: "cert_classic_academic",
        tintMode: "ORG_BRAND",
      },
    });
    expect(certDesignRes.status()).toBe(201);
    const certDesign = (await certDesignRes.json()) as { id: string };
    expect(certDesign.id).toBeTruthy();

    const badgeDesignRes = await page.request.post(`${API_BASE}/designs`, {
      headers: tenantHeaders,
      data: {
        name: "WCAG Regression Badge",
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        transparentBg: true,
        starterKey: "badge_tech_hex",
        tintMode: "ORG_BRAND",
      },
    });
    expect(badgeDesignRes.status()).toBe(201);
    const badgeDesign = (await badgeDesignRes.json()) as { id: string };
    expect(badgeDesign.id).toBeTruthy();

    const achievementRes = await page.request.post(`${API_BASE}/achievements`, {
      headers: tenantHeaders,
      data: {
        name: "WCAG 2.1 AA Excellence",
        description: "Credential used for automated WCAG 2.1 AA regression scans.",
        certificateDesignId: certDesign.id,
        badgeDesignId: badgeDesign.id,
      },
    });
    expect(achievementRes.status()).toBe(201);
    const createdAchievement = (await achievementRes.json()) as { id: string };
    expect(createdAchievement.id).toBeTruthy();

    const issueRes = await page.request.post(`${API_BASE}/credentials`, {
      headers: tenantHeaders,
      data: {
        achievementId: createdAchievement.id,
        recipientName: "Accessible Learner",
        recipientEmail: "learner-a11y@acme.edu",
      },
    });
    expect(issueRes.status()).toBe(201);
    const issuedCred = (await issueRes.json()) as { id: string };
    expect(issuedCred.id).toBeTruthy();

    // Seed an async job row so /jobs renders table action buttons ("Timeline") during axe scans
    const preflightRes = await page.request.post(`${API_BASE}/v1/rosters/preflight`, {
      headers: tenantHeaders,
      data: {
        fileName: "a11y-roster.csv",
        csvText:
          "Full Name,Email Address,Course Title,Description\nA11y Row,a11y-row@acme.edu,WCAG 2.1 AA Excellence,Async job row for a11y scan",
        achievementId: createdAchievement.id,
        isTest: true,
      },
    });
    expect(preflightRes.status()).toBe(201);
    const preflight = (await preflightRes.json()) as { id: string };
    const dispatchRes = await page.request.post(`${API_BASE}/v1/rosters/${preflight.id}/dispatch`, {
      headers: { ...tenantHeaders, "Idempotency-Key": "a11y-visual-roster-1" },
      data: { sendRecipientEmail: false },
    });
    expect(dispatchRes.status()).toBe(202);

    // 3. Scan authenticated + public credential routes in Light mode across Desktop & Mobile
    const postAuthRoutes = [
      "/",
      "/designs",
      `/designs/${certDesign.id}`,
      `/designs/${badgeDesign.id}`,
      "/credentials",
      `/credentials/${createdAchievement.id}`,
      "/batch",
      "/issued",
      "/analytics",
      "/billing",
      "/jobs",
      "/audit-logs",
      "/account",
      `/c/${issuedCred.id}`,
    ];
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      for (const route of postAuthRoutes) {
        await assertRouteAccessibleAndFitsViewport(page, route, vp.name, "light");
      }
    }

    // 3b. Verify F029 /jobs detail dialog renders copyable Job ID and Workflow ID badges cleanly
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/jobs", { waitUntil: "load" });
    await page
      .getByRole("button", { name: /Timeline for Roster Batch.*a11y-roster\.csv/i })
      .click();
    await expect(page.getByRole("button", { name: "Copy Job ID" })).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByRole("button", { name: "Copy Workflow ID" })).toBeVisible({
      timeout: 15_000,
    });
    await page.getByRole("button", { name: "Close", exact: true }).click();

    // 4. Toggle Dark theme via the real Account Menu control and re-scan key authenticated & public routes
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "load" });
    await page.getByTestId("account-menu-trigger").click();
    await page.getByRole("button", { name: "Use Dark theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    for (const route of [
      "/",
      "/designs",
      `/designs/${certDesign.id}`,
      `/designs/${badgeDesign.id}`,
      "/credentials",
      `/credentials/${createdAchievement.id}`,
      "/batch",
      "/issued",
      "/analytics",
      "/billing",
      "/jobs",
      "/audit-logs",
      "/account",
      `/c/${issuedCred.id}`,
      "/verify",
    ]) {
      await assertRouteAccessibleAndFitsViewport(page, route, "desktop", "dark");
    }

    await page.goto("/", { waitUntil: "load" });
    await page.getByTestId("account-menu-trigger").click();
    await page.getByRole("button", { name: "Use Light theme" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    expect(consoleErrors, `Uncaught console errors: ${consoleErrors.join("; ")}`).toEqual([]);
    expect(pageErrors, `Uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
  });
});
