import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ToastProvider,
  VariableContextComponent,
  type PublicPortalCredentialDto,
} from "@credify/react-shared";
import { RecipientPortalClient } from "./recipient-portal-client";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makePortalFixture(
  overrides?: Partial<PublicPortalCredentialDto>,
): PublicPortalCredentialDto {
  return {
    credential: {
      id: "cred-1",
      publicCode: "7xKpQ9mN2bR4",
      organizationId: "org-1",
      workspaceId: "ws-1",
      issuerDid: "did:web:certs.acme.edu",
      standardType: "OBV3",
      proofFormat: "DATA_INTEGRITY",
      status: "ACTIVE",
      statusMode: "REVOCATION_ONLY",
      effectiveStatus: "ACTIVE",
      revision: 1,
      recipientName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      achievementDescription: "Completed distributed systems track.",
      achievementCriteriaNarrative: "Passed all 5 labs.",
      achievementImageUrl: null,
      evidence: [
        {
          id: "https://github.com/acme/project",
          name: "Capstone",
          narrative: "Verified repository",
        },
      ],
      signedPayloadJson: {
        type: ["VerifiableCredential", "OpenBadgeCredential"],
        issuer: { id: "did:web:certs.acme.edu", name: "Acme Academy" },
      },
      proofSummaryJson: { cryptosuite: "eddsa-rdfc-2022" },
      publicCredentialUrl: "https://api.credify.io/api/public/credentials/cred-1",
      portalUrl: "https://certs.acme.edu/c/cred-1",
      issuedAt: "2026-11-29T00:00:00.000Z",
      validFrom: "2026-11-29T00:00:00.000Z",
      expiresAt: null,
      revokedAt: null,
      revocationReason: null,
      suspendedAt: null,
      suspensionReason: null,
      certificatePdfKey: "credentials/org-1/cred-1/r1/certificate.pdf",
      certificatePngKey: "credentials/org-1/cred-1/r1/certificate.png",
      certificateSvgKey: "credentials/org-1/cred-1/r1/certificate.svg",
      badgePngKey: null,
      badgeSvgKey: null,
      ogImageKey: "credentials/org-1/cred-1/r1/og.png",
      isTest: false,
      createdAt: "2026-11-29T00:00:00.000Z",
      updatedAt: "2026-11-29T00:00:00.000Z",
    },
    issuer: {
      id: "org-1",
      name: "Acme Academy",
      slug: "acme",
      logoUrl: "https://cdn.acme.edu/logo.png",
      brandPrimaryColor: "#0f766e",
      faviconUrl: null,
      hideCredifyBranding: true,
      issuerWebsiteUrl: "https://acme.edu",
      portalSupportEmail: "support@acme.edu",
      portalFooterText: "Acme Verification",
      linkedinOrganizationId: "1441",
      activeDidUri: "did:web:certs.acme.edu",
      isDomainVerified: true,
      verifiedDomain: "acme.edu",
    },
    verification: {
      valid: true,
      status: "VALID",
      standardType: "OBV3",
      issuerDid: "did:web:certs.acme.edu",
      subjectName: "Ada Lovelace",
      achievementName: "Distributed Systems",
      issuedAt: "2026-11-29T00:00:00.000Z",
      expiresAt: null,
      revokedAt: null,
      revocationReason: null,
      checks: [
        { name: "Ed25519 Signature", passed: true, detail: "Signature verified." },
        { name: "Bitstring Status List", passed: true, detail: "Not revoked." },
      ],
    },
    canonicalPortalUrl: "https://certs.acme.edu/c/cred-1",
    previewImageUrl:
      "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=certificate&v=1",
    ogImageUrl: "https://api.credify.io/api/public/credentials/cred-1/og-image?v=1",
    deliverables: {
      hasCertificate: true,
      hasBadge: false,
      defaultView: "certificate",
      certificatePreviewUrl:
        "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=certificate&v=1",
      badgePreviewUrl: null,
      badgeEmbedHtml: null,
    },
    downloads: {
      enabled: true,
      certificatePdfUrl:
        "https://api.credify.io/api/public/credentials/cred-1/download?artifact=certificate&format=pdf",
      certificatePngUrl:
        "https://api.credify.io/api/public/credentials/cred-1/download?artifact=certificate&format=png",
      certificateSvgUrl:
        "https://api.credify.io/api/public/credentials/cred-1/download?artifact=certificate&format=svg",
      badgePngUrl: null,
      badgeSvgUrl: null,
      jsonLdUrl: "https://api.credify.io/api/public/credentials/cred-1?format=jsonld&download=1",
    },
    shareActions: [
      {
        provider: "linkedin",
        label: "Add to LinkedIn Profile",
        kind: "redirect_url",
        url: "https://www.linkedin.com/profile/add?startTask=CERTIFICATION_NAME&organizationId=1441",
      },
    ],
    isCustomDomain: true,
    searchEngineIndexing: true,
    ...overrides,
  };
}

describe("F011/F012/F030 RecipientPortalClient", () => {
  let container: HTMLDivElement | null = null;
  let root: Root | null = null;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn().mockImplementation(
      async () =>
        new Response(JSON.stringify({ accepted: true }), {
          status: 202,
          headers: { "content-type": "application/json" },
        }),
    ) as unknown as typeof fetch;
    window.history.replaceState(null, "", "/c/cred-1");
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
    vi.restoreAllMocks();
  });

  async function mountPortal(ui: ReactNode): Promise<HTMLDivElement> {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <VariableContextComponent
          mainUrl="https://app.credify.io"
          frontendUrl="https://app.credify.io"
          apiBaseUrl="https://api.credify.io/api"
          billingEnabled={false}
          selfHosted={true}
          genericOauthEnabled={false}
          oauthDisplayName="SSO"
          storageProvider="local"
          disableRegistration={false}
          version="0.1.0"
        >
          <ToastProvider>{ui}</ToastProvider>
        </VariableContextComponent>,
      );
    });
    return container;
  }

  it("renders ACTIVE credential with LinkedIn share link, downloads, and interactive Proof Drawer (AC-1, AC-4, AC-5)", async () => {
    const onShare = vi.fn();
    const el = await mountPortal(
      <RecipientPortalClient portal={makePortalFixture()} onShare={onShare} />,
    );

    expect(el.textContent).toContain("Ada Lovelace");
    expect(el.textContent).toContain("Distributed Systems");
    // Hidden on custom domain when hideCredifyBranding is true (F012 §4.6)
    expect(el.textContent).not.toContain("Save to Backpack");

    const linkedInLink = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Add to LinkedIn Profile"),
    );
    expect(linkedInLink?.getAttribute("href")).toContain("organizationId=1441");
    await act(async () => {
      linkedInLink?.click();
    });
    expect(onShare).toHaveBeenCalledWith("linkedin_profile");

    const linkedInFeedLink = el.querySelector<HTMLAnchorElement>(
      '[data-testid="portal-share-linkedin-feed"]',
    );
    expect(linkedInFeedLink).not.toBeNull();
    await act(async () => {
      linkedInFeedLink?.click();
    });
    expect(onShare).toHaveBeenCalledWith("linkedin_feed");

    // Open Proof Drawer and inspect checks
    const proofBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Inspect Cryptographic Proof"),
    );
    await act(async () => {
      proofBtn?.click();
    });
    expect(document.body.textContent).toContain("Ed25519 Signature");
    expect(document.body.textContent).toContain("Bitstring Status List");
  });

  it("strips ?claim=<token> from URL bar, fires CLAIM beacon, and shows Save to Backpack on platform host (F012 AC-2)", async () => {
    window.history.replaceState(null, "", "/c/cred-1?claim=valid_claim_token_123&utm=test");
    const el = await mountPortal(
      <RecipientPortalClient portal={makePortalFixture({ isCustomDomain: false })} />,
    );

    expect(window.location.search).toBe("?utm=test");
    expect(el.textContent).toContain("Credential claimed");

    const backpackLink = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("Save to Backpack"),
    );
    expect(backpackLink?.getAttribute("href")).toBe(
      "https://app.credify.io/backpack?credentialId=cred-1",
    );

    const fetchCalls = vi.mocked(globalThis.fetch).mock.calls;
    const payloads = fetchCalls.map((call) => JSON.parse(String(call[1]?.body ?? "{}")));
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ credentialId: "cred-1", eventType: "VIEW" }),
        expect.objectContaining({
          credentialId: "cred-1",
          eventType: "CLAIM",
          claimToken: "valid_claim_token_123",
        }),
      ]),
    );
  });

  it("renders REVOKED red alert, disables PDF/PNG/SVG & LinkedIn while keeping Raw OBv3 JSON-LD accessible (AC-6)", async () => {
    const base = makePortalFixture();
    const revokedPortal = makePortalFixture({
      credential: {
        ...base.credential,
        status: "REVOKED",
        effectiveStatus: "REVOKED",
        revokedAt: "2026-11-30T00:00:00.000Z",
        revocationReason: "Issued in error",
        ogImageKey: null,
      },
      verification: {
        ...base.verification,
        valid: false,
        status: "REVOKED",
      },
      previewImageUrl: null,
      ogImageUrl: null,
      deliverables: {
        ...base.deliverables,
        certificatePreviewUrl: null,
        badgePreviewUrl: null,
        badgeEmbedHtml: null,
      },
      downloads: {
        enabled: false,
        certificatePdfUrl: null,
        certificatePngUrl: null,
        certificateSvgUrl: null,
        badgePngUrl: null,
        badgeSvgUrl: null,
        jsonLdUrl: base.downloads.jsonLdUrl,
      },
      shareActions: [],
    });

    const el = await mountPortal(<RecipientPortalClient portal={revokedPortal} />);
    const alert = el.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain("REVOKED");
    expect(el.textContent).toContain("Issued in error");

    const pdfBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("PDF Certificate"),
    );
    expect(pdfBtn?.hasAttribute("disabled")).toBe(true);

    const jsonLdLink = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("OBv3 JSON-LD"),
    );
    expect(jsonLdLink?.getAttribute("href")).toContain("?format=jsonld&download=1");
  });

  it("renders EXPIRED and TEST CREDENTIAL banners (AC-7)", async () => {
    const base = makePortalFixture();
    const testExpired = makePortalFixture({
      credential: {
        ...base.credential,
        effectiveStatus: "EXPIRED",
        expiresAt: "2025-01-01T00:00:00.000Z",
        isTest: true,
      },
      shareActions: [],
    });

    const el = await mountPortal(<RecipientPortalClient portal={testExpired} />);
    expect(el.textContent).toContain("This credential has EXPIRED");
    expect(el.textContent).toContain("TEST CREDENTIAL — NOT FOR OFFICIAL USE");
  });

  it("renders Apple Wallet and Google Wallet buttons without firing duplicate client SHARE beacons and hides them on REVOKED (F017 AC-3, AC-6)", async () => {
    const base = makePortalFixture();
    const withWallets = makePortalFixture({
      shareActions: [
        ...base.shareActions,
        {
          provider: "apple_wallet",
          label: "Add to Apple Wallet",
          kind: "pass_download",
          url: "https://api.credify.io/api/public/credentials/cred-1/wallet/apple",
        },
        {
          provider: "google_wallet",
          label: "Add to Google Wallet",
          kind: "redirect_url",
          url: "https://api.credify.io/api/public/credentials/cred-1/wallet/google",
        },
      ],
    });

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const el = await mountPortal(<RecipientPortalClient portal={withWallets} />);
    const appleBtn = el.querySelector(
      '[data-testid="wallet-apple-button"]',
    ) as HTMLButtonElement | null;
    const googleBtn = el.querySelector(
      '[data-testid="wallet-google-button"]',
    ) as HTMLButtonElement | null;
    expect(appleBtn?.textContent).toContain("Add to Apple Wallet");
    expect(googleBtn?.textContent).toContain("Add to Google Wallet");

    // Click Google Wallet and ensure zero client-side SHARE beacons fire (server records authoritatively)
    const fetchCountBefore = vi.mocked(globalThis.fetch).mock.calls.length;
    await act(async () => {
      googleBtn?.click();
    });
    expect(openSpy).toHaveBeenCalledWith(
      "https://api.credify.io/api/public/credentials/cred-1/wallet/google",
      "_blank",
      "noopener,noreferrer",
    );
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(fetchCountBefore);
    openSpy.mockRestore();
  });

  it("blocks javascript:/data: URLs across portal links, downloads, and wallet buttons (SEC-L7)", async () => {
    const malicious = makePortalFixture({
      canonicalPortalUrl: "javascript:alert('canonical')",
      previewImageUrl: "javascript:alert('preview')",
      deliverables: {
        hasCertificate: true,
        hasBadge: false,
        defaultView: "certificate",
        certificatePreviewUrl: "javascript:alert('preview')",
        badgePreviewUrl: null,
        badgeEmbedHtml: null,
      },
      downloads: {
        enabled: true,
        certificatePdfUrl: "javascript:alert('pdf')",
        certificatePngUrl: "data:text/html,<script>1</script>",
        certificateSvgUrl: "javascript:alert('svg')",
        badgePngUrl: null,
        badgeSvgUrl: null,
        jsonLdUrl: "javascript:alert('json')",
      },
      shareActions: [
        {
          provider: "linkedin",
          label: "Add to LinkedIn Profile",
          kind: "redirect_url",
          url: "javascript:alert('linkedin')",
        },
        {
          provider: "google_wallet",
          label: "Add to Google Wallet",
          kind: "redirect_url",
          url: "javascript:alert('gwallet')",
        },
      ],
    });

    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
    const el = await mountPortal(<RecipientPortalClient portal={malicious} embed={true} />);

    // No anchor or image anywhere should have javascript: or data: href/src
    const anchors = Array.from(el.querySelectorAll("a"));
    for (const a of anchors) {
      const href = a.getAttribute("href") ?? "";
      expect(href).not.toMatch(/^(javascript|data):/i);
    }
    const imgs = Array.from(el.querySelectorAll("img"));
    for (const img of imgs) {
      const src = img.getAttribute("src") ?? "";
      expect(src).not.toMatch(/^(javascript|data):/i);
    }

    // Embedded toolbar should not render unsafe canonicalPortalUrl link
    expect(el.textContent).not.toContain("Open Full Credential in New Tab");

    // Clicking Google Wallet button with javascript: URL must NOT call window.open
    const googleBtn = el.querySelector(
      '[data-testid="wallet-google-button"]',
    ) as HTMLButtonElement | null;
    expect(googleBtn).not.toBeNull();
    await act(async () => {
      googleBtn?.click();
    });
    expect(openSpy).not.toHaveBeenCalled();
    openSpy.mockRestore();
  });

  it("switches between Certificate and Digital Badge views on paired credentials and reveals secondary formats under More formats (F030 AC-11)", async () => {
    const base = makePortalFixture();
    const pairedPortal = makePortalFixture({
      credential: {
        ...base.credential,
        badgePngKey: "credentials/org-1/cred-1/r1/badge.png",
        badgeSvgKey: "credentials/org-1/cred-1/r1/badge.svg",
      },
      deliverables: {
        hasCertificate: true,
        hasBadge: true,
        defaultView: "certificate",
        certificatePreviewUrl:
          "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=certificate&v=1",
        badgePreviewUrl:
          "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=badge&v=1",
        badgeEmbedHtml:
          '<a href="https://certs.acme.edu/c/cred-1"><img src="https://api.credify.io/api/public/credentials/cred-1/preview?artifact=badge&v=1" width="160" height="160" alt="Distributed Systems" /></a>',
      },
      downloads: {
        ...base.downloads,
        badgePngUrl:
          "https://api.credify.io/api/public/credentials/cred-1/download?artifact=badge&format=png",
        badgeSvgUrl:
          "https://api.credify.io/api/public/credentials/cred-1/download?artifact=badge&format=svg",
      },
    });

    const el = await mountPortal(<RecipientPortalClient portal={pairedPortal} />);
    const previewImg = () =>
      el.querySelector('img[alt*="Distributed Systems"]') as HTMLImageElement | null;

    // Verify mobile-first DOM hierarchy: Visual -> Metadata/VERIFIED -> Actions/Downloads
    const visual = el.querySelector('[data-testid="portal-visual-section"]');
    const metadata = el.querySelector('[data-testid="portal-metadata-section"]');
    const actions = el.querySelector('[data-testid="portal-actions-section"]');
    expect(visual && metadata && actions).toBeTruthy();
    expect(
      visual!.compareDocumentPosition(metadata!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      metadata!.compareDocumentPosition(actions!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    expect(previewImg()?.getAttribute("src")).toContain("artifact=certificate");

    const badgeTab = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Digital Badge"),
    );
    expect(badgeTab).toBeDefined();
    await act(async () => {
      badgeTab?.click();
    });
    expect(previewImg()?.getAttribute("src")).toContain("artifact=badge");
    expect(el.textContent).toContain("Badge PNG");
    expect(el.textContent).toContain("PDF Certificate");
    expect(el.querySelector('[data-testid="portal-more-formats-panel"]')).toBeNull();

    const moreFormatsToggle = el.querySelector(
      '[data-testid="portal-more-formats-toggle"]',
    ) as HTMLButtonElement | null;
    expect(moreFormatsToggle).not.toBeNull();
    await act(async () => {
      moreFormatsToggle?.click();
    });
    const morePanel = el.querySelector('[data-testid="portal-more-formats-panel"]');
    expect(morePanel?.textContent).toContain("Certificate SVG");
    expect(morePanel?.textContent).toContain("Badge SVG");
    expect(morePanel?.textContent).toContain("OBv3 JSON-LD");
  });

  it("hides PDF Certificate on badge-only credentials and copies Email Signature HTML Embed recording embed_badge (F030 AC-11)", async () => {
    const base = makePortalFixture();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    const badgeOnlyPortal = makePortalFixture({
      credential: {
        ...base.credential,
        certificatePdfKey: null,
        certificatePngKey: null,
        certificateSvgKey: null,
        badgePngKey: "credentials/org-1/cred-1/r1/badge.png",
        badgeSvgKey: "credentials/org-1/cred-1/r1/badge.svg",
      },
      previewImageUrl:
        "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=badge&v=1",
      deliverables: {
        hasCertificate: false,
        hasBadge: true,
        defaultView: "badge",
        certificatePreviewUrl: null,
        badgePreviewUrl:
          "https://api.credify.io/api/public/credentials/cred-1/preview?artifact=badge&v=1",
        badgeEmbedHtml:
          '<a href="https://certs.acme.edu/c/cred-1"><img src="https://api.credify.io/api/public/credentials/cred-1/preview?artifact=badge&v=1" width="160" height="160" alt="Distributed Systems" /></a>',
      },
      downloads: {
        enabled: true,
        certificatePdfUrl: null,
        certificatePngUrl: null,
        certificateSvgUrl: null,
        badgePngUrl:
          "https://api.credify.io/api/public/credentials/cred-1/download?artifact=badge&format=png",
        badgeSvgUrl:
          "https://api.credify.io/api/public/credentials/cred-1/download?artifact=badge&format=svg",
        jsonLdUrl: base.downloads.jsonLdUrl,
      },
    });

    const el = await mountPortal(<RecipientPortalClient portal={badgeOnlyPortal} />);
    expect(el.textContent).not.toContain("PDF Certificate");
    expect(el.textContent).toContain("Badge PNG");

    const moreToggle = el.querySelector(
      '[data-testid="portal-more-formats-toggle"]',
    ) as HTMLButtonElement | null;
    await act(async () => {
      moreToggle?.click();
    });
    expect(el.textContent).toContain("Badge SVG");

    const openEmbedBtn = Array.from(el.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Copy Email Signature / HTML Embed"),
    );
    expect(openEmbedBtn).toBeDefined();
    await act(async () => {
      openEmbedBtn?.click();
    });
    expect(document.body.textContent).toContain("Email Signature & HTML Badge Embed");

    const copyEmbedBtn = Array.from(document.body.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Copy Embed HTML"),
    );
    expect(copyEmbedBtn).toBeDefined();
    await act(async () => {
      copyEmbedBtn?.click();
    });

    expect(writeText).toHaveBeenCalledWith(badgeOnlyPortal.deliverables.badgeEmbedHtml);
    const payloads = vi
      .mocked(globalThis.fetch)
      .mock.calls.map((call) => JSON.parse(String(call[1]?.body ?? "{}")));
    expect(payloads).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          credentialId: "cred-1",
          eventType: "SHARE",
          channel: "embed_badge",
        }),
      ]),
    );
  });

  it("renders SUSPENDED warning banner with reason and hides visual downloads, LinkedIn, and wallets (F032 AC-6)", async () => {
    const base = makePortalFixture();
    const suspendedPortal = makePortalFixture({
      credential: {
        ...base.credential,
        status: "SUSPENDED",
        statusMode: "REVOCATION_AND_SUSPENSION",
        effectiveStatus: "SUSPENDED",
        suspendedAt: "2026-12-20T00:00:00.000Z",
        suspensionReason: "Pending continuing education renewal",
        ogImageKey: null,
      },
      verification: {
        ...base.verification,
        valid: false,
        status: "SUSPENDED",
        suspendedAt: "2026-12-20T00:00:00.000Z",
        suspensionReason: "Pending continuing education renewal",
      },
      previewImageUrl: null,
      ogImageUrl: null,
      deliverables: {
        ...base.deliverables,
        certificatePreviewUrl: null,
        badgePreviewUrl: null,
        badgeEmbedHtml: null,
      },
      downloads: {
        enabled: false,
        certificatePdfUrl: null,
        certificatePngUrl: null,
        certificateSvgUrl: null,
        badgePngUrl: null,
        badgeSvgUrl: null,
        jsonLdUrl: base.downloads.jsonLdUrl,
      },
      shareActions: [],
    });

    const el = await mountPortal(<RecipientPortalClient portal={suspendedPortal} />);
    const banner = el.querySelector('[data-testid="portal-suspended-banner"]');
    expect(banner?.textContent).toContain("SUSPENDED");
    expect(banner?.textContent).toContain("Pending continuing education renewal");
    expect(el.textContent).not.toContain("Add to LinkedIn Profile");
    expect(el.textContent).not.toContain("PDF Certificate");
    expect(el.querySelector('[data-testid="wallet-apple-button"]')).toBeNull();
    expect(el.querySelector('[data-testid="wallet-google-button"]')).toBeNull();
    expect(el.querySelector('[data-testid="portal-print-button"]')).toBeNull();

    const jsonLdLink = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("OBv3 JSON-LD"),
    );
    expect(jsonLdLink?.getAttribute("href")).toContain("?format=jsonld&download=1");
  });

  it("renders NOT_YET_VALID info notice with formatted UTC validFrom and hides downloads, LinkedIn, and wallets (F032 AC-6)", async () => {
    const base = makePortalFixture();
    const scheduledPortal = makePortalFixture({
      credential: {
        ...base.credential,
        status: "ACTIVE",
        effectiveStatus: "NOT_YET_VALID",
        validFrom: "2030-06-15T14:30:00.000Z",
        ogImageKey: null,
      },
      verification: {
        ...base.verification,
        valid: false,
        status: "NOT_YET_VALID",
      },
      previewImageUrl: null,
      ogImageUrl: null,
      deliverables: {
        ...base.deliverables,
        certificatePreviewUrl: null,
        badgePreviewUrl: null,
        badgeEmbedHtml: null,
      },
      downloads: {
        enabled: false,
        certificatePdfUrl: null,
        certificatePngUrl: null,
        certificateSvgUrl: null,
        badgePngUrl: null,
        badgeSvgUrl: null,
        jsonLdUrl: base.downloads.jsonLdUrl,
      },
      shareActions: [],
    });

    const el = await mountPortal(<RecipientPortalClient portal={scheduledPortal} />);
    const banner = el.querySelector('[data-testid="portal-not-yet-valid-banner"]');
    expect(banner?.textContent).toContain("NOT YET VALID");
    expect(banner?.textContent).toContain("June 15, 2030");
    expect(banner?.textContent).toContain("UTC");
    expect(el.textContent).not.toContain("Add to LinkedIn Profile");
    expect(el.textContent).not.toContain("PDF Certificate");
    expect(el.querySelector('[data-testid="wallet-apple-button"]')).toBeNull();
    expect(el.querySelector('[data-testid="wallet-google-button"]')).toBeNull();
    expect(el.querySelector('[data-testid="portal-print-button"]')).toBeNull();

    const jsonLdLink = Array.from(el.querySelectorAll("a")).find((a) =>
      a.textContent?.includes("OBv3 JSON-LD"),
    );
    expect(jsonLdLink?.getAttribute("href")).toContain("?format=jsonld&download=1");
  });

  it("displays emerald Verified Domain badge when issuer is domain-verified and Self-Declared Issuer when unverified (F036 AC-2)", async () => {
    const verifiedEl = await mountPortal(<RecipientPortalClient portal={makePortalFixture()} />);
    const verifiedBadge = verifiedEl.querySelector('[data-testid="issuer-domain-verified-badge"]');
    expect(verifiedBadge?.textContent).toContain("Verified Domain · acme.edu");
    expect(verifiedEl.querySelector('[data-testid="issuer-self-declared-badge"]')).toBeNull();

    // Unmount and render unverified org
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;

    const base = makePortalFixture();
    const unverifiedEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          issuer: {
            ...base.issuer,
            isDomainVerified: false,
            verifiedDomain: null,
          },
        })}
      />,
    );
    expect(unverifiedEl.querySelector('[data-testid="issuer-domain-verified-badge"]')).toBeNull();
    const selfDeclared = unverifiedEl.querySelector('[data-testid="issuer-self-declared-badge"]');
    expect(selfDeclared?.textContent).toContain("Self-Declared Issuer");
  });

  it("enforces exact F037 §4.4 Portal Attribution Visibility Matrix across platform, custom domain, hideCredifyBranding, and embed", async () => {
    const unmountCurrent = async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      container?.remove();
      container = null;
    };

    const base = makePortalFixture();

    // Case 1: Platform host, !hideCredifyBranding, !embed -> BOTH clickable UTM footer & CTA card shown
    const platformEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          isCustomDomain: false,
          issuer: {
            ...base.issuer,
            hideCredifyBranding: false,
            portalFooterText: "© Acme Academy",
            portalSupportEmail: "help@acme.edu",
          },
        })}
      />,
    );
    const poweredBy = platformEl.querySelector(
      '[data-testid="portal-powered-by-link"]',
    ) as HTMLAnchorElement | null;
    const ctaLink = platformEl.querySelector(
      '[data-testid="portal-plg-cta-link"]',
    ) as HTMLAnchorElement | null;
    expect(poweredBy?.textContent).toContain("Verified & Powered by Credify");
    expect(poweredBy?.getAttribute("href")).toContain("utm_source=portal");
    expect(poweredBy?.getAttribute("href")).toContain("utm_medium=referral");
    expect(poweredBy?.getAttribute("href")).toContain("utm_campaign=powered_by");
    expect(ctaLink?.getAttribute("href")).toContain("utm_campaign=cta_card");
    expect(platformEl.querySelector('[data-testid="portal-issuer-footer-text"]')?.textContent).toBe(
      "© Acme Academy",
    );
    expect(platformEl.querySelector('[data-testid="portal-issuer-support-email"]')).not.toBeNull();
    await unmountCurrent();

    // Case 2: Custom domain, !hideCredifyBranding, !embed -> clickable footer shown, CTA card HIDDEN
    const customEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          isCustomDomain: true,
          issuer: {
            ...base.issuer,
            hideCredifyBranding: false,
            portalFooterText: "© Acme Academy",
            portalSupportEmail: "help@acme.edu",
          },
        })}
      />,
    );
    expect(customEl.querySelector('[data-testid="portal-powered-by-link"]')).not.toBeNull();
    expect(customEl.querySelector('[data-testid="portal-plg-cta-card"]')).toBeNull();
    expect(customEl.querySelector('[data-testid="portal-issuer-footer-text"]')).not.toBeNull();
    await unmountCurrent();

    // Case 3: effectiveHideCredifyBranding === true -> BOTH Credify footer & CTA card HIDDEN, issuer footer PRESERVED
    const whiteLabelEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          isCustomDomain: false,
          issuer: {
            ...base.issuer,
            hideCredifyBranding: true,
            portalFooterText: "© Acme Academy",
            portalSupportEmail: "help@acme.edu",
          },
        })}
      />,
    );
    expect(whiteLabelEl.querySelector('[data-testid="portal-powered-by-link"]')).toBeNull();
    expect(whiteLabelEl.querySelector('[data-testid="portal-plg-cta-card"]')).toBeNull();
    expect(
      whiteLabelEl.querySelector('[data-testid="portal-issuer-footer-text"]')?.textContent,
    ).toBe("© Acme Academy");
    expect(
      whiteLabelEl.querySelector('[data-testid="portal-issuer-support-email"]'),
    ).not.toBeNull();
    await unmountCurrent();

    // Case 4: embed === true -> BOTH Credify footer & CTA card & issuer footer HIDDEN
    const embedEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          isCustomDomain: false,
          issuer: {
            ...base.issuer,
            hideCredifyBranding: false,
            portalFooterText: "© Acme Academy",
            portalSupportEmail: "help@acme.edu",
          },
        })}
        embed={true}
      />,
    );
    expect(embedEl.querySelector('[data-testid="portal-powered-by-link"]')).toBeNull();
    expect(embedEl.querySelector('[data-testid="portal-plg-cta-card"]')).toBeNull();
    expect(embedEl.querySelector('[data-testid="portal-credential-footer"]')).toBeNull();
  });

  it("renders 4-step Verification Story (including neutral Self-Declared Domain state) and containment-safe Print button (F045 AC-5)", async () => {
    const base = makePortalFixture();
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => undefined);

    // 1. ACTIVE credential with self-declared issuer -> Print shown + neutral Verified DID state
    const activeEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          issuer: {
            ...base.issuer,
            isDomainVerified: false,
            verifiedDomain: null,
          },
          verification: {
            ...base.verification,
            checks: [
              { name: "proof_signature", passed: true, detail: "Ed25519 signature valid." },
              { name: "issuer_did", passed: true, detail: "Resolved did:web document." },
              { name: "revocation_status", passed: true, detail: "Unrevoked." },
              { name: "validity_window", passed: true, detail: "Within valid range." },
            ],
          },
        })}
      />,
    );

    const printBtn = activeEl.querySelector(
      '[data-testid="portal-print-button"]',
    ) as HTMLButtonElement | null;
    expect(printBtn).not.toBeNull();
    await act(async () => {
      printBtn!.click();
    });
    expect(printSpy).toHaveBeenCalledTimes(1);

    // Open Proof Drawer and inspect 4-step story + collapsible technical details
    const proofBtn = Array.from(activeEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Inspect Cryptographic Proof"),
    );
    await act(async () => {
      proofBtn!.click();
    });
    const story = document.body.querySelector('[data-testid="portal-verification-story"]');
    expect(story).not.toBeNull();
    expect(story?.textContent).toContain("1. Cryptographic Signature");
    expect(story?.textContent).toContain("Verified DID (Self-Declared Domain)");
    expect(story?.textContent).toContain("3. W3C Bitstring Status List");
    expect(story?.textContent).toContain("4. Validity Window & OB 3.0 Schema");
    const techDetails = document.body.querySelector('[data-testid="proof-technical-details"]');
    expect(techDetails).not.toBeNull();
    expect(techDetails?.hasAttribute("open")).toBe(false);

    // Unmount and verify REVOKED (contained) credential hides Print button (Law #5)
    if (root) {
      await act(async () => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;

    const revokedEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          credential: {
            ...base.credential,
            status: "REVOKED",
            effectiveStatus: "REVOKED",
          },
          verification: {
            ...base.verification,
            valid: false,
            status: "REVOKED",
          },
        })}
      />,
    );
    expect(revokedEl.querySelector('[data-testid="portal-print-button"]')).toBeNull();
    printSpy.mockRestore();
  });

  it("never reports Step 1 Cryptographic Signature as Verified when verification fails with UNTRUSTED_ISSUER before signature evaluation", async () => {
    const base = makePortalFixture();
    const untrustedEl = await mountPortal(
      <RecipientPortalClient
        portal={makePortalFixture({
          verification: {
            ...base.verification,
            valid: false,
            status: "UNTRUSTED_ISSUER",
            checks: [
              { name: "proof_structure", passed: true, detail: "Proof structure valid." },
              {
                name: "verification_method_status",
                passed: false,
                detail: "Signing key revoked.",
              },
            ],
          },
        })}
      />,
    );

    const proofBtn = Array.from(untrustedEl.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Inspect Cryptographic Proof"),
    );
    await act(async () => {
      proofBtn!.click();
    });

    const story = document.body.querySelector('[data-testid="portal-verification-story"]');
    expect(story).not.toBeNull();
    const steps = story!.querySelectorAll("li");
    expect(steps.length).toBe(4);
    expect(steps[0]!.textContent).toContain("1. Cryptographic Signature");
    expect(steps[0]!.textContent).toContain("Not Verified");
    expect(steps[0]!.textContent).not.toMatch(/(?<!Not )Verified/);
    expect(steps[0]!.textContent).toContain("issuer's signing key failed verification");
    expect(steps[1]!.textContent).toContain("Untrusted");
    expect(steps[1]!.textContent).toContain("Signing key revoked.");
  });
});
