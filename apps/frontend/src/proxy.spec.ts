import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { proxy } from "./proxy";

describe("F011 Next.js 16 Host-Aware proxy.ts (AC-3)", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      MAIN_URL: "https://app.credify.io",
      FRONTEND_URL: "https://app.credify.io",
      API_BASE_URL: "https://api.credify.io/api",
      NODE_ENV: "production",
      ALLOW_HTTP_DID_WEB: "false",
    };
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("passes through platform hosts normally and strips external x-credify-portal-host headers", () => {
    const req = new NextRequest("https://app.credify.io/login", {
      headers: {
        host: "app.credify.io",
        "x-credify-portal-host": "evil.example.com",
      },
    });
    const res = proxy(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("rewrites / to /portal-home, allows /c/*, /verify, /p/*, and returns 404 for auth & dashboard routes on custom domains", () => {
    const rootRes = proxy(
      new NextRequest("https://certs.acme.edu/", {
        headers: { host: "certs.acme.edu" },
      }),
    );
    expect(rootRes.headers.get("x-middleware-rewrite")).toContain("/portal-home");

    for (const allowedPath of [
      "/c/cred-123",
      "/verify",
      "/p/ada-lovelace",
      "/favicon.ico",
      "/icon.svg",
      "/robots.txt",
    ]) {
      const res = proxy(
        new NextRequest(`https://certs.acme.edu${allowedPath}`, {
          headers: { host: "certs.acme.edu" },
        }),
      );
      expect(res.status).toBe(200);
    }

    for (const blockedPath of [
      "/login",
      "/register",
      "/forgot-password",
      "/reset-password",
      "/onboarding",
      "/domains",
      "/credentials",
      "/batch",
      "/analytics",
      "/backpack",
      "/settings",
      "/integrations/lms",
      "/lti/deep-link",
      "/oauth/authorize",
    ]) {
      const res = proxy(
        new NextRequest(`https://certs.acme.edu${blockedPath}`, {
          headers: { host: "certs.acme.edu" },
        }),
      );
      expect(res.status).toBe(404);
    }
  });

  it("bypasses host classification for /api/health in production across loopback, pod IP, and custom hosts (F019 AC-3)", () => {
    for (const host of ["127.0.0.1:3000", "10.128.0.42:3000", "certs.acme.edu"]) {
      const req = new NextRequest(`http://${host}/api/health`, {
        headers: { host },
      });
      const res = proxy(req);
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  it("ignores x-forwarded-host when TRUST_PROXY is unset, false, 0, or disallowed true (SEC-H5)", () => {
    for (const trustProxy of [undefined, "", "false", "0", "true"]) {
      if (trustProxy === undefined) {
        delete process.env.TRUST_PROXY;
      } else {
        process.env.TRUST_PROXY = trustProxy;
      }
      const req = new NextRequest("https://app.credify.io/login", {
        headers: {
          host: "app.credify.io",
          "x-forwarded-host": "certs.acme.edu",
        },
      });
      const res = proxy(req);
      // Platform /login must remain 200 (not misclassified as custom domain 404)
      expect(res.status).toBe(200);
      expect(res.headers.get("x-middleware-request-x-forwarded-host")).toBeNull();
    }
  });

  it("honors rightmost x-forwarded-host when TRUST_PROXY=1 on internal host and keeps custom-domain Host authoritative (SEC-H5)", () => {
    process.env.TRUST_PROXY = "1";

    // Internal host + comma-separated XFH selects rightmost trusted proxy value
    const internalReq = new NextRequest("http://frontend:3000/login", {
      headers: {
        host: "frontend:3000",
        "x-forwarded-host": "app.credify.io, certs.acme.edu",
      },
    });
    const internalRes = proxy(internalReq);
    expect(internalRes.status).toBe(404);

    // Custom-domain Host strictly wins over spoofed x-forwarded-host pointing to platform host
    const spoofedCustomReq = new NextRequest("https://certs.acme.edu/login", {
      headers: {
        host: "certs.acme.edu",
        "x-forwarded-host": "app.credify.io",
      },
    });
    expect(proxy(spoofedCustomReq).status).toBe(404);

    // Internal portal headers are stripped on forwarded request
    const stripReq = new NextRequest("https://app.credify.io/login", {
      headers: {
        host: "app.credify.io",
        "x-credify-portal-host": "evil.example",
        "x-credify-portal-secret": "forged-secret",
      },
    });
    const stripRes = proxy(stripReq);
    expect(stripRes.headers.get("x-middleware-request-x-credify-portal-host")).toBeNull();
    expect(stripRes.headers.get("x-middleware-request-x-credify-portal-secret")).toBeNull();

    // Explicit malformed Host header fails closed with 404 + CSP (never treated as platform host)
    const malformedHostRes = proxy(
      new NextRequest("https://app.credify.io/login", {
        headers: {
          host: "bad_host.example",
          "x-forwarded-proto": "https",
        },
      }),
    );
    expect(malformedHostRes.status).toBe(404);
    expect(malformedHostRes.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(malformedHostRes.headers.get("strict-transport-security")).toBeNull();
  });

  it("enforces unique per-request nonce CSP, route-aware frame-ancestors/form-action, and scoped HSTS (SEC-H6, SEC-M10)", () => {
    process.env.TRUST_PROXY = "1";

    const loginRes1 = proxy(
      new NextRequest("https://app.credify.io/login", {
        headers: { host: "app.credify.io", "x-forwarded-proto": "https" },
      }),
    );
    const loginRes2 = proxy(
      new NextRequest("https://app.credify.io/login", {
        headers: { host: "app.credify.io", "x-forwarded-proto": "https" },
      }),
    );

    const csp1 = loginRes1.headers.get("content-security-policy") ?? "";
    const csp2 = loginRes2.headers.get("content-security-policy") ?? "";
    const nonce1 = loginRes1.headers.get("x-middleware-request-x-nonce");
    const nonce2 = loginRes2.headers.get("x-middleware-request-x-nonce");
    expect(nonce1).toBeTruthy();
    expect(nonce2).toBeTruthy();
    expect(nonce1).not.toBe(nonce2);
    expect(csp1).toContain(`script-src 'self' 'nonce-${nonce1}'`);
    expect(csp1).not.toContain("'unsafe-eval'");
    expect(csp1).toContain("connect-src 'self' https://api.credify.io");
    expect(csp1).toContain("frame-ancestors 'none'");
    expect(csp1).toContain("form-action 'self'");
    expect(csp1).toContain("upgrade-insecure-requests");
    expect(loginRes1.headers.get("x-middleware-request-content-security-policy")).toBe(csp1);
    expect(csp2).toContain(`'nonce-${nonce2}'`);

    // Platform HTTPS HSTS includes includeSubDomains
    expect(loginRes1.headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );

    // Custom domain HTTPS HSTS omits includeSubDomains (SEC-M10) and emits CSP on /c/* and 404
    const embedRes = proxy(
      new NextRequest("https://certs.acme.edu/c/cred-123", {
        headers: { host: "certs.acme.edu", "x-forwarded-proto": "https" },
      }),
    );
    expect(embedRes.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(embedRes.headers.get("content-security-policy")).toContain("frame-ancestors https:");
    expect(embedRes.headers.get("content-security-policy")).toContain("form-action 'self'");

    const custom404Res = proxy(
      new NextRequest("https://certs.acme.edu/login", {
        headers: { host: "certs.acme.edu", "x-forwarded-proto": "https" },
      }),
    );
    expect(custom404Res.status).toBe(404);
    expect(custom404Res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(custom404Res.headers.get("strict-transport-security")).toBe("max-age=31536000");

    // LTI deep-link permits HTTPS form-action & frame-ancestors
    const ltiRes = proxy(
      new NextRequest("https://app.credify.io/lti/deep-link", {
        headers: { host: "app.credify.io", "x-forwarded-proto": "https" },
      }),
    );
    expect(ltiRes.headers.get("content-security-policy")).toContain("frame-ancestors https:");
    expect(ltiRes.headers.get("content-security-policy")).toContain("form-action 'self' https:");

    // HTTP Playwright / ALLOW_HTTP_DID_WEB=true omits upgrade-insecure-requests & HSTS and allows http API img-src
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.FRONTEND_URL = "http://localhost:3000";
    process.env.API_BASE_URL = "http://localhost:4000/api";
    const httpRes = proxy(
      new NextRequest("http://localhost:3000/login", {
        headers: { host: "localhost:3000" },
      }),
    );
    const httpCsp = httpRes.headers.get("content-security-policy") ?? "";
    expect(httpCsp).not.toContain("upgrade-insecure-requests");
    expect(httpCsp).toContain("img-src 'self' data: blob: https: http://localhost:4000");
    expect(httpCsp).toContain("connect-src 'self' http://localhost:4000");
    expect(httpRes.headers.get("strict-transport-security")).toBeNull();
  });

  it("conditionally scopes Cloudflare Turnstile CSP strictly when TURNSTILE_SITE_KEY is set and only on Turnstile routes (F036 AC-4)", () => {
    delete process.env.TURNSTILE_SITE_KEY;

    // Unset: zero Cloudflare directives anywhere, frame-src 'none' preserved (Law #3)
    for (const path of [
      "/register",
      "/forgot-password",
      "/backpack",
      "/backpack/oauth/authorize",
      "/login",
    ]) {
      const res = proxy(
        new NextRequest(`https://app.credify.io${path}`, {
          headers: { host: "app.credify.io" },
        }),
      );
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).not.toContain("challenges.cloudflare.com");
      expect(csp).toContain("frame-src 'none'");
    }

    // Set: allowed strictly on /register, /forgot-password, /backpack, and /backpack/*
    process.env.TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
    for (const allowedPath of [
      "/register",
      "/forgot-password",
      "/backpack",
      "/backpack/oauth/authorize",
    ]) {
      const res = proxy(
        new NextRequest(`https://app.credify.io${allowedPath}`, {
          headers: { host: "app.credify.io" },
        }),
      );
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).toMatch(/script-src [^;]*https:\/\/challenges\.cloudflare\.com/);
      expect(csp).toContain("frame-src https://challenges.cloudflare.com");
      expect(csp).toMatch(/connect-src [^;]*https:\/\/challenges\.cloudflare\.com/);
    }

    // Non-Turnstile routes still get zero Cloudflare directives and frame-src 'none'
    for (const otherPath of ["/login", "/", "/c/cred-1", "/verify"]) {
      const res = proxy(
        new NextRequest(`https://app.credify.io${otherPath}`, {
          headers: { host: "app.credify.io" },
        }),
      );
      const csp = res.headers.get("content-security-policy") ?? "";
      expect(csp).not.toContain("challenges.cloudflare.com");
      expect(csp).toContain("frame-src 'none'");
    }
  });
});
