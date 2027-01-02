import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ToastProvider,
  VariableContextComponent,
  type BillingSummaryDto,
} from "@credify/react-shared";
import type { TenantContextValue } from "../../context/tenant-context";

let mockTenant: TenantContextValue;

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/billing",
}));

vi.mock("../../context/tenant-context", () => ({
  useTenant: () => mockTenant,
}));

import BillingPage from "./billing/page";
import TeamPage from "./team/page";
import BatchStudioPage from "./batch/page";
import DomainsPage from "./domains/page";
import SettingsPage from "./settings/page";
import JobsPage from "./jobs/page";
import AuditLogsPage from "./audit-logs/page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

function makeTenant(role: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER"): TenantContextValue {
  return {
    user: {
      id: "user-1",
      email: "user@acme.edu",
      name: "Test User",
      avatarUrl: null,
      emailVerifiedAt: null,
      createdAt: "2026-11-25T00:00:00.000Z",
      updatedAt: "2026-11-25T00:00:00.000Z",
    },
    organizations: [],
    activeOrg: {
      id: "org-1",
      name: "Acme University",
      slug: "acme-university",
      logoUrl: null,
      role,
      workspaces: [{ id: "ws-1", name: "Default", slug: "default", isDefault: true, role }],
    },
    activeWorkspace: {
      id: "ws-1",
      name: "Default",
      slug: "default",
      isDefault: true,
      role,
    },
    setActiveOrgId: vi.fn(),
    setActiveWorkspaceId: vi.fn(),
    refreshSession: vi.fn().mockResolvedValue(undefined),
  };
}

describe("Dashboard role gating, billing parity, and milestone empty states", () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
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
    globalThis.fetch = originalFetch;
  });

  function renderUI(ui: ReactNode, billingEnabled = false) {
    return act(async () => {
      root!.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <VariableContextComponent
            mainUrl="http://localhost:3000"
            frontendUrl="http://localhost:3000"
            apiBaseUrl="http://localhost:4000/api"
            billingEnabled={billingEnabled}
            selfHosted={!billingEnabled}
            genericOauthEnabled={false}
            oauthDisplayName="SSO"
            storageProvider="local"
            disableRegistration={false}
            version="0.1.0"
          >
            <ToastProvider>{ui}</ToastProvider>
          </VariableContextComponent>
        </SWRConfig>,
      );
    });
  }

  function makeQuotas(
    overrides: Partial<BillingSummaryDto["quotas"]> = {},
  ): BillingSummaryDto["quotas"] {
    return {
      monthlyIssued: null,
      annualIssued: null,
      activeHosted: null,
      testCredentialsMonthly: null,
      maxBatchSize: 5_000,
      maxConcurrentBatches: 10,
      rerendersPerDay: 1_000,
      dsarExportsPerDay: 20,
      designs: null,
      achievements: null,
      workspaces: null,
      members: null,
      customDomains: null,
      apiKeys: 200,
      webhooks: 100,
      lmsRegistrations: null,
      lmsCourseRules: 500,
      signingKeys: 20,
      stagedRosters: 25,
      storageMb: null,
      emailsPerDay: 10_000,
      webhookDeliveriesPerDay: 50_000,
      apiRateLimitPerMin: 1_200,
      mcpRateLimitPerMin: 600,
      auditLogRetentionDays: null,
      ...overrides,
    };
  }

  function makeUsage(
    overrides: Partial<BillingSummaryDto["usage"]> = {},
  ): BillingSummaryDto["usage"] {
    return {
      monthlyIssued: 0,
      annualIssued: 0,
      activeHosted: 0,
      testCredentialsMonthly: 0,
      maxBatchSize: 0,
      maxConcurrentBatches: 0,
      rerendersPerDay: 0,
      dsarExportsPerDay: 0,
      designs: 0,
      achievements: 0,
      workspaces: 0,
      members: 0,
      customDomains: 0,
      apiKeys: 0,
      webhooks: 0,
      lmsRegistrations: 0,
      lmsCourseRules: 0,
      signingKeys: 1,
      stagedRosters: 0,
      storageMb: 0,
      emailsPerDay: 0,
      webhookDeliveriesPerDay: 0,
      apiRateLimitPerMin: 0,
      mcpRateLimitPerMin: 0,
      auditLogRetentionDays: 0,
      ...overrides,
    };
  }

  it("renders Self-Hosted · Unlimited with live usage and zero paywall CTAs when billingEnabled=false", async () => {
    mockTenant = makeTenant("OWNER");
    const summary: BillingSummaryDto = {
      billingEnabled: false,
      meteredOverageEnabled: false,
      mode: "self-hosted",
      planKey: "free",
      planLabel: "Self-Hosted · Unlimited",
      isHiddenPlan: false,
      billingInterval: null,
      hasHadSubscription: false,
      trialEndsAt: null,
      overage: { mode: "hard_block" },
      inGraceBuffer: false,
      extraCredits: 0,
      storageUsedBytes: 0,
      overQuotaMetrics: [],
      hasBillingCustomer: false,
      hasActiveSubscription: false,
      billingPeriodStart: null,
      billingPeriodEnd: null,
      annualPeriodStart: null,
      annualPeriodEnd: null,
      quotas: makeQuotas(),
      usage: makeUsage({
        monthlyIssued: 12,
        annualIssued: 12,
        activeHosted: 10,
        designs: 2,
        workspaces: 3,
        members: 4,
        customDomains: 1,
      }),
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      availablePlans: [],
      availableCreditPacks: [],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(summary));

    await renderUI(<BillingPage />, false);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Self-Hosted · Unlimited");
    });

    expect(container!.textContent).toContain("Unlimited");
    expect(container!.textContent).toContain("Active Hosted Credentials");
    expect(container!.textContent).toContain("Annual Issuance");
    expect(container!.textContent).toContain("Custom Domains");
    expect(container!.textContent).not.toContain("Upgrade to Starter");
    expect(container!.textContent).not.toContain("Manage Subscription");
    expect(container!.textContent).not.toContain("Credit Packs");
  });

  it("renders F034 v2 interval toggle, badges, contact_sales CTA, Credit Packs, and Legacy/Grace/Trial banners when billingEnabled=true", async () => {
    mockTenant = makeTenant("OWNER");
    const futureTrial = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const summary: BillingSummaryDto = {
      billingEnabled: true,
      meteredOverageEnabled: false,
      mode: "cloud",
      planKey: "legacy_founder_2025",
      planLabel: "Legacy Founder",
      isHiddenPlan: true,
      billingInterval: "month",
      hasHadSubscription: false,
      trialEndsAt: futureTrial,
      overage: { mode: "grace_buffer", gracePercent: 10 },
      inGraceBuffer: true,
      extraCredits: 50,
      storageUsedBytes: 2_097_152,
      overQuotaMetrics: ["designs", "customDomains"],
      hasBillingCustomer: true,
      hasActiveSubscription: true,
      billingPeriodStart: "2026-11-01T00:00:00.000Z",
      billingPeriodEnd: "2026-12-01T00:00:00.000Z",
      annualPeriodStart: "2026-01-01T00:00:00.000Z",
      annualPeriodEnd: "2027-01-01T00:00:00.000Z",
      quotas: makeQuotas({
        monthlyIssued: 250,
        annualIssued: 1000,
        activeHosted: 1000,
        designs: 5,
        achievements: 10,
        workspaces: 2,
        members: 5,
        customDomains: 1,
        storageMb: 500,
        apiRateLimitPerMin: 120,
      }),
      usage: makeUsage({
        monthlyIssued: 310,
        annualIssued: 310,
        activeHosted: 88,
        designs: 6,
        achievements: 2,
        workspaces: 1,
        members: 2,
        customDomains: 2,
        storageMb: 2,
      }),
      entitlements: {
        hideCredifyBranding: false,
        customEmail: false,
        sso: false,
        walletPasses: true,
        lms: false,
        mcp: true,
      },
      availablePlans: [
        {
          key: "free",
          label: "Sandbox",
          summary: "Free evaluation plan.",
          visibility: "public",
          sortOrder: 0,
          allowPromoCodes: false,
          prices: [],
          quotas: makeQuotas({
            monthlyIssued: 250,
            annualIssued: 1000,
            activeHosted: 1000,
            designs: 5,
            workspaces: 2,
            members: 5,
            customDomains: 0,
          }),
          entitlements: {
            hideCredifyBranding: false,
            customEmail: false,
            sso: false,
            walletPasses: true,
            lms: false,
            mcp: true,
          },
          overage: { mode: "hard_block" },
        },
        {
          key: "pro_v2",
          label: "Pro",
          summary: "Configured pro summary.",
          visibility: "public",
          sortOrder: 10,
          badge: "Most Popular",
          trialDays: 14,
          allowPromoCodes: true,
          prices: [
            { key: "monthly", priceLabel: "$49 / mo", interval: "month" },
            { key: "annual", priceLabel: "$490 / yr", interval: "year" },
          ],
          quotas: makeQuotas({
            monthlyIssued: 2500,
            annualIssued: null,
            activeHosted: 25000,
            designs: null,
            workspaces: null,
            members: null,
            customDomains: 3,
          }),
          entitlements: {
            hideCredifyBranding: true,
            customEmail: true,
            sso: true,
            walletPasses: true,
            lms: true,
            mcp: true,
          },
          overage: { mode: "grace_buffer", gracePercent: 10 },
        },
        {
          key: "enterprise",
          label: "Enterprise",
          summary: "Custom SLAs and volume pricing.",
          visibility: "contact_sales",
          sortOrder: 20,
          contactUrl: "https://credify.example.com/sales",
          allowPromoCodes: false,
          prices: [],
          quotas: makeQuotas(),
          entitlements: {
            hideCredifyBranding: true,
            customEmail: true,
            sso: true,
            walletPasses: true,
            lms: true,
            mcp: true,
          },
          overage: { mode: "hard_block" },
        },
      ],
      availableCreditPacks: [
        {
          key: "pack_500",
          label: "500 Credit Boost",
          summary: "One-time issuance top-up.",
          credits: 500,
          priceLabel: "$25 one-time",
          sortOrder: 10,
        },
      ],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(summary));

    await renderUI(<BillingPage />, true);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Legacy Founder");
    });

    expect(container!.textContent).toContain("Legacy Plan");
    expect(container!.textContent).toContain("Grace Buffer Active:");
    expect(container!.textContent).toContain("Over Quota — Read-Only for New Items:");
    expect(container!.textContent).toContain("Active Achievements");
    expect(container!.textContent).toContain("Storage Used");
    expect(container!.textContent).toContain("Trial Active (");
    expect(container!.textContent).toContain("Manage Subscription");
    expect(container!.textContent).toContain("Usage & Quotas");
    expect(container!.textContent).toContain("Plans & Pricing");
    expect(container!.textContent).toContain("Credit Packs");

    // Verify F035 Technical & Safety Limits collapsible disclosure starts collapsed and expands on click
    const techDisclosureBtn = Array.from(container!.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Technical & Safety Limits"),
    );
    expect(techDisclosureBtn).toBeDefined();
    expect(techDisclosureBtn?.getAttribute("aria-expanded")).toBe("false");
    expect(container!.textContent).not.toContain("B2B API Rate Limit");
    await act(async () => {
      techDisclosureBtn!.click();
    });
    expect(techDisclosureBtn?.getAttribute("aria-expanded")).toBe("true");
    expect(container!.textContent).toContain("B2B API Rate Limit");
    expect(container!.textContent).toContain("120 req/min");
    expect(container!.textContent).toContain("Test Credentials (Rolling 30d)");

    // Switch to Plans & Pricing tab
    const plansTab = container!.querySelector("#billing-tab-plans") as HTMLButtonElement;
    expect(plansTab).not.toBeNull();
    await act(async () => {
      plansTab.click();
    });
    expect(container!.textContent).toContain("Most Popular");
    expect(container!.textContent).toContain("$49");
    expect(container!.textContent).toContain("/ mo");
    expect(container!.textContent).toContain("Includes 14-day free trial");
    expect(container!.textContent).toContain("Contact Sales");

    // Toggle to Annual interval
    const annualBtn = Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Annual",
    );
    expect(annualBtn).toBeDefined();
    await act(async () => {
      annualBtn!.click();
    });
    expect(container!.textContent).toContain("$490");
    expect(container!.textContent).toContain("/ yr");

    // Switch to Credit Packs tab
    const creditsTab = container!.querySelector("#billing-tab-credits") as HTMLButtonElement;
    expect(creditsTab).not.toBeNull();
    await act(async () => {
      creditsTab.click();
    });
    expect(container!.textContent).toContain("500 Credit Boost");
  });

  it("shows enabled Subscribe CTA for an organization manually trialing a paid plan without an active Stripe subscription (F034 Mode B)", async () => {
    mockTenant = makeTenant("OWNER");
    const trialingSummary: BillingSummaryDto = {
      billingEnabled: true,
      meteredOverageEnabled: false,
      mode: "cloud",
      planKey: "pro_v2",
      planLabel: "Pro",
      isHiddenPlan: false,
      billingInterval: null,
      hasHadSubscription: false,
      trialEndsAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
      overage: { mode: "grace_buffer", gracePercent: 10 },
      inGraceBuffer: false,
      extraCredits: 0,
      storageUsedBytes: 0,
      overQuotaMetrics: [],
      hasBillingCustomer: false,
      hasActiveSubscription: false,
      billingPeriodStart: "2026-11-01T00:00:00.000Z",
      billingPeriodEnd: "2026-12-01T00:00:00.000Z",
      annualPeriodStart: "2026-01-01T00:00:00.000Z",
      annualPeriodEnd: "2027-01-01T00:00:00.000Z",
      quotas: makeQuotas({
        monthlyIssued: 2500,
        annualIssued: null,
        activeHosted: 25000,
        designs: null,
        workspaces: null,
        members: null,
        customDomains: 3,
      }),
      usage: makeUsage({
        monthlyIssued: 10,
        annualIssued: 10,
        activeHosted: 10,
        designs: 1,
        workspaces: 1,
        members: 1,
        customDomains: 0,
      }),
      entitlements: {
        hideCredifyBranding: true,
        customEmail: true,
        sso: true,
        walletPasses: true,
        lms: true,
        mcp: true,
      },
      availablePlans: [
        {
          key: "pro_v2",
          label: "Pro",
          summary: "Configured pro summary.",
          visibility: "public",
          sortOrder: 10,
          badge: "Most Popular",
          trialDays: 14,
          allowPromoCodes: true,
          prices: [{ key: "monthly", priceLabel: "$49 / mo", interval: "month" }],
          quotas: makeQuotas({
            monthlyIssued: 2500,
            annualIssued: null,
            activeHosted: 25000,
            designs: null,
            workspaces: null,
            members: null,
            customDomains: 3,
          }),
          entitlements: {
            hideCredifyBranding: true,
            customEmail: true,
            sso: true,
            walletPasses: true,
            lms: true,
            mcp: true,
          },
          overage: { mode: "grace_buffer", gracePercent: 10 },
        },
      ],
      availableCreditPacks: [],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(trialingSummary));
    await renderUI(<BillingPage />, true);
    await vi.waitFor(() => {
      expect(container!.querySelector("#billing-tab-plans")).not.toBeNull();
    });
    const plansTab = container!.querySelector("#billing-tab-plans") as HTMLButtonElement;
    await act(async () => {
      plansTab.click();
    });
    expect(container!.textContent).toContain("Subscribe to Pro");
    expect(container!.textContent).toContain("Trialing");
    const subscribeBtn = Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Subscribe to Pro",
    );
    expect(subscribeBtn).toBeDefined();
    expect(subscribeBtn?.disabled).toBe(false);
  });

  it("renders Switch/Upgrade/Annual CTAs, groups shared entitlements, and routes active-sub plan changes through Billing Portal instead of Checkout (QA-009, QA-011, QA-012)", async () => {
    mockTenant = makeTenant("OWNER");
    const sharedEntitlements = {
      hideCredifyBranding: true,
      customEmail: true,
      sso: false,
      walletPasses: true,
      lms: true,
      mcp: true,
    };
    const activeGrowthSummary: BillingSummaryDto = {
      billingEnabled: true,
      meteredOverageEnabled: false,
      mode: "cloud",
      planKey: "growth",
      planLabel: "Growth",
      isHiddenPlan: false,
      billingInterval: "month",
      hasHadSubscription: true,
      trialEndsAt: null,
      overage: { mode: "grace_buffer", gracePercent: 10 },
      inGraceBuffer: false,
      extraCredits: 0,
      storageUsedBytes: 1_342_177,
      overQuotaMetrics: [],
      hasBillingCustomer: true,
      hasActiveSubscription: true,
      billingPeriodStart: "2027-01-01T00:00:00.000Z",
      billingPeriodEnd: "2027-02-01T00:00:00.000Z",
      annualPeriodStart: "2027-01-01T00:00:00.000Z",
      annualPeriodEnd: "2028-01-01T00:00:00.000Z",
      quotas: makeQuotas({
        monthlyIssued: 5000,
        annualIssued: 50000,
        activeHosted: 50000,
        designs: 100,
        workspaces: 10,
        members: 50,
        customDomains: 5,
        storageMb: 10240,
      }),
      usage: makeUsage({ monthlyIssued: 1, activeHosted: 1, storageMb: 1 }),
      entitlements: sharedEntitlements,
      availablePlans: [
        {
          key: "starter",
          label: "Starter",
          summary: "Starter plan.",
          visibility: "public",
          sortOrder: 10,
          allowPromoCodes: true,
          prices: [
            { key: "monthly", priceLabel: "$29/mo", interval: "month" },
            { key: "annual", priceLabel: "$290/yr", interval: "year" },
          ],
          quotas: makeQuotas({ monthlyIssued: 1000, customDomains: 1, storageMb: 2048 }),
          entitlements: sharedEntitlements,
          overage: { mode: "grace_buffer", gracePercent: 10 },
        },
        {
          key: "growth",
          label: "Growth",
          summary: "Growth plan.",
          visibility: "public",
          sortOrder: 20,
          badge: "Popular",
          allowPromoCodes: true,
          prices: [
            { key: "monthly", priceLabel: "$99/mo", interval: "month" },
            { key: "annual", priceLabel: "$990/yr", interval: "year" },
          ],
          quotas: makeQuotas({ monthlyIssued: 5000, customDomains: 5, storageMb: 10240 }),
          entitlements: sharedEntitlements,
          overage: { mode: "grace_buffer", gracePercent: 10 },
        },
        {
          key: "scale",
          label: "Scale",
          summary: "Scale plan.",
          visibility: "public",
          sortOrder: 30,
          allowPromoCodes: true,
          prices: [
            { key: "monthly", priceLabel: "$299/mo", interval: "month" },
            { key: "annual", priceLabel: "$2,990/yr", interval: "year" },
          ],
          quotas: makeQuotas({ monthlyIssued: 25000, customDomains: 20, storageMb: 51200 }),
          entitlements: sharedEntitlements,
          overage: { mode: "grace_buffer", gracePercent: 10 },
        },
      ],
      availableCreditPacks: [],
    };

    const fetchMock = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
      if (url.includes("/orgs/current/billing/portal")) {
        return Promise.resolve(jsonResponse({ portalUrl: "https://billing.stripe.com/p/test" }));
      }
      if (url.includes("/orgs/current/billing") && (!init?.method || init.method === "GET")) {
        return Promise.resolve(jsonResponse(activeGrowthSummary));
      }
      return Promise.resolve(jsonResponse({}));
    });
    globalThis.fetch = fetchMock;

    await renderUI(<BillingPage />, true);
    await vi.waitFor(() => {
      expect(container!.querySelector("#billing-tab-plans")).not.toBeNull();
    });
    await act(async () => {
      (container!.querySelector("#billing-tab-plans") as HTMLButtonElement).click();
    });

    // Lower tier says "Switch to Starter" (never "Upgrade to Starter"), current is disabled, higher says "Upgrade to Scale"
    expect(container!.textContent).toContain("Switch to Starter");
    expect(container!.textContent).not.toContain("Upgrade to Starter");
    expect(container!.textContent).toContain("Upgrade to Scale");
    expect(container!.textContent).toContain("Included on all paid plans:");

    const currentBtn = Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Current Plan",
    );
    expect(currentBtn?.disabled).toBe(true);

    // Toggling to Annual enables "Switch to Annual" on the current Growth tier
    const annualBtn = Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Annual",
    );
    await act(async () => {
      annualBtn!.click();
    });
    const switchAnnualBtn = Array.from(container!.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Switch to Annual",
    );
    expect(switchAnnualBtn).toBeDefined();
    expect(switchAnnualBtn?.disabled).toBe(false);

    // Clicking "Switch to Annual" calls /portal with planKey + priceKey (NOT /checkout)
    await act(async () => {
      switchAnnualBtn!.click();
    });
    const portalCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/orgs/current/billing/portal"),
    );
    expect(portalCall).toBeDefined();
    expect(JSON.parse(String(portalCall?.[1]?.body))).toEqual({
      returnPath: "/billing?tab=plans",
      planKey: "growth",
      priceKey: "annual",
      afterCompletionPath: "/billing?portal=updated",
    });
    const checkoutCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/orgs/current/billing/checkout"),
    );
    expect(checkoutCall).toBeUndefined();
  });

  it("points /domains to /settings#brand and disables hideCredifyBranding toggle with upgrade link on /settings when canHideCredifyBranding=false (F034 AC-8 + F041)", async () => {
    mockTenant = makeTenant("OWNER");
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/orgs/current/domains")) {
        return Promise.resolve(
          jsonResponse({ domains: [], activeProvider: "caddy", cnameTarget: "localhost" }),
        );
      }
      if (url.includes("/orgs/current/keys")) {
        return Promise.resolve(
          jsonResponse({
            organizationId: "org-1",
            slug: "acme-university",
            rootDidUri: "did:web:acme.example",
            pathDidUri: "did:web:localhost:org:acme-university",
            activeDidUri: "did:web:localhost:org:acme-university",
            pathDidDocumentUrl: "http://localhost:4000/api/public/org/acme-university/did.json",
            rootDidDocumentUrl: null,
            keys: [],
          }),
        );
      }
      if (url.includes("/orgs/current/endorsements")) {
        return Promise.resolve(jsonResponse({ items: [] }));
      }
      if (url.includes("/orgs/current/branding")) {
        return Promise.resolve(
          jsonResponse({
            branding: {
              logoUrl: null,
              brandPrimaryColor: null,
              faviconUrl: null,
              hideCredifyBranding: false,
              canHideCredifyBranding: false,
              issuerWebsiteUrl: null,
              portalSupportEmail: null,
              portalFooterText: null,
              linkedinOrganizationId: null,
            },
          }),
        );
      }
      if (url.includes("/orgs/current/email-config")) {
        return Promise.resolve(
          jsonResponse({
            config: {
              id: null,
              organizationId: "org-1",
              activeMode: "PLATFORM_DEFAULT",
              configuredMode: "PLATFORM_DEFAULT",
              verificationStatus: "UNVERIFIED",
              fromName: null,
              fromAddress: null,
              replyTo: null,
              smtpHost: null,
              smtpPort: null,
              smtpSecure: false,
              smtpUsername: null,
              hasSmtpPassword: false,
              sesDomain: null,
              sesRegion: null,
              dkimRecords: [],
              sesDkimAvailable: false,
              verifiedAt: null,
              lastTestedAt: null,
              lastError: null,
              updatedAt: null,
            },
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    await renderUI(<DomainsPage />, true);
    await vi.waitFor(() => {
      expect(container!.querySelector('a[href="/settings#brand"]')).not.toBeNull();
    });

    await renderUI(<SettingsPage />, true);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Upgrade Required");
    });
    expect(container!.textContent).toContain("Upgrade on Billing");
    const hideBox = Array.from(container!.querySelectorAll("label"))
      .find((lbl) => lbl.textContent?.includes("Powered by Credify"))
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(hideBox).not.toBeNull();
    expect(hideBox?.disabled).toBe(true);
  });

  it("blocks MEMBER/VIEWER from fetching /orgs/current/billing on /billing", async () => {
    mockTenant = makeTenant("MEMBER");
    const fetchMock = vi.fn();
    globalThis.fetch = fetchMock;

    await renderUI(<BillingPage />, false);
    expect(container!.textContent).toContain("Administrator access required");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gates useOrgMembers for VIEWER on /team while still loading Workspace Members", async () => {
    mockTenant = makeTenant("VIEWER");
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse([]));
    globalThis.fetch = fetchMock;

    await renderUI(<TeamPage />, false);
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/workspaces/current/members");
    expect(container!.textContent).toContain("Organization directory restricted");
  });

  it("renders live F009 /domains and F010 /batch surfaces without placeholder EmptyStates", async () => {
    mockTenant = makeTenant("OWNER");
    globalThis.fetch = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/orgs/current/domains")) {
        return Promise.resolve(
          jsonResponse({ domains: [], activeProvider: "caddy", cnameTarget: "localhost" }),
        );
      }
      if (url.includes("/orgs/current/branding")) {
        return Promise.resolve(
          jsonResponse({
            branding: {
              logoUrl: null,
              brandPrimaryColor: null,
              faviconUrl: null,
              hideCredifyBranding: false,
              issuerWebsiteUrl: null,
              portalSupportEmail: null,
              portalFooterText: null,
            },
          }),
        );
      }
      if (url.includes("/orgs/current/email-config")) {
        return Promise.resolve(
          jsonResponse({
            config: {
              id: null,
              organizationId: "org-1",
              activeMode: "PLATFORM_DEFAULT",
              configuredMode: "PLATFORM_DEFAULT",
              verificationStatus: "UNVERIFIED",
              fromName: null,
              fromAddress: null,
              replyTo: null,
              smtpHost: null,
              smtpPort: null,
              smtpSecure: false,
              smtpUsername: null,
              hasSmtpPassword: false,
              sesDomain: null,
              sesRegion: null,
              dkimRecords: [],
              sesDkimAvailable: false,
              verifiedAt: null,
              lastTestedAt: null,
              lastError: null,
              updatedAt: null,
            },
          }),
        );
      }
      if (url.includes("/achievements") || url.includes("/designs")) {
        return Promise.resolve(jsonResponse({ items: [] }));
      }
      if (url.includes("/batches")) {
        return Promise.resolve(jsonResponse({ items: [], total: 0, page: 1, limit: 10 }));
      }
      return Promise.resolve(jsonResponse({}));
    });

    await renderUI(
      <div>
        <BatchStudioPage />
        <DomainsPage />
      </div>,
    );

    expect(container!.textContent).toContain("Batch Studio");
    expect(container!.textContent).toContain("Domains & White-Label Delivery");
  });

  it("renders F022 /jobs Activity Center with role-gated actions and SWR fallback when stream fails", async () => {
    const sampleJob = {
      id: "job-ui-1",
      organizationId: "org-1",
      workspaceId: "ws-1",
      type: "BATCH_ISSUANCE",
      status: "PARTIAL_FAILURE",
      isTest: false,
      resourceType: "batch",
      resourceId: "batch-ui-1",
      title: "Spring Cohort Batch",
      progressCurrent: 4,
      progressTotal: 5,
      failedCount: 1,
      attemptCount: 1,
      temporalWorkflowId: "issue-batch-v4:batch-ui-1",
      createdByUserId: "user-1",
      errorSummary: "1 row failed validation.",
      metadataJson: null,
      cancelRequestedAt: null,
      startedAt: "2026-12-01T10:00:00.000Z",
      finishedAt: "2026-12-01T10:01:00.000Z",
      createdAt: "2026-12-01T10:00:00.000Z",
      updatedAt: "2026-12-01T10:01:00.000Z",
    };

    const makeFetchMock = () =>
      vi.fn().mockImplementation((url: string) => {
        if (url.includes("/jobs/stream")) {
          return Promise.resolve(new Response(null, { status: 503 }));
        }
        if (url.includes("/jobs/job-ui-1")) {
          return Promise.resolve(
            jsonResponse({
              ...sampleJob,
              events: [
                {
                  id: "ev-1",
                  jobId: "job-ui-1",
                  step: "queued",
                  status: "info",
                  message: "Batch queued.",
                  detailJson: null,
                  createdAt: "2026-12-01T10:00:00.000Z",
                },
              ],
            }),
          );
        }
        return Promise.resolve(jsonResponse({ items: [sampleJob], total: 1, page: 1, limit: 20 }));
      });

    // OWNER sees Retry + Errors CSV
    mockTenant = makeTenant("OWNER");
    globalThis.fetch = makeFetchMock();
    await renderUI(<JobsPage />);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Spring Cohort Batch");
    });
    expect(container!.textContent).toContain("Retry");
    expect(container!.textContent).toContain("Errors CSV");
    const timelineBtn = container!.querySelector(
      'button[aria-label="Timeline for Spring Cohort Batch"]',
    );
    expect(timelineBtn).not.toBeNull();
    expect(timelineBtn?.textContent).toContain("Timeline");

    // VIEWER sees job and Errors CSV, but NOT Retry
    mockTenant = makeTenant("VIEWER");
    globalThis.fetch = makeFetchMock();
    await renderUI(<JobsPage />);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Spring Cohort Batch");
    });
    expect(container!.textContent).not.toContain("Retry");
    expect(container!.textContent).toContain("Errors CSV");
  });

  it("renders F023 /audit-logs for OWNER and guards MEMBER with Administrator access required", async () => {
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.includes("/orgs/current/audit-logs")) {
        return Promise.resolve(
          jsonResponse({
            items: [
              {
                id: "audit-ui-1",
                organizationId: "org-1",
                workspaceId: null,
                actorType: "USER",
                actorId: "user-1",
                actorLabel: "user:user-1",
                actorName: "Ada Lovelace",
                action: "org_key.rotated",
                resourceType: "organization_key",
                resourceId: "key-1",
                metadataJson: { keyFragment: "key-2026" },
                ipHash: "deadbeef",
                requestId: "req-1",
                traceId: "trace-1",
                createdAt: "2026-12-01T10:00:00.000Z",
              },
            ],
            total: 1,
            page: 1,
            limit: 25,
          }),
        );
      }
      return Promise.resolve(jsonResponse({ items: [] }));
    });

    mockTenant = makeTenant("OWNER");
    globalThis.fetch = fetchMock;
    await renderUI(<AuditLogsPage />);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("org_key.rotated");
    });
    expect(container!.textContent).toContain("Audit Trail");
    expect(container!.textContent).toContain("GDPR / Privacy (DSAR)");
    expect(container!.textContent).toContain("Ada Lovelace");
    const actorCellContainer = Array.from(container!.querySelectorAll("td > div")).find((div) =>
      div.textContent?.includes("Ada Lovelace"),
    );
    expect(actorCellContainer?.className).toContain("items-start");

    mockTenant = makeTenant("MEMBER");
    const memberFetch = vi.fn();
    globalThis.fetch = memberFetch;
    await renderUI(<AuditLogsPage />);
    expect(container!.textContent).toContain("Administrator access required");
    expect(memberFetch).not.toHaveBeenCalled();
  });
});
