import "reflect-metadata";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Test } from "@nestjs/testing";
import { INestApplication, UnauthorizedException, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import request from "supertest";
import { AuthService, JwtTokenService, RateLimiterService, UserRepository } from "@credify/server";
import { AuthController } from "./auth.controller.js";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard.js";
import { AuthRateLimitGuard } from "../../common/guards/auth-rate-limit.guard.js";

describe("AuthController (HTTP + Guards + Cookies)", () => {
  const jwtSecret = randomBytes(32).toString("hex");
  const now = new Date();
  const publicUser = {
    id: "11111111-1111-4111-8111-111111111111",
    email: "alice@example.com",
    name: "Alice",
    avatarUrl: null,
    emailVerifiedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  let app: INestApplication;
  let jwtService: JwtTokenService;
  let rateLimiter: RateLimiterService;
  let authServiceMock: {
    getProvidersInfo: ReturnType<typeof vi.fn>;
    register: ReturnType<typeof vi.fn>;
    login: ReturnType<typeof vi.fn>;
    refresh: ReturnType<typeof vi.fn>;
    logout: ReturnType<typeof vi.fn>;
    getMe: ReturnType<typeof vi.fn>;
    startOAuth: ReturnType<typeof vi.fn>;
    completeOAuthCallback: ReturnType<typeof vi.fn>;
    forgotPassword: ReturnType<typeof vi.fn>;
    resetPassword: ReturnType<typeof vi.fn>;
  };
  let userRepoMock: {
    findPublicById: ReturnType<typeof vi.fn>;
  };

  beforeAll(async () => {
    process.env.JWT_SECRET = jwtSecret;
    process.env.FRONTEND_URL = "http://localhost:3000";
    process.env.API_BASE_URL = "http://localhost:4000/api";

    jwtService = new JwtTokenService();
    rateLimiter = new RateLimiterService();

    authServiceMock = {
      getProvidersInfo: vi.fn(),
      register: vi.fn(),
      login: vi.fn(),
      refresh: vi.fn(),
      logout: vi.fn(),
      getMe: vi.fn(),
      startOAuth: vi.fn(),
      completeOAuthCallback: vi.fn(),
      forgotPassword: vi.fn(),
      resetPassword: vi.fn(),
    };
    userRepoMock = {
      findPublicById: vi.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      controllers: [AuthController],
      providers: [
        JwtAuthGuard,
        AuthRateLimitGuard,
        { provide: AuthService, useValue: authServiceMock },
        { provide: JwtTokenService, useValue: jwtService },
        { provide: UserRepository, useValue: userRepoMock },
        { provide: RateLimiterService, useValue: rateLimiter },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    app.use(cookieParser());
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
    await app.init();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    rateLimiter.resetMemoryBuckets();
  });

  afterAll(async () => {
    await rateLimiter.onModuleDestroy();
    await app.close();
  });

  it("GET /api/auth/providers returns enabled providers and registrationEnabled", async () => {
    authServiceMock.getProvidersInfo.mockReturnValue({
      registrationEnabled: true,
      providers: [{ id: "local", kind: "credentials", displayName: "Email & Password" }],
    });

    const res = await request(app.getHttpServer()).get("/api/auth/providers").expect(200);
    expect(res.body).toEqual({
      registrationEnabled: true,
      providers: [{ id: "local", kind: "credentials", displayName: "Email & Password" }],
    });
  });

  it("POST /api/auth/register enforces DTO validation and sets httpOnly access/refresh cookies", async () => {
    // Reject short password and non-whitelisted fields
    await request(app.getHttpServer())
      .post("/api/auth/register")
      .send({ email: "alice@example.com", password: "short", name: "Alice", role: "OWNER" })
      .expect(400);

    const accessToken = await jwtService.signAccessToken({
      id: publicUser.id,
      email: publicUser.email,
    });
    authServiceMock.register.mockResolvedValueOnce({
      user: publicUser,
      accessToken,
      refreshToken: "opaque-refresh-token",
    });

    const res = await request(app.getHttpServer())
      .post("/api/auth/register")
      .send({ email: "alice@example.com", password: "StrongPassword123!", name: "Alice" })
      .expect(201);

    expect(res.body.accessToken).toBe(accessToken);
    expect(res.body.user.email).toBe("alice@example.com");
    expect(res.body).not.toHaveProperty("refreshToken");

    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(
      cookies.some(
        (c) => c.startsWith("access_token=") && c.includes("HttpOnly") && c.includes("Path=/"),
      ),
    ).toBe(true);
    expect(
      cookies.some(
        (c) =>
          c.startsWith("refresh_token=") && c.includes("HttpOnly") && c.includes("Path=/api/auth"),
      ),
    ).toBe(true);
  });

  it("GET /api/auth/me accepts Bearer token with precedence over access_token cookie", async () => {
    const validToken = await jwtService.signAccessToken({
      id: publicUser.id,
      email: publicUser.email,
    });
    userRepoMock.findPublicById.mockResolvedValue(publicUser);
    authServiceMock.getMe.mockResolvedValue({ user: publicUser, organizations: [] });

    await request(app.getHttpServer()).get("/api/auth/me").expect(401);

    // Cookie auth works
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Cookie", [`access_token=${validToken}`])
      .expect(200);

    // Bearer takes precedence over invalid cookie
    await request(app.getHttpServer())
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${validToken}`)
      .set("Cookie", ["access_token=invalid.jwt.value"])
      .expect(200);
  });

  it("POST /api/auth/refresh clears cookies when reuse/invalid token throws 401", async () => {
    authServiceMock.refresh.mockRejectedValueOnce(new UnauthorizedException("Reuse detected"));

    const res = await request(app.getHttpServer())
      .post("/api/auth/refresh")
      .set("Cookie", ["refresh_token=reused-token"])
      .expect(401);

    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies.some((c) => c.startsWith("access_token=;"))).toBe(true);
    expect(cookies.some((c) => c.startsWith("refresh_token=;"))).toBe(true);
  });

  it("GET /api/auth/oauth/:provider sets oauth_tx cookie and redirects, and callback clears oauth_tx", async () => {
    authServiceMock.startOAuth.mockResolvedValueOnce({
      authorizationUrl: "https://idp.example.com/authorize?state=abc",
      encryptedTx: "encrypted-tx-cookie-value",
    });

    const startRes = await request(app.getHttpServer())
      .get("/api/auth/oauth/generic-oidc?returnTo=/dashboard")
      .expect(302);

    expect(startRes.headers.location).toBe("https://idp.example.com/authorize?state=abc");
    const startCookies = startRes.headers["set-cookie"] as unknown as string[];
    expect(
      startCookies.some(
        (c) =>
          c.startsWith("oauth_tx=encrypted-tx-cookie-value") &&
          c.includes("HttpOnly") &&
          c.includes("Path=/api/auth"),
      ),
    ).toBe(true);

    authServiceMock.completeOAuthCallback.mockResolvedValueOnce({
      user: publicUser,
      accessToken: "jwt-access",
      refreshToken: "raw-refresh",
      redirectUrl: "http://localhost:3000/dashboard",
    });

    const cbRes = await request(app.getHttpServer())
      .get("/api/auth/oauth/generic-oidc/callback?code=c1&state=abc")
      .set("Cookie", ["oauth_tx=encrypted-tx-cookie-value"])
      .expect(302);

    expect(cbRes.headers.location).toBe("http://localhost:3000/dashboard");
    const cbCookies = cbRes.headers["set-cookie"] as unknown as string[];
    expect(cbCookies.some((c) => c.startsWith("oauth_tx=;"))).toBe(true);
    expect(cbCookies.some((c) => c.startsWith("access_token=jwt-access"))).toBe(true);
  });

  it("returns 429 Too Many Requests with Retry-After when auth rate limit is exceeded", async () => {
    authServiceMock.forgotPassword.mockResolvedValue({ accepted: true });

    for (let i = 0; i < 10; i += 1) {
      await request(app.getHttpServer())
        .post("/api/auth/forgot-password")
        .send({ email: "alice@example.com" })
        .expect(200);
    }

    const throttled = await request(app.getHttpServer())
      .post("/api/auth/forgot-password")
      .send({ email: "alice@example.com" })
      .expect(429);

    expect(Number(throttled.headers["retry-after"])).toBeGreaterThan(0);
  });
});
