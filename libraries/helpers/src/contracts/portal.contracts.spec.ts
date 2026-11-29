import { describe, expect, it } from "vitest";
import { isPlatformHost, normalizePortalHost } from "./portal.contracts.js";

describe("F011 Portal Host Helpers", () => {
  it("normalizes hostnames, strips ports and trailing dots, handles IPv6, and rejects malformed values", () => {
    expect(normalizePortalHost("CERTS.ACME.EDU:443")).toBe("certs.acme.edu");
    expect(normalizePortalHost("certs.acme.edu.")).toBe("certs.acme.edu");
    expect(normalizePortalHost("certs.acme.edu:3000, proxy.internal")).toBe("certs.acme.edu");
    expect(normalizePortalHost("[::1]:3000")).toBe("[::1]");
    expect(normalizePortalHost("localhost:4000")).toBe("localhost");
    expect(normalizePortalHost("127.0.0.1:4000")).toBe("127.0.0.1");
    expect(normalizePortalHost("bad host/path")).toBeNull();
    expect(normalizePortalHost("evil.com:notaport")).toBeNull();
    expect(normalizePortalHost("")).toBeNull();
    expect(normalizePortalHost(undefined)).toBeNull();
  });

  it("classifies platform vs custom domain hosts consistently across production and local dev", () => {
    const prodEnv = {
      mainUrl: "https://app.credify.io",
      frontendUrl: "https://app.credify.io",
      apiBaseUrl: "https://api.credify.io/api",
      internalApiUrl: "http://backend:4000",
      nodeEnv: "production",
      allowHttpDidWeb: "false",
    };

    expect(isPlatformHost("app.credify.io", prodEnv)).toBe(true);
    expect(isPlatformHost("api.credify.io", prodEnv)).toBe(true);
    expect(isPlatformHost("backend", prodEnv)).toBe(true);
    expect(isPlatformHost("localhost", prodEnv)).toBe(false);
    expect(isPlatformHost("certs.acme.edu", prodEnv)).toBe(false);

    const devEnv = {
      ...prodEnv,
      nodeEnv: "development",
    };
    expect(isPlatformHost("localhost", devEnv)).toBe(true);
    expect(isPlatformHost("127.0.0.1", devEnv)).toBe(true);
    expect(isPlatformHost("[::1]", devEnv)).toBe(true);
    expect(isPlatformHost("certs.acme.test", devEnv)).toBe(false);
  });
});
