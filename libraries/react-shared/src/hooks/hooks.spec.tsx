import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VariableContextComponent } from "../context/variable-context.js";
import { useOrgMembers } from "./organizations.hooks.js";
import { useWorkspaceMembers } from "./workspaces.hooks.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

describe("SWR tenant hooks", () => {
  const originalFetch = globalThis.fetch;
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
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

  it("issues zero fetches when disabled (e.g. VIEWER on useOrgMembers) and isolates tenant headers", async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      return jsonResponse([
        {
          id: `${headers.get("x-credify-org")}:${headers.get("x-credify-workspace")}`,
          workspaceId: headers.get("x-credify-workspace"),
          userId: "user-1",
          role: null,
          effectiveRoleKey: "VIEWER",
          user: {
            id: "user-1",
            email: "viewer@acme.edu",
            name: "Viewer",
            avatarUrl: null,
            emailVerifiedAt: null,
            createdAt: "2026-11-25T00:00:00.000Z",
            updatedAt: "2026-11-25T00:00:00.000Z",
          },
          createdAt: "2026-11-25T00:00:00.000Z",
          updatedAt: "2026-11-25T00:00:00.000Z",
        },
      ]);
    });
    globalThis.fetch = fetchMock;

    let wsMembersResult: unknown;
    function Probe({ orgId, workspaceId }: { orgId: string; workspaceId: string }) {
      useOrgMembers(orgId, false);
      const wsMembers = useWorkspaceMembers(orgId, workspaceId);
      wsMembersResult = wsMembers.data;
      return null;
    }

    await act(async () => {
      root!.render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
          <VariableContextComponent
            mainUrl="https://certs.acme.edu"
            frontendUrl="https://certs.acme.edu"
            apiBaseUrl="https://certs.acme.edu/api"
            billingEnabled={false}
            selfHosted={true}
            genericOauthEnabled={false}
            oauthDisplayName="SSO"
            storageProvider="local"
            disableRegistration={false}
            version="0.1.0"
          >
            <Probe orgId="org-a" workspaceId="ws-1" />
          </VariableContextComponent>
        </SWRConfig>,
      );
    });

    await vi.waitFor(() => {
      expect(wsMembersResult).toBeDefined();
    });

    // Only /workspaces/current/members was fetched; /orgs/current/members was never called
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://certs.acme.edu/api/workspaces/current/members");
    const headers = new Headers(init.headers);
    expect(headers.get("x-credify-org")).toBe("org-a");
    expect(headers.get("x-credify-workspace")).toBe("ws-1");
  });
});
