import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import { CredentialArtifactService, PrismaService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F011 Live E2E: Login-Free White-Label Recipient Portal, Custom-Host Isolation & Revocation Gates", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let artifactService: CredentialArtifactService;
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
    await flushE2eRedis();
  }

  async function bootstrapOrg(
    email: string,
    name: string,
    slug: string,
  ): Promise<{
    token: string;
    orgId: string;
    workspaceId: string;
  }> {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: `${name} Owner`,
        email,
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    return {
      token: accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
    };
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    artifactService = live.app.get(CredentialArtifactService);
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
    await resetDbAndRedis();
  });

  it("AC-1..AC-9: serves portal payload, LinkedIn deep link, non-public ogImageKey, custom-domain tenant isolation, spoofed header rejection & revocation gates", async () => {
    const acme = await bootstrapOrg("acme-owner@acme.edu", "Acme Academy", "acme-academy");
    const other = await bootstrapOrg("other-owner@other.org", "Other Org", "other-org");

    // 1. Update Acme branding including linkedinOrganizationId & hideCredifyBranding
    const brandRes = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acme.token}`,
        "x-credify-org": acme.orgId,
      },
      body: JSON.stringify({
        brandPrimaryColor: "#0f766e",
        hideCredifyBranding: true,
        issuerWebsiteUrl: "https://acme.edu",
        portalSupportEmail: "support@acme.edu",
        portalFooterText: "Acme Verified Credentials",
        linkedinOrganizationId: "1441",
      }),
    });
    expect(brandRes.status).toBe(200);
    const brandBody = (await brandRes.json()) as {
      branding: { linkedinOrganizationId: string | null; hideCredifyBranding: boolean };
    };
    expect(brandBody.branding.linkedinOrganizationId).toBe("1441");
    expect(brandBody.branding.hideCredifyBranding).toBe(true);

    // 2. Issue credential in Acme & Other, and render artifacts for Acme
    const issueAcme = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acme.token}`,
        "x-credify-org": acme.orgId,
        "x-credify-workspace": acme.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-secret@acme.edu",
        achievementName: "Distributed Systems Mastery",
        achievementDescription: "Designed fault-tolerant systems.",
        achievementCriteriaNarrative: "Completed all 5 distributed systems labs.",
        evidence: [
          {
            id: "https://github.com/acme/capstone",
            name: "Capstone Repo",
            narrative: "Verified final project",
          },
        ],
      }),
    });
    expect(issueAcme.status).toBe(201);
    const acmeCred = (await issueAcme.json()) as {
      id: string;
      publicCode: string;
      portalUrl: string;
    };
    expect(acmeCred.portalUrl).toBe(`http://localhost:3000/c/${acmeCred.publicCode}`);

    const rendered = await artifactService.renderAndBakeAndStore({
      organizationId: acme.orgId,
      workspaceId: acme.workspaceId,
      credentialId: acmeCred.id,
      revision: 1,
    });
    // Non-public ogImageKey (F011 §3.1)
    expect(rendered.ogImageKey.startsWith(`credentials/${acme.orgId}/`)).toBe(true);
    expect(rendered.ogImageKey.startsWith("public/")).toBe(false);

    const issueOther = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${other.token}`,
        "x-credify-org": other.orgId,
        "x-credify-workspace": other.workspaceId,
      },
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace@other.org",
        achievementName: "Compiler Design",
        achievementDescription: "Built optimizing compiler.",
      }),
    });
    expect(issueOther.status).toBe(201);
    const otherCred = (await issueOther.json()) as { id: string };
    await artifactService.renderAndBakeAndStore({
      organizationId: other.orgId,
      workspaceId: other.workspaceId,
      credentialId: otherCred.id,
      revision: 1,
    });

    // 3. Public portal endpoint returns VALID verification, preview/OG URLs with ?v=1, LinkedIn deep link, and ZERO PII/billing fields
    const portalRes = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${acmeCred.id}`)
      .expect(200);
    expect(portalRes.headers.vary).toContain("Host");
    const portalBody = portalRes.body as {
      credential: { id: string; status: string; portalUrl: string };
      issuer: { name: string; linkedinOrganizationId: string; hideCredifyBranding: boolean };
      verification: { valid: boolean; status: string };
      canonicalPortalUrl: string;
      previewImageUrl: string;
      ogImageUrl: string;
      downloads: {
        enabled: boolean;
        certificatePdfUrl: string | null;
        certificatePngUrl: string | null;
        certificateSvgUrl: string | null;
        badgePngUrl: string | null;
        badgeSvgUrl: string | null;
        jsonLdUrl: string;
      };
      shareActions: Array<{ provider: string; url: string }>;
      isCustomDomain: boolean;
    };
    const rawJson = JSON.stringify(portalBody);
    expect(rawJson).not.toContain("ada-secret@acme.edu");
    expect(rawJson).not.toContain("identitySalt");
    expect(rawJson).not.toContain("stripeCustomerId");
    expect(portalBody.verification.valid).toBe(true);
    expect(portalBody.verification.status).toBe("VALID");
    expect(portalBody.previewImageUrl).toContain(`/public/credentials/${acmeCred.id}/preview`);
    expect(portalBody.previewImageUrl).toContain("v=1");
    expect(portalBody.ogImageUrl).toContain(`/public/credentials/${acmeCred.id}/og-image?v=1`);
    expect(portalBody.downloads.enabled).toBe(true);
    expect(portalBody.downloads.certificatePdfUrl).toContain("format=pdf");
    expect(portalBody.shareActions).toHaveLength(1);
    expect(portalBody.shareActions[0].url).toContain("organizationId=1441");

    // 4. Preview, OG-Image, and ?format=jsonld&download=1 work on active credential
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}/preview`)
      .expect(200)
      .expect("Content-Type", /image\/png/)
      .expect("Vary", /Host/);

    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}/og-image`)
      .expect(200)
      .expect("Content-Type", /image\/png/)
      .expect("Vary", /Host/);

    const jsonLdDl = await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}?format=jsonld&download=1`)
      .expect(200)
      .expect("Content-Type", /application\/vc\+ld\+json/)
      .expect("Content-Disposition", /attachment; filename="credential-.*\.json"/);
    expect(jsonLdDl.text).toContain("OpenBadgeCredential");

    // 5. Attach ACTIVE primary custom domain certs.acme.test to Acme
    await prisma.customDomain.create({
      data: {
        id: generatePrefixedId("dom"),
        organizationId: acme.orgId,
        hostname: "certs.acme.test",
        isPrimary: true,
        provider: "caddy",
        status: "ACTIVE",
        cnameTarget: "domains.credify.test",
        dnsRecordsJson: [],
        verificationToken: "tok-acme",
        verifiedAt: new Date(),
      },
    });

    // Host-context on certs.acme.test returns Acme issuer; unknown host fails closed with 404
    const hostCtxRes = await request(live.app.getHttpServer())
      .get("/api/public/portal/host-context")
      .set("Host", "certs.acme.test")
      .expect(200);
    expect(hostCtxRes.body.isCustomDomain).toBe(true);
    expect(hostCtxRes.body.issuer.id).toBe(acme.orgId);

    await request(live.app.getHttpServer())
      .get("/api/public/portal/host-context")
      .set("Host", "unrecognized.evil.test")
      .expect(404);

    // Own credential succeeds on certs.acme.test with custom-domain canonicalPortalUrl
    const customPortalRes = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${acmeCred.id}`)
      .set("Host", "certs.acme.test")
      .expect(200);
    expect(customPortalRes.body.isCustomDomain).toBe(true);
    expect(customPortalRes.body.canonicalPortalUrl).toBe(
      `http://certs.acme.test/c/${acmeCred.publicCode}`,
    );

    // Foreign org's credential returns 404 uniformly across portal, preview, og-image, download, and raw endpoint
    await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${otherCred.id}`)
      .set("Host", "certs.acme.test")
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${otherCred.id}/preview`)
      .set("Host", "certs.acme.test")
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${otherCred.id}/og-image`)
      .set("Host", "certs.acme.test")
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${otherCred.id}/download?format=pdf`)
      .set("Host", "certs.acme.test")
      .expect(404);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${otherCred.id}`)
      .set("Host", "certs.acme.test")
      .expect(404);

    // Spoofing x-credify-portal-host while Host is certs.acme.test MUST NOT bypass isolation!
    await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${otherCred.id}`)
      .set("Host", "certs.acme.test")
      .set("x-credify-portal-host", "localhost")
      .expect(404);

    // SEC-M9: Vary header includes Host, X-Credify-Portal-Host, and Origin (no clobbering!)
    const varyCheck = await request(live.app.getHttpServer())
      .get(`/api/public/portal/host-context`)
      .set("Host", "certs.acme.test")
      .set("Origin", "http://localhost:3000")
      .expect(200);
    const varyValue = String(varyCheck.headers.vary ?? "").toLowerCase();
    expect(varyValue).toContain("origin");
    expect(varyValue).toContain("host");
    expect(varyValue).toContain("x-credify-portal-host");

    // SEC-M9: Spoofing x-credify-portal-host on a public platform API_BASE_URL Host is ignored
    const prevApiBase = process.env.API_BASE_URL;
    try {
      process.env.API_BASE_URL = "https://api.credify.test/api";
      const spoofedPublicRes = await request(live.app.getHttpServer())
        .get(`/api/public/portal/host-context`)
        .set("Host", "api.credify.test")
        .set("x-credify-portal-host", "certs.acme.test")
        .expect(200);
      expect(spoofedPublicRes.body.isCustomDomain).toBe(false);
    } finally {
      if (prevApiBase === undefined) {
        delete process.env.API_BASE_URL;
      } else {
        process.env.API_BASE_URL = prevApiBase;
      }
    }

    // 6. Revoke Acme credential -> portal returns 200 REVOKED, ogImageUrl null, downloads disabled, /preview & /og-image & /download return 409, JSON-LD still 200
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${acmeCred.id}/revoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${acme.token}`,
        "x-credify-org": acme.orgId,
        "x-credify-workspace": acme.workspaceId,
      },
      body: JSON.stringify({ reason: "Issued to wrong cohort" }),
    });
    expect(revokeRes.status).toBe(200);

    const revokedPortal = await request(live.app.getHttpServer())
      .get(`/api/public/portal/credentials/${acmeCred.id}`)
      .expect(200);
    expect(revokedPortal.body.credential.status).toBe("REVOKED");
    expect(revokedPortal.body.credential.ogImageKey).toBeNull();
    expect(revokedPortal.body.verification.status).toBe("REVOKED");
    expect(revokedPortal.body.previewImageUrl).toBeNull();
    expect(revokedPortal.body.ogImageUrl).toBeNull();
    expect(revokedPortal.body.downloads.enabled).toBe(false);
    expect(revokedPortal.body.downloads.certificatePdfUrl).toBeNull();
    expect(revokedPortal.body.downloads.badgePngUrl).toBeNull();
    expect(revokedPortal.body.downloads.jsonLdUrl).toContain("?format=jsonld&download=1");
    expect(revokedPortal.body.shareActions).toEqual([]);

    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}/preview`)
      .expect(409);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}/og-image`)
      .expect(409);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}/download?format=pdf`)
      .expect(409);
    await request(live.app.getHttpServer())
      .get(`/api/public/credentials/${acmeCred.id}?format=jsonld&download=1`)
      .expect(200);
  });
});
