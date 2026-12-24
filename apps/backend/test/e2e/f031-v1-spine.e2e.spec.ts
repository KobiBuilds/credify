import { createHash } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { generatePrefixedId, isPrefixedId, isPublicCode } from "@credify/helpers";
import {
  AuthService,
  MaintenanceCleanupService,
  PrismaService,
  RolesService,
  TemporalClientService,
  WalletPassService,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F031 Pre-Launch v1.0 Spine E2E (live PG 18.7 + Redis 8)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let authService: AuthService;
  let cleanupService: MaintenanceCleanupService;
  let temporalClient: TemporalClientService;
  let walletPassService: WalletPassService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    authService = live.app.get(AuthService);
    cleanupService = live.app.get(MaintenanceCleanupService);
    temporalClient = live.app.get(TemporalClientService);
    walletPassService = live.app.get(WalletPassService);
  });

  beforeEach(async () => {
    delete process.env.DEFAULT_ISSUER_ORG_ID;
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    delete process.env.RETENTION_AUDIT_LOG_DAYS;
    delete process.env.RETENTION_WEBHOOK_DELETE_DAYS;
    vi.restoreAllMocks();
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
    delete process.env.DEFAULT_ISSUER_ORG_ID;
    delete process.env.DEFAULT_ISSUER_ORG_SLUG;
    delete process.env.RETENTION_AUDIT_LOG_DAYS;
    delete process.env.RETENTION_WEBHOOK_DELETE_DAYS;
    if (live) {
      await live.close();
    }
  });

  async function bootstrapTenant(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "Spine Owner", password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regBody = (await reg.json()) as {
      accessToken: string;
      refreshToken: string;
      user: { id: string; email: string };
    };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBody.accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string; slug: string };
    };

    return {
      accessToken: regBody.accessToken,
      refreshToken: regBody.refreshToken,
      userId: regBody.user.id,
      orgId: orgBody.organization.id,
      orgSlug: orgBody.organization.slug,
      workspaceId: orgBody.defaultWorkspace.id,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regBody.accessToken}`,
        "x-credify-org": orgBody.organization.id,
        "x-credify-workspace": orgBody.defaultWorkspace.id,
      },
    };
  }

  it("enforces prefixed UUIDv7 IDs, publicCode portal/alias URLs, and immutable orgId DID/status-list survival across slug rename (AC-1, AC-2, AC-3)", async () => {
    const tenant = await bootstrapTenant("owner@spine.test", "original-slug");

    // AC-1: Prefixed IDs on user, org, workspace
    expect(isPrefixedId(tenant.userId, "usr")).toBe(true);
    expect(isPrefixedId(tenant.orgId, "org")).toBe(true);
    expect(isPrefixedId(tenant.workspaceId, "ws")).toBe(true);

    // AC-1: Guard & ParseEntityIdPipe reject wrong-prefix / malformed IDs with 400
    const badOrgHeader = await fetch(`${live.baseUrl}/api/orgs/current`, {
      headers: {
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.workspaceId,
      },
    });
    expect(badOrgHeader.status).toBe(400);

    const badWsHeader = await fetch(`${live.baseUrl}/api/workspaces/current`, {
      headers: {
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
        "x-credify-workspace": tenant.orgId,
      },
    });
    expect(badWsHeader.status).toBe(400);

    const badParamRes = await fetch(`${live.baseUrl}/api/credentials/${tenant.orgId}`, {
      headers: tenant.headers,
    });
    expect(badParamRes.status).toBe(400);
    const badParamBody = (await badParamRes.json()) as { code?: string };
    expect(badParamBody.code).toBe("INVALID_ENTITY_ID");

    // Create a design template & achievement to check prefixed IDs + design snapshot capture
    const designRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        name: "Spine Cert Design",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        starterKey: "cert_classic_academic",
        elements: [],
      }),
    });
    expect(designRes.status).toBe(201);
    const design = (await designRes.json()) as { id: string };
    expect(isPrefixedId(design.id, "dsn")).toBe(true);

    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        name: "Spine Systems Engineer",
        description: "Verified mastery of v1.0 spine",
        certificateDesignId: design.id,
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string };
    expect(isPrefixedId(ach.id, "ach")).toBe(true);

    // Issue two credentials consecutively to verify monotonicity & publicCode
    const issue1Res = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ADA@Spine.Test",
      }),
    });
    expect(issue1Res.status).toBe(201);
    const cred1 = (await issue1Res.json()) as {
      id: string;
      publicCode: string;
      portalUrl: string;
      publicCredentialUrl: string;
      signedPayloadJson: { id: string; issuer: { id: string } };
    };

    const issue2Res = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Grace Hopper",
        recipientEmail: "grace@spine.test",
      }),
    });
    expect(issue2Res.status).toBe(201);
    const cred2 = (await issue2Res.json()) as { id: string; publicCode: string };

    // AC-1: Strict lexicographical monotonicity + crd_ prefix
    expect(isPrefixedId(cred1.id, "crd")).toBe(true);
    expect(isPrefixedId(cred2.id, "crd")).toBe(true);
    expect(cred1.id < cred2.id).toBe(true);

    // AC-2: 12-char Base58 publicCode, /c/<publicCode> portalUrl, crd_ OB 3.0 credential.id
    expect(isPublicCode(cred1.publicCode)).toBe(true);
    expect(cred1.publicCode).not.toBe(cred2.publicCode);
    expect(cred1.portalUrl).toContain(`/c/${cred1.publicCode}`);
    expect(cred1.publicCredentialUrl).toContain(`/api/public/credentials/${cred1.id}`);
    expect(cred1.signedPayloadJson.id).toContain(`/api/public/credentials/${cred1.id}`);

    // AC-2: Resolve via publicCode AND via crd_ alias
    const portalByCode = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${cred1.publicCode}`,
    );
    expect(portalByCode.status).toBe(200);
    const portalByCodeJson = (await portalByCode.json()) as {
      credential: { id: string; publicCode: string };
      canonicalPortalUrl: string;
      verification: { valid: boolean; status: string };
    };
    expect(portalByCodeJson.credential.id).toBe(cred1.id);
    expect(portalByCodeJson.credential.publicCode).toBe(cred1.publicCode);
    expect(portalByCodeJson.canonicalPortalUrl).toContain(`/c/${cred1.publicCode}`);
    expect(portalByCodeJson.verification.valid).toBe(true);

    const portalById = await fetch(`${live.baseUrl}/api/public/portal/credentials/${cred1.id}`);
    expect(portalById.status).toBe(200);
    const portalByIdJson = (await portalById.json()) as { canonicalPortalUrl: string };
    expect(portalByIdJson.canonicalPortalUrl).toContain(`/c/${cred1.publicCode}`);

    const rawByCode = await fetch(`${live.baseUrl}/api/public/credentials/${cred1.publicCode}`);
    expect(rawByCode.status).toBe(200);

    // AC-2: WalletPassService resolves publicCode -> crd_ for analytics recording
    const googleWalletProvider = (
      walletPassService as unknown as {
        googleWalletProvider: {
          isConfigured: () => boolean;
          buildSaveToWalletUrl: (input: {
            credentialId: string;
            canonicalPortalUrl: string;
          }) => Promise<string>;
        };
      }
    ).googleWalletProvider;
    vi.spyOn(googleWalletProvider, "isConfigured").mockReturnValue(true);
    const saveUrlSpy = vi
      .spyOn(googleWalletProvider, "buildSaveToWalletUrl")
      .mockResolvedValue("https://pay.google.com/gp/v/save/mock-jwt");
    const walletRes = await walletPassService.buildGoogleWalletRedirect(
      cred1.publicCode,
      "localhost:4000",
      undefined,
    );
    expect(walletRes.redirectUrl).toBe("https://pay.google.com/gp/v/save/mock-jwt");
    expect(saveUrlSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialId: cred1.id,
        canonicalPortalUrl: expect.stringContaining(`/c/${cred1.publicCode}`),
      }),
    );
    const analyticsRows = await prisma.credentialAnalyticsDaily.findMany({
      where: { credentialId: cred1.id },
      select: { credentialId: true, sharesOtherCount: true },
    });
    expect(analyticsRows.length).toBeGreaterThanOrEqual(1);
    expect(analyticsRows[0]!.credentialId).toBe(cred1.id);
    expect(analyticsRows[0]!.sharesOtherCount).toBeGreaterThanOrEqual(1);

    // AC-3: DID uses immutable orgId, and renaming Organization.slug preserves verification & revocation
    expect(cred1.signedPayloadJson.issuer.id).toContain(`:orgs:${tenant.orgId}`);

    process.env.DEFAULT_ISSUER_ORG_ID = tenant.orgId;
    const rootDidRes = await fetch(`${live.baseUrl}/.well-known/did.json`);
    expect(rootDidRes.status).toBe(200);

    const renameRes = await fetch(`${live.baseUrl}/api/orgs/current`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
      },
      body: JSON.stringify({ slug: "renamed-org-slug" }),
    });
    expect(renameRes.status).toBe(200);

    // Still resolves /orgs/:orgId/did.json & verifies VALID after slug rename!
    const verifyAfterRename = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: cred1.signedPayloadJson }),
    });
    expect(verifyAfterRename.status).toBe(200);
    const verifyValidJson = (await verifyAfterRename.json()) as {
      valid: boolean;
      status: string;
    };
    expect(verifyValidJson.valid).toBe(true);
    expect(verifyValidJson.status).toBe("VALID");

    // Revoking after slug rename flips verification to REVOKED
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${cred1.id}/revoke`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({ reason: "Post-rename revocation check" }),
    });
    expect(revokeRes.status).toBe(200);

    const verifyAfterRevoke = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: cred1.signedPayloadJson }),
    });
    expect(verifyAfterRevoke.status).toBe(200);
    const verifyRevokedJson = (await verifyAfterRevoke.json()) as {
      valid: boolean;
      status: string;
    };
    expect(verifyRevokedJson.valid).toBe(false);
    expect(verifyRevokedJson.status).toBe("REVOKED");
  });

  it("supports clean soft-delete re-registration for User, Organization, and Workspace via partial unique indexes (AC-4)", async () => {
    const tenant = await bootstrapTenant("reusable@spine.test", "reusable-org");

    // Create a second workspace so we can soft-delete one and reuse its slug
    const ws2Res = await fetch(`${live.baseUrl}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
      },
      body: JSON.stringify({ name: "Cohort A", slug: "cohort-a" }),
    });
    expect(ws2Res.status).toBe(201);
    const ws2 = (await ws2Res.json()) as { id: string };

    const delWsRes = await fetch(`${live.baseUrl}/api/workspaces/current`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
        "x-credify-workspace": ws2.id,
      },
    });
    expect(delWsRes.status).toBe(200);

    // Re-create workspace with exact same slug inside the same org
    const ws2ReRes = await fetch(`${live.baseUrl}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
      },
      body: JSON.stringify({ name: "Cohort A Reborn", slug: "cohort-a" }),
    });
    expect(ws2ReRes.status).toBe(201);
    const ws2Re = (await ws2ReRes.json()) as { id: string };
    expect(ws2Re.id).not.toBe(ws2.id);

    // Seed an OAuthIdentity and PasswordResetToken for the user to verify transactional cleanup
    await prisma.oAuthIdentity.create({
      data: {
        id: generatePrefixedId("oai"),
        userId: tenant.userId,
        provider: "google",
        providerAccountId: "google-sub-soft-delete-1",
      },
    });
    await prisma.passwordResetToken.create({
      data: {
        id: generatePrefixedId("prt"),
        userId: tenant.userId,
        tokenHash: createHash("sha256").update("reset-soft-delete-1").digest("hex"),
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    // Soft-delete the org and reuse its slug
    const delOrgRes = await fetch(`${live.baseUrl}/api/orgs/current`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
      },
    });
    expect(delOrgRes.status).toBe(200);

    // Soft-delete the user transactionally
    await authService.softDeleteUser(tenant.userId);

    const remainingOauth = await prisma.oAuthIdentity.count({
      where: { userId: tenant.userId },
    });
    expect(remainingOauth).toBe(0);

    const activeRefreshTokens = await prisma.refreshToken.count({
      where: { userId: tenant.userId, revokedAt: null },
    });
    expect(activeRefreshTokens).toBe(0);

    const unusedResetTokens = await prisma.passwordResetToken.count({
      where: { userId: tenant.userId, usedAt: null },
    });
    expect(unusedResetTokens).toBe(0);

    // Re-register with the exact same email -> brand-new usr_ ID, zero inherited org memberships
    const reregRes = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "reusable@spine.test",
        name: "Reborn User",
        password: "Password123!",
      }),
    });
    expect(reregRes.status).toBe(201);
    const reregBody = (await reregRes.json()) as {
      accessToken: string;
      user: { id: string };
    };
    expect(isPrefixedId(reregBody.user.id, "usr")).toBe(true);
    expect(reregBody.user.id).not.toBe(tenant.userId);

    const orgsListRes = await fetch(`${live.baseUrl}/api/orgs`, {
      headers: { Authorization: `Bearer ${reregBody.accessToken}` },
    });
    expect(orgsListRes.status).toBe(200);
    const orgsList = (await orgsListRes.json()) as unknown[];
    expect(orgsList).toHaveLength(0);

    // Re-create org with the exact same slug as the soft-deleted org
    const recreatedOrgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${reregBody.accessToken}`,
      },
      body: JSON.stringify({ name: "Reusable Org V2", slug: "reusable-org" }),
    });
    expect(recreatedOrgRes.status).toBe(201);
    const recreatedOrg = (await recreatedOrgRes.json()) as { organization: { id: string } };
    expect(recreatedOrg.organization.id).not.toBe(tenant.orgId);
  });

  it("captures recipientEmailHash & dual-artifact designSnapshotJson, handles re-render endpoints + DSAR hash scrubbing, and sweeps WebhookDelivery/AuditLog (AC-5, AC-7)", async () => {
    const tenant = await bootstrapTenant("render@spine.test", "render-org");

    const reRenderSpy = vi
      .spyOn(temporalClient, "startReRenderCredentialWorkflow")
      .mockImplementation(async (input) => ({
        workflowId: `re-render-credential:${input.credentialId}:r${input.revision}`,
      }));

    const designRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        name: "Snapshot Cert",
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        starterKey: "cert_classic_academic",
        elements: [],
      }),
    });
    expect(designRes.status).toBe(201);
    const design = (await designRes.json()) as { id: string };

    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        name: "Snapshot Achievement",
        description: "Tests immutable design snapshot capture",
        certificateDesignId: design.id,
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string };

    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Snapshot",
        recipientEmail: "Ada.Snapshot@Example.EDU",
      }),
    });
    expect(issueRes.status).toBe(201);
    const cred = (await issueRes.json()) as { id: string };

    // Verify recipientEmailHash & designSnapshotJson in DB
    const stored = await prisma.issuedCredential.findUnique({
      where: { id: cred.id },
      select: { recipientEmailHash: true, designSnapshotJson: true },
    });
    const expectedHash = createHash("sha256").update("ada.snapshot@example.edu").digest("hex");
    expect(stored?.recipientEmailHash).toBe(expectedHash);
    const snap = stored?.designSnapshotJson as {
      certificate: { sourceDesignId: string } | null;
      badge: unknown;
      capturedAt: string;
    };
    expect(snap?.certificate?.sourceDesignId).toBe(design.id);
    expect(snap?.badge).toBeNull();
    expect(typeof snap?.capturedAt).toBe("string");

    // Dashboard POST /api/credentials/:id/re-render defaults to "live" and returns 202
    const reRenderLive = await fetch(`${live.baseUrl}/api/credentials/${cred.id}/re-render`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({}),
    });
    expect(reRenderLive.status).toBe(202);
    const reRenderLiveBody = (await reRenderLive.json()) as {
      credentialId: string;
      jobId: string;
      designSource: string;
      status: string;
    };
    expect(reRenderLiveBody.credentialId).toBe(cred.id);
    expect(isPrefixedId(reRenderLiveBody.jobId, "job")).toBe(true);
    expect(reRenderLiveBody.designSource).toBe("live");
    expect(reRenderLiveBody.status).toBe("QUEUED");
    expect(reRenderSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ credentialId: cred.id, designSource: "live" }),
      expect.any(Object),
    );

    // Explicit "snapshot" via B2B /api/v1/credentials/:id/re-render
    const apiKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        name: "Spine Key",
        mode: "LIVE",
        scopes: ["credentials:write", "credentials:read"],
      }),
    });
    expect(apiKeyRes.status).toBe(201);
    const { rawKey: apiKey } = (await apiKeyRes.json()) as { rawKey: string };

    const reRenderSnap = await fetch(`${live.baseUrl}/api/v1/credentials/${cred.id}/re-render`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({ designSource: "snapshot" }),
    });
    expect(reRenderSnap.status).toBe(202);
    const reRenderSnapBody = (await reRenderSnap.json()) as { designSource: string };
    expect(reRenderSnapBody.designSource).toBe("snapshot");

    // PATCH defaults to "snapshot" and accepts explicit reRenderDesignSource: "live"
    const patchSnap = await fetch(`${live.baseUrl}/api/credentials/${cred.id}`, {
      method: "PATCH",
      headers: tenant.headers,
      body: JSON.stringify({ recipientName: "Ada Snapshot II" }),
    });
    expect(patchSnap.status).toBe(200);
    expect(reRenderSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ credentialId: cred.id, designSource: "snapshot" }),
    );

    const patchLive = await fetch(`${live.baseUrl}/api/credentials/${cred.id}`, {
      method: "PATCH",
      headers: tenant.headers,
      body: JSON.stringify({ recipientName: "Ada Snapshot III", reRenderDesignSource: "live" }),
    });
    expect(patchLive.status).toBe(200);
    expect(reRenderSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({ credentialId: cred.id, designSource: "live" }),
    );

    // Missing snapshot + designSource="snapshot" -> 400 DESIGN_SNAPSHOT_UNAVAILABLE
    await prisma.issuedCredential.update({
      where: { id: cred.id },
      data: { designSnapshotJson: null as unknown as never },
    });
    const noSnapRes = await fetch(`${live.baseUrl}/api/credentials/${cred.id}/re-render`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({ designSource: "snapshot" }),
    });
    expect(noSnapRes.status).toBe(400);
    const noSnapJson = (await noSnapRes.json()) as { code?: string };
    expect(noSnapJson.code).toBe("DESIGN_SNAPSHOT_UNAVAILABLE");

    // GDPR DSAR erasure scrubs recipientEmailHash & blocks re-render with 409 CREDENTIAL_ERASED
    const eraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tenant.accessToken}`,
        "x-credify-org": tenant.orgId,
      },
      body: JSON.stringify({
        email: "ada.snapshot@example.edu",
        confirmEmail: "ada.snapshot@example.edu",
        reason: "F031 DSAR hash scrub verification",
      }),
    });
    expect(eraseRes.status).toBe(200);

    const afterErase = await prisma.issuedCredential.findUnique({
      where: { id: cred.id },
      select: { recipientEmailHash: true, erasedAt: true },
    });
    expect(afterErase?.erasedAt).not.toBeNull();
    expect(afterErase?.recipientEmailHash).toBe(
      createHash("sha256").update(`erased:${cred.id}`).digest("hex"),
    );

    const erasedReRender = await fetch(`${live.baseUrl}/api/credentials/${cred.id}/re-render`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({ designSource: "live" }),
    });
    expect(erasedReRender.status).toBe(409);
    const erasedBody = (await erasedReRender.json()) as { code?: string };
    expect(erasedBody.code).toBe("CREDENTIAL_ERASED");

    // Revoked credential -> 409 CREDENTIAL_REVOKED
    const cred2Res = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Revoked Person",
        recipientEmail: "revoked@example.edu",
      }),
    });
    expect(cred2Res.status).toBe(201);
    const cred2 = (await cred2Res.json()) as { id: string };
    await fetch(`${live.baseUrl}/api/credentials/${cred2.id}/revoke`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({ reason: "Revoked for re-render test" }),
    });
    const revokedReRender = await fetch(`${live.baseUrl}/api/credentials/${cred2.id}/re-render`, {
      method: "POST",
      headers: tenant.headers,
      body: JSON.stringify({ designSource: "live" }),
    });
    expect(revokedReRender.status).toBe(409);
    const revokedBody = (await revokedReRender.json()) as { code?: string };
    expect(revokedBody.code).toBe("CREDENTIAL_REVOKED");

    // AC-7: MaintenanceCleanupService deletes aged terminal WebhookDelivery & AuditLog rows
    const oldDate = new Date(Date.now() - 250 * 24 * 60 * 60 * 1000);
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        id: generatePrefixedId("whk"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        url: "https://hooks.example.com/spine",
        encryptedSecret: "enc-dummy",
        events: ["credential.issued"],
      },
    });
    await prisma.webhookDelivery.create({
      data: {
        id: generatePrefixedId("whd"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        webhookEndpointId: endpoint.id,
        eventId: `evt_${generatePrefixedId("whd")}`,
        eventType: "credential.issued",
        status: "SUCCEEDED",
        payloadJson: {},
        createdAt: oldDate,
      },
    });
    await prisma.auditLog.create({
      data: {
        id: generatePrefixedId("aud"),
        organizationId: tenant.orgId,
        actorType: "SYSTEM",
        action: "test.old.audit",
        resourceType: "organization",
        resourceId: tenant.orgId,
        createdAt: oldDate,
      },
    });

    process.env.RETENTION_WEBHOOK_DELETE_DAYS = "180";
    process.env.RETENTION_AUDIT_LOG_DAYS = "90";
    const sweep = await cleanupService.runCleanup({ now: new Date() });
    expect(sweep.webhookDeliveriesDeleted).toBeGreaterThanOrEqual(1);
    expect(sweep.auditLogsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.issuedCredential.count()).toBe(2);
  });
});
