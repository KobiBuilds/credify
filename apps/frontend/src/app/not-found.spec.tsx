import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PortalHostContextDto } from "@credify/helpers";
import type { PortalSsrResult } from "../lib/portal-ssr";

let mockedHeaders = new Headers();
const fetchPortalHostContextMock =
  vi.fn<(rawHost: string | null | undefined) => Promise<PortalSsrResult<PortalHostContextDto>>>();

vi.mock("next/headers", () => ({
  headers: async () => mockedHeaders,
}));

vi.mock("../lib/portal-ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/portal-ssr")>();
  return {
    ...actual,
    fetchPortalHostContext: (rawHost: string | null | undefined) =>
      fetchPortalHostContextMock(rawHost),
  };
});

import NotFoundPage from "./not-found";

describe("Host-aware NotFoundPage (QA-017)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      MAIN_URL: "https://app.credify.io",
      FRONTEND_URL: "https://app.credify.io",
      API_BASE_URL: "https://api.credify.io/api",
      NODE_ENV: "production",
    };
    mockedHeaders = new Headers();
    fetchPortalHostContextMock.mockReset();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.restoreAllMocks();
  });

  it("renders Credify-branded 404 with /verify, /backpack, and /login on platform hosts", async () => {
    mockedHeaders = new Headers({ host: "app.credify.io" });
    const element = await NotFoundPage();
    const html = renderToStaticMarkup(element);

    expect(html).toContain("Page not found");
    expect(html).toContain('href="/verify"');
    expect(html).toContain('href="/backpack"');
    expect(html).toContain('href="/login"');
    expect(fetchPortalHostContextMock).not.toHaveBeenCalled();
  });

  it("renders white-label-safe 404 with only /verify and / on recognized custom CNAME domains", async () => {
    mockedHeaders = new Headers({ host: "certs.acme.edu" });
    fetchPortalHostContextMock.mockResolvedValueOnce({
      status: "ok",
      data: {
        isCustomDomain: true,
        hostname: "certs.acme.edu",
        workspaceId: "ws-1",
        issuer: {
          id: "org-1",
          name: "Acme University",
          slug: "acme",
          logoUrl: "/api/storage/public/acme-logo.png",
          brandPrimaryColor: "#0f766e",
          faviconUrl: null,
          hideCredifyBranding: true,
          issuerWebsiteUrl: null,
          portalSupportEmail: null,
          portalFooterText: null,
          linkedinOrganizationId: null,
          activeDidUri: "did:web:certs.acme.edu",
          isDomainVerified: true,
          verifiedDomain: "acme.edu",
        },
      },
    });

    const element = await NotFoundPage();
    const html = renderToStaticMarkup(element);

    expect(html).toContain("Acme University");
    expect(html).toContain('href="/verify"');
    expect(html).toContain('href="/"');
    expect(html).not.toContain('href="/backpack"');
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain("Issuer Sign In");
    expect(html).not.toContain("Learner Backpack");
  });

  it("fails closed neutrally with zero links on unrecognized custom domains", async () => {
    mockedHeaders = new Headers({ host: "unknown.evil.example" });
    fetchPortalHostContextMock.mockResolvedValueOnce({ status: "not_found" });

    const element = await NotFoundPage();
    const html = renderToStaticMarkup(element);

    expect(html).toContain("404 · Not Found");
    expect(html).toContain("Page not found");
    expect(html).not.toContain('href="/verify"');
    expect(html).not.toContain('href="/backpack"');
    expect(html).not.toContain('href="/login"');
    expect(html).not.toContain('href="/"');
  });
});
