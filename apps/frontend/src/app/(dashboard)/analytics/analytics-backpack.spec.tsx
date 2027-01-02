import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ToastProvider,
  VariableContextComponent,
  type LearnerBackpackResponseDto,
  type PublicLearnerProfileDto,
  type WorkspaceAnalyticsOverviewDto,
} from "@credify/react-shared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockUseAnalyticsOverview = vi.fn();
const mockUseAchievements = vi.fn();
const mockUseLearnerBackpack = vi.fn();
const mockRequestLearnerMagicLink = vi.fn();
const mockSetLearnerCredentialVisibility = vi.fn();
const mockFetchPublicLearnerProfile = vi.fn();

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const mockHeaders = vi.fn(async () => new Headers({ host: "app.credify.io" }));

vi.mock("next/headers", () => ({
  headers: () => mockHeaders(),
}));

vi.mock("../../../context/tenant-context", () => ({
  useTenant: () => ({
    activeOrg: { id: "org-1", name: "Acme Academy", slug: "acme" },
    activeWorkspace: { id: "ws-1", name: "Default", slug: "default" },
  }),
}));

vi.mock("../../../lib/portal-ssr", async () => {
  const actual =
    await vi.importActual<typeof import("../../../lib/portal-ssr")>("../../../lib/portal-ssr");
  return {
    ...actual,
    fetchPublicLearnerProfile: (...args: unknown[]) => mockFetchPublicLearnerProfile(...args),
  };
});

vi.mock("@credify/react-shared", async () => {
  const actual =
    await vi.importActual<typeof import("@credify/react-shared")>("@credify/react-shared");
  return {
    ...actual,
    useAnalyticsOverview: (...args: unknown[]) => mockUseAnalyticsOverview(...args),
    useAchievements: (...args: unknown[]) => mockUseAchievements(...args),
    useLearnerBackpack: (...args: unknown[]) => mockUseLearnerBackpack(...args),
    requestLearnerMagicLink: (...args: unknown[]) => mockRequestLearnerMagicLink(...args),
    setLearnerCredentialVisibility: (...args: unknown[]) =>
      mockSetLearnerCredentialVisibility(...args),
  };
});

import AnalyticsPage from "./page";
import { BackpackClient } from "../../(public)/backpack/backpack-client";
import PublicLearnerPortfolioPage from "../../(public)/p/[username]/page";

describe("F012 Analytics & Learner Backpack UI", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    mockHeaders.mockResolvedValue(new Headers({ host: "app.credify.io" }));
    mockUseAchievements.mockReturnValue({ data: { items: [] }, isLoading: false });
    mockRequestLearnerMagicLink.mockReset();
    mockSetLearnerCredentialVisibility.mockReset();
    mockFetchPublicLearnerProfile.mockReset();
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  async function mountWithProviders(ui: ReactNode): Promise<HTMLDivElement> {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <VariableContextComponent
          mainUrl="https://app.credify.io"
          frontendUrl="https://app.credify.io"
          apiBaseUrl="https://api.credify.io/api"
          billingEnabled={false}
          selfHosted={true}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="0.1.0"
        >
          <ToastProvider>{ui}</ToastProvider>
        </VariableContextComponent>,
      );
    });
    return container;
  }

  it("renders /analytics KPIs, owned native SVG chart, and Top Credentials table (AC-8)", async () => {
    const overview: WorkspaceAnalyticsOverviewDto = {
      from: "2026-11-23",
      to: "2026-11-29",
      achievementId: null,
      kpis: {
        totalIssued: 20,
        totalClaimed: 15,
        claimRatePct: 75,
        totalViews: 120,
        totalUniqueViews: 48,
        totalDownloads: 34,
        totalShares: 19,
        totalVerifies: 11,
        downloadsByFormat: { pdf: 18, png: 8, svg: 4, jsonld: 4 },
        sharesByChannel: { linkedin: 12, copyLink: 5, other: 2 },
      },
      series: [
        {
          date: "2026-11-28",
          views: 50,
          uniqueViews: 20,
          claims: 7,
          downloads: 14,
          shares: 8,
          verifies: 4,
        },
        {
          date: "2026-11-29",
          views: 70,
          uniqueViews: 28,
          claims: 8,
          downloads: 20,
          shares: 11,
          verifies: 7,
        },
      ],
      topCredentials: [
        {
          credentialId: "cred-1",
          recipientName: "Ada Lovelace",
          achievementName: "Distributed Systems",
          claimedAt: "2026-11-29T00:00:00.000Z",
          views: 42,
          uniqueViews: 19,
          downloads: 10,
          shares: 6,
          verifies: 3,
        },
      ],
    };

    mockUseAnalyticsOverview.mockReturnValue({
      data: overview,
      error: undefined,
      isLoading: false,
    });

    const el = await mountWithProviders(<AnalyticsPage />);

    expect(el.textContent).toContain("75%");
    expect(el.textContent).toContain("120");
    expect(el.textContent).toContain("Ada Lovelace");
    expect(el.textContent).toContain("Distributed Systems");

    const svgChart = el.querySelector('svg[role="img"]');
    expect(svgChart).not.toBeNull();
    expect(svgChart?.querySelectorAll("polyline").length).toBeGreaterThanOrEqual(4);
    const topLink = el.querySelector('a[data-testid="top-credential-link-cred-1"]');
    expect(topLink?.getAttribute("href")).toBe("/issued?credentialId=cred-1");
  });

  it("renders F045 emailFunnel, period-over-period delta pills, CTA Clicks card, and non-double-counted share channels", async () => {
    const overview: WorkspaceAnalyticsOverviewDto = {
      from: "2026-11-23",
      to: "2026-11-29",
      achievementId: null,
      kpis: {
        totalIssued: 10,
        totalClaimed: 6,
        claimRatePct: 60,
        totalViews: 50,
        totalUniqueViews: 30,
        totalDownloads: 12,
        totalShares: 20,
        totalVerifies: 5,
        totalCtaClicks: 9,
        downloadsByFormat: { pdf: 6, png: 3, svg: 2, jsonld: 1 },
        sharesByChannel: {
          linkedin: 8,
          linkedinProfile: 5,
          linkedinFeed: 3,
          copyLink: 4,
          x: 2,
          email: 1,
          wallet: 3,
          embed: 1,
          // legacy `other` stores sum(x + email + wallet + embed + legacy_other) = 8 -> residual Other MUST be 1
          other: 8,
        },
      },
      previousPeriodKpis: {
        totalIssued: 5,
        totalClaimed: 3,
        claimRatePct: 60,
        totalViews: 0,
        totalUniqueViews: 0,
        totalDownloads: 12,
        totalShares: 10,
        totalVerifies: 0,
        totalCtaClicks: 0,
      },
      emailFunnel: {
        total: 10,
        sent: 10,
        delivered: 9,
        opened: 6,
        clicked: 4,
        softBounced: 1,
        hardBounced: 0,
        complained: 0,
        suppressed: 0,
        failed: 0,
      },
      series: [
        {
          date: "2026-11-29",
          views: 50,
          uniqueViews: 30,
          claims: 6,
          downloads: 12,
          shares: 20,
          verifies: 5,
          ctaClicks: 9,
        },
      ],
      topCredentials: [],
    };

    mockUseAnalyticsOverview.mockReturnValue({
      data: overview,
      error: undefined,
      isLoading: false,
    });

    const el = await mountWithProviders(<AnalyticsPage />);

    // Email funnel renders with monotonic counts
    const funnelEl = el.querySelector('[data-testid="analytics-email-funnel"]');
    expect(funnelEl?.textContent).toContain("Email Delivery Funnel");
    expect(funnelEl?.textContent).toContain("10 total attempts");
    expect(funnelEl?.textContent).toContain("Soft Bounced: 1");

    // Dedicated CTA Clicks KPI card with "New" zero-baseline delta
    const ctaCard = el.querySelector('[data-testid="analytics-kpi-cta-clicks"]');
    expect(ctaCard?.textContent).toContain("9");
    expect(ctaCard?.textContent).toContain("New");

    // Non-double-counted share breakdown: residual Other = 8 - (2 + 1 + 3 + 1) = 1
    const sharesSection = el.querySelector('[data-testid="analytics-shares-by-channel"]');
    expect(sharesSection?.textContent).toContain("LinkedIn Profile5");
    expect(sharesSection?.textContent).toContain("LinkedIn Feed3");
    expect(sharesSection?.textContent).toContain("Apple & Google Wallets3");
    expect(sharesSection?.textContent).toContain("Other1");
  });

  it("renders signed-out /backpack magic-link form and signed-in visibility toggle (AC-6, AC-8)", async () => {
    // 1. Signed-out state
    mockUseLearnerBackpack.mockReturnValue({
      data: undefined,
      error: new Error("Unauthorized"),
      isLoading: false,
      mutate: vi.fn(),
    });
    mockRequestLearnerMagicLink.mockResolvedValue({
      sent: true,
      message: "If credentials exist for this email, a sign-in link has been sent.",
    });

    const elSignedOut = await mountWithProviders(<BackpackClient hasLearnerSession={false} />);
    expect(mockUseLearnerBackpack).toHaveBeenCalledWith(false);
    expect(elSignedOut.textContent).toContain("Learner Backpack");
    expect(elSignedOut.textContent).toContain("Send magic sign-in link");

    // Unmount before mounting signed-in state
    await act(async () => {
      root?.unmount();
    });
    root = null;
    container?.remove();

    // 2. Signed-in state
    const mutateMock = vi.fn().mockResolvedValue(undefined);
    const backpack: LearnerBackpackResponseDto = {
      profile: {
        id: "lp-1",
        email: "ada@example.com",
        username: "ada-lovelace",
        displayName: "Ada Lovelace",
        headline: "Systems Architect",
        bio: "Building verifiable infrastructure.",
        avatarUrl: null,
        linkedinUrl: "https://www.linkedin.com/in/ada",
        websiteUrl: "https://ada.dev",
        isPublic: true,
        createdAt: "2026-11-29T00:00:00.000Z",
        updatedAt: "2026-11-29T00:00:00.000Z",
      },
      credentials: [
        {
          id: "cred-1",
          organizationId: "org-1",
          issuerName: "Acme Academy",
          issuerLogoUrl: null,
          achievementName: "Distributed Systems",
          achievementDescription: "Mastery of distributed consensus.",
          status: "ACTIVE",
          statusMode: "REVOCATION_ONLY",
          effectiveStatus: "ACTIVE",
          issuedAt: "2026-11-29T00:00:00.000Z",
          validFrom: "2026-11-29T00:00:00.000Z",
          expiresAt: null,
          suspendedAt: null,
          suspensionReason: null,
          portalUrl: "https://app.credify.io/c/cred-1",
          previewImageUrl: null,
          hasCertificate: true,
          hasBadge: false,
          certificatePreviewUrl: null,
          badgePreviewUrl: null,
          primaryAspect: "landscape",
          isVisible: false,
          sortOrder: 0,
        },
      ],
    };

    mockUseLearnerBackpack.mockReturnValue({
      data: backpack,
      error: undefined,
      isLoading: false,
      mutate: mutateMock,
    });
    mockSetLearnerCredentialVisibility.mockResolvedValue({
      credentialId: "cred-1",
      isVisible: true,
      sortOrder: 0,
    });

    const elSignedIn = await mountWithProviders(<BackpackClient hasLearnerSession={true} />);
    expect(mockUseLearnerBackpack).toHaveBeenCalledWith(true);
    expect(elSignedIn.textContent).toContain("ada@example.com");
    expect(elSignedIn.textContent).toContain("Distributed Systems");

    const toggleBtn = Array.from(elSignedIn.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Private"),
    );
    expect(toggleBtn).toBeDefined();
    await act(async () => {
      toggleBtn?.click();
    });
    expect(mockSetLearnerCredentialVisibility).toHaveBeenCalledWith(
      "cred-1",
      { isVisible: true, sortOrder: 0 },
      "https://api.credify.io/api",
    );
  });

  it("renders SSR /p/[username] public learner portfolio without email and supports Certificate/Badge filters (AC-7, F030)", async () => {
    const publicProfile: PublicLearnerProfileDto = {
      username: "ada-lovelace",
      displayName: "Ada Lovelace",
      headline: "Systems Architect",
      bio: "Open Badges advocate",
      avatarUrl: null,
      linkedinUrl: "https://www.linkedin.com/in/ada",
      websiteUrl: "https://ada.dev",
      isCustomDomain: true,
      scopedIssuer: {
        id: "org-1",
        name: "Acme Academy",
        slug: "acme",
        logoUrl: null,
        brandPrimaryColor: "#0f766e",
        faviconUrl: null,
        hideCredifyBranding: false,
        issuerWebsiteUrl: "https://acme.edu",
        portalSupportEmail: null,
        portalFooterText: null,
        linkedinOrganizationId: null,
        activeDidUri: "did:web:certs.acme.edu",
        isDomainVerified: true,
        verifiedDomain: "certs.acme.edu",
      },
      credentials: [
        {
          id: "cred-1",
          organizationId: "org-1",
          issuerName: "Acme Academy",
          issuerLogoUrl: null,
          achievementName: "Distributed Systems",
          achievementDescription: "Completed distributed systems track.",
          effectiveStatus: "ACTIVE",
          issuedAt: "2026-11-29T00:00:00.000Z",
          expiresAt: null,
          portalUrl: "https://certs.acme.edu/c/cred-1",
          previewImageUrl: null,
          hasCertificate: true,
          hasBadge: false,
          certificatePreviewUrl: null,
          badgePreviewUrl: null,
          primaryAspect: "landscape",
        },
        {
          id: "cred-2",
          organizationId: "org-1",
          issuerName: "Acme Academy",
          issuerLogoUrl: null,
          achievementName: "Cloud Security Badge",
          achievementDescription: "Earned security badge.",
          effectiveStatus: "ACTIVE",
          issuedAt: "2026-11-30T00:00:00.000Z",
          expiresAt: null,
          portalUrl: "https://certs.acme.edu/c/cred-2",
          previewImageUrl: null,
          hasCertificate: false,
          hasBadge: true,
          certificatePreviewUrl: null,
          badgePreviewUrl: null,
          primaryAspect: "square",
        },
      ],
    };

    const prevTrustProxy = process.env.TRUST_PROXY;
    try {
      // With TRUST_PROXY unset, x-forwarded-host is ignored and host ("frontend") is forwarded
      delete process.env.TRUST_PROXY;
      mockHeaders.mockResolvedValue(
        new Headers({
          host: "frontend:3000",
          "x-forwarded-host": "certs.acme.edu",
        }),
      );
      mockFetchPublicLearnerProfile.mockResolvedValue({ status: "ok", data: publicProfile });
      await PublicLearnerPortfolioPage({
        params: Promise.resolve({ username: "ada-lovelace" }),
      });
      expect(mockFetchPublicLearnerProfile).toHaveBeenLastCalledWith("ada-lovelace", "frontend");

      // With TRUST_PROXY=1, trusted proxy x-forwarded-host resolves custom domain
      process.env.TRUST_PROXY = "1";
      mockHeaders.mockResolvedValue(
        new Headers({
          host: "frontend:3000",
          "x-forwarded-host": "certs.acme.edu",
        }),
      );
      const node = await PublicLearnerPortfolioPage({
        params: Promise.resolve({ username: "ada-lovelace" }),
      });
      const el = await mountWithProviders(node);

      expect(mockFetchPublicLearnerProfile).toHaveBeenLastCalledWith(
        "ada-lovelace",
        "certs.acme.edu",
      );
      expect(el.textContent).toContain("Ada Lovelace");
      expect(el.textContent).toContain("@ada-lovelace");
      expect(el.textContent).toContain("Showing verified credentials issued by Acme Academy");
      expect(el.textContent).toContain("Distributed Systems");
      expect(el.textContent).toContain("Cloud Security Badge");
      expect(el.textContent).not.toContain("ada@example.com");

      // Filter down to Badges only
      const badgesFilterBtn = Array.from(el.querySelectorAll("button")).find((b) =>
        b.textContent?.startsWith("Badges"),
      );
      expect(badgesFilterBtn).toBeDefined();
      await act(async () => {
        badgesFilterBtn?.click();
      });
      expect(el.textContent).toContain("Cloud Security Badge");
      expect(el.textContent).not.toContain("Distributed Systems");
    } finally {
      if (prevTrustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = prevTrustProxy;
      }
    }
  });
});
