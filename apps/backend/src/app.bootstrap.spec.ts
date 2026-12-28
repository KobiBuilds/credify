import { describe, expect, it } from "vitest";
import {
  COOKIE_FREE_CORS_ALLOWED_HEADERS,
  COOKIE_FREE_CORS_EXPOSED_HEADERS,
  CREDENTIALED_CORS_EXPOSED_HEADERS,
  isCookieFreePublicCorsPath,
  parseTrustProxySetting,
} from "./app.bootstrap.js";

describe("app.bootstrap security helpers (SEC-M1, SEC-M7)", () => {
  it("disallows TRUST_PROXY=true across production (throw) and non-production (false) while permitting hop counts and subnets", () => {
    expect(() => parseTrustProxySetting("true", "production")).toThrow(/TRUST_PROXY="true"/);
    expect(() => parseTrustProxySetting("TRUE", "production")).toThrow(/TRUST_PROXY="true"/);
    expect(parseTrustProxySetting("true", "development")).toBe(false);
    expect(parseTrustProxySetting("false", "production")).toBe(false);
    expect(parseTrustProxySetting("0", "production")).toBe(0);
    expect(parseTrustProxySetting("1", "production")).toBe(1);
    expect(parseTrustProxySetting("2", "production")).toBe(2);
    expect(parseTrustProxySetting("loopback,linklocal", "production")).toBe("loopback,linklocal");
    expect(parseTrustProxySetting("", "production")).toBeNull();
    expect(parseTrustProxySetting(undefined, "production")).toBeNull();
  });

  it("classifies cookie-free public CORS paths case-insensitively without exposing /api/mcp/grants", () => {
    expect(isCookieFreePublicCorsPath("/api/public/analytics/events")).toBe(true);
    expect(isCookieFreePublicCorsPath("/API/PUBLIC/ANALYTICS/EVENTS")).toBe(true);
    expect(isCookieFreePublicCorsPath("/api/verify")).toBe(true);
    expect(isCookieFreePublicCorsPath("/api/mcp")).toBe(true);
    expect(isCookieFreePublicCorsPath("/api/mcp/grants")).toBe(false);
    expect(isCookieFreePublicCorsPath("/api/mcp/GRANTS")).toBe(false);
    expect(isCookieFreePublicCorsPath("/API/MCP/Grants/123")).toBe(false);
    expect(isCookieFreePublicCorsPath("/api/auth/me")).toBe(false);
    expect(isCookieFreePublicCorsPath("/api/orgs/current")).toBe(false);
  });

  it("exposes X-Request-Id across both cookie-free and credentialed CORS header lists (F029 AC-5)", () => {
    expect(COOKIE_FREE_CORS_EXPOSED_HEADERS.split(",").map((h) => h.trim())).toContain(
      "X-Request-Id",
    );
    expect(CREDENTIALED_CORS_EXPOSED_HEADERS.split(",").map((h) => h.trim())).toContain(
      "X-Request-Id",
    );
  });

  it("allows If-None-Match and exposes ETag for cookie-free public portal 304 revalidation (F042 AC-2)", () => {
    expect(COOKIE_FREE_CORS_ALLOWED_HEADERS.split(",").map((h) => h.trim())).toContain(
      "If-None-Match",
    );
    expect(COOKIE_FREE_CORS_EXPOSED_HEADERS.split(",").map((h) => h.trim())).toContain("ETag");
    expect(isCookieFreePublicCorsPath("/api/public/portal/credentials/abc123")).toBe(true);
    expect(isCookieFreePublicCorsPath("/api/public/portal/host-context")).toBe(false);
  });
});
