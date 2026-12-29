import { createHmac } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  B2bCredentialsService,
  MaintenanceCleanupService,
  OrgStorageAccountingService,
  PrismaService,
  PrivacyDsarService,
  StorageService,
  hashSuppressedEmail,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  verifyE2eUserEmail,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

const BG_SVG_V1 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1131"><rect width="1600" height="1131" fill="#f8fafc"/><text x="40" y="40">V1</text></svg>';
const BG_SVG_V2 =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1131"><rect width="1600" height="1131" fill="#0f172a"/><text x="40" y="40">V2</text></svg>';

function signSvixHeaders(secret: string, rawBody: string, svixId: string): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000);
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${ts}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": String(ts),
    "svix-signature": `v1,${sig}`,
  };
}

describe("F043 Live E2E: Pre-Launch Core Extensibility Seams & Snapshot Integrity (AC-1 through AC-11)", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let storageService: StorageService;
  let storageAccounting: OrgStorageAccountingService;
  let maintenanceCleanup: MaintenanceCleanupService;
  let b2bCredentials: B2bCredentialsService;
  let privacyDsar: PrivacyDsarService;
  const originalEnv = { ...process.env };

  async function resetDbAndRedis(): Promise<void> {
    const schema = resolveE2eDatabaseSchema();
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename NOT IN ('_prisma_migrations', 'roles')`,
    );
    if (tables.length > 0) {
      const quoted = tables.map((t) => `"${schema}"."${t.tablename}"`).join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }
    await prisma.$executeRawUnsafe(`DELETE FROM "${schema}"."roles" WHERE "is_system" = false`);
    await flushE2eRedis();
  }

  async function bootstrapOrg(
    email: string,
    name: string,
    slug: string,
  ): Promise<{ token: string; userId: string; orgId: string; workspaceId: string }> {
    const reg = await request(live.app.getHttpServer())
      .post("/api/auth/register")
      .send({ name: `${name} Owner`, email, password: "SuperSecretPassword123!" })
      .expect(201);
    await verifyE2eUserEmail(live.app, email);
    const token = String(reg.body.accessToken);
    const userId = String(reg.body.user.id);

    const orgRes = await request(live.app.getHttpServer())
      .post("/api/orgs")
      .set("Authorization", `Bearer ${token}`)
      .send({ name, slug })
      .expect(201);

    return {
      token,
      userId,
      orgId: String(orgRes.body.organization.id),
      workspaceId: String(orgRes.body.defaultWorkspace.id),
    };
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    storageService = live.app.get(StorageService);
    storageAccounting = live.app.get(OrgStorageAccountingService);
    maintenanceCleanup = live.app.get(MaintenanceCleanupService);
    b2bCredentials = live.app.get(B2bCredentialsService);
    privacyDsar = live.app.get(PrivacyDsarService);
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;
    process.env.API_BASE_URL = `${live.baseUrl}/api`;
    process.env.FRONTEND_URL = "http://localhost:3000";
    process.env.INTERNAL_PORTAL_SECRET = "f043-e2e-portal-secret";
    await resetDbAndRedis();
  });

  it("AC-1 & AC-9: retains snapshot background on replacement, blocks QR_LOW_CONTRAST, accepts org_font:* + source:binding, and runs orphan design asset GC safely", async () => {
    const tenant = await bootstrapOrg("ac1@f043.test", "Snapshot Univ", "snapshot-univ");
    const headers = {
      Authorization: `Bearer ${tenant.token}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    // AC-9: Reject low-contrast QR (< 4.5:1) with 400 QR_LOW_CONTRAST
    const lowContrastRes = await request(live.app.getHttpServer())
      .post("/api/v1/designs")
      .set(headers)
      .send({
        name: "Low Contrast QR",
        kind: "CERTIFICATE",
        elements: [
          {
            id: "qr-low",
            type: "qr",
            x: 100,
            y: 100,
            size: 120,
            foregroundColor: "#d1d5db",
            backgroundColor: "#ffffff",
          },
        ],
      })
      .expect(400);
    expect(lowContrastRes.body.code).toBe("QR_LOW_CONTRAST");

    // Upload an overlay asset that will be captured in designSnapshotJson.certificate.elementsJson,
    // then removed from the live design before orphan GC runs (Blocker 1 regression guard).
    const snapshotOverlayKey = `public/designs/${tenant.orgId}/assets/seal-snapshot.svg`;
    await storageAccounting.uploadForOrg({
      organizationId: tenant.orgId,
      category: "design_bg",
      key: snapshotOverlayKey,
      body: Buffer.from(BG_SVG_V1, "utf8"),
      contentType: "image/svg+xml",
    });

    // AC-9: Create design with custom SVG background, org_font:*, source:binding image, snapshot overlay, and high-contrast QR
    const createDesign = await request(live.app.getHttpServer())
      .post("/api/v1/designs")
      .set(headers)
      .send({
        name: "Snapshot Cert",
        kind: "CERTIFICATE",
        backgroundSvg: BG_SVG_V1,
        elements: [
          {
            id: "txt-name",
            type: "text",
            binding: "{{recipient_name}}",
            x: 100,
            y: 200,
            width: 800,
            height: 100,
            fontFamily: "org_font:brand_serif_01",
            minFontSize: 18,
            maxFontSize: 56,
            fontWeight: 700,
            color: "#0f172a",
            align: "center",
          },
          {
            id: "img-dyn",
            type: "image",
            source: "binding",
            binding: "{{custom.portrait_url}}",
            x: 1200,
            y: 120,
            width: 140,
            height: 140,
            borderRadius: 70,
          },
          {
            id: "seal-overlay",
            type: "image",
            source: "storage",
            storageKey: snapshotOverlayKey,
            x: 260,
            y: 120,
            width: 120,
            height: 120,
          },
          {
            id: "qr-ok",
            type: "qr",
            x: 1350,
            y: 900,
            size: 140,
            foregroundColor: "#0f172a",
            backgroundColor: "#ffffff",
          },
        ],
      })
      .expect(201);
    const designId = String(createDesign.body.id);
    const bgKeyV1 = String(createDesign.body.backgroundStorageKey);
    expect(bgKeyV1).toMatch(/^public\/designs\//);

    // Issue credential capturing V1 background + seal-overlay in designSnapshotJson.certificate.elementsJson
    const issued = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        recipientName: "Ada Snapshot",
        recipientEmail: "ada-snap@example.com",
        achievementName: "Snapshot Engineering",
        achievementDescription: "Verifies immutable background snapshots.",
        certificateDesignId: designId,
        sendRecipientEmail: false,
      })
      .expect(201);
    const credId = String(issued.body.id);

    // Replace design background with V2 AND remove seal-overlay from live design -> BOTH V1 bg & overlay MUST stay in storage
    const updatedDesign = await request(live.app.getHttpServer())
      .patch(`/api/v1/designs/${designId}`)
      .set(headers)
      .send({
        backgroundSvg: BG_SVG_V2,
        elements: [
          {
            id: "txt-name",
            type: "text",
            binding: "{{recipient_name}}",
            x: 100,
            y: 200,
            width: 800,
            height: 100,
            fontFamily: "org_font:brand_serif_01",
            minFontSize: 18,
            maxFontSize: 56,
            fontWeight: 700,
            color: "#0f172a",
            align: "center",
          },
        ],
      })
      .expect(200);
    const bgKeyV2 = String(updatedDesign.body.backgroundStorageKey);
    expect(bgKeyV2).not.toBe(bgKeyV1);
    expect(await storageService.get(bgKeyV1)).not.toBeNull();

    // PATCH credential with reRenderDesignSource: "snapshot" succeeds with V1 background & overlay intact
    await request(live.app.getHttpServer())
      .patch(`/api/v1/credentials/${credId}`)
      .set(headers)
      .send({
        recipientName: "Ada Snapshot Revised",
        reRenderDesignSource: "snapshot",
      })
      .expect(200);
    expect(await storageService.get(bgKeyV1)).not.toBeNull();

    // Seed two unreferenced design_bg objects: one older than 24h (should be GC'd) and one recent <24h (must survive)
    const oldOrphanKey = `public/designs/${tenant.orgId}/${designId}/bg-old-orphan.svg`;
    const freshOrphanKey = `public/designs/${tenant.orgId}/${designId}/bg-fresh-orphan.svg`;
    await storageAccounting.uploadForOrg({
      organizationId: tenant.orgId,
      category: "design_bg",
      key: oldOrphanKey,
      body: Buffer.from(BG_SVG_V1, "utf8"),
      contentType: "image/svg+xml",
    });
    await storageAccounting.uploadForOrg({
      organizationId: tenant.orgId,
      category: "design_bg",
      key: freshOrphanKey,
      body: Buffer.from(BG_SVG_V1, "utf8"),
      contentType: "image/svg+xml",
    });
    await prisma.storageObjectStat.update({
      where: { storageKey: oldOrphanKey },
      data: { createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });
    // Backdate BOTH bgKeyV1 and snapshotOverlayKey to >24h to prove snapshot-referenced background & overlay survive orphan GC
    await prisma.storageObjectStat.updateMany({
      where: { storageKey: { in: [bgKeyV1, snapshotOverlayKey] } },
      data: { createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) },
    });

    const cleanupRes = await maintenanceCleanup.runCleanup();
    expect(cleanupRes.orphanedDesignAssetsDeleted).toBeGreaterThanOrEqual(1);
    await expect(storageService.get(oldOrphanKey)).rejects.toThrow();
    expect(await storageService.get(freshOrphanKey)).not.toBeNull();
    expect(await storageService.get(bgKeyV1)).not.toBeNull();
    expect(await storageService.get(snapshotOverlayKey)).not.toBeNull();
    expect(await storageService.get(bgKeyV2)).not.toBeNull();
  });

  it("AC-4: enforces cross-org SES domain isolation, sibling workspace SES sharing, 6-site workspace custom domain isolation, DID serving, and soft-delete cleanup", async () => {
    const orgA = await bootstrapOrg("orga@f043.test", "Org Alpha", "org-alpha");
    const orgB = await bootstrapOrg("orgb@f043.test", "Org Beta", "org-beta");

    // Create second workspace in Org A
    const wsBRes = await request(live.app.getHttpServer())
      .post("/api/workspaces")
      .set({
        Authorization: `Bearer ${orgA.token}`,
        "x-credify-org": orgA.orgId,
      })
      .send({ name: "Law School", slug: "law-school" })
      .expect(201);
    const wsAId = orgA.workspaceId;
    const wsBId = String(wsBRes.body.id);

    // Configure Workspace B branding override (displayName + brandPrimaryColor)
    await request(live.app.getHttpServer())
      .patch("/api/workspaces/current")
      .set({
        Authorization: `Bearer ${orgA.token}`,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": wsBId,
      })
      .send({
        displayName: "Alpha Law School",
        brandPrimaryColor: "#1d4ed8",
        defaultLocale: "fr-CA",
        searchEngineIndexing: false,
      })
      .expect(200);

    // Claim OrganizationSesDomain for Org A and attach to both Workspace A and Workspace B
    await prisma.organizationSesDomain.create({
      data: { sesDomain: "mail.alpha.edu", organizationId: orgA.orgId },
    });
    await prisma.smtpConfig.create({
      data: {
        id: generatePrefixedId("smt"),
        organizationId: orgA.orgId,
        workspaceId: wsAId,
        activeMode: "SES_DKIM",
        configuredMode: "SES_DKIM",
        verificationStatus: "VERIFIED",
        sesDomain: "mail.alpha.edu",
        fromAddress: "certs@mail.alpha.edu",
        fromName: "Alpha Main",
      },
    });
    await prisma.smtpConfig.create({
      data: {
        id: generatePrefixedId("smt"),
        organizationId: orgA.orgId,
        workspaceId: wsBId,
        activeMode: "SES_DKIM",
        configuredMode: "SES_DKIM",
        verificationStatus: "VERIFIED",
        sesDomain: "mail.alpha.edu",
        fromAddress: "law@mail.alpha.edu",
        fromName: "Alpha Law",
      },
    });

    // Org B attempting to claim Org A's sesDomain MUST fail at DB PK/FK boundary
    await expect(
      prisma.organizationSesDomain.create({
        data: { sesDomain: "mail.alpha.edu", organizationId: orgB.orgId },
      }),
    ).rejects.toThrow();

    // Bind distinct verified CustomDomains to Workspace A and Workspace B
    const domARes = await request(live.app.getHttpServer())
      .post("/api/orgs/current/domains")
      .set({ Authorization: `Bearer ${orgA.token}`, "x-credify-org": orgA.orgId })
      .send({ hostname: "certs-a.alpha.edu", workspaceId: wsAId })
      .expect(201);
    const domBRes = await request(live.app.getHttpServer())
      .post("/api/orgs/current/domains")
      .set({ Authorization: `Bearer ${orgA.token}`, "x-credify-org": orgA.orgId })
      .send({ hostname: "certs-b.alpha.edu", workspaceId: wsBId })
      .expect(201);
    const domAId = String(domARes.body.domain?.id ?? domARes.body.id);
    const domBId = String(domBRes.body.domain?.id ?? domBRes.body.id);

    await prisma.customDomain.update({
      where: { id: domAId },
      data: { status: "ACTIVE", isPrimary: true, verifiedAt: new Date() },
    });
    await prisma.customDomain.update({
      where: { id: domBId },
      data: { status: "ACTIVE", isPrimary: true, verifiedAt: new Date() },
    });

    // Issue credential in Workspace A (auto-provisions Org A active Ed25519 assertion key) and Workspace B
    const credARes = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set({
        Authorization: `Bearer ${orgA.token}`,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": wsAId,
      })
      .send({
        recipientName: "Alice WorkspaceA",
        recipientEmail: "alice-a@example.com",
        achievementName: "Alpha Core",
        achievementDescription: "Workspace A cert.",
        sendRecipientEmail: false,
      })
      .expect(201);
    const credAId = String(credARes.body.id);

    // Workspace A's /.well-known/did.json serves parent Org A's active keys
    const didRes = await request(live.app.getHttpServer())
      .get("/.well-known/did.json")
      .set("Host", "certs-a.alpha.edu")
      .expect(200);
    expect(didRes.body.id).toBe("did:web:certs-a.alpha.edu");
    expect(Array.isArray(didRes.body.verificationMethod)).toBe(true);
    expect(didRes.body.verificationMethod.length).toBeGreaterThanOrEqual(1);

    const credBRes = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set({
        Authorization: `Bearer ${orgA.token}`,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": wsBId,
      })
      .send({
        recipientName: "Bob WorkspaceB",
        recipientEmail: "bob-b@example.com",
        achievementName: "Law Honors",
        achievementDescription: "Workspace B cert.",
        sendRecipientEmail: false,
      })
      .expect(201);
    const credBId = String(credBRes.body.id);
    // Workspace B branding applied to signed OBv3 issuer.name
    expect(credBRes.body.signedPayloadJson.issuer.name).toBe("Alpha Law School");

    const hostHeadersB = {
      "x-credify-portal-host": "certs-b.alpha.edu",
      "x-credify-portal-secret": "f043-e2e-portal-secret",
    };

    // Workspace B's credential succeeds on certs-b.alpha.edu with Workspace B branding + noindex from wsB.searchEngineIndexing=false
    const portalB = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${credBId}`)
      .set(hostHeadersB)
      .expect(200);
    expect(portalB.body.issuer.name).toBe("Alpha Law School");
    expect(portalB.body.issuer.brandPrimaryColor).toBe("#1d4ed8");
    expect(portalB.body.searchEngineIndexing).toBe(false);
    expect(portalB.headers["x-robots-tag"]).toBe("noindex, nofollow");

    // Cross-workspace isolation across all 6 public call sites: Cred A MUST 404 on certs-b.alpha.edu
    await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${credAId}`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}/achievement`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}/preview`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}/og-image`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}/download`)
      .set(hostHeadersB)
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${credAId}/wallet/google`)
      .set(hostHeadersB)
      .expect(404);

    // Soft-deleting Workspace B clears primary status, soft-deletes its CustomDomain, and invalidates host cache
    await request(live.app.getHttpServer())
      .delete("/api/workspaces/current")
      .set({
        Authorization: `Bearer ${orgA.token}`,
        "x-credify-org": orgA.orgId,
        "x-credify-workspace": wsBId,
      })
      .expect(200);
    const domBAfter = await prisma.customDomain.findUnique({ where: { id: domBId } });
    expect(domBAfter?.isPrimary).toBe(false);
    expect(domBAfter?.deletedAt).not.toBeNull();
    // Stale host cache was invalidated: certs-b.alpha.edu no longer resolves active workspace host
    await request(live.app.getHttpServer())
      .get("/.well-known/did.json")
      .set("Host", "certs-b.alpha.edu")
      .expect(404);
  });

  it("AC-5, AC-6, AC-8 & AC-10: enforces reserved slugs, duplicate-recipient guard, visibility/noindex headers, multi-page artifact DTO filtering, and granular analytics", async () => {
    const tenant = await bootstrapOrg("ac568@f043.test", "Privacy Org", "privacy-org");
    const headers = {
      Authorization: `Bearer ${tenant.token}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    // AC-10: Reserved slugs rejected with 400
    for (const reservedSlug of ["f", "forms", "retrieve", "directory", "pathways", "catalog"]) {
      await request(live.app.getHttpServer())
        .post("/api/orgs")
        .set("Authorization", `Bearer ${tenant.token}`)
        .send({ name: `Reserved ${reservedSlug}`, slug: reservedSlug })
        .expect(400);
    }

    // Create Achievement with preventDuplicateRecipientEmail = true, defaultVisibility = UNLISTED_NOINDEX
    const achRes = await request(live.app.getHttpServer())
      .post("/api/v1/achievements")
      .set(headers)
      .send({
        name: "Protected Program",
        description: "Duplicate guard + privacy defaults.",
        defaultLocale: "en-US",
        searchEngineIndexing: false,
        defaultVisibility: "UNLISTED_NOINDEX",
        preventDuplicateRecipientEmail: true,
        isPublicCatalog: true,
        enrollUrl: "https://privacy-org.example.edu/enroll",
      })
      .expect(201);
    const achievementId = String(achRes.body.id);
    expect(achRes.body).toMatchObject({
      defaultLocale: "en-US",
      searchEngineIndexing: false,
      defaultVisibility: "UNLISTED_NOINDEX",
      preventDuplicateRecipientEmail: true,
      isPublicCatalog: true,
      enrollUrl: "https://privacy-org.example.edu/enroll",
    });

    // AC-10: Issue with externalId -> duplicate externalId returns 200 idempotent dedup BEFORE duplicate email guard
    const firstIssue = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        achievementId,
        recipientName: "Ada Protected",
        recipientEmail: "ada-dup@example.com",
        externalId: "ext-dup-1",
        sendRecipientEmail: false,
      })
      .expect(201);
    const unlistedCredId = String(firstIssue.body.id);
    expect(firstIssue.body.visibility).toBe("UNLISTED_NOINDEX");
    expect(Array.isArray(firstIssue.body.artifacts)).toBe(true);

    // Same externalId -> 200 OK idempotent dedup
    const dedupRes = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        achievementId,
        recipientName: "Ada Protected",
        recipientEmail: "ada-dup@example.com",
        externalId: "ext-dup-1",
        sendRecipientEmail: false,
      })
      .expect(200);
    expect(dedupRes.body.id).toBe(unlistedCredId);

    // Different externalId (live) for same recipient -> 409 DUPLICATE_RECIPIENT_CREDENTIAL
    const dupConflict = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        achievementId,
        recipientName: "Ada Protected",
        recipientEmail: "ADA-DUP@example.com",
        externalId: "ext-dup-2",
        sendRecipientEmail: false,
      })
      .expect(409);
    expect(dupConflict.body.code).toBe("DUPLICATE_RECIPIENT_CREDENTIAL");

    // isTest: true bypasses duplicate-email guard
    await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        achievementId,
        recipientName: "Ada Test",
        recipientEmail: "ada-dup@example.com",
        isTest: true,
        sendRecipientEmail: false,
      })
      .expect(201);

    // AC-5: Add 2 IssuedCredentialArtifact rows (one PUBLIC, one OWNER_OTP_ONLY) and verify issuer vs public DTO filtering
    await prisma.issuedCredentialArtifact.createMany({
      data: [
        {
          id: generatePrefixedId("art"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: unlistedCredId,
          kind: "TRANSCRIPT",
          label: "Official Transcript",
          locale: "en-US",
          sortOrder: 0,
          visibility: "PUBLIC",
          pdfStorageKey: `credentials/${tenant.orgId}/${unlistedCredId}/transcript.pdf`,
        },
        {
          id: generatePrefixedId("art"),
          organizationId: tenant.orgId,
          workspaceId: tenant.workspaceId,
          credentialId: unlistedCredId,
          kind: "ATTACHMENT",
          label: "Private Exam Score",
          locale: "en-US",
          sortOrder: 1,
          visibility: "OWNER_OTP_ONLY",
          pdfStorageKey: `credentials/${tenant.orgId}/${unlistedCredId}/private.pdf`,
        },
      ],
    });

    const issuerGet = await request(live.app.getHttpServer())
      .get(`/api/v1/credentials/${unlistedCredId}`)
      .set(headers)
      .expect(200);
    expect(issuerGet.body.artifacts).toHaveLength(2);

    // AC-6: UNLISTED_NOINDEX portal & JSON-LD emit Cache-Control: private, no-store (no ETag) + X-Robots-Tag: noindex, nofollow & strip OWNER_OTP_ONLY artifact
    const unlistedPortal = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${unlistedCredId}`)
      .expect(200);
    expect(unlistedPortal.headers["cache-control"]).toBe("private, no-store");
    expect(unlistedPortal.headers["etag"]).toBeUndefined();
    expect(unlistedPortal.headers["x-robots-tag"]).toBe("noindex, nofollow");
    expect(unlistedPortal.body.searchEngineIndexing).toBe(false);
    expect(unlistedPortal.body.credential.artifacts).toHaveLength(1);
    expect(unlistedPortal.body.credential.artifacts[0].kind).toBe("TRANSCRIPT");

    // Issue OWNER_OTP_ONLY credential -> 403 CREDENTIAL_OWNER_ACCESS_REQUIRED with private, no-store + noindex across all public routes
    const ownerOnlyRes = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(headers)
      .send({
        recipientName: "Private Learner",
        recipientEmail: "private-learner@example.com",
        achievementName: "Confidential Record",
        achievementDescription: "Owner only.",
        visibility: "OWNER_OTP_ONLY",
        sendRecipientEmail: false,
      })
      .expect(201);
    const ownerOnlyId = String(ownerOnlyRes.body.id);

    for (const path of [
      `/api/public/portal/credentials/${ownerOnlyId}`,
      `/api/public/credentials/${ownerOnlyId}`,
      `/api/public/credentials/${ownerOnlyId}/achievement`,
      `/api/public/credentials/${ownerOnlyId}/preview`,
      `/api/public/credentials/${ownerOnlyId}/og-image`,
      `/api/public/credentials/${ownerOnlyId}/download`,
      `/api/public/credentials/${ownerOnlyId}/wallet/google`,
    ]) {
      const res = await request(live.app.getHttpServer()).get(path).expect(403);
      expect(res.body.code).toBe("CREDENTIAL_OWNER_ACCESS_REQUIRED");
      expect(res.headers["cache-control"]).toBe("private, no-store");
      expect(res.headers["x-robots-tag"]).toBe("noindex, nofollow");
    }

    // AC-8: Analytics channel split + CTA_CLICK with zero double-counting
    for (const body of [
      { credentialId: unlistedCredId, eventType: "SHARE", channel: "linkedin_profile" },
      { credentialId: unlistedCredId, eventType: "SHARE", channel: "linkedin_feed" },
      { credentialId: unlistedCredId, eventType: "SHARE", channel: "x" },
      { credentialId: unlistedCredId, eventType: "SHARE", channel: "email" },
      { credentialId: unlistedCredId, eventType: "SHARE", channel: "embed_badge" },
      { credentialId: unlistedCredId, eventType: "CTA_CLICK" },
    ]) {
      await request(live.app.getHttpServer())
        .post("/api/public/analytics/events")
        .set("User-Agent", "Mozilla/5.0 Chrome/130.0")
        .send(body)
        .expect(202);
    }

    const overview = await request(live.app.getHttpServer())
      .get("/api/analytics/overview")
      .set(headers)
      .expect(200);
    expect(overview.body.kpis.totalShares).toBe(5);
    expect(overview.body.kpis.totalCtaClicks).toBe(1);
    expect(overview.body.kpis.sharesByChannel).toMatchObject({
      linkedin: 2,
      linkedinProfile: 1,
      linkedinFeed: 1,
      x: 1,
      email: 1,
      embed: 1,
      other: 3,
    });
  });

  it("AC-3, AC-7 & AC-11: enforces Role DB shadowing guard, permission-first custom role authorization, EmailDelivery webhook ledger, and GDPR DSAR export + erasure", async () => {
    const tenant = await bootstrapOrg("ac3711@f043.test", "Gov Org", "gov-org");
    const ownerHeaders = {
      Authorization: `Bearer ${tenant.token}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    // AC-7: DB CHECK constraints reject org-scoped isSystem=true and shadowing system role keys
    await expect(
      prisma.role.create({
        data: {
          id: generatePrefixedId("rol"),
          organizationId: tenant.orgId,
          key: "CUSTOM_SYS",
          displayName: "Illegal System Role",
          permissions: ["org:read"],
          isSystem: true,
        },
      }),
    ).rejects.toThrow();

    await expect(
      prisma.role.create({
        data: {
          id: generatePrefixedId("rol"),
          organizationId: tenant.orgId,
          key: "ADMIN",
          displayName: "Shadow Admin",
          permissions: ["org:read"],
          isSystem: false,
        },
      }),
    ).rejects.toThrow();

    // Create a legitimate org-scoped custom role holding org:update, org:invites:manage, org:audit:read, workspace:create, workspace:update
    const customRole = await prisma.role.create({
      data: {
        id: generatePrefixedId("rol"),
        organizationId: tenant.orgId,
        key: "CUSTOM_OPS",
        displayName: "Custom Operations Manager",
        permissions: [
          "org:read",
          "org:update",
          "org:invites:manage",
          "org:audit:read",
          "workspace:read",
          "workspace:create",
          "workspace:update",
        ],
        isSystem: false,
      },
    });

    const customUserReg = await request(live.app.getHttpServer())
      .post("/api/auth/register")
      .send({
        name: "Ops User",
        email: "ops-custom@f043.test",
        password: "SuperSecretPassword123!",
      })
      .expect(201);
    await verifyE2eUserEmail(live.app, "ops-custom@f043.test");
    const customToken = String(customUserReg.body.accessToken);

    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: tenant.orgId,
        userId: String(customUserReg.body.user.id),
        roleId: customRole.id,
      },
    });

    const customHeaders = {
      Authorization: `Bearer ${customToken}`,
      "x-credify-org": tenant.orgId,
      "x-credify-workspace": tenant.workspaceId,
    };

    // Custom org role authorized across migrated routes without holding system ADMIN/OWNER key!
    await request(live.app.getHttpServer())
      .patch("/api/orgs/current")
      .set(customHeaders)
      .send({ defaultLocale: "de-DE" })
      .expect(200);
    await request(live.app.getHttpServer())
      .get("/api/orgs/current/invites")
      .set(customHeaders)
      .expect(200);
    await request(live.app.getHttpServer())
      .get("/api/v1/audit-logs")
      .set(customHeaders)
      .expect(200);
    await request(live.app.getHttpServer()).get("/api/workspaces").set(customHeaders).expect(200);
    // Still blocked from org:delete
    await request(live.app.getHttpServer())
      .delete("/api/orgs/current")
      .set(customHeaders)
      .expect(403);

    // AC-3 & AC-11: Issue credential, send claim email (records EmailDelivery), correlate Resend webhook, export & erase DSAR
    const credRes = await request(live.app.getHttpServer())
      .post("/api/v1/credentials")
      .set(ownerHeaders)
      .send({
        recipientName: "DSAR Earner",
        recipientEmail: "dsar-earner@example.com",
        achievementName: "Compliance Track",
        achievementDescription: "GDPR Art 15 & 17 test.",
        sendRecipientEmail: false,
      })
      .expect(201);
    const credId = String(credRes.body.id);

    await b2bCredentials.sendCredentialEmail({
      organizationId: tenant.orgId,
      workspaceId: tenant.workspaceId,
      credentialId: credId,
      forceResend: true,
    });

    const deliveries = await prisma.emailDelivery.findMany({
      where: { organizationId: tenant.orgId, credentialId: credId },
    });
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.id).toMatch(/^emd_/);
    expect(deliveries[0]!.kind).toBe("RESEND");
    expect(deliveries[0]!.status).toBe("SENT");

    // Simulate Resend signed webhook correlation against EmailDelivery
    const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
    process.env.RESEND_WEBHOOK_SECRET = secret;
    await prisma.emailDelivery.update({
      where: { id: deliveries[0]!.id },
      data: { provider: "resend", providerMessageId: "re_e2e_123" },
    });
    const deliveredPayload = JSON.stringify({
      type: "email.delivered",
      created_at: new Date().toISOString(),
      data: { email_id: "re_e2e_123", to: ["dsar-earner@example.com"] },
    });
    await request(live.app.getHttpServer())
      .post("/api/webhooks/mail/resend")
      .set(signSvixHeaders(secret, deliveredPayload, "svix_e2e_del_1"))
      .set("Content-Type", "application/json")
      .send(deliveredPayload)
      .expect(200);

    const updatedDelivery = await prisma.emailDelivery.findUnique({
      where: { id: deliveries[0]!.id },
    });
    expect(updatedDelivery?.status).toBe("DELIVERED");
    expect(updatedDelivery?.deliveredAt).not.toBeNull();

    // Seed an IssuedCredentialArtifact object on disk so Art. 17 erasure deletes it
    const artKey = `credentials/${tenant.orgId}/${credId}/supplement.pdf`;
    await storageAccounting.uploadForOrg({
      organizationId: tenant.orgId,
      category: "artifact",
      key: artKey,
      body: Buffer.from("%PDF-1.4\n"),
      contentType: "application/pdf",
    });
    const artRow = await prisma.issuedCredentialArtifact.create({
      data: {
        id: generatePrefixedId("art"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        credentialId: credId,
        kind: "ATTACHMENT",
        label: "Supplement",
        sortOrder: 0,
        visibility: "PUBLIC",
        pdfStorageKey: artKey,
      },
    });

    // DSAR Export includes emailDeliveries
    const dsarReq = await privacyDsar.exportRecipientData(
      tenant.orgId,
      tenant.userId,
      "dsar-earner@example.com",
    );
    const downloaded = await privacyDsar.downloadExport(tenant.orgId, dsarReq.id);
    const parsedExport = JSON.parse(downloaded.json) as {
      emailDeliveries: Array<{ id: string; credentialId: string | null; status: string }>;
    };
    expect(parsedExport.emailDeliveries).toHaveLength(1);
    expect(parsedExport.emailDeliveries[0]).toMatchObject({
      id: deliveries[0]!.id,
      credentialId: credId,
      status: "DELIVERED",
    });

    // DSAR Erasure anonymizes EmailDelivery (re-hashed, nulls bounceReason/errorSummary) and deletes IssuedCredentialArtifact storage key
    await prisma.emailDelivery.update({
      where: { id: deliveries[0]!.id },
      data: { bounceReason: "PII diagnostic dsar-earner@example.com", errorSummary: "err" },
    });
    await privacyDsar.eraseRecipientData(tenant.orgId, tenant.userId, {
      email: "dsar-earner@example.com",
      confirmEmail: "dsar-earner@example.com",
      reason: "F043 GDPR erasure verification",
    });

    const erasedDelivery = await prisma.emailDelivery.findUnique({
      where: { id: deliveries[0]!.id },
    });
    expect(erasedDelivery?.recipientEmailHash).not.toBe(
      hashSuppressedEmail("dsar-earner@example.com"),
    );
    expect(erasedDelivery?.bounceReason).toBeNull();
    expect(erasedDelivery?.errorSummary).toBeNull();

    const erasedArt = await prisma.issuedCredentialArtifact.findUnique({
      where: { id: artRow.id },
    });
    expect(erasedArt?.pdfStorageKey).toBeNull();
    await expect(storageService.get(artKey)).rejects.toThrow();
  });
});
