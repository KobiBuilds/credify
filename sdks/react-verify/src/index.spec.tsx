// @vitest-environment jsdom
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { gzipSync } from "node:zlib";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CredentialVerifier,
  matchesDidWebDomain,
  sanitizeHrefOrAssetUrl,
  verifyEd25519JwkSignatureWebCrypto,
  type Ed25519PublicJwk,
  type VerifierState,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

async function flushEffects(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((r) => setTimeout(r, 10));
  });
}

describe("@credify/react-verify", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = "";
  });

  it("enforces exact didWebDomain host/port and :orgs: segment boundary pinning", () => {
    expect(matchesDidWebDomain("did:web:acme.edu", "acme.edu")).toBe(true);
    expect(matchesDidWebDomain("did:web:acme.edu:orgs:engineering", "https://acme.edu/")).toBe(
      true,
    );
    expect(matchesDidWebDomain("did:web:localhost%3A4000:orgs:demo", "http://localhost:4000")).toBe(
      true,
    );
    expect(matchesDidWebDomain("did:web:acme.edu.evil.com", "acme.edu")).toBe(false);
    expect(matchesDidWebDomain("did:web:acme.edu.evil.com:orgs:engineering", "acme.edu")).toBe(
      false,
    );
  });

  it("resolves /api/storage/public/... relative logos and blocks javascript: XSS URLs", () => {
    expect(
      sanitizeHrefOrAssetUrl(
        "/api/storage/public/orgs/org-1/logo.png",
        "https://certs.acme.edu/api",
      ),
    ).toBe("https://certs.acme.edu/api/storage/public/orgs/org-1/logo.png");
    expect(sanitizeHrefOrAssetUrl("/api/storage/public/orgs/org-1/logo.png")).toBe(
      "/api/storage/public/orgs/org-1/logo.png",
    );
    expect(sanitizeHrefOrAssetUrl("//evil.example/logo.png")).toBeNull();
    expect(sanitizeHrefOrAssetUrl("/\\evil.example/logo.png")).toBeNull();
    expect(sanitizeHrefOrAssetUrl("/c/123\r\n")).toBeNull();
    expect(sanitizeHrefOrAssetUrl("javascript:alert(1)", "https://certs.acme.edu/api")).toBeNull();
    expect(sanitizeHrefOrAssetUrl("data:text/html,<script>1</script>")).toBeNull();
    expect(sanitizeHrefOrAssetUrl("http://127.0.0.1:3000/c/123")).toBe(
      "http://127.0.0.1:3000/c/123",
    );
  });

  it("renders VALID, REVOKED (with revocationReason), EXPIRED, and UNTRUSTED_ISSUER states safely", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");

    const renderVerifier = async (props: Parameters<typeof CredentialVerifier>[0]) => {
      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(<CredentialVerifier {...props} />);
      });
      await flushEffects();
      return {
        container,
        unmount: async () => {
          await act(async () => root.unmount());
        },
      };
    };

    // 1. VALID with relative storage logo & blocked javascript: portalUrl (F031 prefixed IDs + publicCode)
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          credential: {
            id: "crd_0196f8a2b3c47abc8def012345",
            publicCode: "7xKpQ9mN2bR4",
            recipientName: "Ada Lovelace",
            achievementName: "Open Badges Architect",
            issuedAt: "2026-11-01T00:00:00.000Z",
          },
          issuer: {
            name: "Acme University",
            logoUrl: "/api/storage/public/orgs/acme/logo.png",
            activeDidUri: "did:web:acme.edu:orgs:org_0196f8a2b3c47abc8def012345",
          },
          verification: {
            valid: true,
            status: "VALID",
            issuerDid: "did:web:acme.edu:orgs:org_0196f8a2b3c47abc8def012345",
            subjectName: "Ada Lovelace",
            achievementName: "Open Badges Architect",
            checks: [{ name: "signature", passed: true, detail: "Ed25519 valid" }],
          },
          canonicalPortalUrl: "javascript:alert('xss')",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const states: VerifierState[] = [];
    const v1 = await renderVerifier({
      credentialId: "7xKpQ9mN2bR4",
      apiBaseUrl: "https://api.acme.edu/api",
      didWebDomain: "acme.edu",
      onVerified: (s) => states.push(s),
    });

    expect(v1.container.querySelector("[data-credify-status='VALID']")).not.toBeNull();
    expect(v1.container.textContent).toContain("Ada Lovelace");
    const img = v1.container.querySelector("img");
    expect(img?.getAttribute("src")).toBe(
      "https://api.acme.edu/api/storage/public/orgs/acme/logo.png",
    );
    expect(v1.container.querySelector("a")).toBeNull();
    const lastState = states[states.length - 1];
    expect(lastState?.state).toBe("verified");
    if (lastState?.state === "verified") {
      expect(lastState.data.credentialId).toBe("crd_0196f8a2b3c47abc8def012345");
      expect(lastState.data.publicCode).toBe("7xKpQ9mN2bR4");
    }
    await v1.unmount();

    // 2. REVOKED with revocationReason
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          credential: {
            id: "cred-revoked",
            recipientName: "Bob",
            achievementName: "Safety Cert",
            revokedAt: "2026-11-10T00:00:00.000Z",
            revocationReason: "Issued in error",
          },
          issuer: { name: "Acme", activeDidUri: "did:web:acme.edu" },
          verification: {
            valid: false,
            status: "REVOKED",
            issuerDid: "did:web:acme.edu",
            revokedAt: "2026-11-10T00:00:00.000Z",
            revocationReason: "Issued in error",
            checks: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v2 = await renderVerifier({ credentialId: "cred-revoked" });
    expect(v2.container.querySelector("[data-credify-status='REVOKED']")).not.toBeNull();
    expect(v2.container.textContent).toContain("Issued in error");
    await v2.unmount();

    // 3. EXPIRED + UNTRUSTED_ISSUER via credentialJson POST /verify ({ credential })
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          valid: true,
          status: "VALID",
          issuerDid: "did:web:acme.edu.attacker.com:orgs:fake",
          subjectName: "Eve",
          achievementName: "Spoofed",
          checks: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v3 = await renderVerifier({
      credentialJson: { id: "urn:uuid:spoof" },
      apiBaseUrl: "https://api.acme.edu/api",
      didWebDomain: "acme.edu",
    });
    expect(v3.container.querySelector("[data-credify-status='UNTRUSTED_ISSUER']")).not.toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.acme.edu/api/verify",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ credential: { id: "urn:uuid:spoof" } }),
      }),
    );
    await v3.unmount();

    // 4. F026: credentialId + recipientIdentifier routes through /public/credentials/:id + POST /verify
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: "https://acme.edu/api/public/credentials/cred-93" }), {
          status: 200,
          headers: { "Content-Type": "application/vc+ld+json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: false,
            status: "RECIPIENT_MISMATCH",
            issuerDid: "did:web:acme.edu",
            recipientVerified: false,
            checks: [{ name: "recipient_match", passed: false, detail: "Mismatch" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    const v4 = await renderVerifier({
      credentialId: "cred-93",
      recipientIdentifier: "other@example.org",
      apiBaseUrl: "https://api.acme.edu/api",
    });
    expect(v4.container.querySelector("[data-credify-status='RECIPIENT_MISMATCH']")).not.toBeNull();
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.acme.edu/api/verify",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          credential: { id: "https://acme.edu/api/public/credentials/cred-93" },
          recipientIdentifier: "other@example.org",
        }),
      }),
    );
    await v4.unmount();

    // 5. F026/F040: Compact JWS string passed directly via credentialJson + SUSPENDED banner
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          valid: false,
          status: "SUSPENDED",
          suspendedAt: "2026-11-12T00:00:00.000Z",
          suspensionReason: "Pending verification audit",
          statusMessage: "Under audit",
          proofFormat: "SD_JWT_VC",
          checks: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v5 = await renderVerifier({
      credentialJson: "eyJhbGciOiJFZERTQSJ9.eyJ0eXBlIjoiVmVyaWZpYWJsZUNyZWRlbnRpYWwifQ.sig",
      apiBaseUrl: "https://api.acme.edu/api",
    });
    expect(v5.container.querySelector("[data-credify-status='SUSPENDED']")).not.toBeNull();
    expect(v5.container.querySelector("[data-credify-suspended-banner='true']")).not.toBeNull();
    expect(v5.container.textContent).toContain("Credential Suspended");
    expect(v5.container.textContent).toContain("2026-11-12");
    expect(v5.container.textContent).toContain("Pending verification audit");
    expect(v5.container.textContent).toContain("Under audit");
    await v5.unmount();

    // 6. F027: Embedded endorsements propagated via portal credentialId branch
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          credential: { id: "cred-end-portal", achievementName: "Endorsed Course" },
          verification: {
            valid: true,
            status: "VALID",
            credentialType: "AchievementCredential",
            endorsements: [
              {
                targetType: "achievement",
                targetId: "https://acme.edu/api/public/achievements/tpl-1",
                endorsementId: "https://board.org/endorsements/e1",
                endorserDid: "did:web:board.org",
                endorserName: "Accreditation Board",
                endorsementComment: "Approved curriculum",
                proofFormat: "DATA_INTEGRITY",
                valid: true,
                status: "VALID",
                issuedAt: "2026-06-01T00:00:00.000Z",
                expiresAt: null,
                checks: [],
              },
            ],
            checks: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v6 = await renderVerifier({ credentialId: "cred-end-portal" });
    expect(v6.container.querySelector("[data-credify-endorsements='1']")).not.toBeNull();
    expect(v6.container.textContent).toContain("Accreditation Board");
    expect(v6.container.textContent).toContain("Approved curriculum");
    await v6.unmount();

    // 7. F027: Standalone EndorsementCredential via credentialJson /api/verify branch
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          valid: true,
          status: "VALID",
          credentialType: "EndorsementCredential",
          achievementName: "Quality Seal",
          endorsedTargetId: "did:web:acme.edu",
          endorsementComment: "Verified institution",
          issuerDid: "did:web:board.org",
          checks: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v7 = await renderVerifier({
      credentialJson: { type: ["VerifiableCredential", "EndorsementCredential"] },
      apiBaseUrl: "https://api.acme.edu/api",
    });
    expect(v7.container.textContent).toContain("Endorsement Credential");
    expect(v7.container.textContent).toContain("did:web:acme.edu");
    expect(v7.container.textContent).toContain("Verified institution");
    await v7.unmount();

    // 8. F028: ecdsa-sd-2023 selectiveDisclosure propagated on both credentialId & credentialJson branches
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          credential: { id: "cred-sd-portal", achievementName: "Privacy Badge" },
          verification: {
            valid: true,
            status: "VALID",
            cryptosuite: "ecdsa-sd-2023",
            selectiveDisclosure: {
              isBaseProof: false,
              isDerivedProof: true,
              mandatoryPointersCount: 10,
              revealedStatementCount: 14,
            },
            checks: [],
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const sdStates: VerifierState[] = [];
    const v8 = await renderVerifier({
      credentialId: "cred-sd-portal",
      onVerified: (s) => sdStates.push(s),
    });
    expect(
      v8.container.querySelector("[data-credify-selective-disclosure='derived']"),
    ).not.toBeNull();
    expect(v8.container.textContent).toContain("Selective Disclosure");
    const lastSd = sdStates[sdStates.length - 1];
    expect(lastSd?.state).toBe("verified");
    if (lastSd?.state === "verified") {
      expect(lastSd.data.cryptosuite).toBe("ecdsa-sd-2023");
      expect(lastSd.data.selectiveDisclosure?.isDerivedProof).toBe(true);
    }
    await v8.unmount();

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          valid: true,
          status: "VALID",
          cryptosuite: "ecdsa-sd-2023",
          selectiveDisclosure: {
            isBaseProof: false,
            isDerivedProof: true,
            revealedStatementCount: 12,
          },
          achievementName: "Derived Badge",
          checks: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    const v9 = await renderVerifier({
      credentialJson: { id: "urn:uuid:derived-sd" },
      apiBaseUrl: "https://api.acme.edu/api",
    });
    expect(
      v9.container.querySelector("[data-credify-selective-disclosure='derived']"),
    ).not.toBeNull();
    await v9.unmount();
  });

  it("verifies detached Ed25519 signatures via WebCrypto", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const jwk = publicKey.export({ format: "jwk" }) as Ed25519PublicJwk;
    const message = new TextEncoder().encode("credify-obv3-detached-payload");
    const signature = new Uint8Array(sign(null, Buffer.from(message), privateKey));

    expect(
      await verifyEd25519JwkSignatureWebCrypto({
        messageBytes: message,
        signatureBytes: signature,
        publicKeyJwk: jwk,
      }),
    ).toBe(true);

    const tampered = new Uint8Array(message);
    tampered[0] ^= 0xff;
    expect(
      await verifyEd25519JwkSignatureWebCrypto({
        messageBytes: tampered,
        signatureBytes: signature,
        publicKeyJwk: jwk,
      }),
    ).toBe(false);
  });

  it("stays under 15 KB gzipped with zero runtime dependencies and renders built ESM/CJS bundles", async () => {
    const pkg = JSON.parse(readFileSync(path.join(pkgRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    expect(Object.keys(pkg.dependencies ?? {})).toHaveLength(0);
    expect(pkg.peerDependencies).toEqual({ react: "^18.0.0 || ^19.0.0" });

    const distPath = path.join(pkgRoot, "dist/index.js");
    const distCjsPath = path.join(pkgRoot, "dist/index.cjs");
    if (process.env.CI === "true") {
      expect(existsSync(distPath)).toBe(true);
      expect(existsSync(distCjsPath)).toBe(true);
    }
    if (existsSync(distPath)) {
      const distBuf = readFileSync(distPath);
      expect(distBuf.byteLength).toBeLessThan(40 * 1024);
      expect(gzipSync(distBuf).byteLength).toBeLessThan(15 * 1024);

      const esmMod = (await import(pathToFileURL(distPath).href)) as {
        CredentialVerifier: typeof CredentialVerifier;
      };
      const esmHtml = renderToStaticMarkup(createElement(esmMod.CredentialVerifier, {}));
      expect(esmHtml).toContain("Provide a credentialId or credentialJson to verify");
    }
    if (existsSync(distCjsPath)) {
      const requireCjs = createRequire(import.meta.url);
      const cjsMod = requireCjs(distCjsPath) as {
        CredentialVerifier: typeof CredentialVerifier;
      };
      const cjsHtml = renderToStaticMarkup(createElement(cjsMod.CredentialVerifier, {}));
      expect(cjsHtml).toContain("Provide a credentialId or credentialJson to verify");
    }
  });

  it("renders unknown future verification statuses safely without throwing and cleans up matchMedia listener on theme=auto (SEC-L8)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch");
    const addEventListener = vi.fn();
    const removeEventListener = vi.fn();
    const matchMediaMock = vi.fn().mockReturnValue({
      matches: true,
      addEventListener,
      removeEventListener,
    });
    const prevMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: matchMediaMock,
    });

    try {
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: false,
            status: "FUTURE_POLICY_HOLD",
            issuerDid: "did:web:acme.edu",
            subjectName: "Ada Lovelace",
            achievementName: "Future Status Test",
            checks: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );

      const container = document.createElement("div");
      document.body.appendChild(container);
      const root = createRoot(container);
      await act(async () => {
        root.render(
          <CredentialVerifier
            credentialJson={{ id: "urn:uuid:future-status" }}
            apiBaseUrl="https://api.acme.edu/api"
            theme="auto"
          />,
        );
      });
      await flushEffects();

      const badge = container.querySelector("[data-credify-status='FUTURE_POLICY_HOLD']");
      expect(badge).not.toBeNull();
      expect(badge?.textContent).toBe("FUTURE POLICY HOLD");
      expect(matchMediaMock).toHaveBeenCalledWith("(prefers-color-scheme: light)");
      expect(addEventListener).toHaveBeenCalledWith("change", expect.any(Function));

      await act(async () => root.unmount());
      expect(removeEventListener).toHaveBeenCalledWith("change", expect.any(Function));

      // Prototype property names (e.g. "constructor" / "toString") must not resolve to Object.prototype functions
      fetchMock.mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            valid: false,
            status: "constructor",
            issuerDid: "did:web:acme.edu",
            subjectName: "Ada",
            achievementName: "Proto Key Test",
            checks: [],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      const container2 = document.createElement("div");
      document.body.appendChild(container2);
      const root2 = createRoot(container2);
      await act(async () => {
        root2.render(
          <CredentialVerifier
            credentialJson={{ id: "urn:uuid:proto-key" }}
            apiBaseUrl="https://api.acme.edu/api"
          />,
        );
      });
      await flushEffects();
      const protoBadge = container2.querySelector("[data-credify-status='constructor']");
      expect(protoBadge).not.toBeNull();
      expect(protoBadge?.textContent).toBe("constructor");
      await act(async () => root2.unmount());
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: prevMatchMedia,
      });
    }
  });
});
