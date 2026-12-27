import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  BillingService,
  generateCredentialClaimToken,
  PrismaService,
  RolesService,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F032 Scheduled validFrom & Opt-In SUSPENDED Bitstring Status Lists E2E (live PG 18.7 + Redis 8)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let billingService: BillingService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    billingService = live.app.get(BillingService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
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
    process.env.BILLING_ENABLED = "false";
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOwner(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "F032 Owner", password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const regJson = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
      },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };

    const apiKeyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "F032 Live Key",
        mode: "LIVE",
        scopes: ["credentials:read", "credentials:write", "credentials:revoke", "webhooks:manage"],
      }),
    });
    expect(apiKeyRes.status).toBe(201);
    const apiKeyJson = (await apiKeyRes.json()) as { rawKey: string };

    return {
      token: regJson.accessToken,
      apiKey: apiKeyJson.rawKey,
      orgId: orgJson.organization.id,
      workspaceId: orgJson.defaultWorkspace.id,
      jwtHeaders: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      v1Headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKeyJson.rawKey}`,
        "Credify-Version": "2027-01-01",
      },
    };
  }

  it("AC-1 & AC-2: enforces scheduled validFrom, defaultExpiresInDays relative to validFrom, NOT_YET_VALID containment, PATCH monotonicity, and default REVOCATION_ONLY suspend rejection", async () => {
    const owner = await bootstrapOwner("owner-ac1@f032.test", "f032-ac1-org");

    // Create Achievement with defaultExpiresInDays = 30 and default REVOCATION_ONLY
    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        name: "Class of 2030 Diploma",
        description: "Scheduled cohort graduation credential.",
        defaultExpiresInDays: 30,
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string; defaultStatusMode: string };
    expect(ach.defaultStatusMode).toBe("REVOCATION_ONLY");

    const futureValidFrom = "2030-06-01T10:00:00.000Z";
    const expectedExpiresAt = new Date(Date.parse(futureValidFrom) + 30 * 86_400_000).toISOString();

    // 1. Dry-run reflects validFrom relative expiry and statusMode
    const dryRes = await fetch(`${live.baseUrl}/api/v1/credentials?dry_run=true`, {
      method: "POST",
      headers: owner.v1Headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-future@example.org",
        validFrom: futureValidFrom,
      }),
    });
    expect(dryRes.status).toBe(200);
    const dryBody = (await dryRes.json()) as {
      valid: boolean;
      previewPayloadJson: { validFrom: string; validUntil: string; statusMode?: string };
    };
    expect(dryBody.valid).toBe(true);
    expect(dryBody.previewPayloadJson.validFrom).toBe(futureValidFrom);
    expect(dryBody.previewPayloadJson.validUntil).toBe(expectedExpiresAt);

    // 2. Reject invalid window validFrom >= expiresAt with 400 INVALID_VALIDITY_WINDOW
    const badWindowRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Bad Window",
        recipientEmail: "bad-window@example.org",
        validFrom: "2030-06-01T10:00:00.000Z",
        expiresAt: "2030-06-01T10:00:00.000Z",
      }),
    });
    expect(badWindowRes.status).toBe(400);
    expect(await badWindowRes.json()).toMatchObject({ code: "INVALID_VALIDITY_WINDOW" });

    // 3. Issue scheduled future credential
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-future@example.org",
        validFrom: futureValidFrom,
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      id: string;
      publicCode: string;
      status: string;
      statusMode: string;
      effectiveStatus: string;
      issuedAt: string;
      validFrom: string;
      expiresAt: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(issued.status).toBe("ACTIVE");
    expect(issued.statusMode).toBe("REVOCATION_ONLY");
    expect(issued.effectiveStatus).toBe("NOT_YET_VALID");
    expect(issued.validFrom).toBe(futureValidFrom);
    expect(issued.expiresAt).toBe(expectedExpiresAt);
    expect(issued.signedPayloadJson.validFrom).toBe(futureValidFrom);
    expect(issued.signedPayloadJson.awardedDate).toBe(issued.issuedAt);
    expect(Array.isArray(issued.signedPayloadJson.credentialStatus)).toBe(false);

    // 4. Verify returns 200 NOT_YET_VALID (valid: false)
    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issued.signedPayloadJson }),
    });
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as { valid: boolean; status: string };
    expect(verified.valid).toBe(false);
    expect(verified.status).toBe("NOT_YET_VALID");

    // 5. Public portal returns 200 with downloads disabled & zero LinkedIn/wallet actions
    const portalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${issued.publicCode}`,
    );
    expect(portalRes.status).toBe(200);
    const portal = (await portalRes.json()) as {
      credential: { effectiveStatus: string; validFrom: string };
      downloads: { enabled: boolean; certificatePdfUrl: string | null };
      ogImageUrl: string | null;
      shareActions: Array<{ provider: string }>;
    };
    expect(portal.credential.effectiveStatus).toBe("NOT_YET_VALID");
    expect(portal.downloads.enabled).toBe(false);
    expect(portal.downloads.certificatePdfUrl).toBeNull();
    expect(portal.ogImageUrl).toBeNull();
    expect(portal.shareActions).toHaveLength(0);

    // 6. Preview, download, and OG endpoints return 409 CREDENTIAL_NOT_YET_VALID
    for (const path of [
      `/api/public/credentials/${issued.publicCode}/preview?artifact=certificate`,
      `/api/public/credentials/${issued.publicCode}/download?artifact=certificate&format=pdf`,
      `/api/public/credentials/${issued.publicCode}/og-image`,
    ]) {
      const res = await fetch(`${live.baseUrl}${path}`);
      expect(res.status, path).toBe(409);
      expect(await res.json()).toMatchObject({ code: "CREDENTIAL_NOT_YET_VALID" });
    }

    // 7. F039: Metadata-only PATCH on NOT_YET_VALID preserves future validFrom without advancing it,
    //    and explicitly moving validFrom earlier (while >= issuedAt) succeeds cleanly
    const patchRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ recipientName: "Ada Byron Lovelace" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      validFrom: string;
      effectiveStatus: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(Date.parse(patched.validFrom)).toBe(Date.parse(futureValidFrom));
    expect(patched.signedPayloadJson.validFrom).toBe(patched.validFrom);
    expect(patched.effectiveStatus).toBe("NOT_YET_VALID");

    const earlierFutureValidFrom = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    const rescheduleRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ validFrom: earlierFutureValidFrom }),
    });
    expect(rescheduleRes.status).toBe(200);
    const rescheduled = (await rescheduleRes.json()) as {
      validFrom: string;
      effectiveStatus: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(Date.parse(rescheduled.validFrom)).toBe(Date.parse(earlierFutureValidFrom));
    expect(rescheduled.signedPayloadJson.validFrom).toBe(rescheduled.validFrom);
    expect(rescheduled.effectiveStatus).toBe("NOT_YET_VALID");

    // 8. AC-2: Calling /suspend on REVOCATION_ONLY returns 400 CREDENTIAL_SUSPENSION_UNSUPPORTED
    const suspRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}/suspend`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ reason: "Not allowed" }),
    });
    expect(suspRes.status).toBe(400);
    expect(await suspRes.json()).toMatchObject({ code: "CREDENTIAL_SUSPENSION_UNSUPPORTED" });
  });

  it("AC-3, AC-4 & AC-5: covers SUSPENSION_ONLY, REVOCATION_AND_SUSPENSION, webhooks, AuditLog, GDPR DSAR preservation, activeHosted anti-bypass, and public portfolio exclusion", async () => {
    const owner = await bootstrapOwner("owner-ac3@f032.test", "f032-ac3-org");

    // Subscribe a webhook endpoint to credential.suspended & credential.reinstated
    const whRes = await fetch(`${live.baseUrl}/api/webhooks`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        url: "http://127.0.0.1:9999/f032-webhook",
        events: ["credential.suspended", "credential.reinstated"],
      }),
    });
    expect(whRes.status).toBe(201);

    // 1. AC-3: SUSPENSION_ONLY credential
    const suspOnlyIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: { ...owner.v1Headers, "Idempotency-Key": "f032-susp-only-1" },
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace-susp@example.org",
        achievementName: "Annual Membership",
        achievementDescription: "Renewable yearly membership badge.",
        statusMode: "SUSPENSION_ONLY",
      }),
    });
    expect(suspOnlyIssue.status).toBe(201);
    const suspOnly = (await suspOnlyIssue.json()) as {
      id: string;
      publicCode: string;
      statusMode: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(suspOnly.statusMode).toBe("SUSPENSION_ONLY");
    expect(Array.isArray(suspOnly.signedPayloadJson.credentialStatus)).toBe(false);
    expect(
      (suspOnly.signedPayloadJson.credentialStatus as Record<string, unknown>).statusPurpose,
    ).toBe("suspension");

    // Calling /revoke on SUSPENSION_ONLY fails 400 CREDENTIAL_REVOCATION_UNSUPPORTED
    const revokeUnsupported = await fetch(
      `${live.baseUrl}/api/v1/credentials/${suspOnly.id}/revoke`,
      {
        method: "POST",
        headers: { ...owner.v1Headers, "Idempotency-Key": "f032-rev-unsup-1" },
        body: JSON.stringify({ reason: "Cannot revoke" }),
      },
    );
    expect(revokeUnsupported.status).toBe(400);
    expect(await revokeUnsupported.json()).toMatchObject({
      code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
    });

    // Pre-revoked historical import on SUSPENSION_ONLY fails 400 CREDENTIAL_REVOCATION_UNSUPPORTED
    const preRevUnsupported = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: { ...owner.v1Headers, "Idempotency-Key": "f032-prerev-unsup-1" },
      body: JSON.stringify({
        recipientName: "Pre Revoked",
        recipientEmail: "prerev@example.org",
        achievementName: "Old License",
        achievementDescription: "Historical import.",
        statusMode: "SUSPENSION_ONLY",
        issuedAt: "2023-06-01T00:00:00.000Z",
        revokedAt: "2024-01-01T00:00:00.000Z",
        revocationReason: "Historical",
      }),
    });
    expect(preRevUnsupported.status).toBe(400);
    expect(await preRevUnsupported.json()).toMatchObject({
      code: "CREDENTIAL_REVOCATION_UNSUPPORTED",
    });

    // Suspend via V1 API -> 200 SUSPENDED
    const suspendRes = await fetch(`${live.baseUrl}/api/v1/credentials/${suspOnly.id}/suspend`, {
      method: "POST",
      headers: { ...owner.v1Headers, "Idempotency-Key": "f032-susp-1" },
      body: JSON.stringify({ reason: "Pending CE audit" }),
    });
    expect(suspendRes.status).toBe(200);
    const suspended = (await suspendRes.json()) as {
      status: string;
      effectiveStatus: string;
      suspendedAt: string | null;
      suspensionReason: string | null;
    };
    expect(suspended.status).toBe("SUSPENDED");
    expect(suspended.effectiveStatus).toBe("SUSPENDED");
    expect(suspended.suspendedAt).toBeTruthy();
    expect(suspended.suspensionReason).toBe("Pending CE audit");

    // Idempotent second suspend returns 200
    const secondSuspend = await fetch(`${live.baseUrl}/api/credentials/${suspOnly.id}/suspend`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ reason: "Duplicate call" }),
    });
    expect(secondSuspend.status).toBe(200);

    // Verifier returns 200 SUSPENDED with suspendedAt & suspensionReason
    const verifySuspendedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: suspOnly.signedPayloadJson }),
    });
    expect(verifySuspendedRes.status).toBe(200);
    const verifySuspended = (await verifySuspendedRes.json()) as {
      valid: boolean;
      status: string;
      suspendedAt: string | null;
      suspensionReason: string | null;
    };
    expect(verifySuspended.valid).toBe(false);
    expect(verifySuspended.status).toBe("SUSPENDED");
    expect(verifySuspended.suspendedAt).toBeTruthy();
    expect(verifySuspended.suspensionReason).toBe("Pending CE audit");

    // PATCH and re-render reject 409 CREDENTIAL_SUSPENDED
    const patchSusp = await fetch(`${live.baseUrl}/api/credentials/${suspOnly.id}`, {
      method: "PATCH",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ recipientName: "Blocked Edit" }),
    });
    expect(patchSusp.status).toBe(409);
    expect(await patchSusp.json()).toMatchObject({ code: "CREDENTIAL_SUSPENDED" });

    const reRenderSusp = await fetch(
      `${live.baseUrl}/api/v1/credentials/${suspOnly.id}/re-render`,
      {
        method: "POST",
        headers: { ...owner.v1Headers, "Idempotency-Key": "f032-rerender-susp" },
        body: JSON.stringify({ designSource: "snapshot" }),
      },
    );
    expect(reRenderSusp.status).toBe(409);
    expect(await reRenderSusp.json()).toMatchObject({ code: "CREDENTIAL_SUSPENDED" });

    // Downloads/previews/OG return 409 CREDENTIAL_SUSPENDED
    for (const path of [
      `/api/public/credentials/${suspOnly.publicCode}/preview?artifact=certificate`,
      `/api/public/credentials/${suspOnly.publicCode}/download?artifact=certificate&format=pdf`,
      `/api/public/credentials/${suspOnly.publicCode}/og-image`,
    ]) {
      const res = await fetch(`${live.baseUrl}${path}`);
      expect(res.status, path).toBe(409);
      expect(await res.json()).toMatchObject({ code: "CREDENTIAL_SUSPENDED" });
    }

    // Law #5: deletedAt remains null
    const dbRow = await prisma.issuedCredential.findUnique({
      where: { id: suspOnly.id },
      select: { deletedAt: true, status: true },
    });
    expect(dbRow?.deletedAt).toBeNull();
    expect(dbRow?.status).toBe("SUSPENDED");

    // activeHosted quota counts SUSPENDED credentials (anti-bypass)
    const countWhileSuspended = await billingService.countActiveHostedCredentials(owner.orgId);
    expect(countWhileSuspended).toBe(1);

    // Reinstate via V1 API -> 200 ACTIVE and verifier returns VALID
    const reinstateRes = await fetch(
      `${live.baseUrl}/api/v1/credentials/${suspOnly.id}/reinstate`,
      {
        method: "POST",
        headers: { ...owner.v1Headers, "Idempotency-Key": "f032-reinstate-1" },
        body: JSON.stringify({}),
      },
    );
    expect(reinstateRes.status).toBe(200);
    const reinstated = (await reinstateRes.json()) as {
      status: string;
      effectiveStatus: string;
      suspendedAt: string | null;
      suspensionReason: string | null;
    };
    expect(reinstated.status).toBe("ACTIVE");
    expect(reinstated.effectiveStatus).toBe("ACTIVE");
    expect(reinstated.suspendedAt).toBeNull();
    expect(reinstated.suspensionReason).toBeNull();

    const verifyReinstatedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: suspOnly.signedPayloadJson }),
    });
    expect(verifyReinstatedRes.status).toBe(200);
    expect((await verifyReinstatedRes.json()) as { valid: boolean; status: string }).toMatchObject({
      valid: true,
      status: "VALID",
    });

    // AuditLog & WebhookDelivery recorded both credential.suspended and credential.reinstated
    const auditActions = (
      await prisma.auditLog.findMany({
        where: { organizationId: owner.orgId, resourceId: suspOnly.id },
        select: { action: true },
      })
    ).map((a) => a.action);
    expect(auditActions).toContain("credential.suspended");
    expect(auditActions).toContain("credential.reinstated");

    const deliveryEvents = (
      await prisma.webhookDelivery.findMany({
        where: { organizationId: owner.orgId },
        select: { eventType: true },
      })
    ).map((d) => d.eventType);
    expect(deliveryEvents).toContain("credential.suspended");
    expect(deliveryEvents).toContain("credential.reinstated");

    // 2. AC-4: REVOCATION_AND_SUSPENSION -> suspend -> revoke -> REVOKED precedence & reinstate fails 409
    const dualIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Alan Turing",
        recipientEmail: "alan-dual@example.org",
        achievementName: "Board Certification",
        achievementDescription: "Supports both suspension and revocation.",
        statusMode: "REVOCATION_AND_SUSPENSION",
      }),
    });
    expect(dualIssue.status).toBe(201);
    const dual = (await dualIssue.json()) as {
      id: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(Array.isArray(dual.signedPayloadJson.credentialStatus)).toBe(true);
    expect(dual.signedPayloadJson.credentialStatus).toHaveLength(2);

    const dualSusp = await fetch(`${live.baseUrl}/api/credentials/${dual.id}/suspend`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ reason: "Under review" }),
    });
    expect(dualSusp.status).toBe(200);

    // Revoke while suspended -> REVOKED takes precedence
    const dualRevoke = await fetch(`${live.baseUrl}/api/credentials/${dual.id}/revoke`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ reason: "Confirmed misconduct" }),
    });
    expect(dualRevoke.status).toBe(200);

    const verifyDualRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: dual.signedPayloadJson }),
    });
    expect(((await verifyDualRes.json()) as { status: string }).status).toBe("REVOKED");

    const reinstateRevoked = await fetch(`${live.baseUrl}/api/credentials/${dual.id}/reinstate`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({}),
    });
    expect(reinstateRevoked.status).toBe(409);
    expect(await reinstateRevoked.json()).toMatchObject({ code: "CREDENTIAL_ALREADY_REVOKED" });

    // 3. AC-5: GDPR DSAR erasure preserves SUSPENDED state & 2-entry statusMode & future validFrom
    const dsarIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "DSAR Earner",
        recipientEmail: "dsar-f032@example.org",
        achievementName: "Privacy Subject Cert",
        achievementDescription: "Tests DSAR preservation.",
        statusMode: "REVOCATION_AND_SUSPENSION",
        validFrom: "2031-01-01T00:00:00.000Z",
      }),
    });
    expect(dsarIssue.status).toBe(201);
    const dsarCred = (await dsarIssue.json()) as { id: string; validFrom: string };

    // Suspend it before erasure
    expect(
      (
        await fetch(`${live.baseUrl}/api/credentials/${dsarCred.id}/suspend`, {
          method: "POST",
          headers: owner.jwtHeaders,
          body: JSON.stringify({ reason: "Frozen during DSAR" }),
        })
      ).status,
    ).toBe(200);

    // Erase recipient PII
    const eraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({
        email: "dsar-f032@example.org",
        confirmEmail: "dsar-f032@example.org",
        reason: "GDPR Article 17",
      }),
    });
    expect(eraseRes.status).toBe(200);

    const postDsar = await prisma.issuedCredential.findUnique({
      where: { id: dsarCred.id },
      select: {
        status: true,
        statusMode: true,
        suspendedAt: true,
        suspensionReason: true,
        validFrom: true,
        signedPayloadJson: true,
      },
    });
    expect(postDsar?.status).toBe("SUSPENDED");
    expect(postDsar?.statusMode).toBe("REVOCATION_AND_SUSPENSION");
    expect(postDsar?.suspendedAt).not.toBeNull();
    expect(postDsar?.suspensionReason).toBe("Frozen during DSAR");
    expect(postDsar?.validFrom.getTime()).toBe(Date.parse(dsarCred.validFrom) + 1);
    const postDsarPayload = postDsar?.signedPayloadJson as Record<string, unknown>;
    expect(Array.isArray(postDsarPayload.credentialStatus)).toBe(true);
    expect(postDsarPayload.credentialStatus).toHaveLength(2);
    expect(postDsarPayload.validFrom).toBe(postDsar?.validFrom.toISOString());

    // activeHosted counts ACTIVE (suspOnly) + SUSPENDED future (dsarCred) = 2 (excludes REVOKED dual)
    expect(await billingService.countActiveHostedCredentials(owner.orgId)).toBe(2);

    // 4. Direct CLAIM containment (409 CREDENTIAL_SUSPENDED / CREDENTIAL_NOT_YET_VALID)
    // and public /api/public/profiles/:username exclusion of SUSPENDED & NOT_YET_VALID
    const futurePortfolioRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace-susp@example.org",
        achievementName: "Future Scheduled Cert",
        achievementDescription: "Not yet active.",
        validFrom: "2031-01-01T00:00:00.000Z",
      }),
    });
    expect(futurePortfolioRes.status).toBe(201);
    const futurePortfolioCred = (await futurePortfolioRes.json()) as { id: string };

    const suspendedPortfolioRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace-susp@example.org",
        achievementName: "Suspended Portfolio Cert",
        achievementDescription: "Temporarily suspended.",
        statusMode: "SUSPENSION_ONLY",
      }),
    });
    expect(suspendedPortfolioRes.status).toBe(201);
    const suspendedPortfolioCred = (await suspendedPortfolioRes.json()) as { id: string };

    expect(
      (
        await fetch(`${live.baseUrl}/api/credentials/${suspendedPortfolioCred.id}/suspend`, {
          method: "POST",
          headers: owner.jwtHeaders,
          body: JSON.stringify({ reason: "Portfolio suspension check" }),
        })
      ).status,
    ).toBe(200);

    // Direct CLAIM with valid claimToken fails 409 CREDENTIAL_NOT_YET_VALID / CREDENTIAL_SUSPENDED
    const [futureSaltRow, suspSaltRow] = await Promise.all([
      prisma.issuedCredential.findUniqueOrThrow({
        where: { id: futurePortfolioCred.id },
        select: { identitySalt: true },
      }),
      prisma.issuedCredential.findUniqueOrThrow({
        where: { id: suspendedPortfolioCred.id },
        select: { identitySalt: true },
      }),
    ]);
    const claimFuture = await fetch(`${live.baseUrl}/api/public/analytics/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId: futurePortfolioCred.id,
        eventType: "CLAIM",
        claimToken: generateCredentialClaimToken(
          futurePortfolioCred.id,
          futureSaltRow.identitySalt,
        ),
      }),
    });
    expect(claimFuture.status).toBe(409);
    expect(await claimFuture.json()).toMatchObject({ code: "CREDENTIAL_NOT_YET_VALID" });

    const claimSusp = await fetch(`${live.baseUrl}/api/public/analytics/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credentialId: suspendedPortfolioCred.id,
        eventType: "CLAIM",
        claimToken: generateCredentialClaimToken(
          suspendedPortfolioCred.id,
          suspSaltRow.identitySalt,
        ),
      }),
    });
    expect(claimSusp.status).toBe(409);
    expect(await claimSusp.json()).toMatchObject({ code: "CREDENTIAL_SUSPENDED" });

    // Create public learner profile with all 3 credentials marked visible -> only reinstated ACTIVE appears
    const profile = await prisma.learnerProfile.create({
      data: {
        id: generatePrefixedId("lrn"),
        email: "grace-susp@example.org",
        username: "grace-f032",
        displayName: "Grace Hopper",
        isPublic: true,
        emailVerifiedAt: new Date(),
      },
      select: { id: true },
    });
    await prisma.learnerCredentialVisibility.createMany({
      data: [
        {
          id: generatePrefixedId("lcv"),
          learnerProfileId: profile.id,
          credentialId: suspOnly.id,
          isVisible: true,
          sortOrder: 0,
        },
        {
          id: generatePrefixedId("lcv"),
          learnerProfileId: profile.id,
          credentialId: futurePortfolioCred.id,
          isVisible: true,
          sortOrder: 1,
        },
        {
          id: generatePrefixedId("lcv"),
          learnerProfileId: profile.id,
          credentialId: suspendedPortfolioCred.id,
          isVisible: true,
          sortOrder: 2,
        },
      ],
    });

    const publicProfileRes = await fetch(`${live.baseUrl}/api/public/profiles/grace-f032`);
    expect(publicProfileRes.status).toBe(200);
    const publicProfile = (await publicProfileRes.json()) as {
      credentials: Array<{ id: string }>;
    };
    expect(publicProfile.credentials.map((c) => c.id)).toEqual([suspOnly.id]);
  });
});
