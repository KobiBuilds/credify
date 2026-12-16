import { NotFoundException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinkedInDeepLinkProvider } from "../../providers/wallets/linkedin-deeplink.provider.js";
import { WalletProviderManager } from "../../providers/wallets/wallet-provider.manager.js";
import { PortalUrlService } from "./portal-url.service.js";
import { PublicPortalService } from "./public-portal.service.js";

describe("F011 WalletProvider, PortalUrlService & PublicPortalService", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      FRONTEND_URL: "https://app.credify.io",
      API_BASE_URL: "https://api.credify.io/api",
      MAIN_URL: "https://app.credify.io",
      INTERNAL_API_URL: "http://backend:4000",
      NODE_ENV: "production",
      ALLOW_HTTP_DID_WEB: "false",
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("LinkedInDeepLinkProvider builds LinkedIn URL with organizationId or fallback organizationName and disables REVOKED/isTest (AC-4, AC-6, AC-7)", async () => {
    const provider = new LinkedInDeepLinkProvider();
    const manager = new WalletProviderManager(provider);

    const actionsWithOrgId = await manager.getShareActions({
      organizationId: "org-1",
      credentialId: "cred-123",
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      issuerName: "Acme Academy",
      linkedinOrganizationId: "1441",
      apiBaseUrl: "https://api.credify.io/api",
      status: "ACTIVE",
      isTest: false,
      issuedAt: new Date("2026-11-29T12:00:00Z"),
      expiresAt: new Date("2028-03-15T00:00:00Z"),
      portalUrl: "https://certs.acme.edu/c/cred-123",
    });

    expect(actionsWithOrgId).toHaveLength(1);
    const parsed = new URL(actionsWithOrgId[0].url);
    expect(parsed.origin + parsed.pathname).toBe("https://www.linkedin.com/profile/add");
    expect(parsed.searchParams.get("startTask")).toBe("CERTIFICATION_NAME");
    expect(parsed.searchParams.get("name")).toBe("Distributed Systems");
    expect(parsed.searchParams.get("organizationId")).toBe("1441");
    expect(parsed.searchParams.get("organizationName")).toBeNull();
    expect(parsed.searchParams.get("issueYear")).toBe("2026");
    expect(parsed.searchParams.get("issueMonth")).toBe("11");
    expect(parsed.searchParams.get("expirationYear")).toBe("2028");
    expect(parsed.searchParams.get("expirationMonth")).toBe("3");
    expect(parsed.searchParams.get("certUrl")).toBe("https://certs.acme.edu/c/cred-123");
    expect(parsed.searchParams.get("certId")).toBe("cred-123");

    const actionsFallback = await manager.getShareActions({
      organizationId: "org-1",
      credentialId: "cred-456",
      recipientName: "Ada Lovelace",
      achievementName: "Security",
      issuerName: "Acme Academy",
      linkedinOrganizationId: null,
      apiBaseUrl: "https://api.credify.io/api",
      status: "ACTIVE",
      isTest: false,
      issuedAt: new Date("2026-01-05T00:00:00Z"),
      expiresAt: null,
      portalUrl: "https://app.credify.io/c/cred-456",
    });
    const parsedFallback = new URL(actionsFallback[0].url);
    expect(parsedFallback.searchParams.get("organizationId")).toBeNull();
    expect(parsedFallback.searchParams.get("organizationName")).toBe("Acme Academy");
    expect(parsedFallback.searchParams.get("expirationYear")).toBeNull();

    // REVOKED and isTest produce zero share actions
    expect(
      await manager.getShareActions({
        organizationId: "org-1",
        credentialId: "cred-rev",
        recipientName: "Ada",
        achievementName: "Test",
        issuerName: "Acme",
        apiBaseUrl: "https://api.credify.io/api",
        status: "REVOKED",
        isTest: false,
        issuedAt: new Date("2026-01-05T00:00:00Z"),
        expiresAt: null,
        portalUrl: "https://app.credify.io/c/cred-rev",
      }),
    ).toEqual([]);

    expect(
      await manager.getShareActions({
        organizationId: "org-1",
        credentialId: "cred-test",
        recipientName: "Ada",
        achievementName: "Test",
        issuerName: "Acme",
        apiBaseUrl: "https://api.credify.io/api",
        status: "ACTIVE",
        isTest: true,
        issuedAt: new Date("2026-01-05T00:00:00Z"),
        expiresAt: null,
        portalUrl: "https://app.credify.io/c/cred-test",
      }),
    ).toEqual([]);
  });

  it("PortalUrlService prioritizes verified custom host > primary active domain > FRONTEND_URL (AC-8)", async () => {
    const domainResolver = {
      resolveOrganizationSlugByHost: vi.fn(),
      resolveOrganizationByHost: vi.fn(),
      resolvePrimaryDomainByOrganizationId: vi.fn().mockResolvedValue("certs.acme.edu"),
      invalidateDomainCache: vi.fn(),
    };
    const urlService = new PortalUrlService(domainResolver);

    expect(await urlService.buildCredentialPortalUrl("org-1", "c-1")).toBe(
      "https://certs.acme.edu/c/c-1",
    );
    expect(await urlService.buildCredentialPortalUrl("org-1", "c-1", "badges.acme.edu")).toBe(
      "https://badges.acme.edu/c/c-1",
    );

    domainResolver.resolvePrimaryDomainByOrganizationId.mockResolvedValueOnce(null);
    expect(await urlService.buildCredentialPortalUrl("org-2", "c-2")).toBe(
      "https://app.credify.io/c/c-2",
    );
  });

  it("PublicPortalService enforces trusted x-credify-portal-host boundary and custom-domain tenant isolation (AC-2)", async () => {
    const domainResolver = {
      resolveOrganizationSlugByHost: vi.fn(),
      resolveOrganizationByHost: vi.fn().mockImplementation(async (host: string) => {
        if (host === "certs.acme.edu") {
          return {
            organizationId: "org-acme",
            organizationSlug: "acme",
            hostname: "certs.acme.edu",
          };
        }
        return null;
      }),
      resolvePrimaryDomainByOrganizationId: vi.fn().mockResolvedValue("certs.acme.edu"),
      invalidateDomainCache: vi.fn(),
    };

    const orgRepo = {
      findPortalProfileById: vi.fn().mockResolvedValue({
        id: "org-acme",
        name: "Acme Academy",
        slug: "acme",
        logoUrl: "https://cdn.acme.edu/logo.png",
        brandPrimaryColor: "#1d4ed8",
        faviconUrl: null,
        hideCredifyBranding: true,
        issuerWebsiteUrl: "https://acme.edu",
        portalSupportEmail: "help@acme.edu",
        portalFooterText: "Acme Verification Portal",
        linkedinOrganizationId: "9999",
      }),
    };

    const didService = {
      resolveActiveIssuerDid: vi.fn().mockResolvedValue("did:web:certs.acme.edu"),
    };

    const service = new PublicPortalService(
      orgRepo as never,
      {} as never,
      {} as never,
      didService as never,
      {} as never,
      new PortalUrlService(domainResolver),
      new WalletProviderManager(new LinkedInDeepLinkProvider()),
      domainResolver,
    );

    // 1. Internal backend Host trusts x-credify-portal-host
    expect(service.resolveEffectivePortalHost("backend:4000", "certs.acme.edu")).toBe(
      "certs.acme.edu",
    );

    // 1b. Public platform Host (API_BASE_URL / FRONTEND_URL) MUST NOT trust x-credify-portal-host (SEC-M9)
    expect(service.resolveEffectivePortalHost("api.credify.io", "certs.acme.edu")).toBe(
      "api.credify.io",
    );
    expect(service.resolveEffectivePortalHost("app.credify.io", "certs.acme.edu")).toBe(
      "app.credify.io",
    );

    // 1c. When INTERNAL_PORTAL_SECRET is configured, x-credify-portal-host requires matching secret (SEC-M9)
    const prevSecret = process.env.INTERNAL_PORTAL_SECRET;
    try {
      process.env.INTERNAL_PORTAL_SECRET = "s3cr3t-internal-portal-key";
      expect(service.resolveEffectivePortalHost("backend:4000", "certs.acme.edu")).toBe("backend");
      expect(
        service.resolveEffectivePortalHost("backend:4000", "certs.acme.edu", "wrong-secret"),
      ).toBe("backend");
      expect(
        service.resolveEffectivePortalHost(
          "backend:4000",
          "certs.acme.edu",
          "s3cr3t-internal-portal-key",
        ),
      ).toBe("certs.acme.edu");
    } finally {
      if (prevSecret === undefined) {
        delete process.env.INTERNAL_PORTAL_SECRET;
      } else {
        process.env.INTERNAL_PORTAL_SECRET = prevSecret;
      }
    }

    // 2. Non-platform Host strictly ignores spoofed x-credify-portal-host
    expect(service.resolveEffectivePortalHost("certs.acme.edu", "app.credify.io")).toBe(
      "certs.acme.edu",
    );

    // 3. Own credential allowed on certs.acme.edu; foreign org credential rejected with 404
    const ownCtx = await service.assertHostAccessForCredential("org-acme", "certs.acme.edu");
    expect(ownCtx.isCustomDomain).toBe(true);
    expect(ownCtx.issuer?.id).toBe("org-acme");

    await expect(
      service.assertHostAccessForCredential("org-other", "certs.acme.edu"),
    ).rejects.toThrow(NotFoundException);

    // 4. Unrecognized custom host fails closed with 404
    await expect(service.resolveHostContext("unknown.example.com")).rejects.toThrow(
      NotFoundException,
    );
  });
});
