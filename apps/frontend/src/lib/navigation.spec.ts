import { describe, expect, it } from "vitest";
import { isSafeBackpackOAuthReturnTo } from "@credify/helpers";
import { buildOAuthStartUrl, sanitizeClientReturnTo, slugifyName } from "./navigation";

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
