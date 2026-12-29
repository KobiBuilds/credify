import { HttpStatus } from "@nestjs/common";
import type { Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { PortalQuarantinedException, type PublicPortalService } from "@credify/server";
import { PublicPortalController, matchesIfNoneMatch } from "./public-portal.controller.js";

function createMockResponse() {
  const headers = new Map<string, string>();
  const varyHeaders: string[] = [];
  let statusCode = HttpStatus.OK;

  const res = {
    vary(field: string) {
      varyHeaders.push(field);
      return res;
    },
    setHeader(name: string, value: string) {
      headers.set(name.toLowerCase(), value);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
  };

  return {
    res: res as unknown as Response,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    getVary: () => varyHeaders,
    getStatus: () => statusCode,
  };
}

function makePortalCredential(overrides?: {
  effectiveStatus?: string;
  valid?: boolean;
  isTest?: boolean;
}) {
  return {
    credential: {
      id: "crd_test_1",
      publicCode: "abc123456789",
      effectiveStatus: overrides?.effectiveStatus ?? "ACTIVE",
      isTest: overrides?.isTest ?? false,
      recipientName: "Ada Lovelace",
      achievementName: "Foundations of Computing",
    },
    verification: {
      valid: overrides?.valid ?? true,
      status: overrides?.valid === false ? "REVOKED" : "VALID",
    },
    issuer: { name: "Acme Academy" },
    deliverables: {},
    downloads: {},
  };
}

describe("PublicPortalController (F042 AC-2)", () => {
  it("matches weak/strong ETag, comma-separated lists, and wildcard in If-None-Match (RFC 9110 §13.1.2)", () => {
    const etag = 'W/"0123456789abcdef"';
    expect(matchesIfNoneMatch(undefined, etag)).toBe(false);
    expect(matchesIfNoneMatch('W/"0123456789abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch('"0123456789abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch('"other", W/"0123456789abcdef"', etag)).toBe(true);
    expect(matchesIfNoneMatch("*", etag)).toBe(true);
    expect(matchesIfNoneMatch('W/"fedcba9876543210"', etag)).toBe(false);
  });

  it("emits public 15s + 30s SWR Cache-Control, Vary, weak ETag, and 304 Not Modified for ACTIVE valid live credentials", async () => {
    const payload = makePortalCredential();
    const portalService = {
      resolveEffectivePortalHost: vi.fn().mockReturnValue("certs.example.org"),
      getPortalCredential: vi.fn().mockResolvedValue(payload),
    } as unknown as PublicPortalService;

    const controller = new PublicPortalController(portalService);

    // 1. Initial GET returns 200 with public cache headers and weak ETag
    const first = createMockResponse();
    const body = await controller.getPortalCredential(
      "abc123456789",
      "certs.example.org",
      undefined,
      undefined,
      undefined,
      first.res,
    );
    expect(body).toEqual(payload);
    expect(first.getStatus()).toBe(HttpStatus.OK);
    expect(first.getVary()).toEqual(["Host", "X-Credify-Portal-Host"]);
    expect(first.getHeader("cache-control")).toBe("public, max-age=15, stale-while-revalidate=30");
    const etag = first.getHeader("etag");
    expect(etag).toMatch(/^W\/"[0-9a-f]{16}"$/);

    // 2. Conditional GET with matching If-None-Match returns 304 with empty body & preserved headers
    const second = createMockResponse();
    const notModifiedBody = await controller.getPortalCredential(
      "abc123456789",
      "certs.example.org",
      undefined,
      undefined,
      etag,
      second.res,
    );
    expect(notModifiedBody).toBeUndefined();
    expect(second.getStatus()).toBe(HttpStatus.NOT_MODIFIED);
    expect(second.getHeader("etag")).toBe(etag);
    expect(second.getHeader("cache-control")).toBe("public, max-age=15, stale-while-revalidate=30");
    expect(second.getVary()).toEqual(["Host", "X-Credify-Portal-Host"]);
  });

  it("emits short must-revalidate Cache-Control for revoked, suspended, expired, invalid, or test credentials", async () => {
    for (const variant of [
      { effectiveStatus: "REVOKED", valid: false, isTest: false },
      { effectiveStatus: "SUSPENDED", valid: false, isTest: false },
      { effectiveStatus: "EXPIRED", valid: false, isTest: false },
      { effectiveStatus: "NOT_YET_VALID", valid: false, isTest: false },
      { effectiveStatus: "ACTIVE", valid: false, isTest: false },
      { effectiveStatus: "ACTIVE", valid: true, isTest: true },
    ]) {
      const portalService = {
        resolveEffectivePortalHost: vi.fn().mockReturnValue("certs.example.org"),
        getPortalCredential: vi.fn().mockResolvedValue(makePortalCredential(variant)),
      } as unknown as PublicPortalService;

      const controller = new PublicPortalController(portalService);
      const mockRes = createMockResponse();
      await controller.getPortalCredential(
        "abc123456789",
        "certs.example.org",
        undefined,
        undefined,
        undefined,
        mockRes.res,
      );
      expect(mockRes.getHeader("cache-control")).toBe("public, max-age=5, must-revalidate");
      expect(mockRes.getHeader("etag")).toMatch(/^W\/"[0-9a-f]{16}"$/);
    }
  });

  it("sets eager Cache-Control: no-store before awaiting service so 451 quarantine and 404 errors are never cached", async () => {
    const portalService = {
      resolveEffectivePortalHost: vi.fn().mockReturnValue("quarantined.example.org"),
      getPortalCredential: vi.fn().mockRejectedValue(new PortalQuarantinedException()),
    } as unknown as PublicPortalService;

    const controller = new PublicPortalController(portalService);
    const mockRes = createMockResponse();

    await expect(
      controller.getPortalCredential(
        "abc123456789",
        "quarantined.example.org",
        undefined,
        undefined,
        undefined,
        mockRes.res,
      ),
    ).rejects.toThrow(PortalQuarantinedException);

    expect(mockRes.getHeader("cache-control")).toBe("no-store");
    expect(mockRes.getHeader("etag")).toBeUndefined();
  });

  it("keeps Cache-Control: private, no-store without ETag and sets X-Robots-Tag on UNLISTED_NOINDEX, and sets X-Robots-Tag when searchEngineIndexing=false (F043 AC-6)", async () => {
    const unlistedDto = {
      credential: {
        effectiveStatus: "ACTIVE",
        isTest: false,
        visibility: "UNLISTED_NOINDEX",
      },
      verification: { valid: true },
      searchEngineIndexing: false,
    };
    const publicNoIndexDto = {
      credential: {
        effectiveStatus: "ACTIVE",
        isTest: false,
        visibility: "PUBLIC",
      },
      verification: { valid: true },
      searchEngineIndexing: false,
    };
    const portalService = {
      resolveEffectivePortalHost: vi.fn().mockReturnValue("app.example.org"),
      getPortalCredential: vi
        .fn()
        .mockResolvedValueOnce(unlistedDto)
        .mockResolvedValueOnce(publicNoIndexDto),
    } as unknown as PublicPortalService;

    const controller = new PublicPortalController(portalService);

    const unlistedRes = createMockResponse();
    await controller.getPortalCredential(
      "unlisted1234",
      "app.example.org",
      undefined,
      undefined,
      undefined,
      unlistedRes.res,
    );
    expect(unlistedRes.getHeader("cache-control")).toBe("private, no-store");
    expect(unlistedRes.getHeader("etag")).toBeUndefined();
    expect(unlistedRes.getHeader("x-robots-tag")).toBe("noindex, nofollow");

    const noIndexRes = createMockResponse();
    await controller.getPortalCredential(
      "publicnoindex1",
      "app.example.org",
      undefined,
      undefined,
      undefined,
      noIndexRes.res,
    );
    expect(noIndexRes.getHeader("cache-control")).toBe(
      "public, max-age=15, stale-while-revalidate=30",
    );
    expect(noIndexRes.getHeader("etag")).toMatch(/^W\/"[a-f0-9]{16}"$/);
    expect(noIndexRes.getHeader("x-robots-tag")).toBe("noindex, nofollow");
  });

  it("emits Cache-Control: private, max-age=15 and Vary: Origin, Host, X-Credify-Portal-Host on host-context (no-store on error)", async () => {
    const hostDto = {
      mode: "platform" as const,
      hostname: "app.example.org",
      organization: null,
    };
    const portalService = {
      resolveEffectivePortalHost: vi.fn().mockReturnValue("app.example.org"),
      resolveHostContext: vi
        .fn()
        .mockResolvedValueOnce(hostDto)
        .mockRejectedValueOnce(new PortalQuarantinedException()),
    } as unknown as PublicPortalService;

    const controller = new PublicPortalController(portalService);

    const okRes = createMockResponse();
    const body = await controller.getHostContext(
      "app.example.org",
      undefined,
      undefined,
      okRes.res,
    );
    expect(body).toEqual(hostDto);
    expect(okRes.getVary()).toEqual(["Origin", "Host", "X-Credify-Portal-Host"]);
    expect(okRes.getHeader("cache-control")).toBe("private, max-age=15");

    const errRes = createMockResponse();
    await expect(
      controller.getHostContext("app.example.org", undefined, undefined, errRes.res),
    ).rejects.toThrow(PortalQuarantinedException);
    expect(errRes.getVary()).toEqual(["Origin", "Host", "X-Credify-Portal-Host"]);
    expect(errRes.getHeader("cache-control")).toBe("no-store");
  });
});
