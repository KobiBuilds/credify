// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, VariableContextComponent } from "@credify/react-shared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let mockSearchParams = new URLSearchParams();
const mockRouterReplace = vi.fn((href: string) => {
  const idx = href.indexOf("?");
  mockSearchParams = idx >= 0 ? new URLSearchParams(href.slice(idx + 1)) : new URLSearchParams();
});

let mockOrgRole: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER" = "OWNER";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: mockRouterReplace }),
  useSearchParams: () => mockSearchParams,
}));

vi.mock("../../../context/tenant-context", () => ({
  useTenant: () => ({
    user: {
      id: "usr_1",
      name: "Owner",
      email: "owner@acme.edu",
      emailVerifiedAt: "2026-12-01T00:00:00.000Z",
    },
    organizations: [],
    activeOrg: {
      id: "org_1",
      name: "Acme Org",
      slug: "acme",
      logoUrl: null,
      role: mockOrgRole,
      workspaces: [{ id: "ws_1", name: "Main", slug: "main", isDefault: true, role: mockOrgRole }],
    },
    activeWorkspace: {
      id: "ws_1",
      name: "Main",
      slug: "main",
      isDefault: true,
      role: mockOrgRole,
    },
    setActiveOrgId: vi.fn(),
    setActiveWorkspaceId: vi.fn(),
    refreshSession: vi.fn(),
  }),
}));

vi.mock("../../../components/signing-keys-section", () => ({
  SigningKeysSection: () => <div data-testid="mock-signing-keys" />,
}));

vi.mock("../../../components/endorsements-settings-section", () => ({
  EndorsementsSettingsSection: () => <div data-testid="mock-endorsements" />,
}));

vi.mock("@credify/react-shared", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@credify/react-shared")>();
  return {
    ...actual,
    useOrgBranding: () => ({ data: undefined, mutate: vi.fn() }),
  };
});

import SettingsPage from "./page";

describe("SettingsPage 5-Tab Navigation, RBAC & RuntimeStatusCard Gating", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

  afterEach(async () => {
    mockSearchParams = new URLSearchParams();
    mockRouterReplace.mockClear();
    mockOrgRole = "OWNER";
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  function renderSettings(options: {
    showRuntimeDiagnostics: boolean;
    tab?: string;
    role?: "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";
  }) {
    mockOrgRole = options.role ?? "OWNER";
    mockSearchParams = options.tab
      ? new URLSearchParams({ tab: options.tab })
      : new URLSearchParams();
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <VariableContextComponent
          mainUrl="http://localhost:3000"
          frontendUrl="http://localhost:3000"
          apiBaseUrl="http://localhost:4000/api"
          billingEnabled={!options.showRuntimeDiagnostics}
          selfHosted={options.showRuntimeDiagnostics}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="1.0.0"
          supportUrl={null}
          supportEmail={null}
          turnstileSiteKey={null}
          marketingUrl="http://localhost:3000/register"
          showRuntimeDiagnostics={options.showRuntimeDiagnostics}
        >
          <ToastProvider>
            <SettingsPage />
          </ToastProvider>
        </VariableContextComponent>,
      );
    });
  }

  it("renders Diagnostics tab and RuntimeStatusCard when showRuntimeDiagnostics is true", () => {
    renderSettings({ showRuntimeDiagnostics: true, tab: "diagnostics" });
    expect(container?.querySelector('[data-testid="settings-tab-diagnostics"]')).not.toBeNull();
    expect(container?.textContent).toContain("Runtime Diagnostics");
    expect(container?.textContent).toContain("Loaded dynamically at server runtime");
  });

  it("hides Diagnostics tab and falls back to Brand Kit when showRuntimeDiagnostics is false", () => {
    renderSettings({ showRuntimeDiagnostics: false, tab: "diagnostics" });
    expect(container?.querySelector('[data-testid="settings-tab-diagnostics"]')).toBeNull();
    expect(container?.querySelector('[data-testid="settings-panel-brand"]')).not.toBeNull();
    expect(container?.textContent).not.toContain("Runtime Diagnostics");
  });

  it("hides Signing Keys tab for VIEWER and falls back to Brand Kit when deep-linked", () => {
    renderSettings({ showRuntimeDiagnostics: true, tab: "keys", role: "VIEWER" });
    expect(container?.querySelector('[data-testid="settings-tab-keys"]')).toBeNull();
    expect(container?.querySelector('[data-testid="settings-panel-brand"]')).not.toBeNull();
  });

  it("places Danger Zone inside Workspace tab for OWNER and updates URL query param on tab click", () => {
    renderSettings({ showRuntimeDiagnostics: true, tab: "workspace", role: "OWNER" });
    expect(container?.querySelector('[data-testid="settings-panel-workspace"]')).not.toBeNull();
    expect(container?.textContent).toContain("Danger Zone");

    const keysTab = container?.querySelector(
      '[data-testid="settings-tab-keys"]',
    ) as HTMLButtonElement | null;
    expect(keysTab).not.toBeNull();
    act(() => {
      keysTab?.click();
    });
    expect(mockRouterReplace).toHaveBeenCalledWith("/settings?tab=keys", { scroll: false });
  });

  it("falls back to Brand Kit when an unknown ?tab query value is supplied", () => {
    renderSettings({ showRuntimeDiagnostics: true, tab: "invalid_section", role: "OWNER" });
    expect(container?.querySelector('[data-testid="settings-panel-brand"]')).not.toBeNull();
    expect(
      container?.querySelector('[data-testid="settings-tab-brand"]')?.getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("supports ArrowRight, ArrowLeft, Home, and End keyboard navigation on the settings tablist", () => {
    renderSettings({ showRuntimeDiagnostics: true, tab: "brand", role: "OWNER" });
    const tablist = container?.querySelector('[role="tablist"]') as HTMLDivElement | null;
    expect(tablist).not.toBeNull();

    // ArrowRight from brand -> workspace
    act(() => {
      tablist?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/settings?tab=workspace", {
      scroll: false,
    });
    expect(document.activeElement?.id).toBe("settings-tab-workspace");

    // ArrowLeft from brand (activeTab still reads initial searchParams in this mock) wraps to diagnostics
    act(() => {
      tablist?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/settings?tab=diagnostics", {
      scroll: false,
    });
    expect(document.activeElement?.id).toBe("settings-tab-diagnostics");

    // End jumps to last visible tab (diagnostics)
    act(() => {
      tablist?.dispatchEvent(new KeyboardEvent("keydown", { key: "End", bubbles: true }));
    });
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/settings?tab=diagnostics", {
      scroll: false,
    });

    // Home jumps back to first tab (brand -> /settings)
    act(() => {
      tablist?.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
    });
    expect(mockRouterReplace).toHaveBeenLastCalledWith("/settings", { scroll: false });
    expect(document.activeElement?.id).toBe("settings-tab-brand");
  });
});
