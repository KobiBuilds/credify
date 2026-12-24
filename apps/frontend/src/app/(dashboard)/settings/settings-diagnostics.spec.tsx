// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, VariableContextComponent } from "@credify/react-shared";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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
      role: "OWNER",
      workspaces: [{ id: "ws_1", name: "Main", slug: "main", isDefault: true, role: "OWNER" }],
    },
    activeWorkspace: { id: "ws_1", name: "Main", slug: "main", isDefault: true, role: "OWNER" },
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

describe("SettingsPage RuntimeStatusCard Gating (F037 AC-2)", () => {
  let root: Root | null = null;
  let container: HTMLDivElement | null = null;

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

  function renderWithFlag(showRuntimeDiagnostics: boolean) {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => {
      root?.render(
        <VariableContextComponent
          mainUrl="http://localhost:3000"
          frontendUrl="http://localhost:3000"
          apiBaseUrl="http://localhost:4000/api"
          billingEnabled={!showRuntimeDiagnostics}
          selfHosted={showRuntimeDiagnostics}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="1.0.0"
          supportUrl={null}
          supportEmail={null}
          turnstileSiteKey={null}
          marketingUrl="http://localhost:3000/register"
          showRuntimeDiagnostics={showRuntimeDiagnostics}
        >
          <ToastProvider>
            <SettingsPage />
          </ToastProvider>
        </VariableContextComponent>,
      );
    });
  }

  it("renders RuntimeStatusCard when showRuntimeDiagnostics is true", () => {
    renderWithFlag(true);
    expect(container?.textContent).toContain("Runtime Diagnostics");
    expect(container?.textContent).toContain("Injected dynamically via SSR VariableContext");
  });

  it("hides RuntimeStatusCard when showRuntimeDiagnostics is false", () => {
    renderWithFlag(false);
    expect(container?.textContent).not.toContain("Runtime Diagnostics");
    expect(container?.textContent).not.toContain("Injected dynamically via SSR VariableContext");
  });
});
