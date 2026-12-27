import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

interface ParsedCookie {
  value: string;
  raw: string;
}

function parseSetCookies(res: Response): Map<string, ParsedCookie> {
  const headers = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const map = new Map<string, ParsedCookie>();

  for (const raw of headers) {
    const firstPart = raw.split(";")[0] ?? "";
    const eqIndex = firstPart.indexOf("=");
    if (eqIndex > 0) {
      map.set(firstPart.slice(0, eqIndex).trim(), {
        value: firstPart.slice(eqIndex + 1).trim(),
        raw,
      });
    }
  }

  return map;
}

function buildCookieHeader(cookies: Map<string, ParsedCookie>): string {
  return Array.from(cookies.entries())
    .map(([key, val]) => `${key}=${val.value}`)
    .join("; ");
}

const VALID_1X1_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

describe("F038 Personal Account, Avatar Upload, Password & Session Security Live E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;

  async function api(
    method: string,
    path: string,
    options: {
      headers?: Record<string, string>;
      body?: unknown;
      cookie?: string;
    } = {},
  ): Promise<{
    status: number;
    json: Record<string, unknown>;
    cookies: Map<string, ParsedCookie>;
    headers: Headers;
  }> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.cookie) {
      headers.cookie = options.cookie;
    }

    const res = await fetch(`${live.baseUrl}/api${path}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    return {
      status: res.status,
      json,
      cookies: parseSetCookies(res),
      headers: res.headers,
    };
  }

  async function resetDatabaseAndSeedRoles(): Promise<void> {
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = $1
          AND tablename <> '_prisma_migrations'`,
      schema,
    );

    if (tables.length > 0) {
      const quoted = tables
        .map((row) => `${quotedSchema}."${row.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }

    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  }

  beforeAll(async () => {
    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      process.env.JWT_SECRET = randomBytes(32).toString("hex");
    }
    process.env.FRONTEND_URL ??= "http://localhost:3000";
    process.env.DISABLE_REGISTRATION = "false";
    process.env.STORAGE_PROVIDER = "local";

    live = await createLiveBackendApp();
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    await resetDatabaseAndSeedRoles();
  });

  afterAll(async () => {
    await live.close();
  });

  it("supports profile edits, avatar upload/serve/remove with security headers, password change with selective session revocation, OAuth-only initial password set, and IDOR-safe session management (AC-3..AC-8)", async () => {
    const regA = await api("POST", "/auth/register", {
      headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/125.0.0.0" },
      body: {
        email: "alice-f038@example.com",
        password: "InitialPassword123!",
        name: "Alice Original",
      },
    });
    expect(regA.status).toBe(201);
    const cookieA = buildCookieHeader(regA.cookies);

    const loginB = await api("POST", "/auth/login", {
      headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Firefox/126.0" },
      body: {
        email: "alice-f038@example.com",
        password: "InitialPassword123!",
      },
    });
    expect(loginB.status).toBe(200);
    const cookieB = buildCookieHeader(loginB.cookies);

    const regOther = await api("POST", "/auth/register", {
      body: {
        email: "bob-f038@example.com",
        password: "OtherPassword123!",
        name: "Bob Other",
      },
    });
    expect(regOther.status).toBe(201);
    const cookieOther = buildCookieHeader(regOther.cookies);

    const meRes = await api("GET", "/auth/me", { cookie: cookieA });
    expect(meRes.status).toBe(200);
    const meUser = meRes.json.user as Record<string, unknown>;
    expect(meUser.hasPassword).toBe(true);
    expect(meUser).not.toHaveProperty("passwordHash");

    const patchRes = await api("PATCH", "/auth/me", {
      cookie: cookieA,
      body: { name: "  Alice Updated  " },
    });
    expect(patchRes.status).toBe(200);
    expect((patchRes.json.user as Record<string, unknown>).name).toBe("Alice Updated");

    const svgReject = await api("POST", "/auth/me/avatar", {
      cookie: cookieA,
      body: {
        mimeType: "image/svg+xml",
        imageBase64: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
      },
    });
    expect(svgReject.status).toBe(400);

    const spoofReject = await api("POST", "/auth/me/avatar", {
      cookie: cookieA,
      body: {
        mimeType: "image/png",
        imageBase64: Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64"),
      },
    });
    expect(spoofReject.status).toBe(400);
    expect(spoofReject.json.code).toBe("INVALID_AVATAR_FORMAT");

    const uploadRes = await api("POST", "/auth/me/avatar", {
      cookie: cookieA,
      body: {
        mimeType: "image/png",
        imageBase64: `data:image/png;base64,${VALID_1X1_PNG_BASE64}`,
      },
    });
    expect(uploadRes.status).toBe(200);
    const avatarUrl = (uploadRes.json.user as Record<string, unknown>).avatarUrl as string;
    expect(avatarUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/api\/public\/avatars\/usr_/);

    const avatarFetch = await fetch(avatarUrl);
    expect(avatarFetch.status).toBe(200);
    expect(avatarFetch.headers.get("content-type")).toContain("image/png");
    expect(avatarFetch.headers.get("x-content-type-options")).toBe("nosniff");
    expect(avatarFetch.headers.get("content-security-policy")).toContain("sandbox");
    expect(avatarFetch.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(avatarFetch.headers.get("cross-origin-resource-policy")).toBe("cross-origin");

    const removeRes = await api("DELETE", "/auth/me/avatar", { cookie: cookieA });
    expect(removeRes.status).toBe(200);
    expect((removeRes.json.user as Record<string, unknown>).avatarUrl).toBeNull();

    const deletedAvatarFetch = await fetch(avatarUrl);
    expect(deletedAvatarFetch.status).toBe(404);

    const secRes = await api("GET", "/auth/security", { cookie: cookieA });
    expect(secRes.status).toBe(200);
    expect(secRes.json.hasPassword).toBe(true);
    const sessions = secRes.json.sessions as Array<Record<string, unknown>>;
    expect(sessions).toHaveLength(2);
    expect(sessions[0]?.isCurrent).toBe(true);
    expect(sessions[0]?.deviceSummary).toBe("Chrome on macOS");
    expect(sessions[1]?.isCurrent).toBe(false);
    expect(sessions[1]?.deviceSummary).toBe("Firefox on Windows");
    expect(typeof sessions[0]?.ipAddress).toBe("string");
    for (const session of sessions) {
      expect(session).not.toHaveProperty("tokenHash");
      expect(session).not.toHaveProperty("familyId");
    }

    const currentSessionId = sessions[0]!.id as string;
    const deviceBSessionId = sessions[1]!.id as string;

    const malformedRevoke = await api("DELETE", "/auth/sessions/not-an-rft-id", {
      cookie: cookieA,
    });
    expect(malformedRevoke.status).toBe(400);

    const selfRevoke = await api("DELETE", `/auth/sessions/${currentSessionId}`, {
      cookie: cookieA,
    });
    expect(selfRevoke.status).toBe(400);
    expect(selfRevoke.json.code).toBe("CANNOT_REVOKE_CURRENT_SESSION");

    const idorRevoke = await api("DELETE", `/auth/sessions/${deviceBSessionId}`, {
      cookie: cookieOther,
    });
    expect(idorRevoke.status).toBe(404);

    await api("POST", "/auth/forgot-password", {
      body: { email: "alice-f038@example.com" },
    });
    const unusedResetBefore = await prisma.passwordResetToken.count({
      where: { userId: meUser.id as string, usedAt: null },
    });
    expect(unusedResetBefore).toBe(1);

    const wrongPwd = await api("POST", "/auth/change-password", {
      cookie: cookieA,
      body: { currentPassword: "WrongPassword123!", newPassword: "UpdatedPassword123!" },
    });
    expect(wrongPwd.status).toBe(401);
    expect(wrongPwd.json.code).toBe("INVALID_CURRENT_PASSWORD");

    const samePwd = await api("POST", "/auth/change-password", {
      cookie: cookieA,
      body: { currentPassword: "InitialPassword123!", newPassword: "InitialPassword123!" },
    });
    expect(samePwd.status).toBe(400);
    expect(samePwd.json.code).toBe("PASSWORD_UNCHANGED");

    const changePwd = await api("POST", "/auth/change-password", {
      cookie: cookieA,
      body: { currentPassword: "InitialPassword123!", newPassword: "UpdatedPassword123!" },
    });
    expect(changePwd.status).toBe(200);
    expect(changePwd.json).toEqual({
      updated: true,
      action: "changed",
      revokedOtherSessions: 1,
    });

    const unusedResetAfter = await prisma.passwordResetToken.count({
      where: { userId: meUser.id as string, usedAt: null },
    });
    expect(unusedResetAfter).toBe(0);

    const refreshB = await api("POST", "/auth/refresh", { cookie: cookieB });
    expect(refreshB.status).toBe(401);

    const refreshA = await api("POST", "/auth/refresh", { cookie: cookieA });
    expect(refreshA.status).toBe(200);
    const cookieARotated = buildCookieHeader(refreshA.cookies);

    const loginC = await api("POST", "/auth/login", {
      headers: {
        "user-agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) Safari/604.1",
      },
      body: { email: "alice-f038@example.com", password: "UpdatedPassword123!" },
    });
    expect(loginC.status).toBe(200);

    const loginD = await api("POST", "/auth/login", {
      headers: { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Edg/125.0.0.0" },
      body: { email: "alice-f038@example.com", password: "UpdatedPassword123!" },
    });
    expect(loginD.status).toBe(200);

    const secMulti = await api("GET", "/auth/security", { cookie: cookieARotated });
    const multiSessions = secMulti.json.sessions as Array<Record<string, unknown>>;
    expect(multiSessions).toHaveLength(3);
    expect(multiSessions[0]?.isCurrent).toBe(true);

    const oneToRevoke = multiSessions[1]!.id as string;
    const singleRevokeRes = await api("DELETE", `/auth/sessions/${oneToRevoke}`, {
      cookie: cookieARotated,
    });
    expect(singleRevokeRes.status).toBe(200);
    expect(singleRevokeRes.json).toEqual({ revoked: true });

    const revokeOthersRes = await api("DELETE", "/auth/sessions", { cookie: cookieARotated });
    expect(revokeOthersRes.status).toBe(200);
    expect(revokeOthersRes.json).toEqual({ revokedCount: 1 });

    const oauthUserId = (regOther.json.user as Record<string, unknown>).id as string;
    await prisma.user.update({
      where: { id: oauthUserId },
      data: { passwordHash: null },
    });

    const oauthMe = await api("GET", "/auth/me", { cookie: cookieOther });
    expect((oauthMe.json.user as Record<string, unknown>).hasPassword).toBe(false);

    const setInitialRes = await api("POST", "/auth/change-password", {
      cookie: cookieOther,
      body: { newPassword: "OAuthAddedPassword123!" },
    });
    expect(setInitialRes.status).toBe(200);
    expect(setInitialRes.json).toMatchObject({ updated: true, action: "set" });

    const oauthLogin = await api("POST", "/auth/login", {
      body: { email: "bob-f038@example.com", password: "OAuthAddedPassword123!" },
    });
    expect(oauthLogin.status).toBe(200);
  });
});
