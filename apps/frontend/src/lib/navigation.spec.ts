import { describe, expect, it, vi } from "vitest";
import { isSafeBackpackOAuthReturnTo } from "@credify/helpers";
import {
  buildOAuthStartUrl,
  isLoopbackOriginUrl,
  isSafeExternalHttpUrl,
  safeNavigateExternal,
  safeOpenExternal,
  sanitizeClientReturnTo,
  sanitizeExternalUrl,
  slugifyName,
} from "./navigation";

describe("frontend navigation helpers", () => {
  it("sanitizes returnTo paths against open redirects including ASCII control-char bypasses (SEC-H4)", () => {
    expect(sanitizeClientReturnTo("/billing?checkout=success")).toBe("/billing?checkout=success");
    expect(sanitizeClientReturnTo("/invites/accept?token=abc")).toBe("/invites/accept?token=abc");
    expect(sanitizeClientReturnTo("//evil.example/steal")).toBe("/");
    expect(sanitizeClientReturnTo("https://evil.example/steal")).toBe("/");
    expect(sanitizeClientReturnTo("/\\evil.example")).toBe("/");
    expect(sanitizeClientReturnTo("javascript:alert(1)")).toBe("/");
    expect(sanitizeClientReturnTo("/\t/evil.example")).toBe("/");
    expect(sanitizeClientReturnTo("/\n/evil.example")).toBe("/");
    expect(sanitizeClientReturnTo("/\r/evil.example")).toBe("/");
    expect(sanitizeClientReturnTo("\t//evil.example")).toBe("/");
    expect(sanitizeClientReturnTo("/\u0000/evil.example")).toBe("/");
    expect(sanitizeClientReturnTo(null, "/onboarding")).toBe("/onboarding");

    expect(isSafeBackpackOAuthReturnTo("/backpack/oauth/authorize?client_id=abc&state=123")).toBe(
      true,
    );
    expect(isSafeBackpackOAuthReturnTo("/backpack/oauth/authorize?state=1\t2")).toBe(false);
    expect(isSafeBackpackOAuthReturnTo("\t/backpack/oauth/authorize?state=1")).toBe(false);
    expect(isSafeBackpackOAuthReturnTo("/backpack/oauth/authorize?state=1\r\n")).toBe(false);
    expect(isSafeBackpackOAuthReturnTo("/backpack/oauth/authorize?a=\\evil")).toBe(false);
    expect(isSafeBackpackOAuthReturnTo("/backpack/oauth/authorize?u=https://evil.example")).toBe(
      false,
    );
  });

  it("centralizes external URL sanitization, relative allowlists, loopback http, and native MCP schemes (SEC-L7)", () => {
    expect(sanitizeExternalUrl("https://certs.acme.edu/c/123")).toBe(
      "https://certs.acme.edu/c/123",
    );
    expect(sanitizeExternalUrl("http://localhost:4000/api/public/1")).toBe(
      "http://localhost:4000/api/public/1",
    );
    expect(sanitizeExternalUrl("http://127.0.0.1:3000/c/1")).toBe("http://127.0.0.1:3000/c/1");
    expect(
      sanitizeExternalUrl("http://localhost:4000/criteria", { allowLoopbackHttp: false }),
    ).toBeNull();
    expect(sanitizeExternalUrl("http://evil.example/phish")).toBeNull();
    expect(sanitizeExternalUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeExternalUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeExternalUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeExternalUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeExternalUrl("https://certs.acme.edu/\nfoo")).toBeNull();

    // Relative path allowlist with raw and percent-encoded traversal protection
    expect(
      sanitizeExternalUrl("/api/storage/public/orgs/org-1/logo.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBe("/api/storage/public/orgs/org-1/logo.png");
    expect(
      sanitizeExternalUrl("/api/storage/public/../private/secret.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBeNull();
    expect(
      sanitizeExternalUrl("/api/storage/public/%2e%2e/private/secret.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBeNull();
    expect(
      sanitizeExternalUrl("/api/storage/public/%2e./private/secret.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBeNull();
    expect(
      sanitizeExternalUrl("/api/storage/public/%5cprivate/secret.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBeNull();
    expect(
      sanitizeExternalUrl("//evil.example/api/storage/public/x.png", {
        allowRelativePaths: ["/api/storage/public/"],
      }),
    ).toBeNull();
    expect(sanitizeExternalUrl("\thttps://certs.acme.edu/c/123")).toBeNull();
    expect(sanitizeExternalUrl("\nhttps://certs.acme.edu/c/123")).toBeNull();

    // Explicit native MCP OAuth callback schemes (cursor:, claude:) while still blocking javascript:/data:/file:
    expect(
      sanitizeExternalUrl("cursor://anysphere.cursor-mcp/callback?code=123", {
        allowNativeSchemes: ["cursor:", "claude:"],
      }),
    ).toBe("cursor://anysphere.cursor-mcp/callback?code=123");
    expect(
      sanitizeExternalUrl("claude://oauth/callback?code=456", {
        allowNativeSchemes: ["cursor:", "claude:"],
      }),
    ).toBe("claude://oauth/callback?code=456");
    expect(
      sanitizeExternalUrl("javascript:alert(1)", {
        allowNativeSchemes: ["javascript:", "cursor:"],
      }),
    ).toBeNull();
    expect(
      sanitizeExternalUrl("file:///etc/passwd", {
        allowNativeSchemes: ["file:", "cursor:"],
      }),
    ).toBeNull();

    expect(isSafeExternalHttpUrl("https://acme.edu")).toBe(true);
    expect(isSafeExternalHttpUrl("cursor://callback")).toBe(false);
    expect(isLoopbackOriginUrl("http://localhost:3000")).toBe(true);
    expect(isLoopbackOriginUrl("https://certs.acme.edu")).toBe(false);

    // safeNavigateExternal & safeOpenExternal block unsafe schemes and invoke window APIs for safe URLs
    const assignSpy = vi.fn();
    const openSpy = vi.fn();
    const mockWin = {
      location: { assign: assignSpy },
      open: openSpy as unknown as typeof window.open,
    };

    expect(safeNavigateExternal("javascript:alert(1)", {}, mockWin)).toBe(false);
    expect(assignSpy).not.toHaveBeenCalled();
    expect(safeNavigateExternal("https://checkout.stripe.com/c/pay_123", {}, mockWin)).toBe(true);
    expect(assignSpy).toHaveBeenCalledWith("https://checkout.stripe.com/c/pay_123");

    expect(safeOpenExternal("data:text/html,evil", {}, mockWin)).toBe(false);
    expect(openSpy).not.toHaveBeenCalled();
    expect(safeOpenExternal("https://pay.google.com/gp/v/save/jwt", {}, mockWin)).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(
      "https://pay.google.com/gp/v/save/jwt",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("slugifies organization and workspace names", () => {
    expect(slugifyName("Acme University!")).toBe("acme-university");
    expect(slugifyName("  Engineering & Ops 2026  ")).toBe("engineering-ops-2026");
  });

  it("builds OAuth start URLs with inviteToken and sanitized returnTo", () => {
    expect(
      buildOAuthStartUrl("https://certs.acme.edu/api/", "generic-oidc", {
        inviteToken: "tok-123",
        returnTo: "/",
      }),
    ).toBe("https://certs.acme.edu/api/auth/oauth/generic-oidc?inviteToken=tok-123&returnTo=%2F");
  });
});
