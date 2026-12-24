import "reflect-metadata";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import cookieParser from "cookie-parser";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { PrismaService, RolesService } from "@credify/server";
import { AppModule } from "../../src/app.module.js";
import {
  assertSafeE2eDatabaseUrl,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  verifyE2eUserEmail,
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

describe("F002 Tenancy, Auth & RBAC Live E2E (AppModule + PostgreSQL 18.7 + Redis 8)", () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let baseUrl: string;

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
    json: Record<string, unknown> | unknown[];
    cookies: Map<string, ParsedCookie>;
  }> {
    const headers: Record<string, string> = { ...(options.headers ?? {}) };
    if (options.body !== undefined) {
      headers["content-type"] = "application/json";
    }
    if (options.cookie) {
      headers.cookie = options.cookie;
    }

    const res = await fetch(`${baseUrl}/api${path}`, {
      method,
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      redirect: "manual",
    });

    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown> | unknown[]) : {};
    return {
      status: res.status,
      json,
      cookies: parseSetCookies(res),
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
    assertSafeE2eDatabaseUrl();

    if (!process.env.JWT_SECRET || process.env.JWT_SECRET.trim().length < 32) {
      process.env.JWT_SECRET = randomBytes(32).toString("hex");
    }
    if (
      !process.env.ENCRYPTION_LOCAL_KEY ||
      process.env.ENCRYPTION_LOCAL_KEY.trim().length !== 64
    ) {
      process.env.ENCRYPTION_LOCAL_KEY = randomBytes(32).toString("hex");
    }
    process.env.FRONTEND_URL ??= "http://localhost:3000";
    process.env.API_BASE_URL ??= "http://localhost:4000/api";
    process.env.DISABLE_REGISTRATION = "false";

    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication({ rawBody: true });
    app.use(cookieParser());
    app.setGlobalPrefix("api");
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );

    await app.listen(0, "127.0.0.1");
    const address = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    prisma = app.get(PrismaService);
    rolesService = app.get(RolesService);
  });

  beforeEach(async () => {
    process.env.DISABLE_REGISTRATION = "false";
    await resetDatabaseAndSeedRoles();
  });

  afterAll(async () => {
    if (app) {
      await app.close();
    }
  });

  it("registers a user with httpOnly cookies, omits passwordHash, creates an org, and enforces x-credify-org (AC-1, AC-5)", async () => {
    const reg = await api("POST", "/auth/register", {
      body: {
        email: "Alice@Example.com",
        password: "Password123!",
        name: "Alice Owner",
      },
    });
    expect(reg.status).toBe(201);

    const regBody = reg.json as {
      user: Record<string, unknown>;
      accessToken: string;
    };
    expect(regBody.user.email).toBe("alice@example.com");
    expect("passwordHash" in regBody.user).toBe(false);
    expect(typeof regBody.accessToken).toBe("string");

    const accessCookie = reg.cookies.get("access_token");
    const refreshCookie = reg.cookies.get("refresh_token");
    expect(accessCookie?.raw).toMatch(/HttpOnly/i);
    expect(refreshCookie?.raw).toMatch(/HttpOnly/i);
    expect(refreshCookie?.raw).toMatch(/Path=\/api\/auth/i);

    const orgRes = await api("POST", "/orgs", {
      headers: { authorization: `Bearer ${regBody.accessToken}` },
      body: { name: "Acme Academy", slug: "acme-academy" },
    });
    expect(orgRes.status).toBe(201);

    const orgBody = orgRes.json as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string; slug: string; isDefault: boolean };
    };
    expect(orgBody.organization.slug).toBe("acme-academy");
    expect(orgBody.defaultWorkspace.isDefault).toBe(true);
    expect(orgBody.defaultWorkspace.slug).toBe("default");

    const missingHeader = await api("GET", "/orgs/current", {
      headers: { authorization: `Bearer ${regBody.accessToken}` },
    });
    expect(missingHeader.status).toBe(400);

    const badHeader = await api("GET", "/orgs/current", {
      headers: {
        authorization: `Bearer ${regBody.accessToken}`,
        "x-credify-org": "not-a-uuid",
      },
    });
    expect(badHeader.status).toBe(400);

    const currentOrg = await api("GET", "/orgs/current", {
      headers: {
        authorization: `Bearer ${regBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
      },
    });
    expect(currentOrg.status).toBe(200);
    const currentBody = currentOrg.json as { role: { key: string } };
    expect(currentBody.role.key).toBe("OWNER");

    const meWithCookie = await api("GET", "/auth/me", {
      cookie: `access_token=${accessCookie?.value ?? ""}`,
    });
    expect(meWithCookie.status).toBe(200);
    const meBody = meWithCookie.json as {
      organizations: Array<{ id: string; workspaces: Array<{ id: string }> }>;
    };
    expect(meBody.organizations).toHaveLength(1);
    expect(meBody.organizations[0]?.workspaces).toHaveLength(1);
  });

  it("rotates refresh tokens, revokes the full family on replay, and supports cookie-only logout (AC-2)", async () => {
    const reg = await api("POST", "/auth/register", {
      body: {
        email: "rotate@example.com",
        password: "Password123!",
        name: "Rotate User",
      },
    });
    expect(reg.status).toBe(201);

    const refresh1 = reg.cookies.get("refresh_token")?.value ?? "";
    expect(refresh1.length).toBeGreaterThan(16);

    const rotated = await api("POST", "/auth/refresh", {
      cookie: `refresh_token=${refresh1}`,
      body: {},
    });
    expect(rotated.status).toBe(200);
    const refresh2 = rotated.cookies.get("refresh_token")?.value ?? "";
    expect(refresh2).not.toBe(refresh1);

    // Replaying refresh1 triggers family-wide revocation
    const replay = await api("POST", "/auth/refresh", {
      cookie: `refresh_token=${refresh1}`,
      body: {},
    });
    expect(replay.status).toBe(401);

    // The previously valid rotated token is now also revoked
    const afterReplay = await api("POST", "/auth/refresh", {
      cookie: `refresh_token=${refresh2}`,
      body: {},
    });
    expect(afterReplay.status).toBe(401);

    const login = await api("POST", "/auth/login", {
      body: { email: "rotate@example.com", password: "Password123!" },
    });
    expect(login.status).toBe(200);
    const freshRefresh = login.cookies.get("refresh_token")?.value ?? "";

    // Cookie-only logout with no JSON body
    const logout = await api("POST", "/auth/logout", {
      cookie: `refresh_token=${freshRefresh}`,
    });
    expect(logout.status).toBe(200);
    expect(logout.json).toEqual({ loggedOut: true });
  });

  it("enforces cross-tenant 403 isolation, OrgInvite redemption, workspace RBAC, and structural guards (AC-5, AC-6, AC-7)", async () => {
    const aliceReg = await api("POST", "/auth/register", {
      body: { email: "owner@example.com", password: "Password123!", name: "Owner" },
    });
    const aliceBody = aliceReg.json as { user: { id: string }; accessToken: string };

    const orgRes = await api("POST", "/orgs", {
      headers: { authorization: `Bearer ${aliceBody.accessToken}` },
      body: { name: "Isolated Org", slug: "isolated-org" },
    });
    const orgBody = orgRes.json as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const bobReg = await api("POST", "/auth/register", {
      body: { email: "bob@example.com", password: "Password123!", name: "Bob" },
    });
    const bobBody = bobReg.json as { user: { id: string }; accessToken: string };

    const crossTenant = await api("GET", "/orgs/current", {
      headers: {
        authorization: `Bearer ${bobBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
      },
    });
    expect(crossTenant.status).toBe(403);

    await verifyE2eUserEmail(app, "owner@example.com");

    // Invite Bob as ADMIN
    const inviteRes = await api("POST", "/orgs/current/invites", {
      headers: {
        authorization: `Bearer ${aliceBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
      },
      body: { email: "BOB@example.com", roleKey: "ADMIN" },
    });
    expect(inviteRes.status).toBe(201);
    const inviteBody = inviteRes.json as {
      invite: Record<string, unknown>;
      inviteUrl: string;
    };
    expect("tokenHash" in inviteBody.invite).toBe(false);

    const token = new URL(inviteBody.inviteUrl).searchParams.get("token") ?? "";
    expect(token.length).toBeGreaterThan(16);

    const inspectRes = await api("POST", "/orgs/invites/inspect", {
      body: { token },
    });
    expect(inspectRes.status).toBe(200);

    const acceptRes = await api("POST", "/orgs/invites/accept", {
      headers: { authorization: `Bearer ${bobBody.accessToken}` },
      body: { token },
    });
    expect(acceptRes.status).toBe(200);

    // ADMIN Bob cannot assign OWNER role at workspace scope
    const escalateRes = await api("POST", "/workspaces/current/members", {
      headers: {
        authorization: `Bearer ${bobBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
        "x-credify-workspace": orgBody.defaultWorkspace.id,
      },
      body: { userId: bobBody.user.id, roleKey: "OWNER" },
    });
    expect(escalateRes.status).toBe(403);

    // Structural guards: cannot demote last OWNER or delete last active workspace
    const demoteLastOwner = await api("PATCH", `/orgs/current/members/${aliceBody.user.id}`, {
      headers: {
        authorization: `Bearer ${aliceBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
      },
      body: { roleKey: "ADMIN" },
    });
    expect(demoteLastOwner.status).toBe(400);

    const deleteLastWs = await api("DELETE", "/workspaces/current", {
      headers: {
        authorization: `Bearer ${aliceBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
        "x-credify-workspace": orgBody.defaultWorkspace.id,
      },
    });
    expect(deleteLastWs.status).toBe(400);
  });

  it("enforces DISABLE_REGISTRATION=true post-bootstrap and forgot-password anti-enumeration (AC-4, AC-6)", async () => {
    process.env.DISABLE_REGISTRATION = "true";

    // Bootstrap first user succeeds
    const first = await api("POST", "/auth/register", {
      body: { email: "bootstrap@example.com", password: "Password123!", name: "Bootstrap" },
    });
    expect(first.status).toBe(201);
    const firstBody = first.json as { accessToken: string };

    // Second uninvited signup is blocked with 403
    const blocked = await api("POST", "/auth/register", {
      body: { email: "intruder@example.com", password: "Password123!", name: "Intruder" },
    });
    expect(blocked.status).toBe(403);

    // Bootstrap org + invite allows invited registration even with DISABLE_REGISTRATION=true
    const orgRes = await api("POST", "/orgs", {
      headers: { authorization: `Bearer ${firstBody.accessToken}` },
      body: { name: "Locked Org", slug: "locked-org" },
    });
    expect(orgRes.status).toBe(201);
    const orgId = (orgRes.json as { organization: { id: string } }).organization.id;

    await verifyE2eUserEmail(app, "bootstrap@example.com");

    const inviteRes = await api("POST", "/orgs/current/invites", {
      headers: {
        authorization: `Bearer ${firstBody.accessToken}`,
        "x-credify-org": orgId,
      },
      body: { email: "invited@example.com", roleKey: "MEMBER" },
    });
    expect(inviteRes.status).toBe(201);
    const inviteToken =
      new URL((inviteRes.json as { inviteUrl: string }).inviteUrl).searchParams.get("token") ?? "";

    const invitedReg = await api("POST", "/auth/register", {
      body: {
        email: "invited@example.com",
        password: "Password123!",
        name: "Invited Member",
        inviteToken,
      },
    });
    expect(invitedReg.status).toBe(201);
    expect((invitedReg.json as { organizationId?: string }).organizationId).toBe(orgId);

    // Forgot password never reveals account existence
    const known = await api("POST", "/auth/forgot-password", {
      body: { email: "bootstrap@example.com" },
    });
    const unknown = await api("POST", "/auth/forgot-password", {
      body: { email: "nonexistent@example.com" },
    });
    expect(known.status).toBe(200);
    expect(unknown.status).toBe(200);
    expect(known.json).toEqual({ accepted: true });
    expect(unknown.json).toEqual({ accepted: true });
  });

  it("enforces atomic single-use /auth/refresh and /auth/reset-password under concurrency and marks emailVerifiedAt on reset/invite (SEC-H1, SEC-M2)", async () => {
    const reg = await api("POST", "/auth/register", {
      body: {
        email: "race-user@example.com",
        password: "InitialPassword123!",
        name: "Race User",
      },
    });
    expect(reg.status).toBe(201);
    const userId = (reg.json as { user: { id: string } }).user.id;
    const initialRefresh = reg.cookies.get("refresh_token")?.value ?? "";
    expect(initialRefresh.length).toBeGreaterThan(16);

    // Self-registration starts with emailVerifiedAt === null
    const beforeReset = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    expect(beforeReset?.emailVerifiedAt).toBeNull();

    // Concurrent /auth/refresh race: at most 1 succeeds and the loser revokes the family
    const refreshResults = await Promise.all(
      Array.from({ length: 4 }, () =>
        api("POST", "/auth/refresh", {
          cookie: `refresh_token=${initialRefresh}`,
          body: {},
        }),
      ),
    );
    const refreshStatuses = refreshResults.map((r) => r.status);
    expect(refreshStatuses.filter((s) => s === 200)).toHaveLength(1);
    expect(refreshStatuses.filter((s) => s === 401)).toHaveLength(3);

    // Winner's rotated refresh token is now revoked because concurrent reuse revoked the family
    const winner = refreshResults.find((r) => r.status === 200);
    const winnerRefresh = winner?.cookies.get("refresh_token")?.value ?? "";
    expect(winnerRefresh.length).toBeGreaterThan(16);
    const afterRaceRefresh = await api("POST", "/auth/refresh", {
      cookie: `refresh_token=${winnerRefresh}`,
      body: {},
    });
    expect(afterRaceRefresh.status).toBe(401);

    // Seed two unused password reset tokens for the user to verify atomic single-use + invalidation of siblings
    const { createHash } = await import("node:crypto");
    const rawReset1 = `reset-race-1-${randomBytes(16).toString("hex")}`;
    const rawReset2 = `reset-race-2-${randomBytes(16).toString("hex")}`;
    await prisma.passwordResetToken.createMany({
      data: [
        {
          id: generatePrefixedId("prt"),
          userId,
          tokenHash: createHash("sha256").update(rawReset1, "utf8").digest("hex"),
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
        {
          id: generatePrefixedId("prt"),
          userId,
          tokenHash: createHash("sha256").update(rawReset2, "utf8").digest("hex"),
          expiresAt: new Date(Date.now() + 30 * 60_000),
        },
      ],
    });

    // Concurrent /auth/reset-password race: exactly 1 succeeds (200) and all others fail (400)
    const resetResults = await Promise.all(
      Array.from({ length: 4 }, (_, idx) =>
        api("POST", "/auth/reset-password", {
          body: { token: rawReset1, newPassword: `NewPassword${idx}123!` },
        }),
      ),
    );
    const resetStatuses = resetResults.map((r) => r.status);
    expect(resetStatuses.filter((s) => s === 200)).toHaveLength(1);
    expect(resetStatuses.filter((s) => s === 400)).toHaveLength(3);

    // Sibling reset token was also invalidated atomically
    const siblingReset = await api("POST", "/auth/reset-password", {
      body: { token: rawReset2, newPassword: "AnotherPassword123!" },
    });
    expect(siblingReset.status).toBe(400);

    // Completing email password reset proves inbox ownership and sets emailVerifiedAt
    const afterReset = await prisma.user.findUnique({
      where: { id: userId },
      select: { emailVerifiedAt: true },
    });
    expect(afterReset?.emailVerifiedAt).toBeInstanceOf(Date);
  });
});
