import { generateKeyPairSync } from "node:crypto";
import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F005 did:web Discovery & Org Signing Keys E2E (live PG 18.7 + Redis 8)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    const schema = resolveE2eDatabaseSchema();
    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename <> '_prisma_migrations'`,
    );
    if (tables.length > 0) {
      const joined = tables
        .map((t) => `${quotedSchema}."${t.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${joined} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
    await rolesService.ensureSystemRoles();
  });

  afterAll(async () => {
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    if (live) {
      await live.close();
    }
  });

  async function registerAndCreateOrg(email: string, name: string, orgSlug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name, password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regJson = (await reg.json()) as { accessToken: string; user: { id: string } };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${orgSlug}`, slug: orgSlug }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as { organization: { id: string; slug: string } };
    return {
      accessToken: regJson.accessToken,
      userId: regJson.user.id,
      orgId: orgJson.organization.id,
      orgSlug: orgJson.organization.slug,
    };
  }

  it("serves /orgs/:slug/did.json and /.well-known/did.json with Host validation, BYOK, rotation, revocation & RBAC", async () => {
    const owner = await registerAndCreateOrg("owner@did.test", "Owner One", "alpha-edu");

    // Rotate key via API
    const rotateRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({ keyFragment: "key-alpha-1" }),
    });
    expect(rotateRes.status).toBe(201);
    const key1 = (await rotateRes.json()) as { id: string; keyFragment: string; status: string };
    expect(key1.status).toBe("ACTIVE");
    expect("encryptedPrivateKey" in key1).toBe(false);

    // Public path did.json works with immutable orgId and configured Host (F031 AC-3)
    const pathDidRes = await fetch(`${live.baseUrl}/orgs/${owner.orgId}/did.json`);
    expect(pathDidRes.status).toBe(200);
    expect(pathDidRes.headers.get("content-type")).toContain("application/did+json");
    const pathDidDoc = (await pathDidRes.json()) as {
      id: string;
      verificationMethod: Array<{ id: string }>;
      assertionMethod: string[];
    };
    expect(pathDidDoc.id).toContain(`:orgs:${owner.orgId}`);
    expect(pathDidDoc.verificationMethod).toHaveLength(1);
    expect(pathDidDoc.assertionMethod).toHaveLength(1);

    // Root /.well-known/did.json requires explicit DEFAULT_ISSUER_ORG_ID (or legacy DEFAULT_ISSUER_ORG_SLUG)
    const unconfiguredRootRes = await fetch(`${live.baseUrl}/.well-known/did.json`);
    expect(unconfiguredRootRes.status).toBe(404);

    process.env.DEFAULT_ISSUER_ORG_ID = owner.orgId;
    const rootDidRes = await fetch(`${live.baseUrl}/.well-known/did.json`);
    expect(rootDidRes.status).toBe(200);
    const rootDidDoc = (await rootDidRes.json()) as { id: string };
    expect(rootDidDoc.id).toMatch(/^did:web:/);

    // Unrecognized arbitrary Host header -> 404 (use node:http since Fetch strips Host header)
    const evilHostStatus = await new Promise<number>((resolve, reject) => {
      const target = new URL(`${live.baseUrl}/.well-known/did.json`);
      const req = http.request(
        {
          hostname: target.hostname,
          port: target.port,
          path: target.pathname,
          method: "GET",
          headers: { Host: "arbitrary.evil.example" },
        },
        (res) => {
          res.resume();
          resolve(res.statusCode ?? 0);
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(evilHostStatus).toBe(404);

    // BYOK import via PEM
    const byokPair = generateKeyPairSync("ed25519");
    const byokPem = byokPair.privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    const importRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/import`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({
        format: "pem",
        privateKeyPem: byokPem,
        keyFragment: "byok-pem-1",
      }),
    });
    expect(importRes.status).toBe(201);

    // Revoke BYOK key -> returns replacementKey
    const imported = (await importRes.json()) as { id: string };
    const revokeRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/${imported.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({ reason: "Planned decommission" }),
    });
    expect(revokeRes.status).toBe(200);
    const revokeJson = (await revokeRes.json()) as {
      revokedKey: { status: string };
      replacementKey?: { status: string };
    };
    expect(revokeJson.revokedKey.status).toBe("REVOKED");
    expect(revokeJson.replacementKey?.status).toBe("ACTIVE");

    // Second org without DEFAULT_ISSUER_ORG_ID/SLUG -> 404; legacy DEFAULT_ISSUER_ORG_SLUG fallback still works
    delete process.env.DEFAULT_ISSUER_ORG_ID;
    const owner2 = await registerAndCreateOrg("owner2@did.test", "Owner Two", "beta-edu");
    const ambiguousRoot = await fetch(`${live.baseUrl}/.well-known/did.json`);
    expect(ambiguousRoot.status).toBe(404);

    process.env.DEFAULT_ISSUER_ORG_SLUG = owner.orgSlug;
    const defaultRoot = await fetch(`${live.baseUrl}/.well-known/did.json`);
    expect(defaultRoot.status).toBe(200);
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;

    // Cross-org access -> 403
    const crossOrgRes = await fetch(`${live.baseUrl}/api/orgs/current/keys`, {
      headers: {
        Authorization: `Bearer ${owner2.accessToken}`,
        "x-credify-org": owner.orgId,
      },
    });
    expect(crossOrgRes.status).toBe(403);

    // Invite MEMBER and VIEWER to check RBAC (AC-6)
    const inviteMember = await fetch(`${live.baseUrl}/api/orgs/current/invites`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({ email: "member@did.test", roleKey: "MEMBER" }),
    });
    expect(inviteMember.status).toBe(201);
    const memberInviteToken = new URL(
      ((await inviteMember.json()) as { inviteUrl: string }).inviteUrl,
    ).searchParams.get("token");

    const memberReg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member@did.test",
        name: "Member User",
        password: "Password123!",
        inviteToken: memberInviteToken,
      }),
    });
    expect(memberReg.status).toBe(201);
    const memberToken = ((await memberReg.json()) as { accessToken: string }).accessToken;

    // MEMBER can GET keys (200) but cannot rotate (403)
    const memberRead = await fetch(`${live.baseUrl}/api/orgs/current/keys`, {
      headers: {
        Authorization: `Bearer ${memberToken}`,
        "x-credify-org": owner.orgId,
      },
    });
    expect(memberRead.status).toBe(200);

    const memberRotate = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${memberToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({}),
    });
    expect(memberRotate.status).toBe(403);

    // VIEWER cannot GET keys (403)
    const inviteViewer = await fetch(`${live.baseUrl}/api/orgs/current/invites`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.accessToken}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({ email: "viewer@did.test", roleKey: "VIEWER" }),
    });
    const viewerInviteToken = new URL(
      ((await inviteViewer.json()) as { inviteUrl: string }).inviteUrl,
    ).searchParams.get("token");
    const viewerReg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "viewer@did.test",
        name: "Viewer User",
        password: "Password123!",
        inviteToken: viewerInviteToken,
      }),
    });
    const viewerToken = ((await viewerReg.json()) as { accessToken: string }).accessToken;

    const viewerRead = await fetch(`${live.baseUrl}/api/orgs/current/keys`, {
      headers: {
        Authorization: `Bearer ${viewerToken}`,
        "x-credify-org": owner.orgId,
      },
    });
    expect(viewerRead.status).toBe(403);
  });
});
