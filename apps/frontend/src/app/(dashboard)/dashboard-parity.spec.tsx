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

  it("renders Self-Hosted · Unlimited with live usage and zero paywall CTAs when billingEnabled=false", async () => {
    mockTenant = makeTenant("OWNER");
    const summary: BillingSummaryDto = {
      billingEnabled: false,
      meteredOverageEnabled: false,
      mode: "self-hosted",
      planTier: "FREE",
      extraCredits: 0,
      hasBillingCustomer: false,
      hasActiveSubscription: false,
      billingPeriodStart: null,
      billingPeriodEnd: null,
      annualPeriodStart: null,
      annualPeriodEnd: null,
      limits: {
        credentials: null,
        annualCredentials: null,
        activeHostedCredentials: null,
        workspaces: null,
        members: null,
        templates: null,
      },
      usage: {
        credentials: 12,
        annualCredentials: 12,
        activeHostedCredentials: 10,
        workspaces: 3,
        members: 4,
        templates: 2,
      },
      availablePlans: [],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(summary));

    await renderUI(<BillingPage />, false);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Self-Hosted · Unlimited");
    });

    expect(container!.textContent).toContain("Unlimited");
    expect(container!.textContent).toContain("Active Hosted Credentials");
    expect(container!.textContent).toContain("Annual Issuance");
    expect(container!.textContent).not.toContain("Upgrade to Starter");
    expect(container!.textContent).not.toContain("Manage Subscription");
  });

  it("renders dynamic plan upgrade cards from availablePlans and Manage Subscription when billingEnabled=true", async () => {
    mockTenant = makeTenant("OWNER");
    const summary: BillingSummaryDto = {
      billingEnabled: true,
      meteredOverageEnabled: true,
      mode: "cloud",
      planTier: "FREE",
      extraCredits: 50,
      hasBillingCustomer: true,
      hasActiveSubscription: false,
      billingPeriodStart: "2026-11-01T00:00:00.000Z",
      billingPeriodEnd: "2026-12-01T00:00:00.000Z",
      annualPeriodStart: "2026-01-01T00:00:00.000Z",
      annualPeriodEnd: "2027-01-01T00:00:00.000Z",
      limits: {
        credentials: 300,
        annualCredentials: 1050,
        activeHostedCredentials: 1050,
        workspaces: 2,
        members: 5,
        templates: 5,
      },
      usage: {
        credentials: 42,
        annualCredentials: 120,
        activeHostedCredentials: 88,
        workspaces: 1,
        members: 2,
        templates: 1,
      },
      availablePlans: [
        {
          tier: "FREE",
          label: "Sandbox",
          summary: "Free evaluation plan.",
          limits: {
            credentials: 250,
            annualCredentials: 1000,
            activeHostedCredentials: 1000,
            workspaces: 2,
            members: 5,
            templates: 5,
          },
        },
        {
          tier: "STARTER",
          label: "Starter",
          summary: "Configured starter summary.",
          priceLabel: "Tier A",
          limits: {
            credentials: 2500,
            annualCredentials: 25000,
            activeHostedCredentials: 25000,
            workspaces: null,
            members: null,
            templates: null,
          },
        },
        {
          tier: "GROWTH",
          label: "Growth",
          summary: "Configured growth summary.",
          limits: {
            credentials: 15000,
            annualCredentials: 150000,
            activeHostedCredentials: 150000,
            workspaces: null,
            members: null,
            templates: null,
          },
        },
        {
          tier: "SCALE",
          label: "Enterprise Scale",
          summary: "Configured scale summary.",
          limits: {
            credentials: null,
            annualCredentials: null,
            activeHostedCredentials: null,
            workspaces: null,
            members: null,
            templates: null,
          },
        },
      ],
    };
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(summary));

    await renderUI(<BillingPage />, true);
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Burst Overage Protection Enabled");
    });
    expect(container!.textContent).toContain("Sandbox");
    expect(container!.textContent).toContain("Active Hosted Credentials");
    expect(container!.textContent).toContain("Annual Issuance");
    await vi.waitFor(() => {
      expect(container!.textContent).toContain("Upgrade to Starter");
    });

    expect(container!.textContent).toContain("Tier A");
    expect(container!.textContent).toContain("Upgrade to Growth");
    expect(container!.textContent).toContain("Upgrade to Enterprise Scale");
    expect(container!.textContent).toContain("Unlimited / period");
    expect(container!.textContent).toContain("Manage Subscription");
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
      if (url.includes("/v1/batches")) {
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

    mockTenant = makeTenant("MEMBER");
    const memberFetch = vi.fn();
    globalThis.fetch = memberFetch;
    await renderUI(<AuditLogsPage />);
    expect(container!.textContent).toContain("Administrator access required");
    expect(memberFetch).not.toHaveBeenCalled();
  });
});
