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
});
