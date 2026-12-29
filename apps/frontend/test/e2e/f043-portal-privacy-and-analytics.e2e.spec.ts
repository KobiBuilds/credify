import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { resetFrontendE2eState, verifyFrontendE2eUserEmail } from "./helpers/db-reset";
import { setE2eTheme } from "./helpers/theme";

const API_BASE = (process.env.API_BASE_URL ?? "http://localhost:4000/api").replace(/\/+$/, "");

test.describe("Milestone 12 — F043 Portal Privacy (403 Shell & noindex) and LinkedIn Share Channel Split E2E", () => {
  test.beforeEach(async () => {
    await resetFrontendE2eState();
  });

  test("verifies LinkedIn Profile vs Feed share split without double-counting, UNLISTED_NOINDEX meta tag, and OWNER_OTP_ONLY 403 SSR shell with WCAG 2.1 AA", async ({
    page,
    request,
  }) => {
    const email = "f043-browser@acme.test";

    // 1. Register + verify + create org via live API
    const regRes = await request.post(`${API_BASE}/auth/register`, {
      data: {
        name: "F043 Issuer",
        email,
        password: "SuperSecretPassword123!",
      },
    });
    expect(regRes.status()).toBe(201);
    const regJson = (await regRes.json()) as { accessToken: string };
    await verifyFrontendE2eUserEmail(email);

    const orgRes = await request.post(`${API_BASE}/orgs`, {
      headers: { Authorization: `Bearer ${regJson.accessToken}` },
      data: { name: "F043 Academy", slug: "f043-academy" },
    });
    expect(orgRes.status()).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    const authHeaders = {
      Authorization: `Bearer ${regJson.accessToken}`,
      "x-credify-org": orgJson.organization.id,
      "x-credify-workspace": orgJson.defaultWorkspace.id,
    };

    // 2. Issue PUBLIC, UNLISTED_NOINDEX, and OWNER_OTP_ONLY credentials
    const publicCredRes = await request.post(`${API_BASE}/v1/credentials`, {
      headers: authHeaders,
      data: {
        recipientName: "Ada Public",
        recipientEmail: "ada-public@example.com",
        achievementName: "Public Engineering",
        achievementDescription: "Publicly shareable digital credential.",
        visibility: "PUBLIC",
        sendRecipientEmail: false,
      },
    });
    expect(publicCredRes.status()).toBe(201);
    const publicCred = (await publicCredRes.json()) as { id: string; publicCode: string };

    const unlistedCredRes = await request.post(`${API_BASE}/v1/credentials`, {
      headers: authHeaders,
      data: {
        recipientName: "Grace Unlisted",
        recipientEmail: "grace-unlisted@example.com",
        achievementName: "Unlisted Seminar",
        achievementDescription: "Accessible via link, noindex for crawlers.",
        visibility: "UNLISTED_NOINDEX",
        sendRecipientEmail: false,
      },
    });
    expect(unlistedCredRes.status()).toBe(201);
    const unlistedCred = (await unlistedCredRes.json()) as { id: string; publicCode: string };

    const ownerOnlyCredRes = await request.post(`${API_BASE}/v1/credentials`, {
      headers: authHeaders,
      data: {
        recipientName: "Secret Recipient",
        recipientEmail: "secret-owner@example.com",
        achievementName: "Confidential Assessment",
        achievementDescription: "Restricted to owner verification.",
        visibility: "OWNER_OTP_ONLY",
        sendRecipientEmail: false,
      },
    });
    expect(ownerOnlyCredRes.status()).toBe(201);
    const ownerOnlyCred = (await ownerOnlyCredRes.json()) as { id: string; publicCode: string };

    // 3. PUBLIC portal: split LinkedIn Profile vs Feed beacons & verify zero double-counting in analytics overview
    await page.goto(`/c/${publicCred.publicCode}`);
    await expect(page.getByRole("heading", { name: "Ada Public" })).toBeVisible();
    await expect(page.locator('meta[name="robots"][content*="noindex"]')).toHaveCount(0);

    // Prevent external popup navigation while allowing click handler & analytics beacon to fire
    await page.evaluate(() => {
      document.addEventListener(
        "click",
        (ev) => {
          const anchor = (ev.target as HTMLElement | null)?.closest("a");
          if (!anchor?.href) {
            return;
          }
          try {
            const { hostname } = new URL(anchor.href);
            if (hostname === "linkedin.com" || hostname.endsWith(".linkedin.com")) {
              ev.preventDefault();
            }
          } catch {
            // Ignore invalid or non-URL hrefs
          }
        },
        false,
      );
    });

    const profileBeaconPromise = page.waitForRequest(
      (req) =>
        req.url().includes("/api/public/analytics/events") &&
        req.method() === "POST" &&
        (req.postData() ?? "").includes('"linkedin_profile"'),
    );
    await page.getByTestId("portal-share-linkedin-profile").click();
    await profileBeaconPromise;

    const feedBeaconPromise = page.waitForRequest(
      (req) =>
        req.url().includes("/api/public/analytics/events") &&
        req.method() === "POST" &&
        (req.postData() ?? "").includes('"linkedin_feed"'),
    );
    await page.getByTestId("portal-share-linkedin-feed").click();
    await feedBeaconPromise;

    await expect
      .poll(async () => {
        const res = await request.get(`${API_BASE}/analytics/overview`, { headers: authHeaders });
        const body = (await res.json()) as {
          kpis: {
            totalShares: number;
            sharesByChannel: { linkedin: number; linkedinProfile: number; linkedinFeed: number };
          };
        };
        return {
          totalShares: body.kpis.totalShares,
          linkedin: body.kpis.sharesByChannel.linkedin,
          linkedinProfile: body.kpis.sharesByChannel.linkedinProfile,
          linkedinFeed: body.kpis.sharesByChannel.linkedinFeed,
        };
      })
      .toEqual({
        totalShares: 2,
        linkedin: 2,
        linkedinProfile: 1,
        linkedinFeed: 1,
      });

    // 4. UNLISTED_NOINDEX portal renders normally AND includes <meta name="robots" content="noindex, nofollow">
    await page.goto(`/c/${unlistedCred.publicCode}`);
    await expect(page.getByRole("heading", { name: "Grace Unlisted" })).toBeVisible();
    const unlistedRobots = await page.locator('meta[name="robots"]').getAttribute("content");
    expect(unlistedRobots).toContain("noindex");
    expect(unlistedRobots).toContain("nofollow");

    // 5. OWNER_OTP_ONLY portal renders clean 403 SSR owner-access shell, leaks zero PII, emits noindex, and passes WCAG 2.1 AA in light & dark themes
    await setE2eTheme(page, "light");
    await page.goto(`/c/${ownerOnlyCred.publicCode}`);
    const ownerShell = page.getByTestId("owner-access-required-shell");
    await expect(ownerShell).toBeVisible();
    await expect(ownerShell).toContainText("Owner Verification Required");
    await expect(page.locator("body")).not.toContainText("Secret Recipient");
    await expect(page.locator("body")).not.toContainText("Confidential Assessment");
    const ownerRobots = await page.locator('meta[name="robots"]').getAttribute("content");
    expect(ownerRobots).toContain("noindex");
    expect(ownerRobots).toContain("nofollow");

    const lightAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(lightAxe.violations).toEqual([]);

    await setE2eTheme(page, "dark");
    const darkAxe = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(darkAxe.violations).toEqual([]);
  });
});
