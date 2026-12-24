import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  type AuditLogDto,
  type DsarErasureResultDto,
  type DsarExportPayloadDto,
  type DsarRequestDto,
  type PaginatedAuditLogsDto,
} from "@credify/helpers";
import { CredentialsService, PrismaService, RolesService, StorageService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function extractCookieHeader(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

describe("F023 Enterprise Governance — Immutable AuditLog & GDPR DSAR Export / OBv3-Safe Erasure (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let storageService: StorageService;
  let credentialsService: CredentialsService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.EMAIL_PROVIDER = "console";
    process.env.AUDIT_IP_HASH_SALT = "f023-e2e-audit-ip-hash-salt-0123456789";

    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;

    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    storageService = live.app.get(StorageService);
    credentialsService = live.app.get(CredentialsService);
  });

  beforeEach(async () => {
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
    process.env = { ...originalEnv };
    if (live) {
      await live.close();
    }
  });

  async function registerUser(email: string, name: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "StrongPassword123!",
        name,
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const cookie = extractCookieHeader(reg);
    const payload = (await reg.json()) as { user: { id: string; email: string } };
    return { userId: payload.user.id, email: payload.user.email, cookie };
  }

  async function createOrg(cookie: string, name: string, slug: string) {
    const res = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name, slug }),
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      organization: { id: string; slug: string; name: string };
      defaultWorkspace: { id: string; slug: string; name: string };
    };
    return {
      orgId: body.organization.id,
      orgSlug: body.organization.slug,
      workspaceId: body.defaultWorkspace.id,
    };
  }

  it("enforces immutable AuditLog emission, secret redaction, RBAC anti-escalation, and LIVE workspace API key pinning", async () => {
    const ownerA = await registerUser("owner-a@f023.edu", "Owner A");
    const orgA = await createOrg(ownerA.cookie, "Governance Org A", "gov-org-a");

    // Create a second workspace in Org A to prove API key pinning
    const ws2Res = await fetch(`${live.baseUrl}/api/workspaces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ name: "Sibling Workspace", slug: "sibling-ws" }),
    });
    expect(ws2Res.status).toBe(201);
    const ws2 = (await ws2Res.json()) as { id: string };

    // Add an org MEMBER who ALSO gets a workspace-level ADMIN override on default workspace!
    const escalatedMember = await registerUser("member-ws-admin@f023.edu", "WS Admin Member");
    const memberRole = await rolesService.getRequiredRoleByKey("MEMBER");
    const adminRole = await rolesService.getRequiredRoleByKey("ADMIN");
    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: orgA.orgId,
        userId: escalatedMember.userId,
        roleId: memberRole.id,
      },
    });
    await prisma.workspaceMember.create({
      data: {
        id: generatePrefixedId("wm"),
        workspaceId: orgA.workspaceId,
        userId: escalatedMember.userId,
        roleId: adminRole.id,
      },
    });

    // 1. Trigger core mutations across org & both workspaces
    const keyRotateRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({}),
    });
    expect(keyRotateRes.status).toBe(201);

    const credWs1 = await credentialsService.issueDirectCredential(orgA.orgId, orgA.workspaceId, {
      recipientName: "Workspace One Learner",
      recipientEmail: "ws1-learner@f023.edu",
      achievementName: "WS1 Cert",
      achievementDescription: "Issued in workspace 1",
    });

    const credWs2 = await credentialsService.issueDirectCredential(orgA.orgId, ws2.id, {
      recipientName: "Workspace Two Learner",
      recipientEmail: "ws2-learner@f023.edu",
      achievementName: "WS2 Cert",
      achievementDescription: "Issued in workspace 2",
    });

    const whRes = await fetch(`${live.baseUrl}/api/webhooks`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
      body: JSON.stringify({
        url: "http://127.0.0.1:9999/webhook",
        events: ["credential.issued"],
      }),
    });
    expect(whRes.status).toBe(201);
    const whBody = (await whRes.json()) as { endpoint: { id: string }; secret: string };

    // 2. Owner creates LIVE API key with audit:read on default workspace
    const liveKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
      body: JSON.stringify({
        name: "SIEM Poller",
        mode: "LIVE",
        scopes: ["audit:read"],
      }),
    });
    expect(liveKeyRes.status).toBe(201);
    const liveKeyBody = (await liveKeyRes.json()) as { rawKey: string; apiKey: { id: string } };
    expect(liveKeyBody.rawKey).toMatch(/^cred_live_/);

    // 3. TEST API key MUST be rejected from holding audit:read (AC-4)
    const testKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
      body: JSON.stringify({
        name: "Forbidden Test Audit Key",
        mode: "TEST",
        scopes: ["audit:read"],
      }),
    });
    expect(testKeyRes.status).toBe(403);

    // 4. Org MEMBER with workspace-ADMIN override MUST be blocked from:
    //    (a) /api/orgs/current/audit-logs (403)
    //    (b) /api/v1/audit-logs via JWT (403 via ScopesGuard orgContext check!)
    //    (c) Minting an API key with audit:read (403 via ApiKeysService orgPermissions check!)
    const memberAuditRes = await fetch(`${live.baseUrl}/api/orgs/current/audit-logs`, {
      headers: { Cookie: escalatedMember.cookie, "x-credify-org": orgA.orgId },
    });
    expect(memberAuditRes.status).toBe(403);

    const memberV1AuditRes = await fetch(`${live.baseUrl}/api/v1/audit-logs`, {
      headers: {
        Cookie: escalatedMember.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
    });
    expect(memberV1AuditRes.status).toBe(403);

    const memberMintKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: escalatedMember.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
      body: JSON.stringify({
        name: "Escalation Attempt",
        mode: "LIVE",
        scopes: ["audit:read"],
      }),
    });
    expect(memberMintKeyRes.status).toBe(403);

    // 5. LIVE workspace API key calling GET /api/v1/audit-logs is strictly pinned to orgA.workspaceId,
    //    even if it tries to pass ?workspaceId=<ws2.id> (AC-4)!
    const v1KeyListRes = await fetch(
      `${live.baseUrl}/api/v1/audit-logs?workspaceId=${encodeURIComponent(ws2.id)}`,
      {
        headers: {
          Authorization: `Bearer ${liveKeyBody.rawKey}`,
        },
      },
    );
    expect(v1KeyListRes.status).toBe(200);
    const v1KeyPayload = (await v1KeyListRes.json()) as {
      data: AuditLogDto[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(v1KeyPayload.data.length).toBeGreaterThanOrEqual(2);
    for (const item of v1KeyPayload.data) {
      expect(item.workspaceId).toBe(orgA.workspaceId);
      expect(item.resourceId).not.toBe(credWs2.id);
    }
    expect(v1KeyPayload.data.some((i) => i.resourceId === credWs1.id)).toBe(true);

    // 6. Org OWNER sees org-wide + both workspaces in /api/orgs/current/audit-logs and zero secrets leaked
    const ownerListRes = await fetch(`${live.baseUrl}/api/orgs/current/audit-logs?limit=100`, {
      headers: { Cookie: ownerA.cookie, "x-credify-org": orgA.orgId },
    });
    expect(ownerListRes.status).toBe(200);
    const ownerPayload = (await ownerListRes.json()) as PaginatedAuditLogsDto;
    const actions = new Set(ownerPayload.items.map((i: AuditLogDto) => i.action));
    expect(actions.has(AUDIT_ACTIONS.ORG_KEY_ROTATED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.CREDENTIAL_ISSUED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.WEBHOOK_CREATED)).toBe(true);
    expect(actions.has(AUDIT_ACTIONS.API_KEY_CREATED)).toBe(true);

    const serializedAll = JSON.stringify(ownerPayload);
    expect(serializedAll).not.toContain(liveKeyBody.rawKey);
    expect(serializedAll).not.toContain(whBody.secret);

    const apiKeyAudit = ownerPayload.items.find((i) => i.action === AUDIT_ACTIONS.API_KEY_CREATED);
    expect(apiKeyAudit?.ipHash).toMatch(/^[a-f0-9]{64}$/);
    expect(apiKeyAudit?.requestId).toBeTruthy();

    // 7. CSV and NDJSON export work cleanly
    const csvRes = await fetch(`${live.baseUrl}/api/orgs/current/audit-logs/export?format=csv`, {
      headers: { Cookie: ownerA.cookie, "x-credify-org": orgA.orgId },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvBody = await csvRes.text();
    expect(csvBody).toContain("org_key.rotated");

    const ndjsonRes = await fetch(
      `${live.baseUrl}/api/orgs/current/audit-logs/export?format=ndjson`,
      {
        headers: { Cookie: ownerA.cookie, "x-credify-org": orgA.orgId },
      },
    );
    expect(ndjsonRes.status).toBe(200);
    expect(ndjsonRes.headers.get("content-type")).toContain("application/x-ndjson");
  });

  it("executes encrypted GDPR DSAR export (multi-org isolated) and OBv3-safe erasure preserving Law #5 verification for ACTIVE and REVOKED credentials", async () => {
    const ownerA = await registerUser("privacy-owner-a@f023.edu", "Privacy Owner A");
    const orgA = await createOrg(ownerA.cookie, "Privacy Org A", "privacy-org-a");

    const ownerB = await registerUser("privacy-owner-b@f023.edu", "Privacy Owner B");
    const orgB = await createOrg(ownerB.cookie, "Privacy Org B", "privacy-org-b");

    const targetEmail = "data-subject@gdpr-test.edu";
    const targetName = "Marie Curie";

    // Issue ACTIVE + REVOKED credentials in Org A, plus a credential in Org B for the same email
    const activeCred = await credentialsService.issueDirectCredential(
      orgA.orgId,
      orgA.workspaceId,
      {
        recipientName: targetName,
        recipientEmail: targetEmail,
        achievementName: "Radioactivity Fellowship",
        achievementDescription: "Completed pioneering research",
        customFields: { labId: "LAB-42" },
      },
    );
    const revokedCred = await credentialsService.issueDirectCredential(
      orgA.orgId,
      orgA.workspaceId,
      {
        recipientName: targetName,
        recipientEmail: targetEmail,
        achievementName: "Safety Permit",
        achievementDescription: "Issued then revoked",
      },
    );
    await credentialsService.revokeCredential(
      orgA.orgId,
      orgA.workspaceId,
      revokedCred.id,
      "Superseded permit",
    );

    const orgBCred = await credentialsService.issueDirectCredential(orgB.orgId, orgB.workspaceId, {
      recipientName: targetName,
      recipientEmail: targetEmail,
      achievementName: "Org B Certificate",
      achievementDescription: "Must remain untouched when Org A erases",
    });

    // Attach rendered certificate & badge artifact blobs & engagement timestamps on activeCred
    const certificatePdfKey = `private/credentials/${orgA.orgId}/${activeCred.id}/certificate.pdf`;
    const certificatePngKey = `private/credentials/${orgA.orgId}/${activeCred.id}/certificate.png`;
    const badgePngKey = `private/credentials/${orgA.orgId}/${activeCred.id}/badge.png`;
    await storageService.upload({
      key: certificatePdfKey,
      body: Buffer.from("%PDF-1.7 dummy"),
      contentType: "application/pdf",
    });
    await storageService.upload({
      key: certificatePngKey,
      body: Buffer.from("png-bytes"),
      contentType: "image/png",
    });
    await storageService.upload({
      key: badgePngKey,
      body: Buffer.from("badge-png-bytes"),
      contentType: "image/png",
    });
    await prisma.issuedCredential.update({
      where: { id: activeCred.id },
      data: {
        certificatePdfKey,
        certificatePngKey,
        badgePngKey,
        firstViewedAt: new Date("2026-11-10T10:00:00.000Z"),
        claimedAt: new Date("2026-11-11T10:00:00.000Z"),
      },
      select: { id: true },
    });

    // Seed OrgInvite & IssuanceBatch.errorsJson containing targetEmail in Org A
    const memberRole = await rolesService.getRequiredRoleByKey("MEMBER");
    const invite = await prisma.orgInvite.create({
      data: {
        id: generatePrefixedId("ogi"),
        organizationId: orgA.orgId,
        email: targetEmail,
        roleId: memberRole.id,
        tokenHash: randomUUID().replace(/-/g, ""),
        invitedByUserId: ownerA.userId,
        expiresAt: new Date(Date.now() + 86_400_000),
      },
      select: { id: true },
    });
    const batch = await prisma.issuanceBatch.create({
      data: {
        id: generatePrefixedId("bat"),
        organizationId: orgA.orgId,
        workspaceId: orgA.workspaceId,
        status: "PARTIAL_FAILURE",
        totalCount: 1,
        processedCount: 0,
        failedCount: 1,
        itemsStorageKey: `batches/${orgA.orgId}/test-items.json`,
        errorsJson: [
          { index: 0, recipientEmail: targetEmail, reason: `Duplicate row for ${targetEmail}` },
        ],
      },
      select: { id: true },
    });

    // 1. Article 15 Export in Org A
    const exportRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/export`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({ email: targetEmail }),
    });
    expect(exportRes.status).toBe(201);
    const dsarExport = (await exportRes.json()) as DsarRequestDto;
    expect(dsarExport.type).toBe("EXPORT");
    expect(dsarExport.status).toBe("COMPLETED");
    expect(dsarExport.affectedCredentialsCount).toBe(2);
    expect(dsarExport.hasDownloadableExport).toBe(true);

    // Verify encrypted at rest in StorageService (zero plaintext email in raw blob!)
    const dsarDbRow = await prisma.dataSubjectRequest.findUnique({
      where: { id: dsarExport.id },
      select: { exportStorageKey: true },
    });
    expect(dsarDbRow?.exportStorageKey).toBeTruthy();
    const rawStoredObj = await storageService.get(dsarDbRow!.exportStorageKey!);
    expect(rawStoredObj.body.toString("utf8")).not.toContain(targetEmail);
    expect(rawStoredObj.body.toString("utf8")).not.toContain(targetName);

    // Verify cross-org download isolation (Org B gets 404)
    const crossOrgDownload = await fetch(
      `${live.baseUrl}/api/orgs/current/privacy/dsar/${dsarExport.id}/download`,
      {
        headers: { Cookie: ownerB.cookie, "x-credify-org": orgB.orgId },
      },
    );
    expect(crossOrgDownload.status).toBe(404);

    // Verify Org A decrypted download contains engagement timestamps & Org A records ONLY
    const downloadRes = await fetch(
      `${live.baseUrl}/api/orgs/current/privacy/dsar/${dsarExport.id}/download`,
      {
        headers: { Cookie: ownerA.cookie, "x-credify-org": orgA.orgId },
      },
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("cache-control")).toContain("no-store");
    const exportJson = (await downloadRes.json()) as DsarExportPayloadDto;
    expect(exportJson.subjectEmail).toBe(targetEmail);
    expect(exportJson.credentials).toHaveLength(2);
    const exportedActive = exportJson.credentials.find((c) => c.id === activeCred.id);
    expect(exportedActive?.firstViewedAt).toBe("2026-11-10T10:00:00.000Z");
    expect(exportedActive?.claimedAt).toBe("2026-11-11T10:00:00.000Z");
    expect(exportJson.organizationInvites).toHaveLength(1);

    // 2. Article 17 Erasure rejects mismatched confirmEmail
    const badEraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        email: targetEmail,
        confirmEmail: "wrong@gdpr-test.edu",
      }),
    });
    expect(badEraseRes.status).toBe(400);

    // 3. Article 17 Erasure succeeds and preserves OBv3 verification + Law #5 revocation!
    const eraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
      },
      body: JSON.stringify({
        email: targetEmail,
        confirmEmail: targetEmail.toUpperCase(),
        reason: "GDPR Article 17 Request #99",
      }),
    });
    expect(eraseRes.status).toBe(200);
    const eraseBody = (await eraseRes.json()) as DsarErasureResultDto;
    expect(eraseBody.erasedCredentialsCount).toBe(2);
    expect(eraseBody.scrubbedOrgInvitesCount).toBe(1);
    expect(eraseBody.scrubbedBatchErrorsCount).toBe(1);
    expect(eraseBody.deletedArtifactsCount).toBe(3);

    // Rendered artifacts deleted post-commit
    await expect(storageService.get(certificatePdfKey)).rejects.toThrow();
    await expect(storageService.get(certificatePngKey)).rejects.toThrow();
    await expect(storageService.get(badgePngKey)).rejects.toThrow();

    // OrgInvite & IssuanceBatch.errorsJson scrubbed
    const scrubbedInvite = await prisma.orgInvite.findUnique({
      where: { id: invite.id },
      select: { email: true, revokedAt: true },
    });
    expect(scrubbedInvite?.email).not.toContain(targetEmail);
    expect(scrubbedInvite?.revokedAt).toBeTruthy();

    const scrubbedBatch = await prisma.issuanceBatch.findUnique({
      where: { id: batch.id },
      select: { errorsJson: true },
    });
    expect(JSON.stringify(scrubbedBatch?.errorsJson)).not.toContain(targetEmail);

    // DB rows preserve Law #5 (deletedAt === null, status preserved, erasedAt set)
    const activeRow = await prisma.issuedCredential.findUnique({
      where: { id: activeCred.id },
      select: {
        status: true,
        deletedAt: true,
        erasedAt: true,
        recipientName: true,
        recipientEmail: true,
        customFieldsJson: true,
        claimedAt: true,
        signedPayloadJson: true,
      },
    });
    expect(activeRow?.status).toBe("ACTIVE");
    expect(activeRow?.deletedAt).toBeNull();
    expect(activeRow?.erasedAt).toBeTruthy();
    expect(activeRow?.recipientName).toBe("Redacted Recipient");
    expect(activeRow?.recipientEmail).not.toContain(targetEmail);
    expect(activeRow?.customFieldsJson).toBeNull();
    expect(activeRow?.claimedAt).toBeNull();
    expect(JSON.stringify(activeRow?.signedPayloadJson)).not.toContain(targetName);
    expect(JSON.stringify(activeRow?.signedPayloadJson)).not.toContain(targetEmail);

    const revokedRow = await prisma.issuedCredential.findUnique({
      where: { id: revokedCred.id },
      select: { status: true, deletedAt: true, erasedAt: true, signedPayloadJson: true },
    });
    expect(revokedRow?.status).toBe("REVOKED");
    expect(revokedRow?.deletedAt).toBeNull();
    expect(revokedRow?.erasedAt).toBeTruthy();

    // Org B's credential for the same email is 100% untouched!
    const orgBRow = await prisma.issuedCredential.findUnique({
      where: { id: orgBCred.id },
      select: { recipientEmail: true, erasedAt: true },
    });
    expect(orgBRow?.recipientEmail).toBe(targetEmail);
    expect(orgBRow?.erasedAt).toBeNull();

    // Post-erasure PATCH returns 409 CREDENTIAL_ERASED
    const patchAfterErase = await fetch(`${live.baseUrl}/api/credentials/${activeCred.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Cookie: ownerA.cookie,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": orgA.workspaceId,
      },
      body: JSON.stringify({ recipientName: "Resurrection Attempt" }),
    });
    expect(patchAfterErase.status).toBe(409);
    const patchBody = (await patchAfterErase.json()) as { code?: string };
    expect(patchBody.code).toBe("CREDENTIAL_ERASED");

    // Public verification still returns VALID for erased ACTIVE credential and REVOKED for erased REVOKED credential!
    const verifyActiveRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: activeRow!.signedPayloadJson }),
    });
    expect(verifyActiveRes.status).toBe(200);
    const verifyActive = (await verifyActiveRes.json()) as { valid: boolean; status: string };
    expect(verifyActive.valid).toBe(true);
    expect(verifyActive.status).toBe("VALID");

    const verifyRevokedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: revokedRow!.signedPayloadJson }),
    });
    expect(verifyRevokedRes.status).toBe(200);
    const verifyRevoked = (await verifyRevokedRes.json()) as { valid: boolean; status: string };
    expect(verifyRevoked.valid).toBe(false);
    expect(verifyRevoked.status).toBe("REVOKED");
  });
});
