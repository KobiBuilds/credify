import "reflect-metadata";
import { ForbiddenException, HttpStatus, Logger } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";
import {
  SafetyLimitExceededException,
  createCredifyLogger,
  createOrganizationSuspendedException,
  createUserSuspendedException,
} from "@credify/server";
import { ObservabilityExceptionFilter } from "../filters/observability-exception.filter.js";
import { AUTH_RATE_LIMIT_KEY } from "../decorators/auth.decorators.js";
import { AuthRateLimitGuard } from "./auth-rate-limit.guard.js";
import { McpAuthGuard } from "./mcp-auth.guard.js";
import { ORG_RATE_LIMIT_METRIC_KEY, OrgRateLimitGuard } from "./org-rate-limit.guard.js";
import { PLAN_ENTITLEMENT_KEY, PLAN_LIMIT_KEY } from "../decorators/plan-limit.decorator.js";
import { PlanGateGuard } from "./plan-gate.guard.js";

describe("F035 Backend Guards & Exception Filter", () => {
  const orgId = "org_0196f8a2b3c47abc8def012345";

  it("OrgRateLimitGuard sets X-RateLimit-{Limit,Remaining,Reset} and throws 429 RATE_LIMIT_EXCEEDED + Retry-After", async () => {
    const headers = new Map<string, string>();
    const res = {
      setHeader: vi.fn((k: string, v: string) => headers.set(k.toLowerCase(), v)),
      getHeader: vi.fn((k: string) => headers.get(k.toLowerCase())),
    };
    const billingService = {
      consumeOrgRateLimit: vi
        .fn()
        .mockResolvedValueOnce({
          allowed: true,
          limit: 60,
          remaining: 59,
          retryAfterSeconds: 60,
          resetAtUnix: 1_900_000_060,
          currentCount: 1,
        })
        .mockResolvedValueOnce({
          allowed: false,
          limit: 60,
          remaining: 0,
          retryAfterSeconds: 37,
          resetAtUnix: 1_900_000_037,
          currentCount: 61,
        }),
    };
    const reflector = {
      getAllAndOverride: vi.fn((key: string) =>
        key === ORG_RATE_LIMIT_METRIC_KEY ? "apiRateLimitPerMin" : undefined,
      ),
    } as unknown as Reflector;
    const context = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ orgContext: { organization: { id: orgId } } }),
        getResponse: () => res,
      }),
    };

    const guard = new OrgRateLimitGuard(billingService as never, reflector);
    await expect(guard.canActivate(context as never)).resolves.toBe(true);
    expect(headers.get("x-ratelimit-limit")).toBe("60");
    expect(headers.get("x-ratelimit-remaining")).toBe("59");
    expect(headers.get("x-ratelimit-reset")).toBe("1900000060");

    let thrown: unknown;
    try {
      await guard.canActivate(context as never);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(SafetyLimitExceededException);
    expect((thrown as SafetyLimitExceededException).getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(headers.get("retry-after")).toBe("37");
    expect(headers.get("x-ratelimit-reset")).toBe("1900000037");
  });

  it("McpAuthGuard preserves 403 ORGANIZATION_SUSPENDED and USER_SUSPENDED without converting to 401 (AC-7)", async () => {
    const res = { setHeader: vi.fn() };
    const apiKeysService = {
      authenticateBearerToken: vi.fn().mockRejectedValue(createOrganizationSuspendedException()),
    };
    const mcpOAuthService = {
      authenticateAccessToken: vi.fn().mockRejectedValue(createUserSuspendedException()),
      buildWwwAuthenticateHeader: vi.fn().mockReturnValue('Bearer realm="credify"'),
    };
    const guard = new McpAuthGuard(apiKeysService as never, mcpOAuthService as never);

    const apiKeyCtx = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: "Bearer cred_live_1234567890abcdef1234567890abcdef" },
        }),
        getResponse: () => res,
      }),
    };
    await expect(guard.canActivate(apiKeyCtx as never)).rejects.toBeInstanceOf(ForbiddenException);

    const oauthCtx = {
      switchToHttp: () => ({
        getRequest: () => ({
          headers: { authorization: "Bearer cred_mcp_live_1234567890abcdef1234567890abcdef" },
        }),
        getResponse: () => res,
      }),
    };
    await expect(guard.canActivate(oauthCtx as never)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it("PlanGateGuard routes test credentials to testCredentialsMonthly and enforces Layer-2 safety ceilings in self-host mode", async () => {
    const billingService = {
      isBillingEnabled: vi.fn().mockReturnValue(true),
      assertPlanLimit: vi.fn().mockResolvedValue(undefined),
      assertEntitlement: vi.fn().mockResolvedValue(undefined),
    };
    const reflector = {
      getAllAndOverride: vi.fn((key: string) => {
        if (key === PLAN_LIMIT_KEY) return { key: "credentials" };
        if (key === PLAN_ENTITLEMENT_KEY) return undefined;
        return undefined;
      }),
    } as unknown as Reflector;
    const guard = new PlanGateGuard(reflector, billingService as never);

    const testCtx = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({
          orgContext: { organization: { id: orgId } },
          apiKeyMode: "TEST",
          body: {},
        }),
      }),
    };
    await expect(guard.canActivate(testCtx as never)).resolves.toBe(true);
    expect(billingService.assertPlanLimit).toHaveBeenCalledWith(orgId, "testCredentialsMonthly", 1);

    // Self-hosted safety-capped metric (apiKeys) still enforces assertPlanLimit!
    billingService.isBillingEnabled.mockReturnValue(false);
    billingService.assertPlanLimit.mockClear();
    const safetyReflector = {
      getAllAndOverride: vi.fn((key: string) =>
        key === PLAN_LIMIT_KEY ? { key: "apiKeys" } : undefined,
      ),
    } as unknown as Reflector;
    const safetyGuard = new PlanGateGuard(safetyReflector, billingService as never);
    await expect(safetyGuard.canActivate(testCtx as never)).resolves.toBe(true);
    expect(billingService.assertPlanLimit).toHaveBeenCalledWith(orgId, "apiKeys", 1);
  });

  it("ObservabilityExceptionFilter sets 429 headers and increments credify_quota_rejections_total exact-1x (AC-1)", () => {
    const headers = new Map<string, string>();
    const res = {
      headersSent: false,
      setHeader: vi.fn((k: string, v: string) => headers.set(k.toLowerCase(), v)),
      getHeader: vi.fn((k: string) => headers.get(k.toLowerCase())),
    };
    const metricsService = { recordQuotaRejection: vi.fn() };
    const filter = new ObservabilityExceptionFilter(metricsService as never);
    // Attach minimal httpAdapterHost reply stub
    (filter as unknown as { httpAdapterHost: unknown }).httpAdapterHost = {
      httpAdapter: {
        isHeadersSent: () => false,
        reply: vi.fn(),
        end: vi.fn(),
      },
    };

    const err = new SafetyLimitExceededException({
      code: "SAFETY_LIMIT_EXCEEDED",
      metric: "rerendersPerDay",
      currentUsage: 10,
      effectiveLimit: 10,
      retryAfterSeconds: 3600,
      resetAtUnix: 1_900_003_600,
    });
    const host = {
      getArgByIndex: (i: number) => (i === 1 ? res : {}),
      switchToHttp: () => ({
        getRequest: () => ({ orgContext: { organization: { id: orgId } } }),
        getResponse: () => res,
      }),
    };

    const stdoutLines: string[] = [];
    const credifyLogger = createCredifyLogger("credify-backend", {
      format: "json",
      level: "warn",
      stdout: { write: (chunk) => stdoutLines.push(chunk) },
      stderr: { write: () => {} },
    });

    Logger.overrideLogger(credifyLogger);
    try {
      filter.catch(err, host as never);
      filter.catch(err, host as never); // Second catch must NOT double-increment!
    } finally {
      Logger.overrideLogger(new Logger());
    }

    expect(headers.get("retry-after")).toBe("3600");
    expect(headers.get("x-ratelimit-limit")).toBe("10");
    expect(headers.get("x-ratelimit-remaining")).toBe("0");
    expect(headers.get("x-ratelimit-reset")).toBe("1900003600");
    expect(metricsService.recordQuotaRejection).toHaveBeenCalledTimes(1);
    expect(metricsService.recordQuotaRejection).toHaveBeenCalledWith(
      "SAFETY_LIMIT_EXCEEDED",
      "rerendersPerDay",
    );
    expect(stdoutLines).toHaveLength(1);
    expect(JSON.parse(stdoutLines[0]!)).toMatchObject({
      severity: "WARNING",
      service: "credify-backend",
      errorCode: "SAFETY_LIMIT_EXCEEDED",
      httpStatus: 429,
      meta: {
        event: "quota.rejected",
        errorCode: "SAFETY_LIMIT_EXCEEDED",
        metric: "rerendersPerDay",
        httpStatus: 429,
        organizationId: orgId,
      },
    });
  });

  it("AuthRateLimitGuard emits top-level JSON RATE_LIMIT_EXCEEDED errorCode through CredifyLoggerService on 429", async () => {
    const stdoutLines: string[] = [];
    const credifyLogger = createCredifyLogger("credify-backend", {
      format: "json",
      level: "warn",
      stdout: { write: (chunk) => stdoutLines.push(chunk) },
      stderr: { write: () => {} },
    });
    const headers = new Map<string, string>();
    const res = {
      setHeader: vi.fn((k: string, v: string) => headers.set(k.toLowerCase(), v)),
    };
    const rateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 45,
        resetAtUnix: 1_900_000_045,
        currentCount: 21,
      }),
    };
    const metricsService = { recordQuotaRejection: vi.fn() };
    const reflector = {
      getAllAndOverride: vi.fn((key: string) =>
        key === AUTH_RATE_LIMIT_KEY
          ? { bucket: "auth_login", limit: 20, windowSeconds: 60 }
          : undefined,
      ),
    } as unknown as Reflector;
    const guard = new AuthRateLimitGuard(rateLimiter as never, reflector, metricsService as never);
    const context = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ ip: "203.0.113.10", headers: {} }),
        getResponse: () => res,
      }),
    };

    Logger.overrideLogger(credifyLogger);
    try {
      await expect(guard.canActivate(context as never)).rejects.toMatchObject({
        status: HttpStatus.TOO_MANY_REQUESTS,
      });
    } finally {
      Logger.overrideLogger(new Logger());
    }

    expect(headers.get("retry-after")).toBe("45");
    expect(metricsService.recordQuotaRejection).toHaveBeenCalledWith(
      "RATE_LIMIT_EXCEEDED",
      "auth_login",
    );
    expect(stdoutLines).toHaveLength(1);
    expect(JSON.parse(stdoutLines[0]!)).toMatchObject({
      severity: "WARNING",
      service: "credify-backend",
      errorCode: "RATE_LIMIT_EXCEEDED",
      httpStatus: 429,
      meta: {
        event: "quota.rejected",
        errorCode: "RATE_LIMIT_EXCEEDED",
        metric: "auth_login",
        httpStatus: 429,
        organizationId: null,
      },
    });
  });
});
