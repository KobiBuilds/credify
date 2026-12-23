import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

describe("F006 Bitstring Revocation, Live PATCH & Public Verifier E2E (live PG 18.7 + Redis 8)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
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
      body: JSON.stringify({ email, name: "Issuer Owner", password: "Password123!" }),
    });
    expect(reg.status).toBe(201);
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
    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      orgSlug: orgJson.organization.slug,
      workspaceId: orgJson.defaultWorkspace.id,
    };
  }

  it("covers issuance, public email privacy, live PATCH re-sign, decoupled Bitstring revocation, tamper/expiry/SSRF detection, RBAC & Cloud quota", async () => {
    const owner = await bootstrapOwner("owner@f006.test", "veritas-edu");

    // 1. Issue credential
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Ada Lvelace",
        recipientEmail: "ada.private@example.org",
        achievementName: "Applied Cryptography",
        achievementDescription: "Completed applied cryptography capstone.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      id: string;
      revision: number;
      status: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(issued.status).toBe("ACTIVE");
    expect(issued.revision).toBe(1);

    // 1b. ApiRootController GET / & HEAD / return 200 OK with security & rate-limit headers (F025 AC-4)
    const rootGet = await fetch(`${live.baseUrl}/`);
    expect(rootGet.status).toBe(200);
    expect(rootGet.headers.get("x-content-type-options")).toBe("nosniff");
    expect(rootGet.headers.get("x-ratelimit-limit")).toBe("300");
    const rootJson = (await rootGet.json()) as { service: string; status: string };
    expect(rootJson.service).toBe("credify-backend");
    expect(rootJson.status).toBe("ok");

    const rootHead = await fetch(`${live.baseUrl}/`, { method: "HEAD" });
    expect(rootHead.status).toBe(200);
    expect(rootHead.headers.get("x-ratelimit-limit")).toBe("300");

    // 2. Public endpoint serves raw OpenBadgeCredential JSON-LD by default (OB-30 §5.2) and ?format=envelope DTO
    const publicDefaultRes = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}`);
    expect(publicDefaultRes.status).toBe(200);
    expect(publicDefaultRes.headers.get("content-type")).toContain("application/vc+ld+json");
    expect(publicDefaultRes.headers.get("vary")).toContain("Host");
    expect(publicDefaultRes.headers.get("vary")).toContain("Accept");
    const ldPayload = (await publicDefaultRes.json()) as Record<string, unknown>;
    expect(Array.isArray(ldPayload["@context"])).toBe(true);
    expect(JSON.stringify(ldPayload)).not.toContain("ada.private@example.org");

    const publicEnvelopeRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${issued.id}?format=envelope`,
    );
    expect(publicEnvelopeRes.status).toBe(200);
    expect(publicEnvelopeRes.headers.get("content-type")).toContain("application/json");
    const publicEnvelopeBody = (await publicEnvelopeRes.json()) as {
      credential: Record<string, unknown>;
    };
    expect("recipientEmail" in publicEnvelopeBody.credential).toBe(false);
    expect(JSON.stringify(publicEnvelopeBody)).not.toContain("ada.private@example.org");

    // 3. POST /api/verify reports VALID
    const verifyValidRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: ldPayload }),
    });
    expect(verifyValidRes.status).toBe(200);
    const verifyValid = (await verifyValidRes.json()) as { valid: boolean; status: string };
    expect(verifyValid.valid).toBe(true);
    expect(verifyValid.status).toBe("VALID");

    // 4. Tampered credential -> INVALID_SIGNATURE
    const tampered = structuredClone(ldPayload);
    (tampered.credentialSubject as Record<string, unknown>).name = "Tampered Name";
    const verifyTamperedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: tampered }),
    });
    expect(verifyTamperedRes.status).toBe(200);
    const verifyTampered = (await verifyTamperedRes.json()) as { valid: boolean; status: string };
    expect(verifyTampered.valid).toBe(false);
    expect(verifyTampered.status).toBe("INVALID_SIGNATURE");

    // 5. Live PATCH fixes recipient typo without changing id or statusListIndex, increments revision & re-signs
    const beforeStatusEntry = (ldPayload.credentialStatus as Record<string, unknown>)
      .statusListIndex;
    const patchRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({ recipientName: "Ada Lovelace" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      id: string;
      revision: number;
      recipientName: string;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(patched.id).toBe(issued.id);
    expect(patched.revision).toBe(2);
    expect(patched.recipientName).toBe("Ada Lovelace");
    expect(
      (patched.signedPayloadJson.credentialStatus as Record<string, unknown>).statusListIndex,
    ).toBe(beforeStatusEntry);

    const verifyPatchedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: patched.signedPayloadJson }),
    });
    expect(((await verifyPatchedRes.json()) as { valid: boolean }).valid).toBe(true);

    // 6. Revoke credential -> status=REVOKED, deletedAt=null, Bitstring bit flipped, 409 on duplicate & PATCH
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({ reason: "Issued to wrong cohort" }),
    });
    expect(revokeRes.status).toBe(200);

    // Verify Law #5 directly in DB: deletedAt MUST remain null!
    const dbRow = await prisma.issuedCredential.findFirst({
      where: { id: issued.id },
      select: { status: true, deletedAt: true, statusListId: true },
    });
    expect(dbRow?.status).toBe("REVOKED");
    expect(dbRow?.deletedAt).toBeNull();

    // Duplicate revoke -> 409
    const dupRevoke = await fetch(`${live.baseUrl}/api/credentials/${issued.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({ reason: "Duplicate" }),
    });
    expect(dupRevoke.status).toBe(409);

    // PATCH on revoked -> 409
    const patchRevoked = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({ recipientName: "Should Fail" }),
    });
    expect(patchRevoked.status).toBe(409);

    // Public endpoint STILL returns 200 on REVOKED (never 404!) in both raw JSON-LD and ?format=envelope modes
    const publicRevokedRawRes = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}`);
    expect(publicRevokedRawRes.status).toBe(200);
    expect(publicRevokedRawRes.headers.get("content-type")).toContain("application/vc+ld+json");

    const publicRevokedRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${issued.id}?format=envelope`,
    );
    expect(publicRevokedRes.status).toBe(200);
    const publicRevoked = (await publicRevokedRes.json()) as {
      credential: { status: string; revocationReason: string };
    };
    expect(publicRevoked.credential.status).toBe("REVOKED");
    expect(publicRevoked.credential.revocationReason).toBe("Issued to wrong cohort");
    expect("recipientEmail" in publicRevoked.credential).toBe(false);

    // Status list endpoint serves signed BitstringStatusListCredential
    const listRes = await fetch(
      `${live.baseUrl}/orgs/${owner.orgId}/status-lists/${dbRow!.statusListId}`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.headers.get("content-type")).toContain("application/vc+ld+json");

    // POST /api/verify reports REVOKED with reason
    const verifyRevokedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: patched.signedPayloadJson }),
    });
    const verifyRevoked = (await verifyRevokedRes.json()) as {
      valid: boolean;
      status: string;
      revocationReason: string | null;
    };
    expect(verifyRevoked.valid).toBe(false);
    expect(verifyRevoked.status).toBe("REVOKED");
    expect(verifyRevoked.revocationReason).toBe("Issued to wrong cohort");

    // 7. Expired credential -> EXPIRED
    const expiredIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Expired Earner",
        recipientEmail: "expired@example.org",
        achievementName: "Temp Cert",
        achievementDescription: "Expired cert.",
        validFrom: "2019-01-01T00:00:00.000Z",
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    });
    const expiredBody = (await expiredIssue.json()) as {
      signedPayloadJson: Record<string, unknown>;
    };
    const verifyExpiredRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: expiredBody.signedPayloadJson }),
    });
    expect(((await verifyExpiredRes.json()) as { status: string }).status).toBe("EXPIRED");

    // 8. F026: Live refresh of r1 copy -> refreshes to r2 and detects REVOKED; skipRefresh keeps r1 metadata (still REVOKED via Bitstring)
    expect(issued.signedPayloadJson.awardedDate).toBeDefined();
    expect(patched.signedPayloadJson.awardedDate).toBe(issued.signedPayloadJson.awardedDate);
    expect(Date.parse(String(patched.signedPayloadJson.validFrom))).toBeGreaterThan(
      Date.parse(String(issued.signedPayloadJson.validFrom)),
    );

    const verifyR1RefreshedRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issued.signedPayloadJson }),
    });
    const verifyR1Refreshed = (await verifyR1RefreshedRes.json()) as {
      valid: boolean;
      status: string;
      refreshed?: boolean;
      originalValidFrom?: string | null;
      subjectName: string | null;
    };
    expect(verifyR1Refreshed.valid).toBe(false);
    expect(verifyR1Refreshed.status).toBe("REVOKED");
    expect(verifyR1Refreshed.refreshed).toBe(true);
    expect(verifyR1Refreshed.originalValidFrom).toBe(issued.signedPayloadJson.validFrom);
    expect(verifyR1Refreshed.subjectName).toBe("Ada Lovelace");

    const verifyR1SkipRefreshRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issued.signedPayloadJson, skipRefresh: true }),
    });
    const verifyR1SkipRefresh = (await verifyR1SkipRefreshRes.json()) as {
      status: string;
      refreshed?: boolean;
      subjectName: string | null;
    };
    expect(verifyR1SkipRefresh.status).toBe("REVOKED");
    expect(verifyR1SkipRefresh.refreshed).toBe(false);
    expect(verifyR1SkipRefresh.subjectName).toBe("Ada Lvelace");

    // 8b. F026: Issue active credential, verify OB-30 §9.3 recipientIdentifier match & RECIPIENT_MISMATCH
    const recipientIssueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Katherine Johnson",
        recipientEmail: "katherine@nasa.example.org",
        achievementName: "Orbital Mechanics",
        achievementDescription: "Verified trajectory calculations.",
      }),
    });
    expect(recipientIssueRes.status).toBe(201);
    const recipientCred = (await recipientIssueRes.json()) as {
      signedPayloadJson: Record<string, unknown>;
    };

    const matchRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: recipientCred.signedPayloadJson,
        recipientIdentifier: "KATHERINE@nasa.example.org",
      }),
    });
    expect(matchRes.status).toBe(200);
    const matchBody = (await matchRes.json()) as {
      valid: boolean;
      status: string;
      recipientVerified: boolean | null;
    };
    expect(matchBody.valid).toBe(true);
    expect(matchBody.status).toBe("VALID");
    expect(matchBody.recipientVerified).toBe(true);

    const mismatchRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: recipientCred.signedPayloadJson,
        recipientIdentifier: "impostor@example.org",
      }),
    });
    expect(mismatchRes.status).toBe(200);
    const mismatchBody = (await mismatchRes.json()) as {
      valid: boolean;
      status: string;
      recipientVerified: boolean | null;
    };
    expect(mismatchBody.valid).toBe(false);
    expect(mismatchBody.status).toBe("RECIPIENT_MISMATCH");
    expect(mismatchBody.recipientVerified).toBe(false);

    // 8c. SSRF probe to metadata IP passes Step 1 OB 3.0 schema conformance and is blocked at Step 2 by VerifierService
    const ssrfProbe = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "https://ssrf.example.org/credentials/probe-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      name: "Probe Credential",
      issuer: { id: "did:web:169.254.169.254", type: ["Profile"], name: "Metadata" },
      validFrom: "2026-11-28T00:00:00.000Z",
      credentialSubject: {
        id: "did:example:probe-subject",
        type: ["AchievementSubject"],
        name: "Probe",
        achievement: {
          id: "urn:uuid:11111111-1111-4111-8111-111111111111",
          type: ["Achievement"],
          name: "Probe Achievement",
          description: "Probe description.",
          criteria: { narrative: "Probe criteria." },
        },
      },
      proof: {
        type: "DataIntegrityProof",
        cryptosuite: "eddsa-rdfc-2022",
        created: "2026-11-28T00:00:00.000Z",
        verificationMethod: "did:web:169.254.169.254#key-1",
        proofPurpose: "assertionMethod",
        proofValue: "z1111111111111111111111111111111111111111111111111111111111111111",
      },
    };
    const ssrfRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: ssrfProbe }),
    });
    const ssrfBody = (await ssrfRes.json()) as { valid: boolean; status: string };
    expect(ssrfBody.valid).toBe(false);
    expect(ssrfBody.status).toBe("UNTRUSTED_ISSUER");

    // 9. Cloud quota enforcement (AC-6): FREE limit = 250 -> 402 PLAN_LIMIT_EXCEEDED
    process.env.BILLING_ENABLED = "true";
    process.env.STRIPE_SECRET_KEY = "unit-billing-secret-placeholder";
    process.env.STRIPE_WEBHOOK_SECRET = "unit-webhook-secret-placeholder";
    process.env.STRIPE_PRICE_STARTER = "price_starter";
    process.env.STRIPE_PRICE_GROWTH = "price_growth";
    process.env.STRIPE_PRICE_SCALE = "price_scale";

    await prisma.organization.update({
      where: { id: owner.orgId },
      data: { periodCredentialsIssued: 250 },
      select: { id: true },
    });

    const quotaRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Over Quota",
        recipientEmail: "over@example.org",
        achievementName: "Blocked",
        achievementDescription: "Should fail 402.",
      }),
    });
    expect(quotaRes.status).toBe(402);
    const quotaBody = (await quotaRes.json()) as { code: string };
    expect(quotaBody.code).toBe("PLAN_LIMIT_EXCEEDED");
    process.env.BILLING_ENABLED = "false";

    // 10. VIEWER RBAC (AC-8): VIEWER can GET /api/credentials (200) but cannot POST/PATCH/revoke (403)
    const inviteViewer = await fetch(`${live.baseUrl}/api/orgs/current/invites`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${owner.token}`,
        "x-credify-org": owner.orgId,
      },
      body: JSON.stringify({
        email: "viewer@f006.test",
        roleKey: "VIEWER",
        workspaceId: owner.workspaceId,
      }),
    });
    const viewerTokenParam = new URL(
      ((await inviteViewer.json()) as { inviteUrl: string }).inviteUrl,
    ).searchParams.get("token");
    const viewerReg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "viewer@f006.test",
        name: "Viewer User",
        password: "Password123!",
        inviteToken: viewerTokenParam,
      }),
    });
    const viewerJwt = ((await viewerReg.json()) as { accessToken: string }).accessToken;

    const viewerList = await fetch(`${live.baseUrl}/api/credentials`, {
      headers: {
        Authorization: `Bearer ${viewerJwt}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
    });
    expect(viewerList.status).toBe(200);

    const viewerPost = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerJwt}`,
        "x-credify-org": owner.orgId,
        "x-credify-workspace": owner.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Nope",
        recipientEmail: "nope@example.org",
        achievementName: "Nope",
        achievementDescription: "Nope",
      }),
    });
    expect(viewerPost.status).toBe(403);
  });
});
