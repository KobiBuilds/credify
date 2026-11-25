import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  VariableContextComponent,
  apiFetch,
  type AuthMeResponseDto,
} from "@credify/react-shared";

const { replaceMock } = vi.hoisted(() => ({
  replaceMock: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: replaceMock, push: vi.fn() }),
  usePathname: () => "/team",
  useSearchParams: () => new URLSearchParams(""),
}));

import {
  ACTIVE_ORG_STORAGE_KEY,
  TenantProvider,
  useTenant,
  type TenantContextValue,
} from "./tenant-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const SAMPLE_ME: AuthMeResponseDto = {
  user: {
    id: "u1",
    email: "alice@acme.edu",
    name: "Alice",
    avatarUrl: null,
    emailVerifiedAt: null,
    createdAt: "2026-11-25T00:00:00.000Z",
    updatedAt: "2026-11-25T00:00:00.000Z",
  },
  organizations: [
    {
      id: "org-1",
      name: "Acme One",
      slug: "acme-one",
      logoUrl: null,
      role: "OWNER",
      workspaces: [
        { id: "ws-1a", name: "Default", slug: "default", isDefault: true, role: "OWNER" },
        { id: "ws-1b", name: "Engineering", slug: "engineering", isDefault: false, role: "OWNER" },
      ],
    },
    {
      id: "org-2",
      name: "Acme Two",
      slug: "acme-two",
      logoUrl: null,
      role: "VIEWER",
      workspaces: [
        { id: "ws-2a", name: "Main", slug: "main", isDefault: true, role: "VIEWER" },
      ],
    },
  ],
};

describe("TenantProvider", () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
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

  function renderWithProviders(ui: React.ReactNode) {
    return act(async () => {
      root!.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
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
            version="0.1.0"
          >
            {ui}
          </VariableContextComponent>
        </SWRConfig>,
      );
    });
  }

  it("redirects unauthenticated 401 users to /login?returnTo=/team", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(401, { message: "Unauthorized" }));

    await renderWithProviders(
      <TenantProvider>
        <div>Dashboard</div>
      </TenantProvider>,
    );

    await vi.waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/login?returnTo=%2Fteam");
    });
  });

  it("redirects authenticated 0-org users to /onboarding", async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      jsonResponse(200, { ...SAMPLE_ME, organizations: [] }),
    );

    await renderWithProviders(
      <TenantProvider>
        <div>Dashboard</div>
      </TenantProvider>,
    );

    await vi.waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith("/onboarding");
    });
  });

  it("preserves activeOrg on permission 403 when still a member, and switches cleanly if org membership was removed", async () => {
    window.localStorage.setItem(ACTIVE_ORG_STORAGE_KEY, "org-2");

    let currentMe: AuthMeResponseDto = SAMPLE_ME;
    let meCalls = 0;

    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/me")) {
        meCalls += 1;
        return jsonResponse(200, currentMe);
      }
      return jsonResponse(403, { message: "Forbidden" });
    });

    let ctx!: TenantContextValue;
    function Probe() {
      ctx = useTenant();
      return <span data-testid="active-org">{ctx.activeOrg.id}</span>;
    }

    await renderWithProviders(
      <TenantProvider>
        <Probe />
      </TenantProvider>,
    );

    await vi.waitFor(() => {
      expect(ctx?.activeOrg.id).toBe("org-2");
    });

    // Permission 403 while still a member of org-2 -> must NOT reset to org-1
    await act(async () => {
      await expect(apiFetch("/orgs/current/billing", { orgId: "org-2" })).rejects.toMatchObject({
        statusCode: 403,
      });
      await vi.waitFor(() => {
        expect(meCalls).toBeGreaterThanOrEqual(2);
      });
    });
    expect(ctx.activeOrg.id).toBe("org-2");

    // Now remove org-2 from membership -> 403 must switch cleanly to remaining org-1
    currentMe = { ...SAMPLE_ME, organizations: [SAMPLE_ME.organizations[0]!] };
    await act(async () => {
      await expect(apiFetch("/orgs/current", { orgId: "org-2" })).rejects.toMatchObject({
        statusCode: 403,
      });
      await vi.waitFor(() => {
        expect(ctx.activeOrg.id).toBe("org-1");
      });
    });
  });
});
