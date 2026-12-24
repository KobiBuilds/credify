import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F027 OB 3.0 Rich Data Model, HTTPS Achievements & §9.2 Endorsements E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.MAIN_URL = live.baseUrl;
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.MAIN_URL = live.baseUrl;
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
      body: JSON.stringify({ email, name: `Owner ${slug}`, password: "Password123!" }),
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
    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      orgSlug: orgJson.organization.slug,
      workspaceId: orgJson.defaultWorkspace.id,
    };
  }

  it("covers rich OB 3.0 templates, HTTPS achievements, link-rot protection, standalone & embedded endorsements, B2B /api/v1 & 512kb verify", async () => {
    const issuerOrg = await bootstrapOwner("issuer@f027.test", "issuer-univ");
    const endorserOrg = await bootstrapOwner("endorser@f027.test", "accred-board");

    const issuerHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${issuerOrg.token}`,
      "x-credify-org": issuerOrg.orgId,
      "x-credify-workspace": issuerOrg.workspaceId,
    };
    const endorserHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${endorserOrg.token}`,
      "x-credify-org": endorserOrg.orgId,
      "x-credify-workspace": endorserOrg.workspaceId,
    };

    // 1. Create a rich OB 3.0 achievement
    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        name: "Cloud Systems Micro-Credential",
        description: "Mastery of cloud-native distributed systems.",
        criteriaNarrative: "Complete lab capstone and architecture exam.",
        achievementType: "MicroCredential",
        achievementMetadata: {
          criteriaUrl: "https://issuer-univ.example.org/criteria/cloud-systems",
          creditsAvailable: 4.5,
          humanCode: "CS-550",
          fieldOfStudy: "Computer Science",
          specialization: "Cloud Computing",
          tag: ["cloud", "distributed-systems"],
          version: "2026.1",
          inLanguage: "en-US",
          alignment: [
            {
              targetName: "Cloud Security & Resilience",
              targetUrl: "https://frameworks.example.org/nice/cloud-resilience",
              targetCode: "CSR-200",
              targetFramework: "Cloud Framework",
              targetType: "ceasn:Competency",
            },
          ],
          resultDescription: [
            {
              id: "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              name: "Capstone Score",
              resultType: "Percent",
              valueMin: "0",
              valueMax: "100",
            },
          ],
        },
      }),
    });
    expect(achRes.status).toBe(201);
    const achievement = (await achRes.json()) as {
      id: string;
      canonicalAchievementId: string;
      publicAchievementUrl: string;
      achievementType: string;
    };
    expect(achievement.achievementType).toBe("MicroCredential");
    expect(achievement.canonicalAchievementId).toContain(
      `/api/public/achievements/${achievement.id}`,
    );

    // 2. Fetch public HTTPS Achievement JSON-LD (cookie-free CORS)
    const pubAchRes = await fetch(`${live.baseUrl}/api/public/achievements/${achievement.id}`, {
      headers: { Origin: "https://third-party-verifier.example.org" },
    });
    expect(pubAchRes.status).toBe(200);
    expect(pubAchRes.headers.get("content-type")).toContain("application/ld+json");
    expect(pubAchRes.headers.get("access-control-allow-origin")).toBe("*");
    const pubAch = (await pubAchRes.json()) as Record<string, unknown>;
    expect(pubAch.id).toBe(achievement.canonicalAchievementId);
    expect(pubAch.achievementType).toBe("MicroCredential");
    expect(pubAch.creditsAvailable).toBe(4.5);

    // 3. Read Issuer Org DID from GET /api/orgs/current/endorsements
    const orgEndListRes = await fetch(`${live.baseUrl}/api/orgs/current/endorsements`, {
      headers: issuerHeaders,
    });
    expect(orgEndListRes.status).toBe(200);
    const orgEndList = (await orgEndListRes.json()) as { issuerDid: string; items: unknown[] };
    expect(orgEndList.issuerDid).toContain("did:web:");

    // 4. Endorser Org issues two EndorsementCredentials: one for Achievement, one for Issuer Org DID
    const achEndRes = await fetch(`${live.baseUrl}/api/endorsements`, {
      method: "POST",
      headers: endorserHeaders,
      body: JSON.stringify({
        name: "Accredited Cloud Track",
        endorsedTargetId: achievement.canonicalAchievementId,
        endorsedTargetType: "ACHIEVEMENT",
        endorsementComment: "Reviewed and endorsed by Accreditation Board.",
      }),
    });
    expect(achEndRes.status).toBe(201);
    const achEnd = (await achEndRes.json()) as {
      id: string;
      publicUrl: string;
      signedPayloadJson: Record<string, unknown>;
    };

    const orgEndRes = await fetch(`${live.baseUrl}/api/endorsements`, {
      method: "POST",
      headers: endorserHeaders,
      body: JSON.stringify({
        name: "Trusted University Profile",
        endorsedTargetId: orgEndList.issuerDid,
        endorsedTargetType: "PROFILE",
        endorsementComment: "Recognized accredited institution.",
      }),
    });
    expect(orgEndRes.status).toBe(201);
    const orgEnd = (await orgEndRes.json()) as {
      id: string;
      signedPayloadJson: Record<string, unknown>;
    };

    // 5. Public endorsement endpoint returns raw JSON-LD by default & envelope via ?format=envelope
    const pubEndRaw = await fetch(`${live.baseUrl}/api/public/endorsements/${achEnd.id}`, {
      headers: { Origin: "https://external.example.org" },
    });
    expect(pubEndRaw.status).toBe(200);
    expect(pubEndRaw.headers.get("content-type")).toContain("application/vc+ld+json");
    expect(pubEndRaw.headers.get("access-control-allow-origin")).toBe("*");

    const pubEndEnv = await fetch(
      `${live.baseUrl}/api/public/endorsements/${achEnd.id}?format=envelope`,
    );
    expect(pubEndEnv.status).toBe(200);
    const envJson = (await pubEndEnv.json()) as { endorsement: { id: string } };
    expect(envJson.endorsement.id).toBe(achEnd.id);

    // 6. Attach endorsements to achievement & org profile (201 Created)
    const attachAchRes = await fetch(
      `${live.baseUrl}/api/achievements/${achievement.id}/endorsements`,
      {
        method: "POST",
        headers: issuerHeaders,
        body: JSON.stringify({ endorsement: achEnd.signedPayloadJson }),
      },
    );
    expect(attachAchRes.status).toBe(201);
    const attachAchJson = (await attachAchRes.json()) as {
      attachment: { id: string };
      items: Array<{ id: string }>;
    };
    expect(attachAchJson.items).toHaveLength(1);

    const attachOrgRes = await fetch(`${live.baseUrl}/api/orgs/current/endorsements`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({ endorsement: orgEnd.signedPayloadJson }),
    });
    expect(attachOrgRes.status).toBe(201);

    // 7. Create a LIVE B2B API key for Issuer Org and issue a credential from the achievement
    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: issuerHeaders,
      body: JSON.stringify({
        name: "F027 Live Key",
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "achievements:manage",
        ],
      }),
    });
    expect(keyRes.status).toBe(201);
    const apiKey = ((await keyRes.json()) as { rawKey: string }).rawKey;

    const v1CredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "f027-cred-1",
      },
      body: JSON.stringify({
        achievementId: achievement.id,
        recipientName: "Grace Hopper",
        recipientEmail: "grace@example.org",
        subjectMetadata: {
          creditsEarned: 4.5,
          activityStartDate: "2026-01-10T00:00:00.000Z",
          activityEndDate: "2026-05-15T00:00:00.000Z",
          result: [
            {
              value: "96",
              status: "Completed",
              resultDescription: "urn:uuid:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
            },
          ],
        },
      }),
    });
    expect(v1CredRes.status).toBe(201);
    const issuedCred = (await v1CredRes.json()) as {
      id: string;
      signedPayloadJson: Record<string, unknown>;
    };

    // 8. Verify credential via POST /api/verify — embeds & verifies both endorsements!
    const verifyRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issuedCred.signedPayloadJson }),
    });
    expect(verifyRes.status).toBe(200);
    const verifyJson = (await verifyRes.json()) as {
      valid: boolean;
      status: string;
      credentialType: string;
      endorsements: Array<{ targetType: string; valid: boolean; status: string }>;
    };
    expect(verifyJson.valid).toBe(true);
    expect(verifyJson.credentialType).toBe("AchievementCredential");
    expect(verifyJson.endorsements).toHaveLength(2);
    expect(verifyJson.endorsements.every((e) => e.valid)).toBe(true);

    // 9. Public credential achievement endpoint returns 200 OK JSON-LD
    const credAchRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${issuedCred.id}/achievement`,
    );
    expect(credAchRes.status).toBe(200);
    const credAchJson = (await credAchRes.json()) as { id: string; achievementType: string };
    expect(credAchJson.id).toBe(achievement.canonicalAchievementId);
    expect(credAchJson.achievementType).toBe("MicroCredential");

    // 10. Soft-delete achievement — link-rot protection keeps GET /api/public/achievements/:achievementId returning 200 OK!
    const delAchRes = await fetch(`${live.baseUrl}/api/achievements/${achievement.id}`, {
      method: "DELETE",
      headers: issuerHeaders,
    });
    expect(delAchRes.status).toBe(200);
    const linkRotRes = await fetch(`${live.baseUrl}/api/public/achievements/${achievement.id}`);
    expect(linkRotRes.status).toBe(200);

    // 11. Revoke achEnd via Bitstring Status List — public endorsement stays 200 OK (Law #5), standalone & embedded verify reflect REVOKED
    const revEndRes = await fetch(`${live.baseUrl}/api/endorsements/${achEnd.id}/revoke`, {
      method: "POST",
      headers: endorserHeaders,
      body: JSON.stringify({ reason: "Accreditation term ended" }),
    });
    expect(revEndRes.status).toBe(200);

    const revPubEnd = await fetch(`${live.baseUrl}/api/public/endorsements/${achEnd.id}`);
    expect(revPubEnd.status).toBe(200);

    const verifyStandaloneRev = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: achEnd.signedPayloadJson }),
    });
    expect(verifyStandaloneRev.status).toBe(200);
    const verifyStandaloneRevJson = (await verifyStandaloneRev.json()) as {
      valid: boolean;
      status: string;
      revocationReason: string | null;
    };
    expect(verifyStandaloneRevJson.valid).toBe(false);
    expect(verifyStandaloneRevJson.status).toBe("REVOKED");
    expect(verifyStandaloneRevJson.revocationReason).toBe("Accreditation term ended");

    // Parent credential stays VALID even after embedded achievement endorsement is revoked!
    const verifyParentAfterRev = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: issuedCred.signedPayloadJson }),
    });
    const parentAfterRevJson = (await verifyParentAfterRev.json()) as {
      valid: boolean;
      status: string;
      endorsements: Array<{ targetType: string; valid: boolean; status: string }>;
    };
    expect(parentAfterRevJson.valid).toBe(true);
    expect(
      parentAfterRevJson.endorsements.find((e) => e.targetType === "achievement")?.status,
    ).toBe("REVOKED");
    expect(parentAfterRevJson.endorsements.find((e) => e.targetType === "issuer")?.valid).toBe(
      true,
    );

    // 12. Verify /api/verify accepts > 256 KB body (up to 512kb) without 413
    const largePayload = {
      credential: {
        ...issuedCred.signedPayloadJson,
        _padding: "x".repeat(300_000),
      },
    };
    const largeRes = await fetch(`${live.baseUrl}/api/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(largePayload),
    });
    expect(largeRes.status).toBe(200);

    // 13. B2B /api/v1/endorsements idempotency + TEST/LIVE parity
    const v1EndRes = await fetch(`${live.baseUrl}/api/v1/endorsements`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "v1-end-1",
      },
      body: JSON.stringify({
        name: "B2B Endorsement",
        endorsedTargetId: "did:web:partner.example.org",
        endorsedTargetType: "PROFILE",
      }),
    });
    expect(v1EndRes.status).toBe(201);
    const v1End = (await v1EndRes.json()) as { id: string };

    // LIVE key + isTest: true must reject with 400
    const modeMismatchRes = await fetch(`${live.baseUrl}/api/v1/endorsements`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "v1-end-mismatch",
      },
      body: JSON.stringify({
        name: "Mismatch",
        endorsedTargetId: "did:web:partner.example.org",
        endorsedTargetType: "PROFILE",
        isTest: true,
      }),
    });
    expect(modeMismatchRes.status).toBe(400);

    // B2B revoke with Idempotency-Key
    const v1RevRes = await fetch(`${live.baseUrl}/api/v1/endorsements/${v1End.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "v1-end-rev-1",
      },
      body: JSON.stringify({ reason: "Revoked via B2B API" }),
    });
    expect(v1RevRes.status).toBe(200);
    const v1RevJson = (await v1RevRes.json()) as { status: string };
    expect(v1RevJson.status).toBe("REVOKED");
  });
});
