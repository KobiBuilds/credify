import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  encodeBitstringBuffer,
  PrismaService,
  RolesService,
  SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME,
  StorageService,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F039 Protocol Seams, Hybrid Custom-Domain Anchoring, ecdsa-sd-2023 Privacy, CAS & Scale E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let storageService: StorageService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ALLOW_PRIVATE_WEBHOOK_TARGETS = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    storageService = live.app.get(StorageService);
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
      body: JSON.stringify({ email, name: "F039 Owner", password: "Password123!" }),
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
        name: "F039 Live Key",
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

  it("AC-3: anchors immutable issuerDid on credentials & endorsements, signs StatusLists with platform DID, preserves issuerDid on PATCH, and enforces 409/force domain deletion guard", async () => {
    const owner = await bootstrapOwner("owner-ac3@f039.test", "f039-domains");
    const platformDid = `did:web:localhost%3A4000:orgs:${owner.orgId}`;
    const customHost = "creds.f039-acme.example";
    const customDid = `did:web:${customHost}`;

    // Create and activate custom domain in DB
    const domainRes = await fetch(`${live.baseUrl}/api/orgs/current/domains`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ hostname: customHost }),
    });
    expect(domainRes.status).toBe(201);
    const { domain: createdDomain } = (await domainRes.json()) as {
      domain: { id: string; hostname: string };
    };

    await prisma.customDomain.update({
      where: { id: createdDomain.id },
      data: {
        status: "ACTIVE",
        isPrimary: true,
        verifiedAt: new Date(),
      },
      select: { id: true },
    });

    // 1. Issue credential while customHost is primary -> issuerDid is did:web:creds.f039-acme.example
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-domain@f039.test",
        achievementName: "Custom Domain Mastery",
        achievementDescription: "Verified custom domain issuance.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      id: string;
      issuerDid: string;
      proofFormat: string;
      signedPayloadJson: {
        issuer: { id: string };
        credentialStatus: { statusListCredential: string };
      };
    };
    expect(issued.issuerDid).toBe(customDid);
    expect(issued.proofFormat).toBe("DATA_INTEGRITY");
    expect(issued.signedPayloadJson.issuer.id).toBe(customDid);

    // StatusList MUST be hosted on platform origin and signed with immutable platform DID (NOT customDid)
    const statusListUrl = issued.signedPayloadJson.credentialStatus.statusListCredential;
    const statusListId = statusListUrl.split("/").pop()!;
    const slRes = await fetch(`${live.baseUrl}/orgs/${owner.orgId}/status-lists/${statusListId}`);
    expect(slRes.status).toBe(200);
    const slDoc = (await slRes.json()) as { issuer: string; proof: { verificationMethod: string } };
    expect(slDoc.issuer).toBe(platformDid);
    expect(slDoc.proof.verificationMethod.startsWith(`${platformDid}#`)).toBe(true);

    // 2. Issue endorsement under custom domain -> IssuedEndorsement.issuerDid persisted
    const endRes = await fetch(`${live.baseUrl}/api/endorsements`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        name: "Accreditation Endorsement",
        endorsedTargetId: `https://example.org/achievements/ach-1`,
        endorsedTargetType: "ACHIEVEMENT",
        endorsementComment: "Endorsed under custom domain.",
      }),
    });
    expect(endRes.status).toBe(201);
    const endorsement = (await endRes.json()) as { id: string };
    const storedEndorsement = await prisma.issuedEndorsement.findUnique({
      where: { id: endorsement.id },
      select: { id: true, issuerDid: true },
    });
    expect(storedEndorsement?.issuerDid).toBe(customDid);

    // 3. Switch primary domain away (add second active primary domain) and PATCH credential ->
    //    original issuerDid MUST remain did:web:creds.f039-acme.example!
    await prisma.customDomain.update({
      where: { id: createdDomain.id },
      data: { isPrimary: false },
      select: { id: true },
    });
    const patchRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ recipientName: "Ada Byron Lovelace" }),
    });
    expect(patchRes.status).toBe(200);
    const patched = (await patchRes.json()) as {
      issuerDid: string;
      signedPayloadJson: { issuer: { id: string } };
    };
    expect(patched.issuerDid).toBe(customDid);
    expect(patched.signedPayloadJson.issuer.id).toBe(customDid);

    // 4. DELETE custom domain without ?force=true -> 409 DOMAIN_HAS_ACTIVE_CREDENTIALS with counts
    const blockedDelete = await fetch(
      `${live.baseUrl}/api/orgs/current/domains/${createdDomain.id}`,
      {
        method: "DELETE",
        headers: owner.jwtHeaders,
      },
    );
    expect(blockedDelete.status).toBe(409);
    expect(await blockedDelete.json()).toMatchObject({
      code: "DOMAIN_HAS_ACTIVE_CREDENTIALS",
      activeCredentialCount: 1,
      activeEndorsementCount: 1,
      hostname: customHost,
    });

    // 5. DELETE custom domain with ?force=true -> succeeds and writes break-glass AuditLog
    const forcedDelete = await fetch(
      `${live.baseUrl}/api/orgs/current/domains/${createdDomain.id}?force=true`,
      {
        method: "DELETE",
        headers: owner.jwtHeaders,
      },
    );
    expect(forcedDelete.status).toBe(200);

    const auditEntries = await prisma.auditLog.findMany({
      where: { organizationId: owner.orgId, resourceId: createdDomain.id },
      select: { action: true, metadataJson: true },
    });
    expect(
      auditEntries.some(
        (entry) =>
          (entry.metadataJson as Record<string, unknown> | null)?.force === true &&
          (entry.metadataJson as Record<string, unknown> | null)?.activeCredentialCount === 1 &&
          (entry.metadataJson as Record<string, unknown> | null)?.activeEndorsementCount === 1,
      ),
    ).toBe(true);
  });

  it("AC-4: enforces fail-closed ecdsa-sd-2023 public redaction across public endpoints & portal and preserves base-proof verification after PATCH", async () => {
    const owner = await bootstrapOwner("owner-ac4@f039.test", "f039-sd");

    // Issue ecdsa-sd-2023 credential (auto-provisions P-256 key)
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Private Holder Name",
        recipientEmail: "private-holder@f039.test",
        achievementName: "Privacy Engineering",
        achievementDescription: "Confidential assessment rubric",
        achievementCriteriaNarrative: "Internal criteria notes",
        cryptosuite: "ecdsa-sd-2023",
        evidence: [
          {
            id: "https://example.org/evidence/secret-repo",
            name: "Private Capstone",
            narrative: "Confidential details",
          },
        ],
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      id: string;
      publicCode: string;
      signedPayloadJson: Record<string, unknown>;
    };
    const storedSd = await prisma.issuedCredential.findUnique({
      where: { id: issued.id },
      select: { id: true, publicSignedPayloadJson: true },
    });
    expect(storedSd?.publicSignedPayloadJson).toBeTruthy();

    // 1. Public credential endpoint redacts non-mandatory claims
    const pubRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${issued.id}?format=envelope`,
    );
    expect(pubRes.status).toBe(200);
    const pubBody = (await pubRes.json()) as {
      credential: {
        recipientName: string;
        achievementDescription: string;
        achievementCriteriaNarrative: string | null;
        evidence: unknown;
      };
    };
    expect(pubBody.credential.recipientName).toBe(SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME);
    expect(pubBody.credential.achievementDescription).toBe("");
    expect(pubBody.credential.achievementCriteriaNarrative).toBeNull();
    expect(pubBody.credential.evidence).toBeNull();

    // 2. Public achievement endpoint reads from redacted public payload
    const achRes = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}/achievement`);
    expect(achRes.status).toBe(200);
    const achDoc = (await achRes.json()) as Record<string, unknown>;
    expect(achDoc.description).toBeUndefined();

    // 3. Public portal redacts recipientName & share action payloads
    const portalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${issued.publicCode}`,
    );
    expect(portalRes.status).toBe(200);
    const portalJson = (await portalRes.json()) as {
      credential: { recipientName: string; achievementDescription: string };
      shareActions: Array<{ url?: string; label?: string }>;
    };
    expect(portalJson.credential.recipientName).toBe(SELECTIVE_DISCLOSURE_REDACTED_RECIPIENT_NAME);
    expect(portalJson.credential.achievementDescription).toBe("");
    expect(JSON.stringify(portalJson.shareActions)).not.toContain("Private Holder Name");

    // 4. PATCH credential to newer revision -> verifying original holder's base proof with recipientIdentifier MUST stay VALID!
    const patchRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}`, {
      method: "PATCH",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ achievementName: "Privacy Engineering (Rev 2)" }),
    });
    expect(patchRes.status).toBe(200);

    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        credential: issued.signedPayloadJson,
        recipientIdentifier: "private-holder@f039.test",
      }),
    });
    expect(verifyRes.status).toBe(200);
    const verified = (await verifyRes.json()) as {
      valid: boolean;
      status: string;
      recipientVerified?: boolean;
    };
    expect(verified.valid).toBe(true);
    expect(verified.status).toBe("VALID");
    expect(verified.recipientVerified).toBe(true);

    // 5. Simulate missing publicSignedPayloadJson -> public endpoints MUST fail closed (500) and NEVER leak signedPayloadJson
    await prisma.$executeRawUnsafe(
      `UPDATE "${resolveE2eDatabaseSchema()}"."issued_credentials" SET "public_signed_payload_json" = NULL WHERE "id" = $1`,
      issued.id,
    );
    for (const url of [
      `${live.baseUrl}/api/public/credentials/${issued.id}`,
      `${live.baseUrl}/api/public/credentials/${issued.id}/achievement`,
      `${live.baseUrl}/api/public/portal/credentials/${issued.publicCode}`,
    ]) {
      const failClosedRes = await fetch(url);
      expect(failClosedRes.status, url).toBe(500);
      const bodyText = await failClosedRes.text();
      expect(bodyText).not.toContain("Private Holder Name");
    }
  });

  it("AC-5 & AC-6: verifies concurrent PATCH 409 CAS, 25-shard key rotation, 25-credential GDPR erasure + storage scrub, and status filters (ACTIVE/EXPIRED/NOT_YET_VALID)", async () => {
    const owner = await bootstrapOwner("owner-ac5@f039.test", "f039-scale");

    // 1. Concurrent PATCH optimistic CAS conflict
    const baseIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "CAS Target",
        recipientEmail: "cas@f039.test",
        achievementName: "Concurrency Check",
        achievementDescription: "Initial description.",
      }),
    });
    expect(baseIssue.status).toBe(201);
    const casCred = (await baseIssue.json()) as { id: string };

    const [p1, p2] = await Promise.all([
      fetch(`${live.baseUrl}/api/credentials/${casCred.id}`, {
        method: "PATCH",
        headers: owner.jwtHeaders,
        body: JSON.stringify({ recipientName: "CAS Update A" }),
      }),
      fetch(`${live.baseUrl}/api/credentials/${casCred.id}`, {
        method: "PATCH",
        headers: owner.jwtHeaders,
        body: JSON.stringify({ recipientName: "CAS Update B" }),
      }),
    ]);
    const statuses = [p1.status, p2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);
    const conflictRes = p1.status === 409 ? p1 : p2;
    expect(await conflictRes.json()).toMatchObject({ code: "CREDENTIAL_CONFLICT" });

    // 2. 25-shard StatusList key rotation completes cleanly without 5s tx timeout
    const encodedEmpty = encodeBitstringBuffer(Buffer.alloc(16384));
    for (let i = 0; i < 25; i += 1) {
      await prisma.statusList.create({
        data: {
          id: generatePrefixedId("stl"),
          organizationId: owner.orgId,
          purpose: "REVOCATION",
          shardNumber: 100 + i,
          bitLength: 131072,
          nextAvailableIndex: 0,
          encodedList: encodedEmpty,
        },
        select: { id: true },
      });
    }
    const rotateRes = await fetch(`${live.baseUrl}/api/orgs/current/keys/rotate`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({ keyFragment: "f039-scale-rot", algorithm: "Ed25519" }),
    });
    expect(rotateRes.status).toBe(201);

    // 3. 25-credential GDPR Art. 17 erasure + StorageService batch/roster PII scrubbing
    const gdprEmail = "gdpr-25@f039.test";
    for (let i = 0; i < 25; i += 1) {
      const r = await fetch(`${live.baseUrl}/api/credentials`, {
        method: "POST",
        headers: owner.jwtHeaders,
        body: JSON.stringify({
          recipientName: `GDPR Learner ${i}`,
          recipientEmail: gdprEmail,
          achievementName: `Course ${i}`,
          achievementDescription: "Completed course.",
        }),
      });
      expect(r.status).toBe(201);
    }

    // Seed batch & roster storage blobs containing gdprEmail
    const batchId = generatePrefixedId("bat");
    const itemsKey = `orgs/${owner.orgId}/batches/${batchId}/items.json`;
    const errorsKey = `orgs/${owner.orgId}/batches/${batchId}/errors.json`;
    const rawRosterKey = `orgs/${owner.orgId}/rosters/test-raw.csv`;
    const overflowKey = `orgs/${owner.orgId}/rosters/test-overflow.json`;

    await storageService.upload({
      key: itemsKey,
      body: Buffer.from(
        JSON.stringify([
          { recipientName: "GDPR Learner 0", recipientEmail: gdprEmail },
          { recipientName: "Other Learner", recipientEmail: "keep@f039.test" },
        ]),
        "utf8",
      ),
      contentType: "application/json",
    });
    await storageService.upload({
      key: errorsKey,
      body: Buffer.from(
        JSON.stringify([{ row: 1, recipientEmail: gdprEmail, error: "bad row" }]),
        "utf8",
      ),
      contentType: "application/json",
    });
    await storageService.upload({
      key: rawRosterKey,
      body: Buffer.from(`name,email\nGDPR Learner 0,${gdprEmail}\n`, "utf8"),
      contentType: "text/csv",
    });
    await storageService.upload({
      key: overflowKey,
      body: Buffer.from(JSON.stringify([{ email: gdprEmail }]), "utf8"),
      contentType: "application/json",
    });

    await prisma.issuanceBatch.create({
      data: {
        id: batchId,
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        status: "COMPLETED",
        totalCount: 2,
        processedCount: 1,
        failedCount: 1,
        itemsStorageKey: itemsKey,
        errorsStorageKey: errorsKey,
        errorsJson: [{ row: 1, recipientEmail: gdprEmail, message: "failed" }],
      },
      select: { id: true },
    });
    await prisma.rosterPreflight.create({
      data: {
        id: generatePrefixedId("rst"),
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        status: "STAGED",
        fileName: "roster.csv",
        fileFormat: "csv",
        rawStorageKey: rawRosterKey,
        overflowPreviewsStorageKey: overflowKey,
        headersJson: ["name", "email"],
        mappingJson: {},
        rowOverridesJson: { "0": { recipientEmail: gdprEmail, recipientName: "GDPR Learner 0" } },
        summaryJson: {},
        totalRows: 1,
        validCount: 1,
        warningCount: 0,
        errorCount: 0,
        expiresAt: new Date(Date.now() + 3600_000),
      },
      select: { id: true },
    });

    const eraseRes = await fetch(`${live.baseUrl}/api/orgs/current/privacy/dsar/erase`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        email: gdprEmail,
        confirmEmail: gdprEmail,
        reason: "F039 scale erasure E2E",
      }),
    });
    expect(eraseRes.status).toBe(200);
    const eraseResult = (await eraseRes.json()) as { erasedCredentialsCount: number };
    expect(eraseResult.erasedCredentialsCount).toBe(25);

    const scrubbedItems = (await storageService.get(itemsKey)).body.toString("utf8");
    expect(scrubbedItems).not.toContain(gdprEmail);
    expect(scrubbedItems).toContain("keep@f039.test");

    const scrubbedRawRoster = (await storageService.get(rawRosterKey)).body.toString("utf8");
    expect(scrubbedRawRoster).not.toContain(gdprEmail);

    // 4. AC-6: Status filter checks (?status=ACTIVE, EXPIRED, NOT_YET_VALID)
    const pastIssuedAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString();
    const pastExpiresAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString();
    const futureValidFrom = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();

    const expiredIssue = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: owner.v1Headers,
      body: JSON.stringify({
        recipientName: "Expired Learner",
        recipientEmail: "expired@f039.test",
        achievementName: "Expired Course",
        achievementDescription: "Already expired.",
        issuedAt: pastIssuedAt,
        expiresAt: pastExpiresAt,
      }),
    });
    expect(expiredIssue.status).toBe(201);
    const expiredCred = (await expiredIssue.json()) as { id: string };

    const futureIssue = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: owner.jwtHeaders,
      body: JSON.stringify({
        recipientName: "Future Learner",
        recipientEmail: "future@f039.test",
        achievementName: "Upcoming Course",
        achievementDescription: "Scheduled for next week.",
        validFrom: futureValidFrom,
      }),
    });
    expect(futureIssue.status).toBe(201);
    const futureCred = (await futureIssue.json()) as { id: string };

    const extractIds = (body: { items?: Array<{ id: string }>; data?: Array<{ id: string }> }) =>
      (body.items ?? body.data ?? []).map((x) => x.id);

    // Dashboard & v1 ?status=ACTIVE excludes both expiredCred and futureCred
    for (const url of [
      `${live.baseUrl}/api/credentials?status=ACTIVE&limit=50`,
      `${live.baseUrl}/api/v1/credentials?status=ACTIVE&limit=50`,
    ]) {
      const headers = url.includes("/api/v1/") ? owner.v1Headers : owner.jwtHeaders;
      const r = await fetch(url, { headers });
      expect(r.status, url).toBe(200);
      const ids = extractIds(
        (await r.json()) as { items?: Array<{ id: string }>; data?: Array<{ id: string }> },
      );
      expect(ids).toContain(casCred.id);
      expect(ids).not.toContain(expiredCred.id);
      expect(ids).not.toContain(futureCred.id);
    }

    // ?status=EXPIRED returns expiredCred and NEVER returns futureCred
    for (const url of [
      `${live.baseUrl}/api/credentials?status=EXPIRED`,
      `${live.baseUrl}/api/v1/credentials?status=EXPIRED`,
    ]) {
      const headers = url.includes("/api/v1/") ? owner.v1Headers : owner.jwtHeaders;
      const r = await fetch(url, { headers });
      expect(r.status, url).toBe(200);
      const ids = extractIds(
        (await r.json()) as { items?: Array<{ id: string }>; data?: Array<{ id: string }> },
      );
      expect(ids).toEqual([expiredCred.id]);
    }

    // ?status=NOT_YET_VALID returns ONLY futureCred
    for (const url of [
      `${live.baseUrl}/api/credentials?status=NOT_YET_VALID`,
      `${live.baseUrl}/api/v1/credentials?status=NOT_YET_VALID`,
    ]) {
      const headers = url.includes("/api/v1/") ? owner.v1Headers : owner.jwtHeaders;
      const r = await fetch(url, { headers });
      expect(r.status, url).toBe(200);
      const ids = extractIds(
        (await r.json()) as { items?: Array<{ id: string }>; data?: Array<{ id: string }> },
      );
      expect(ids).toEqual([futureCred.id]);
    }
  }, 60_000);
});
