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
    const ownCtx = await service.assertHostAccessForCredential(
      "org-acme",
      "ws-acme",
      "certs.acme.edu",
    );
    expect(ownCtx.isCustomDomain).toBe(true);
    expect(ownCtx.issuer?.id).toBe("org-acme");

    await expect(
      service.assertHostAccessForCredential("org-other", "ws-other", "certs.acme.edu"),
    ).rejects.toThrow(NotFoundException);

    // 4. Unrecognized custom host fails closed with 404
    await expect(service.resolveHostContext("unknown.example.com")).rejects.toThrow(
      NotFoundException,
    );
  });

  it("forces hideCredifyBranding=false on custom domain host context and omits configured Apple/Google wallet actions when entitlements are disabled (F034)", async () => {
    const domainResolver = {
      resolveOrganizationSlugByHost: vi.fn(),
      resolveOrganizationByHost: vi.fn().mockResolvedValue({
        organizationId: "org-acme",
        organizationSlug: "acme",
        hostname: "certs.acme.edu",
      }),
      resolvePrimaryDomainByOrganizationId: vi.fn().mockResolvedValue("certs.acme.edu"),
      invalidateDomainCache: vi.fn(),
    };
    const orgRepo = {
      findPortalProfileById: vi.fn().mockResolvedValue({
        id: "org-acme",
        name: "Acme Academy",
        slug: "acme",
        logoUrl: null,
        brandPrimaryColor: "#1d4ed8",
        faviconUrl: null,
        hideCredifyBranding: true,
        issuerWebsiteUrl: "https://acme.edu",
        portalSupportEmail: "help@acme.edu",
        portalFooterText: "Acme Portal",
        linkedinOrganizationId: "9999",
      }),
    };
    const billingService = {
      getEffectiveEntitlements: vi.fn().mockResolvedValue({
        hideCredifyBranding: false,
        walletPasses: false,
      }),
    };

    const portalService = new PublicPortalService(
      orgRepo as never,
      {} as never,
      {} as never,
      { resolveActiveIssuerDid: vi.fn().mockResolvedValue("did:web:certs.acme.edu") } as never,
      {} as never,
      new PortalUrlService(domainResolver),
      new WalletProviderManager(new LinkedInDeepLinkProvider()),
      domainResolver,
      billingService as never,
    );

    const hostCtx = await portalService.resolveHostContext("certs.acme.edu");
    expect(hostCtx.issuer?.hideCredifyBranding).toBe(false);

    // Configured Apple & Google wallet providers honor walletPassesEnabled=false while LinkedIn stays enabled
    process.env.APPLE_WALLET_PASS_TYPE_ID = "pass.com.credify.test";
    process.env.APPLE_WALLET_TEAM_ID = "TEAM123456";
    process.env.APPLE_WALLET_SIGNER_CERT_PEM = "CERT";
    process.env.APPLE_WALLET_SIGNER_KEY_PEM = "KEY";
    process.env.APPLE_WALLET_WWDR_CERT_PEM = "WWDR";
    process.env.GOOGLE_WALLET_ISSUER_ID = "3388000000000000000";
    process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL = "wallet@test.iam.gserviceaccount.com";
    process.env.GOOGLE_WALLET_PRIVATE_KEY_PEM = "KEY";

    const { ApplePassKitProvider } =
      await import("../../providers/wallets/apple-passkit.provider.js");
    const { GoogleWalletProvider } =
      await import("../../providers/wallets/google-wallet.provider.js");

    const manager = new WalletProviderManager(
      new LinkedInDeepLinkProvider(),
      new ApplePassKitProvider({} as never),
      new GoogleWalletProvider(),
    );

    const baseInput = {
      organizationId: "org-acme",
      credentialId: "crd_123",
      recipientName: "Ada",
      achievementName: "CS101",
      issuerName: "Acme Academy",
      apiBaseUrl: "https://api.credify.io/api",
      status: "ACTIVE" as const,
      effectiveStatus: "ACTIVE" as const,
      isTest: false,
      issuedAt: new Date("2026-01-01T00:00:00Z"),
      expiresAt: null,
      portalUrl: "https://certs.acme.edu/c/crd_123",
    };

    const enabledActions = await manager.getShareActions({
      ...baseInput,
      walletPassesEnabled: true,
    });
    expect(enabledActions.map((a) => a.provider)).toEqual([
      "linkedin",
      "apple_wallet",
      "google_wallet",
    ]);

    const disabledActions = await manager.getShareActions({
      ...baseInput,
      walletPassesEnabled: false,
    });
    expect(disabledActions.map((a) => a.provider)).toEqual(["linkedin"]);
  });
});
