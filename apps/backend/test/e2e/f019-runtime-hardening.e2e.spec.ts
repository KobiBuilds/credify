import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  HealthProbeService,
  PrismaService,
  RateLimiterService,
  RuntimeFlagsService,
  SystemMetaRepository,
} from "@credify/server";
import { createLiveBackendApp, flushE2eRedis, type LiveBackendApp } from "./helpers/e2e-app.js";

describe("F019 Production Runtime Hardening, Probes, Rate Limits & Runtime Flags (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let healthProbe: HealthProbeService;
  let runtimeFlags: RuntimeFlagsService;
  let systemMetaRepo: SystemMetaRepository;
  let rateLimiter: RateLimiterService;
  let prisma: PrismaService;

  beforeAll(async () => {
    live = await createLiveBackendApp();
    healthProbe = live.app.get(HealthProbeService);
    runtimeFlags = live.app.get(RuntimeFlagsService);
    systemMetaRepo = live.app.get(SystemMetaRepository);
    rateLimiter = live.app.get(RateLimiterService);
    prisma = live.app.get(PrismaService);
  });

  afterEach(async () => {
    healthProbe.markDraining(false);
    delete process.env.CREDIFY_MAINTENANCE_MODE;
    delete process.env.CREDIFY_FLAG_MAINTENANCE_MODE;
    delete process.env.CREDIFY_FLAG_BATCH_INGESTION_ENABLED;
    delete process.env.CREDIFY_FLAG_PUBLIC_REGISTRATION_ENABLED;
    delete process.env.CREDIFY_FLAG_MCP_TRANSPORT_ENABLED;
    delete process.env.CREDIFY_FLAG_LMS_AUTO_ISSUANCE_ENABLED;
    delete process.env.CREDIFY_FLAG_WALLET_PASSES_ENABLED;
    delete process.env.DISABLE_REGISTRATION;
    delete process.env.RATE_LIMIT_MULTIPLIER;

    await systemMetaRepo.deleteFlag("flag:maintenance_mode");
    await systemMetaRepo.deleteFlag("flag:batch_ingestion_enabled");
    await systemMetaRepo.deleteFlag("flag:public_registration_enabled");
    await systemMetaRepo.deleteFlag("flag:mcp_transport_enabled");
    await systemMetaRepo.deleteFlag("flag:lms_auto_issuance_enabled");
    await systemMetaRepo.deleteFlag("flag:wallet_passes_enabled");
    runtimeFlags.invalidateCache();
    rateLimiter.resetMemoryBuckets();
    await flushE2eRedis();
  });

  afterAll(async () => {
    process.env = { ...originalEnv };
    if (live) {
      await live.close();
    }
  });

  it("serves /api/health/live (200 -> 503 on drain) and /api/health/ready with real dependency checks (AC-1, AC-2)", async () => {
    const liveOk = await fetch(`${live.baseUrl}/api/health/live`);
    expect(liveOk.status).toBe(200);
    const liveBody = (await liveOk.json()) as { status: string; draining: boolean };
    expect(liveBody.status).toBe("ok");
    expect(liveBody.draining).toBe(false);

    const readyRes = await fetch(`${live.baseUrl}/api/health/ready`);
    const readyBody = (await readyRes.json()) as {
      status: string;
      checks: Record<string, { status: string; latencyMs: number }>;
    };
    expect(readyBody.checks.database?.status).toBe("ok");
    expect(readyBody.checks.redis?.status).toBe("ok");
    expect(readyBody.checks.encryption?.status).toBe("ok");
    expect(readyBody.checks.storage?.status).toBe("ok");
    if (readyBody.checks.temporal?.status === "ok") {
      expect(readyRes.status).toBe(200);
      expect(readyBody.status).toBe("ok");
    }

    healthProbe.markDraining(true);
    const liveDrain = await fetch(`${live.baseUrl}/api/health/live`);
    expect(liveDrain.status).toBe(503);
    const readyDrain = await fetch(`${live.baseUrl}/api/health/ready`);
    expect(readyDrain.status).toBe(503);
  });

  it("enforces HTTP security headers, removes X-Powered-By, and exempts /api/lti/* from X-Frame-Options (AC-5)", async () => {
    const res = await fetch(`${live.baseUrl}/api/health`);
    expect(res.headers.get("x-powered-by")).toBeNull();
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("strict-origin-when-cross-origin");
    expect(res.headers.get("permissions-policy")).toBe("camera=(), microphone=(), geolocation=()");
    expect(res.headers.get("x-frame-options")).toBe("DENY");

    const ltiRes = await fetch(`${live.baseUrl}/api/lti/login`);
    expect(ltiRes.headers.get("x-frame-options")).toBeNull();
    expect(ltiRes.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("enforces Redis-backed public read rate limits with X-RateLimit-* headers and RATE_LIMIT_MULTIPLIER (AC-6)", async () => {
    // Scale 300/60s -> 3/60s to trigger deterministic 429 on /.well-known/lti-jwks.json
    process.env.RATE_LIMIT_MULTIPLIER = "0.01";

    for (let i = 1; i <= 3; i += 1) {
      const okRes = await fetch(`${live.baseUrl}/.well-known/lti-jwks.json`);
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("x-ratelimit-limit")).toBe("3");
      expect(okRes.headers.get("x-ratelimit-remaining")).toBe(String(3 - i));
    }

    const limitedRes = await fetch(`${live.baseUrl}/.well-known/lti-jwks.json`);
    expect(limitedRes.status).toBe(429);
    expect(limitedRes.headers.get("x-ratelimit-limit")).toBe("3");
    expect(limitedRes.headers.get("x-ratelimit-remaining")).toBe("0");
    expect(Number(limitedRes.headers.get("retry-after"))).toBeGreaterThan(0);

    // Also verify GET /api/public/credentials/:id carries rate-limit headers
    const credRes = await fetch(
      `${live.baseUrl}/api/public/credentials/00000000-0000-4000-8000-000000000000`,
    );
    expect(credRes.status).toBe(404);
    expect(credRes.headers.get("x-ratelimit-limit")).toBe("1");
  });

  it("enforces maintenance_mode across mutations & Law #8 webhooks while keeping verification/health/flags live (AC-7)", async () => {
    await runtimeFlags.setFlag("maintenance_mode", true);

    const flagsRes = await fetch(`${live.baseUrl}/api/system/flags`);
    expect(flagsRes.status).toBe(200);
    expect(flagsRes.headers.get("cache-control")).toBe("no-store");
    const flagsBody = (await flagsRes.json()) as Record<string, boolean>;
    expect(flagsBody.maintenance_mode).toBe(true);

    // Mutating auth endpoint blocked with 503 MAINTENANCE_MODE + Retry-After
    const loginRes = await fetch(`${live.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "ops@example.com", password: "Password123!" }),
    });
    expect(loginRes.status).toBe(503);
    expect(loginRes.headers.get("retry-after")).toBe("60");
    const loginBody = (await loginRes.json()) as { code: string };
    expect(loginBody.code).toBe("MAINTENANCE_MODE");

    // Stripe & LMS webhooks return structured no-throw 503 (Law #8)
    const stripeRes = await fetch(`${live.baseUrl}/api/webhooks/stripe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: "evt_maint" }),
    });
    expect(stripeRes.status).toBe(503);
    const stripeBody = (await stripeRes.json()) as {
      received: boolean;
      status: string;
      retryable: boolean;
    };
    expect(stripeBody).toEqual({
      received: false,
      status: "maintenance_mode",
      retryable: true,
    });

    const lmsWebhookRes = await fetch(
      `${live.baseUrl}/api/lms/webhooks/00000000-0000-4000-8000-000000000000`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(lmsWebhookRes.status).toBe(503);
    expect(await lmsWebhookRes.json()).toEqual({
      received: false,
      status: "maintenance_mode",
      retryable: true,
    });

    // Public verification POST /api/verify remains exempted (returns 400 validation, NOT 503!)
    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(verifyRes.status).not.toBe(503);

    // Health and GET endpoints remain exempted
    const healthRes = await fetch(`${live.baseUrl}/api/health/live`);
    expect(healthRes.status).toBe(200);
  });

  it("enforces feature kill-switches and preserves DISABLE_REGISTRATION=true 403 precedence (AC-8)", async () => {
    // Ensure at least 1 active user exists so registration guards apply
    const existingSeed = await prisma.user.findFirst({
      where: { email: "f019-seed@example.com", deletedAt: null },
      select: { id: true },
    });
    if (!existingSeed) {
      await prisma.user.create({
        data: {
          id: generatePrefixedId("usr"),
          email: "f019-seed@example.com",
          name: "F019 Seed User",
          passwordHash: "scrypt:stub",
        },
      });
    }

    // 1. public_registration_enabled=false returns 503 FEATURE_DISABLED
    await runtimeFlags.setFlag("public_registration_enabled", false);
    const providersDisabled = await fetch(`${live.baseUrl}/api/auth/providers`);
    expect(
      ((await providersDisabled.json()) as { registrationEnabled: boolean }).registrationEnabled,
    ).toBe(false);

    const regFlagBlocked = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "newuser-f019@example.com",
        password: "Password123!",
        name: "New User",
      }),
    });
    expect(regFlagBlocked.status).toBe(503);
    expect((await regFlagBlocked.json()) as { code: string; flag: string }).toMatchObject({
      code: "FEATURE_DISABLED",
      flag: "public_registration_enabled",
    });

    // 2. DISABLE_REGISTRATION=true retains independent 403 precedence
    process.env.DISABLE_REGISTRATION = "true";
    const regEnvBlocked = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "newuser-f019-env@example.com",
        password: "Password123!",
        name: "New User",
      }),
    });
    expect(regEnvBlocked.status).toBe(403);
    delete process.env.DISABLE_REGISTRATION;

    // 3. lms_auto_issuance_enabled=false blocks LTI login/webhooks while keeping /.well-known/lti-jwks.json active
    await runtimeFlags.setFlag("lms_auto_issuance_enabled", false);
    const ltiLoginBlocked = await fetch(`${live.baseUrl}/api/lti/login?login_hint=abc`);
    expect(ltiLoginBlocked.status).toBe(503);
    expect((await ltiLoginBlocked.json()) as { code: string; flag: string }).toMatchObject({
      code: "FEATURE_DISABLED",
      flag: "lms_auto_issuance_enabled",
    });

    const lmsWebhookBlocked = await fetch(
      `${live.baseUrl}/api/lms/webhooks/00000000-0000-4000-8000-000000000000`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(lmsWebhookBlocked.status).toBe(503);
    expect(
      (await lmsWebhookBlocked.json()) as { status: string; retryable: boolean },
    ).toMatchObject({
      status: "feature_disabled",
      retryable: true,
    });

    const jwksStillLive = await fetch(`${live.baseUrl}/.well-known/lti-jwks.json`);
    expect(jwksStillLive.status).toBe(200);

    // 4. wallet_passes_enabled=false returns 503 on public wallet downloads
    await runtimeFlags.setFlag("wallet_passes_enabled", false);
    const walletBlocked = await fetch(
      `${live.baseUrl}/api/public/credentials/00000000-0000-4000-8000-000000000000/wallet/google`,
    );
    expect(walletBlocked.status).toBe(503);
    expect((await walletBlocked.json()) as { code: string; flag: string }).toMatchObject({
      code: "FEATURE_DISABLED",
      flag: "wallet_passes_enabled",
    });
  });

  it("rejects cross-site cookie-authenticated mutations while permitting same-origin and LTI form callbacks (SEC-M1)", async () => {
    const crossSiteOriginRes = await fetch(`${live.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: "access_token=dummy-session-token",
        Origin: "https://evil.example.com",
      },
    });
    expect(crossSiteOriginRes.status).toBe(403);

    const crossSiteSecFetchRes = await fetch(`${live.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: "access_token=dummy-session-token",
        "Sec-Fetch-Site": "cross-site",
      },
    });
    expect(crossSiteSecFetchRes.status).toBe(403);

    const nullOriginRes = await fetch(`${live.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: "access_token=dummy-session-token",
        Origin: "null",
      },
    });
    expect(nullOriginRes.status).toBe(403);

    // Dummy Authorization header MUST NOT bypass cookie-mutation CSRF protection!
    const dummyAuthOriginRes = await fetch(`${live.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: "refresh_token=dummy-session-token",
        Origin: "https://evil.example.com",
        Authorization: "Bearer invalid",
      },
    });
    expect(dummyAuthOriginRes.status).toBe(403);

    const dummyAuthLearnerRes = await fetch(`${live.baseUrl}/api/learner/profile`, {
      method: "PATCH",
      headers: {
        Cookie: "credify_learner_session=dummy-learner-token",
        Origin: "https://evil.example.com",
        Authorization: "x",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ displayName: "Spoofed" }),
    });
    expect(dummyAuthLearnerRes.status).toBe(403);

    // Same-origin configured FRONTEND_URL is not blocked by CSRF guard
    const sameOriginRes = await fetch(`${live.baseUrl}/api/auth/logout`, {
      method: "POST",
      headers: {
        Cookie: "access_token=dummy-session-token",
        Origin: process.env.FRONTEND_URL ?? "http://localhost:3000",
      },
    });
    expect(sameOriginRes.status).not.toBe(403);

    // LTI 1.3 cross-site POST callback remains exempted from CSRF cookie guard
    const ltiCallbackRes = await fetch(`${live.baseUrl}/api/lti/launch`, {
      method: "POST",
      headers: {
        Cookie: "access_token=dummy-session-token",
        Origin: "https://canvas.instructure.com",
        "Sec-Fetch-Site": "cross-site",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: "id_token=invalid&state=invalid",
    });
    expect(ltiCallbackRes.status).not.toBe(403);
  });
});
