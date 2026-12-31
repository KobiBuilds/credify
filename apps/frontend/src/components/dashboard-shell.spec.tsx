// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VariableContextComponent } from "@credify/react-shared";

let mockedPathname = "/jobs";

vi.mock("next/navigation", () => ({
  usePathname: () => mockedPathname,
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
}));

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: ReactNode;
    [key: string]: unknown;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

let mockedEmailVerifiedAt: string | null = "2026-12-01T00:00:00.000Z";
let mockedOrgRole: string = "OWNER";
let mockedWorkspaceName: string = "Main";

vi.mock("../context/tenant-context", () => ({
  persistActiveTenantSelection: vi.fn(),
  useTenant: () => ({
    user: {
      id: "u-1",
      name: "Operator",
      email: "ops@example.com",
      emailVerifiedAt: mockedEmailVerifiedAt,
    },
    organizations: [
      {
        id: "org-1",
        name: "Acme Org",
        slug: "acme",
        role: mockedOrgRole,
        workspaces: [{ id: "ws-1", name: mockedWorkspaceName, slug: "main", isDefault: true }],
      },
    ],
    activeOrg: {
      id: "org-1",
      name: "Acme Org",
      slug: "acme",
      role: mockedOrgRole,
      workspaces: [{ id: "ws-1", name: mockedWorkspaceName, slug: "main", isDefault: true }],
    },
    activeWorkspace: {
      id: "ws-1",
      name: mockedWorkspaceName,
      slug: "main",
      isDefault: true,
      role: mockedOrgRole,
    },
    setActiveOrgId: vi.fn(),
    setActiveWorkspaceId: vi.fn(),
    refreshSession: vi.fn(),
  }),
}));

import { DashboardShell } from "./dashboard-shell";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("DashboardShell support link & verification banner (F029 AC-6, F036 AC-3)", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  const originalFetch = globalThis.fetch;

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    delete window.__CREDIFY_VARS__;
    mockedEmailVerifiedAt = "2026-12-01T00:00:00.000Z";
    mockedOrgRole = "OWNER";
    mockedWorkspaceName = "Main";
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  async function renderShell(support?: {
    supportUrl?: string | null;
    supportEmail?: string | null;
  }) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root!.render(
        <VariableContextComponent
          mainUrl="http://localhost:3000"
          frontendUrl="http://localhost:3000"
          apiBaseUrl="http://localhost:4000/api"
          billingEnabled={false}
          selfHosted={true}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="0.5.2"
          supportUrl={support?.supportUrl ?? null}
          supportEmail={support?.supportEmail ?? null}
        >
          <DashboardShell>
            <div>Main Content</div>
          </DashboardShell>
        </VariableContextComponent>,
      );
    });

    return container;
  }

  it("renders nothing when neither supportUrl nor supportEmail is configured", async () => {
    const el = await renderShell();
    const links = Array.from(el.querySelectorAll("a")).filter((a) =>
      a.textContent?.includes("Help & Support"),
    );
    expect(links).toHaveLength(0);
    expect(el.querySelector('[data-testid="unverified-email-banner"]')).toBeNull();
  });

  it("renders Help & Support external link with rel=noopener noreferrer when supportUrl is configured (taking precedence over supportEmail)", async () => {
    const el = await renderShell({
      supportUrl: "https://support.example.com/tickets",
      supportEmail: "help@example.com",
    });
    const link = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Help & Support"),
    );
    expect(link).toBeDefined();
    expect(link!.getAttribute("href")).toBe("https://support.example.com/tickets");
    expect(link!.getAttribute("target")).toBe("_blank");
    expect(link!.getAttribute("rel")).toBe("noopener noreferrer");
  });

  it("renders direct mailto: Help & Support link when only supportEmail is configured", async () => {
    const el = await renderShell({
      supportUrl: null,
      supportEmail: "help@example.com",
    });
    const link = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Help & Support"),
    );
    expect(link).toBeDefined();
    expect(link!.getAttribute("href")).toBe("mailto:help@example.com");
    expect(link!.getAttribute("target")).toBeNull();
  });

  it("renders nothing when supportUrl and supportEmail contain unsafe schemes or mailto injection", async () => {
    const el = await renderShell({
      supportUrl: "javascript:alert(1)",
      supportEmail: "help@example.com?cc=evil@example.com",
    });
    const links = Array.from(el.querySelectorAll("a")).filter((a) =>
      a.textContent?.includes("Help & Support"),
    );
    expect(links).toHaveLength(0);
  });

  it("renders F030 Credentials, Designs, and Issued sidebar routes without legacy /templates", async () => {
    const el = await renderShell();
    const hrefs = Array.from(el.querySelectorAll("a")).map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/credentials");
    expect(hrefs).toContain("/designs");
    expect(hrefs).toContain("/issued");
    expect(hrefs).not.toContain("/templates");
  });

  it("renders non-blocking verification banner with 1-click resend when user.emailVerifiedAt is null (F036 AC-3)", async () => {
    mockedEmailVerifiedAt = null;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ sent: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const el = await renderShell();
    const banner = el.querySelector('[data-testid="unverified-email-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain("Verify your email address (ops@example.com)");

    const resendBtn = el.querySelector(
      '[data-testid="resend-verification-button"]',
    ) as HTMLButtonElement | null;
    expect(resendBtn).not.toBeNull();

    await act(async () => {
      resendBtn!.click();
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:4000/api/auth/resend-verification",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("highlights /integrations via exact match without double-highlighting on /integrations/lms (F037 AC-4)", async () => {
    mockedEmailVerifiedAt = "2026-12-01T00:00:00.000Z";
    mockedPathname = "/integrations/lms";

    const lmsEl = await renderShell();
    const integrationsLinkOnLms = lmsEl.querySelector('a[href="/integrations"]');
    const lmsLinkOnLms = lmsEl.querySelector('a[href="/integrations/lms"]');
    expect(integrationsLinkOnLms).not.toBeNull();
    expect(lmsLinkOnLms).not.toBeNull();
    expect(integrationsLinkOnLms?.getAttribute("aria-current")).toBeNull();
    expect(lmsLinkOnLms?.getAttribute("aria-current")).toBe("page");

    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;

    mockedPathname = "/integrations";
    const hubEl = await renderShell();
    expect(hubEl.querySelector('a[href="/integrations"]')?.getAttribute("aria-current")).toBe(
      "page",
    );
    expect(
      hubEl.querySelector('a[href="/integrations/lms"]')?.getAttribute("aria-current"),
    ).toBeNull();

    mockedPathname = "/jobs";
  });

  it("renders AccountMenu pill in the sticky top header bar instead of ThemeToggle/Sign out at the sidebar bottom", async () => {
    const el = await renderShell();
    const topBar = el.querySelector('header[data-testid="dashboard-top-bar"]');
    const sidebar = el.querySelector("aside");

    expect(topBar).not.toBeNull();
    expect(topBar?.className).toContain("sticky");
    expect(topBar?.className).toContain("top-0");

    expect(sidebar).not.toBeNull();
    expect(sidebar?.className).toContain("sticky");
    expect(sidebar?.className).toContain("h-screen");

    // Sidebar must never contain ThemeToggle or Sign out
    expect(sidebar?.querySelector('[aria-label="Theme preference"]')).toBeNull();
    expect(sidebar?.querySelector('button[aria-label="Sign out"]')).toBeNull();

    // Top bar holds the compact AccountMenu pill trigger; popover stays closed initially
    const trigger = topBar?.querySelector(
      'button[data-testid="account-menu-trigger"]',
    ) as HTMLButtonElement | null;
    expect(trigger).not.toBeNull();
    expect(trigger?.getAttribute("aria-expanded")).toBe("false");
    expect(el.querySelector('[data-testid="account-menu-panel"]')).toBeNull();

    // Opening the AccountMenu reveals identity header, /account links, ThemeToggle, and Sign out inside the top bar
    await act(async () => {
      trigger!.click();
    });
    expect(trigger?.getAttribute("aria-expanded")).toBe("true");
    const panel = topBar?.querySelector('[data-testid="account-menu-panel"]');
    expect(panel).not.toBeNull();
    expect(panel?.querySelector('a[href="/account"]')).not.toBeNull();
    expect(panel?.querySelector('a[href="/account?tab=security"]')).not.toBeNull();
    expect(panel?.querySelector('a[href="/account?tab=sessions"]')).not.toBeNull();
    expect(panel?.querySelector('[aria-label="Theme preference"]')).not.toBeNull();
    expect(panel?.querySelector('button[aria-label="Sign out"]')).not.toBeNull();
    expect(el.querySelectorAll('[aria-label="Theme preference"]')).toHaveLength(1);
    expect(el.querySelectorAll('button[aria-label="Sign out"]')).toHaveLength(1);
  });

  it("renders flat 3-section sidebar IA (Issuance, Organization, Developers) without collapsed Advanced Settings and marks active route", async () => {
    mockedPathname = "/jobs";
    const el = await renderShell();
    expect(el.querySelector('button[data-testid="sidebar-advanced-toggle"]')).toBeNull();

    // All three sections and key navigation links are directly accessible
    const navText = el.querySelector('nav[aria-label="Main navigation"]')?.textContent ?? "";
    expect(navText).toContain("Issuance");
    expect(navText).toContain("Organization");
    expect(navText).toContain("Developers");
    expect(el.querySelector('a[href="/"]')).not.toBeNull();
    expect(el.querySelector('a[href="/jobs"]')).not.toBeNull();
    expect(el.querySelector('a[href="/domains"]')).not.toBeNull();
    expect(el.querySelector('a[href="/integrations"]')).not.toBeNull();
    expect(el.querySelector('a[href="/integrations/lms"]')).not.toBeNull();
    expect(el.querySelector('a[href="/webhooks"]')).not.toBeNull();
    expect(el.querySelector('a[href="/api-keys"]')).not.toBeNull();
    expect(el.querySelector('a[href="/team"]')).not.toBeNull();
    expect(el.querySelector('a[href="/audit-logs"]')).not.toBeNull();
    expect(el.querySelector('a[href="/billing"]')).not.toBeNull();
    expect(el.querySelector('a[href="/settings"]')).not.toBeNull();

    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;

    mockedPathname = "/audit-logs";
    const advEl = await renderShell();
    expect(advEl.querySelector('a[href="/audit-logs"]')?.getAttribute("aria-current")).toBe("page");

    mockedPathname = "/jobs";
  });

  it("auto-collapses desktop sidebar into slim w-14 Focus Mode on /designs/[id] with max-w-none main, preserves accessible nav links, and toggles cleanly (F044 AC-5)", async () => {
    mockedPathname = "/designs/dsn_01test";
    const el = await renderShell();

    const aside = el.querySelector("aside");
    const main = el.querySelector("main");
    expect(aside?.className).toContain("w-14");
    expect(main?.className).toContain("max-w-none");
    // Accessible nav links stay mounted even in Focus Mode
    expect(
      el.querySelector('nav[aria-label="Main navigation"] a[href="/designs"]')?.textContent,
    ).toContain("Designs");
    // Org/Workspace pickers hidden while collapsed
    expect(el.querySelector('select[aria-label="Active organization"]')).toBeNull();

    // Toggling focus expands the sidebar back to w-72
    const toggleBtn = el.querySelector(
      'button[data-testid="sidebar-focus-toggle"]',
    ) as HTMLButtonElement | null;
    expect(toggleBtn).not.toBeNull();
    await act(async () => {
      toggleBtn!.click();
    });
    expect(el.querySelector("aside")?.className).toContain("w-72");
    expect(el.querySelector('select[aria-label="Active organization"]')).not.toBeNull();

    mockedPathname = "/jobs";
  });

  it("opens ⌘K Command Palette, hides admin routes for non-admins, and suppresses ⌘K while another <dialog open> is active (F045 AC-4)", async () => {
    mockedOrgRole = "MEMBER";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const el = await renderShell();
    // Closed palette makes zero lazy SWR calls
    expect(fetchMock).not.toHaveBeenCalled();

    // Another open modal dialog suppresses Cmd+K
    const blockerDialog = document.createElement("dialog");
    blockerDialog.setAttribute("open", "");
    document.body.appendChild(blockerDialog);

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
      );
    });
    const paletteDialogEl = el
      .querySelector('[data-testid="command-palette-dialog"]')
      ?.closest("dialog");
    expect(paletteDialogEl?.hasAttribute("open")).toBe(false);

    blockerDialog.remove();

    // Now Cmd+K opens palette and hides /billing & /audit-logs for MEMBER
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
      );
    });
    expect(paletteDialogEl?.hasAttribute("open")).toBe(true);
    const listText = paletteDialogEl?.textContent ?? "";
    expect(listText).toContain("Analytics");
    expect(listText).not.toContain("Billing");
    expect(listText).not.toContain("Audit Logs");
  });

  it("hides /api-keys and /webhooks for VIEWER in both sidebar and CommandPalette, deduplicates Default workspace label, hides focus toggle wrapper on mobile, and closes CommandPalette on first Escape (QA-004, QA-005, QA-015, QA-019)", async () => {
    mockedOrgRole = "VIEWER";
    mockedWorkspaceName = "Default";
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ items: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const el = await renderShell();

    // Desktop sidebar preserves h-screen and enables internal overflow-hidden + scrollable nav
    const aside = el.querySelector("aside");
    expect(aside?.className).toContain("h-screen");
    expect(aside?.className).toContain("overflow-hidden");

    // Focus toggle button is wrapped in hidden lg:inline-flex so Button's inline-flex never overrides mobile hiding
    const focusWrapper = el.querySelector('[data-testid="sidebar-focus-toggle-wrapper"]');
    expect(focusWrapper?.className).toContain("hidden");
    expect(focusWrapper?.className).toContain("lg:inline-flex");
    const focusBtn = el.querySelector('[data-testid="sidebar-focus-toggle"]');
    expect(focusBtn?.className).not.toContain("hidden");

    // Default workspace named "Default" must not render "Default (Default)"
    const wsSelect = el.querySelector(
      'select[aria-label="Active workspace"]',
    ) as HTMLSelectElement | null;
    expect(wsSelect?.options[0]?.textContent).toBe("Default");

    // VIEWER hides /api-keys, /webhooks, /billing, and /audit-logs while keeping /jobs and /team
    const navHrefs = Array.from(el.querySelectorAll('nav[aria-label="Main navigation"] a')).map(
      (a) => a.getAttribute("href"),
    );
    expect(navHrefs).not.toContain("/api-keys");
    expect(navHrefs).not.toContain("/webhooks");
    expect(navHrefs).not.toContain("/billing");
    expect(navHrefs).not.toContain("/audit-logs");
    expect(navHrefs).toContain("/jobs");
    expect(navHrefs).toContain("/team");

    // Open CommandPalette -> VIEWER also excludes API Keys & Webhooks
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", metaKey: true, bubbles: true }),
      );
    });
    const paletteDialogEl = el
      .querySelector('[data-testid="command-palette-dialog"]')
      ?.closest("dialog");
    expect(paletteDialogEl?.hasAttribute("open")).toBe(true);
    expect(paletteDialogEl?.textContent).not.toContain("API Keys");
    expect(paletteDialogEl?.textContent).not.toContain("Webhooks");

    // Search input uses type="text" and closes immediately on first Escape even with non-empty/no-match query
    const input = el.querySelector(
      'input[data-testid="command-palette-input"]',
    ) as HTMLInputElement | null;
    expect(input?.type).toBe("text");

    const nativeValueSetter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set;
    await act(async () => {
      nativeValueSetter?.call(input, "zzzz-no-matches");
      input!.dispatchEvent(new Event("input", { bubbles: true }));
    });

    await act(async () => {
      input!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
      );
    });
    expect(paletteDialogEl?.hasAttribute("open")).toBe(false);
  });
});
