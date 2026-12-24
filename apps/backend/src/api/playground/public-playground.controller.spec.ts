import { NotFoundException } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isSafeCustomDomainPublicCorsPath } from "../../app.bootstrap.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";
import { PublicPlaygroundController } from "./public-playground.controller.js";

describe("F037 Backend Unit Suite — PublicPlaygroundController, CORS Exclusion & AuthRateLimitGuard limitEnvVar", () => {
  const prevTryLimit = process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN;

  afterEach(() => {
    if (prevTryLimit === undefined) {
      delete process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN;
    } else {
      process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN = prevTryLimit;
    }
  });

  it("excludes /api/public/playground/* from custom-domain public CORS allowlist", () => {
    expect(isSafeCustomDomainPublicCorsPath("/api/public/portal/credentials/abc")).toBe(true);
    expect(isSafeCustomDomainPublicCorsPath("/api/public/playground")).toBe(false);
    expect(isSafeCustomDomainPublicCorsPath("/api/public/playground/starters")).toBe(false);
    expect(isSafeCustomDomainPublicCorsPath("/api/public/playground/preview")).toBe(false);
  });

  it("rejects custom-domain hosts with 404 across starters, thumbnails, and preview", async () => {
    const publicPortalService = {
      resolveEffectivePortalHost: vi.fn(() => "certs.custom.edu"),
      resolveHostContext: vi.fn(async () => ({
        isCustomDomain: true,
        host: "certs.custom.edu",
        issuer: null,
      })),
    };
    const playgroundService = {
      listStarters: vi.fn(() => []),
      getStarterThumbnail: vi.fn(() => Buffer.alloc(0)),
      renderPreviewPng: vi.fn(async () => Buffer.alloc(0)),
    };
    const controller = new PublicPlaygroundController(
      playgroundService as never,
      publicPortalService as never,
    );
    const res = {
      vary: vi.fn().mockReturnThis(),
      status: vi.fn().mockReturnThis(),
      setHeader: vi.fn().mockReturnThis(),
      send: vi.fn().mockReturnThis(),
    };

    await expect(
      controller.listStarters("certs.custom.edu", undefined, undefined, res as never),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.getStarterThumbnail(
        "cert_classic_academic",
        "certs.custom.edu",
        undefined,
        undefined,
        res as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      controller.renderPreview(
        {
          starterKey: "cert_classic_academic",
          issuerName: "Acme",
          achievementName: "Cert",
          recipientName: "Ada",
        },
        "certs.custom.edu",
        undefined,
        undefined,
        res as never,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(playgroundService.listStarters).not.toHaveBeenCalled();
    expect(playgroundService.getStarterThumbnail).not.toHaveBeenCalled();
    expect(playgroundService.renderPreviewPng).not.toHaveBeenCalled();
  });

  it("resolves limitEnvVar dynamically in AuthRateLimitGuard", async () => {
    process.env.TRY_PLAYGROUND_RENDERS_PER_IP_MIN = "7";
    const consume = vi.fn(async () => ({
      allowed: true,
      remaining: 6,
      retryAfterSeconds: 0,
      resetAtUnix: 1700000000,
    }));
    const reflector = {
      getAllAndOverride: vi.fn(() => ({
        bucket: "playground:preview",
        limit: 15,
        limitEnvVar: "TRY_PLAYGROUND_RENDERS_PER_IP_MIN",
        windowSeconds: 60,
      })),
    } as unknown as Reflector;
    const guard = new AuthRateLimitGuard({ consume } as never, reflector);

    const headers: Record<string, string> = {};
    const ctx = {
      getHandler: () => () => undefined,
      getClass: () => PublicPlaygroundController,
      switchToHttp: () => ({
        getRequest: () => ({ ip: "203.0.113.10", socket: {} }),
        getResponse: () => ({
          setHeader: (k: string, v: string) => {
            headers[k] = v;
          },
        }),
      }),
    };

    await expect(guard.canActivate(ctx as never)).resolves.toBe(true);
    expect(consume).toHaveBeenCalledWith("playground:preview:203.0.113.10", 7, 60);
    expect(headers["X-RateLimit-Limit"]).toBe("7");
  });
});
