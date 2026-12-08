import { describe, expect, it } from "vitest";
import {
  isExpectedUnauthConsoleError,
  resolveAndValidateLiveTarget,
} from "../../test/e2e/live/live-safety.util";

describe("F024 test:e2e:live production safety guard (AC-1)", () => {
  it("allows loopback targets without CREDIFY_LIVE_QA_ALLOW_MUTATIONS", () => {
    const resolved = resolveAndValidateLiveTarget({
      LIVE_FRONTEND_URL: "http://localhost:3000/",
      LIVE_API_BASE_URL: "http://127.0.0.1:4000/api/",
    });
    expect(resolved).toEqual({
      frontendUrl: "http://localhost:3000",
      apiBaseUrl: "http://127.0.0.1:4000/api",
      apiOrigin: "http://127.0.0.1:4000",
    });
  });

  it("fails closed against remote hosts without CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true", () => {
    expect(() =>
      resolveAndValidateLiveTarget({
        LIVE_FRONTEND_URL: "https://dev-app.example.com",
        LIVE_API_BASE_URL: "https://dev-api.example.com/api",
      }),
    ).toThrow(/CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true/);
  });

  it("allows non-denylisted remote hosts when CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true", () => {
    const resolved = resolveAndValidateLiveTarget({
      LIVE_FRONTEND_URL: "https://dev-app.example.com",
      LIVE_API_BASE_URL: "https://dev-api.example.com/api",
      CREDIFY_LIVE_QA_ALLOW_MUTATIONS: "true",
      LIVE_PROD_HOST_DENYLIST: "app.example.com,api.example.com",
    });
    expect(resolved.frontendUrl).toBe("https://dev-app.example.com");
  });

  it("fails closed against denylisted production hosts even when CREDIFY_LIVE_QA_ALLOW_MUTATIONS=true", () => {
    expect(() =>
      resolveAndValidateLiveTarget({
        LIVE_FRONTEND_URL: "https://app.example.com",
        LIVE_API_BASE_URL: "https://api.example.com/api",
        CREDIFY_LIVE_QA_ALLOW_MUTATIONS: "true",
        LIVE_PROD_HOST_DENYLIST: "https://app.example.com,api.example.com",
      }),
    ).toThrow(/denylisted production host/);
  });

  it("matches expected unauthenticated 401 session probes over both HTTP/1.1 and HTTP/2", () => {
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 401 (Unauthorized)",
        "http://localhost:4000/api/auth/me",
      ),
    ).toBe(true);
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 401 ()",
        "https://dev-api.example.com/api/learner/backpack",
      ),
    ).toBe(true);
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 401 ()",
        "https://dev-api.example.com/api/auth/refresh?retry=1#hash",
      ),
    ).toBe(true);
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 401 ()",
        "https://dev-api.example.com/foo/api/auth/me",
      ),
    ).toBe(false);
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 401 ()",
        "https://dev-api.example.com/api/credentials",
      ),
    ).toBe(false);
    expect(
      isExpectedUnauthConsoleError(
        "Failed to load resource: the server responded with a status of 500 ()",
        "https://dev-api.example.com/api/learner/backpack",
      ),
    ).toBe(false);
  });
});
