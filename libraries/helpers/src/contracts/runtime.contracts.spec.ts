import { describe, expect, it } from "vitest";
import {
  DEFAULT_APP_VERSION,
  buildAttributionUrl,
  resolveAppVersion,
  resolveSupportLink,
  validateMarketingUrl,
  validateSupportEmail,
  validateSupportUrl,
} from "./runtime.contracts.js";

describe("resolveAppVersion", () => {
  it("returns DEFAULT_APP_VERSION when CREDIFY_VERSION is unset or blank", () => {
    expect(resolveAppVersion({})).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "" })).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "   " })).toBe(DEFAULT_APP_VERSION);
  });

  it("returns explicit SemVer, prerelease, and sha versions cleanly", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.5.0" })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "  0.5.0  " })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "1.2.3-rc.1+build.42" })).toBe(
      "1.2.3-rc.1+build.42",
    );
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.0.0-sha.69b0843" })).toBe("0.0.0-sha.69b0843");
  });

  it("strips a leading v prefix on SemVer release tags", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "v0.5.0" })).toBe("0.5.0");
    expect(resolveAppVersion({ CREDIFY_VERSION: "v2.1.0-beta.3" })).toBe("2.1.0-beta.3");
  });

  it("falls back safely when CREDIFY_VERSION contains unsafe characters or exceeds 64 chars", () => {
    expect(resolveAppVersion({ CREDIFY_VERSION: "0.5.0; rm -rf /" })).toBe(DEFAULT_APP_VERSION);
    expect(resolveAppVersion({ CREDIFY_VERSION: "<script>alert(1)</script>" })).toBe(
      DEFAULT_APP_VERSION,
    );
    expect(resolveAppVersion({ CREDIFY_VERSION: "a".repeat(65) })).toBe(DEFAULT_APP_VERSION);
  });
});

describe("support channel validators and resolver (F029 AC-1)", () => {
  it("accepts unset/blank values and valid https/http URLs according to allowHttp", () => {
    expect(validateSupportUrl(undefined)).toEqual({ valid: true });
    expect(validateSupportUrl(null)).toEqual({ valid: true });
    expect(validateSupportUrl("")).toEqual({ valid: true });
    expect(validateSupportUrl("   ")).toEqual({ valid: true });

    expect(
      validateSupportUrl("  https://support.example.com/help  ", { allowHttp: false }),
    ).toEqual({
      valid: true,
      normalized: "https://support.example.com/help",
    });
    expect(validateSupportUrl("http://localhost:8080/support", { allowHttp: true })).toEqual({
      valid: true,
      normalized: "http://localhost:8080/support",
    });
    expect(validateSupportUrl("http://support.example.com", { allowHttp: false }).valid).toBe(
      false,
    );
  });

  it("rejects unsafe URL schemes, embedded credentials, length overflows, and raw control chars", () => {
    for (const bad of [
      "javascript:alert(1)",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "https://user:pass@support.example.com",
      "https://user@support.example.com",
      "not-a-url",
      "\rhttps://support.example.com",
      "https://support.example.com\n",
      "\thttps://support.example.com",
      `https://support.example.com/${"a".repeat(2040)}`,
    ]) {
      expect(validateSupportUrl(bad, { allowHttp: true }).valid, `expected invalid: ${bad}`).toBe(
        false,
      );
    }
  });

  it("validates SUPPORT_EMAIL and rejects mailto: injection or control characters", () => {
    expect(validateSupportEmail(undefined)).toEqual({ valid: true });
    expect(validateSupportEmail("")).toEqual({ valid: true });
    expect(validateSupportEmail("  support+ops@example.com  ")).toEqual({
      valid: true,
      normalized: "support+ops@example.com",
    });

    for (const bad of [
      "help@example.com?cc=evil@example.com",
      "help@example.com#section",
      "help@example.com,evil@example.com",
      "help@example.com;bcc=evil@example.com",
      "help@example.com<script>",
      "help@example.com/path",
      "help@example.com\\path",
      "\nhelp@example.com",
      "help@example.com\r",
      "\thelp@example.com",
      "not-an-email",
      `${"a".repeat(310)}@example.com`,
    ]) {
      expect(validateSupportEmail(bad).valid, `expected invalid email: ${bad}`).toBe(false);
    }
  });

  it("resolves SUPPORT_URL with precedence over SUPPORT_EMAIL and falls back cleanly", () => {
    expect(
      resolveSupportLink({
        supportUrl: "https://status.example.com",
        supportEmail: "help@example.com",
      }),
    ).toEqual({
      href: "https://status.example.com",
      kind: "url",
      label: "Help & Support",
    });

    expect(
      resolveSupportLink({
        supportUrl: "javascript:alert(1)",
        supportEmail: "help@example.com",
      }),
    ).toEqual({
      href: "mailto:help@example.com",
      kind: "email",
      label: "Help & Support",
    });

    expect(
      resolveSupportLink({
        supportUrl: "http://support.example.com",
        supportEmail: "help@example.com",
        allowHttp: false,
      }),
    ).toEqual({
      href: "mailto:help@example.com",
      kind: "email",
      label: "Help & Support",
    });

    expect(
      resolveSupportLink({
        supportUrl: "javascript:alert(1)",
        supportEmail: "help@example.com?cc=evil@example.com",
      }),
    ).toBeNull();

    expect(resolveSupportLink({})).toBeNull();
  });
});

describe("marketing URL validation and UTM attribution builder (F037 §4.1)", () => {
  it("validates MARKETING_URL enforcing https:// and optional loopback http:// only", () => {
    expect(validateMarketingUrl(undefined)).toEqual({ valid: true });
    expect(validateMarketingUrl("")).toEqual({ valid: true });
    expect(
      validateMarketingUrl("  https://credify.example.org/register  ", {
        allowLoopbackHttp: false,
      }),
    ).toEqual({
      valid: true,
      normalized: "https://credify.example.org/register",
    });
    expect(
      validateMarketingUrl("http://localhost:3000/register", { allowLoopbackHttp: true }),
    ).toEqual({
      valid: true,
      normalized: "http://localhost:3000/register",
    });
    expect(
      validateMarketingUrl("http://127.0.0.1:3000/register", { allowLoopbackHttp: true }).valid,
    ).toBe(true);
    expect(
      validateMarketingUrl("http://localhost:3000/register", { allowLoopbackHttp: false }).valid,
    ).toBe(false);
    expect(
      validateMarketingUrl("http://credify.example.org/register", { allowLoopbackHttp: true })
        .valid,
    ).toBe(false);
    expect(validateMarketingUrl("javascript:alert(1)", { allowLoopbackHttp: true }).valid).toBe(
      false,
    );
    expect(
      validateMarketingUrl("https://user:pass@credify.example.org", { allowLoopbackHttp: true })
        .valid,
    ).toBe(false);
    expect(
      validateMarketingUrl("https://credify.example.org\n", { allowLoopbackHttp: true }).valid,
    ).toBe(false);
  });

  it("composes UTM attribution URLs via URLSearchParams without double '?' bugs", () => {
    const clean = buildAttributionUrl("https://credify.example.org/register", {
      source: "portal",
      medium: "referral",
      campaign: "powered_by",
    });
    expect(clean).toBe(
      "https://credify.example.org/register?utm_source=portal&utm_medium=referral&utm_campaign=powered_by",
    );

    const withExistingQuery = buildAttributionUrl(
      "https://credify.example.org/register?ref=partner&utm_campaign=old#signup",
      {
        source: "portal",
        medium: "referral",
        campaign: "cta_card",
      },
    );
    expect(withExistingQuery).toBe(
      "https://credify.example.org/register?ref=partner&utm_campaign=cta_card&utm_source=portal&utm_medium=referral#signup",
    );
    expect(withExistingQuery.split("?").length).toBe(2);
  });
});
