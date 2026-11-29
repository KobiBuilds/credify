import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, VariableContextComponent } from "@credify/react-shared";
import type { TenantContextValue } from "../../../../context/tenant-context";

const mockReplace = vi.fn();
const mockSearchParams = new URLSearchParams(
  "client_id=mcp_cid_test&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&response_type=code&code_challenge=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&code_challenge_method=S256",
);

vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ replace: mockReplace, push: vi.fn() }),
  usePathname: () => "/oauth/authorize",
}));

const mockTenant: TenantContextValue = {
  user: {
    id: "user-1",
    email: "owner@acme.edu",
    name: "Owner",
    avatarUrl: null,
    emailVerifiedAt: null,
    createdAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
  },
  organizations: [],
  activeOrg: {
    id: "org-1",
    name: "Acme",
    slug: "acme",
    logoUrl: null,
    role: "OWNER",
    workspaces: [{ id: "ws-1", name: "Default", slug: "default", isDefault: true, role: "OWNER" }],
  },
  activeWorkspace: {
    id: "ws-1",
    name: "Default",
    slug: "default",
    isDefault: true,
    role: "OWNER",
  },
  setActiveOrgId: vi.fn(),
  setActiveWorkspaceId: vi.fn(),
  refreshSession: vi.fn().mockResolvedValue(undefined),
};

vi.mock("../../../../context/tenant-context", () => ({
  useTenant: () => mockTenant,
}));

import OAuthAuthorizePage from "./page";
import ApiKeysPage from "../../../(dashboard)/api-keys/page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("F013 OAuth 2.1 Consent & Connected AI Agents UI", () => {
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

  function renderUI(ui: ReactNode) {
    return act(async () => {
      root!.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <VariableContextComponent
            mainUrl="http://localhost:3000"
            frontendUrl="http://localhost:3000"
            apiBaseUrl="http://localhost:4000/api"
            billingEnabled={false}
            selfHosted={true}
            disableRegistration={false}
            genericOauthEnabled={false}
            oauthDisplayName="SSO"
            storageProvider="local"
            version="0.1.0"
          >
            <ToastProvider>{ui}</ToastProvider>
          </VariableContextComponent>
        </SWRConfig>,
      );
    });
  }

  it("redirects unauthenticated users from /oauth/authorize to /login?returnTo=...", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/auth/me")) {
        return jsonResponse({ message: "Unauthorized" }, 401);
      }
      return jsonResponse({});
    });

    await renderUI(<OAuthAuthorizePage />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(mockReplace).toHaveBeenCalledTimes(1);
    const target = mockReplace.mock.calls[0][0] as string;
    expect(target.startsWith("/login?returnTo=")).toBe(true);
    expect(decodeURIComponent(target.slice("/login?returnTo=".length))).toContain(
      "/oauth/authorize?client_id=mcp_cid_test",
    );
  });

  it("renders Connected AI Agents (MCP) card and active OAuth grants on /api-keys", async () => {
    globalThis.fetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes("/api-keys")) {
        return jsonResponse({ items: [] });
      }
      if (url.includes("/mcp/grants")) {
        return jsonResponse({
          items: [
            {
              id: "tok-1",
              familyId: "11111111-1111-4111-8111-111111111111",
              clientId: "mcp_cid_test",
              clientName: "Claude Desktop",
              clientUri: "https://claude.ai",
              organizationId: "org-1",
              workspaceId: "ws-1",
              userId: "user-1",
              userEmail: "owner@acme.edu",
              mode: "TEST",
              scopes: ["credentials:read", "templates:read"],
              accessTokenPrefix: "cred_mcp_test_1234",
              lastUsedAt: null,
              accessExpiresAt: "2026-12-01T00:00:00.000Z",
              refreshExpiresAt: "2026-12-30T00:00:00.000Z",
              createdAt: "2026-11-29T00:00:00.000Z",
            },
          ],
        });
      }
      return jsonResponse({});
    });

    await renderUI(<ApiKeysPage />);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });

    expect(container!.textContent).toContain("Connected AI Agents (MCP)");
    expect(container!.textContent).toContain("Claude Desktop");
    expect(container!.textContent).toContain("cred_mcp_test_1234");
  });
});
