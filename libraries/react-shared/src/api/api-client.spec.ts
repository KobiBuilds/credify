import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApiError,
  CREDIFY_API_VERSION,
  apiFetch,
  setTenantForbiddenObserver,
} from "./api-client.js";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("apiFetch", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
    setTenantForbiddenObserver(null);
    delete window.__CREDIFY_VARS__;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    setTenantForbiddenObserver(null);
  });

  it("sets credentials include, Credify-Version, tenant headers, and resolves loadVars().apiBaseUrl", async () => {
    window.__CREDIFY_VARS__ = {
      mainUrl: "https://certs.example.org",
      frontendUrl: "https://certs.example.org",
      apiBaseUrl: "https://certs.example.org/api",
      billingEnabled: false,
      selfHosted: true,
      genericOauthEnabled: false,
      oauthDisplayName: "SSO",
      storageProvider: "local",
      disableRegistration: false,
      version: "0.1.0",
    };

    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, { ok: true }));
    globalThis.fetch = fetchMock;

    const result = await apiFetch<{ ok: boolean }>("/workspaces", {
      method: "POST",
      orgId: "org-1",
      workspaceId: "ws-1",
      body: { name: "Engineering", slug: "engineering" },
    });

    expect(result).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://certs.example.org/api/workspaces");
    expect(init.credentials).toBe("include");
    const headers = new Headers(init.headers);
    expect(headers.get("Credify-Version")).toBe(CREDIFY_API_VERSION);
    expect(headers.get("x-credify-org")).toBe("org-1");
    expect(headers.get("x-credify-workspace")).toBe("ws-1");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("coalesces concurrent 401 responses onto a single /auth/refresh request preserving custom baseUrl", async () => {
    const customBase = "https://issuer.custom.org/api";
    let refreshCount = 0;
    const callCounts = new Map<string, number>();

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === `${customBase}/auth/refresh`) {
        refreshCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 25));
        return jsonResponse(200, { accessToken: "new-token" });
      }

      const prev = callCounts.get(url) ?? 0;
      callCounts.set(url, prev + 1);
      if (prev === 0) {
        return jsonResponse(401, { message: "Token expired" });
      }
      return jsonResponse(200, { path: url });
    });
    globalThis.fetch = fetchMock;

    const results = await Promise.all([
      apiFetch<{ path: string }>("/auth/me", { baseUrl: customBase }),
      apiFetch<{ path: string }>("/orgs", { baseUrl: customBase }),
      apiFetch<{ path: string }>("/orgs/current/members", { baseUrl: customBase, orgId: "org-1" }),
      apiFetch<{ path: string }>("/workspaces", { baseUrl: customBase, orgId: "org-1" }),
      apiFetch<{ path: string }>("/orgs/current/billing", { baseUrl: customBase, orgId: "org-1" }),
    ]);

    expect(refreshCount).toBe(1);
    expect(results.map((r) => r.path)).toEqual([
      `${customBase}/auth/me`,
      `${customBase}/orgs`,
      `${customBase}/orgs/current/members`,
      `${customBase}/workspaces`,
      `${customBase}/orgs/current/billing`,
    ]);
  });

  it("never triggers /auth/refresh on auth endpoint 401s and rejects with ApiError when refresh fails", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/login")) {
        return jsonResponse(401, { message: "Invalid credentials" });
      }
      if (url.endsWith("/auth/refresh")) {
        return jsonResponse(401, { message: "Refresh expired" });
      }
      return jsonResponse(401, { message: "Unauthorized" });
    });
    globalThis.fetch = fetchMock;

    await expect(
      apiFetch("/auth/login", { method: "POST", body: { email: "a@b.com", password: "bad" } }),
    ).rejects.toMatchObject({ statusCode: 401, message: "Invalid credentials" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await expect(apiFetch("/auth/me")).rejects.toBeInstanceOf(ApiError);
    expect(fetchMock).toHaveBeenCalledTimes(3); // /auth/me -> /auth/refresh (failed)
  });

  it("notifies tenantForbiddenObserver when a tenant-scoped request returns 403", async () => {
    const observer = vi.fn();
    setTenantForbiddenObserver(observer);
    globalThis.fetch = vi.fn().mockResolvedValue(jsonResponse(403, { message: "Forbidden" }));

    await expect(apiFetch("/orgs/current", { orgId: "org-removed" })).rejects.toMatchObject({
      statusCode: 403,
    });

    expect(observer).toHaveBeenCalledWith({
      path: "/orgs/current",
      orgId: "org-removed",
      workspaceId: undefined,
    });
  });

  it("never triggers issuer /auth/refresh on /learner/* 401 responses (F012 AC-8)", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse(401, { message: "Learner auth required" }));
    globalThis.fetch = fetchMock;

    await expect(apiFetch("/learner/backpack")).rejects.toMatchObject({
      statusCode: 401,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/learner/backpack");
  });

  it("populates ApiError.requestId from X-Request-Id header and payload fallback across apiFetch and download helpers (F029 AC-5)", async () => {
    const { downloadJobErrorsCsv } = await import("../hooks/jobs.hooks.js");
    const { downloadAuditLogsExport } = await import("../hooks/governance.hooks.js");

    // 1. apiFetch prefers X-Request-Id header
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Server failure", code: "INTERNAL_ERR" }), {
        status: 500,
        headers: {
          "Content-Type": "application/json",
          "X-Request-Id": "  req-header-123  ",
        },
      }),
    );

    await expect(apiFetch("/jobs")).rejects.toMatchObject({
      statusCode: 500,
      code: "INTERNAL_ERR",
      requestId: "req-header-123",
    });

    // 2. apiFetch falls back to details.requestId when header is absent
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ message: "Fallback failure", requestId: "req-body-456" }), {
        status: 502,
        headers: { "Content-Type": "application/json" },
      }),
    );

    await expect(apiFetch("/jobs")).rejects.toMatchObject({
      statusCode: 502,
      requestId: "req-body-456",
    });

    // 3. downloadJobErrorsCsv populates requestId from X-Request-Id
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("CSV export unavailable", {
        status: 500,
        headers: { "X-Request-Id": "req-jobs-csv-789" },
      }),
    );

    await expect(downloadJobErrorsCsv("org-1", "ws-1", "job-1")).rejects.toMatchObject({
      statusCode: 500,
      requestId: "req-jobs-csv-789",
    });

    // 4. fetchAuthenticatedOrgText (via downloadAuditLogsExport) populates requestId from X-Request-Id
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response("Governance export failed", {
        status: 503,
        headers: { "X-Request-Id": "req-gov-exp-999" },
      }),
    );

    await expect(downloadAuditLogsExport("org-1", { format: "csv" })).rejects.toMatchObject({
      statusCode: 503,
      requestId: "req-gov-exp-999",
    });
  });

  it("skips /auth/refresh on 401 INVALID_CURRENT_PASSWORD while still refreshing generic 401 on /auth/change-password (F038 AC-7)", async () => {
    const wrongPasswordFetch = vi.fn().mockResolvedValue(
      jsonResponse(401, {
        code: "INVALID_CURRENT_PASSWORD",
        message: "Current password is incorrect.",
      }),
    );
    globalThis.fetch = wrongPasswordFetch;

    await expect(
      apiFetch("/auth/change-password", {
        method: "POST",
        body: { currentPassword: "wrong", newPassword: "NewPassword123!" },
      }),
    ).rejects.toMatchObject({
      statusCode: 401,
      code: "INVALID_CURRENT_PASSWORD",
    });
    expect(wrongPasswordFetch).toHaveBeenCalledTimes(1);

    let changeAttempts = 0;
    const expiredJwtFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/auth/refresh")) {
        return jsonResponse(200, { accessToken: "fresh-token" });
      }
      changeAttempts += 1;
      if (changeAttempts === 1) {
        return jsonResponse(401, { message: "Unauthorized" });
      }
      return jsonResponse(200, { updated: true, action: "changed", revokedOtherSessions: 0 });
    });
    globalThis.fetch = expiredJwtFetch;

    const result = await apiFetch<{ updated: boolean }>("/auth/change-password", {
      method: "POST",
      body: { currentPassword: "OldPassword123!", newPassword: "NewPassword123!" },
    });
    expect(result.updated).toBe(true);
    expect(changeAttempts).toBe(2);
    expect(expiredJwtFetch).toHaveBeenCalledTimes(3);
  });

  it("deduplicates concurrent fetchStarterPreviewBlobUrl calls, caches Blob responses, and invalidates per org", async () => {
    const { clearStarterPreviewCache, fetchStarterPreviewBlobUrl } = await import("./mutations.js");
    clearStarterPreviewCache();

    let urlSeq = 0;
    const createObjectUrlSpy = vi
      .spyOn(URL, "createObjectURL")
      .mockImplementation(() => `blob:starter-${++urlSeq}`);

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("accept")).toContain("image/webp");
      await new Promise((resolve) => setTimeout(resolve, 15));
      return new Response(new Uint8Array([82, 73, 70, 70]), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      });
    });
    globalThis.fetch = fetchMock;

    const opts = {
      tintMode: "ORG_BRAND" as const,
      thumb: true,
      baseUrl: "https://certs.example.org/api",
    };

    const [u1, u2, u3] = await Promise.all([
      fetchStarterPreviewBlobUrl("org-1", "ws-1", "badge_tech_hex", opts),
      fetchStarterPreviewBlobUrl("org-1", "ws-1", "badge_tech_hex", opts),
      fetchStarterPreviewBlobUrl("org-1", "ws-1", "badge_tech_hex", opts),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(new Set([u1, u2, u3]).size).toBe(3);

    // Subsequent call hits in-memory Blob cache with zero additional fetches
    const u4 = await fetchStarterPreviewBlobUrl("org-1", "ws-1", "badge_tech_hex", opts);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(u4).toBe("blob:starter-4");

    // Org-scoped invalidation clears cached entries for org-1
    clearStarterPreviewCache("org-1");
    await fetchStarterPreviewBlobUrl("org-1", "ws-1", "badge_tech_hex", opts);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // Generation fencing: invalidating while a fetch is inflight prevents stale Blob caching
    clearStarterPreviewCache();
    let resolveStale!: (res: Response) => void;
    const staleGate = new Promise<Response>((resolve) => {
      resolveStale = resolve;
    });
    let seq = 0;
    globalThis.fetch = vi.fn(async () => {
      seq += 1;
      if (seq === 1) {
        return staleGate;
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      });
    });

    const staleReq = fetchStarterPreviewBlobUrl("org-2", "ws-1", "badge_tech_hex", opts);
    clearStarterPreviewCache("org-2");
    const freshReq = fetchStarterPreviewBlobUrl("org-2", "ws-1", "badge_tech_hex", opts);
    resolveStale(
      new Response(new Uint8Array([9, 9, 9, 9]), {
        status: 200,
        headers: { "Content-Type": "image/webp" },
      }),
    );
    await Promise.all([staleReq, freshReq]);
    expect(seq).toBe(2);

    createObjectUrlSpy.mockRestore();
    clearStarterPreviewCache();
  });
});
