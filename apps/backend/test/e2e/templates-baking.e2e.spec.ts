import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CredentialArtifactService, PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

describe("F007/F030 Zero-Chromium Renderer, Designs & Starter Gallery, Dual-Artifact Baking, Org Logo & Download Gate E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let artifactService: CredentialArtifactService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    artifactService = live.app.get(CredentialArtifactService);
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
      body: JSON.stringify({ email, name: "Design Owner", password: "Password123!" }),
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

  it("covers Starter Gallery & live tint preview, Org Logo upload, Design CRUD & SVG XSS 400, Cloud 5-design quota, paired Certificate+Badge baking, badge-only 404/400 PDF rules, defaultExpiresInDays override, and 409 REVOKED gate", async () => {
    const owner = await bootstrapOwner("owner@f030.test", "studio-edu");
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.token}`,
      "x-credify-org": owner.orgId,
      "x-credify-workspace": owner.workspaceId,
    };

    // 0. Starter Gallery lists all 24 starters (16 certs + 8 badges) and renders live brand-tinted PNG preview
    const startersRes = await fetch(`${live.baseUrl}/api/designs/starters`, {
      headers: authHeaders,
    });
    expect(startersRes.status).toBe(200);
    const startersBody = (await startersRes.json()) as {
      items: Array<{ key: string; kind: "CERTIFICATE" | "BADGE"; category: string }>;
    };
    expect(startersBody.items).toHaveLength(24);
    expect(startersBody.items.filter((s) => s.kind === "CERTIFICATE")).toHaveLength(16);
    expect(startersBody.items.filter((s) => s.kind === "BADGE")).toHaveLength(8);

    const tintedStarterRes = await fetch(
      `${live.baseUrl}/api/designs/starters/badge_tech_hex/preview?tintMode=CUSTOM&accentColorHex=%230f766e`,
      { headers: authHeaders },
    );
    expect(tintedStarterRes.status).toBe(200);
    expect(tintedStarterRes.headers.get("content-type")).toContain("image/png");
    const starterPngBuf = Buffer.from(await tintedStarterRes.arrayBuffer());
    expect(
      starterPngBuf.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    ).toBe(true);

    // 0b. Upload Organization Logo (SVG) and verify public unauthenticated serving
    const orgLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#0f766e"/><circle cx="24" cy="20" r="10" fill="#ffffff"/></svg>`;
    const logoUploadRes = await fetch(`${live.baseUrl}/api/orgs/current/branding/logo`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        svg: orgLogoSvg,
      }),
    });
    expect(logoUploadRes.status).toBe(200);
    const brandingAfterLogo = (await logoUploadRes.json()) as {
      logoUrl: string | null;
      branding?: { logoUrl: string | null };
    };
    expect(brandingAfterLogo.logoUrl ?? brandingAfterLogo.branding?.logoUrl).toContain(
      `/api/public/orgs/${owner.orgId}/logo`,
    );

    const publicLogoRes = await fetch(`${live.baseUrl}/api/public/orgs/${owner.orgId}/logo`);
    expect(publicLogoRes.status).toBe(200);
    expect(publicLogoRes.headers.get("content-type")).toContain("image/svg+xml");
    expect(publicLogoRes.headers.get("content-security-policy")).toContain("sandbox");

    // 1. Malicious SVG with <script> is rejected with 400
    const xssRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Evil SVG",
        kind: "CERTIFICATE",
        preset: "CUSTOM",
        backgroundSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><script>alert(1)</script></svg>`,
      }),
    });
    expect(xssRes.status).toBe(400);

    // 1b. Reject external href SVGs and cross-tenant private storageKey IDOR in image elements
    const extHrefRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "External Href SVG",
        kind: "CERTIFICATE",
        preset: "CUSTOM",
        backgroundSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><image href="https://evil.example/pixel.png" width="10" height="10"/></svg>`,
      }),
    });
    expect(extHrefRes.status).toBe(400);

    const idorRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "IDOR Design",
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        elements: [
          {
            id: "steal-1",
            type: "image",
            x: 10,
            y: 10,
            width: 100,
            height: 100,
            storageKey: "credentials/other-org-id/cred-1/r1/badge.png",
          },
        ],
      }),
    });
    expect(idorRes.status).toBe(400);

    // 2. Create clean Figma-exported SVG Certificate Design with {{recipient_name}} extraction + Org Logo element
    const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="#ffffff"/><text x="600" y="380" font-size="48" text-anchor="middle" fill="#0f172a">{{recipient_name}}</text></svg>`;
    const createCertRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Figma Honors Diploma",
        kind: "CERTIFICATE",
        preset: "CUSTOM",
        backgroundSvg: cleanSvg,
      }),
    });
    expect(createCertRes.status).toBe(201);
    const certDesign = (await createCertRes.json()) as {
      id: string;
      kind: string;
      widthPx: number;
      heightPx: number;
      elements: Array<Record<string, unknown>>;
    };
    expect(certDesign.kind).toBe("CERTIFICATE");
    expect(certDesign.widthPx).toBe(1200);
    expect(certDesign.heightPx).toBe(800);
    expect(
      certDesign.elements.some((el) => el.type === "text" && el.binding === "{{recipient_name}}"),
    ).toBe(true);

    // 2b. Verify PATCH /api/designs/:id persists elements including dynamic Org Logo & rejects immutable kind mutation
    const patchCertRes = await fetch(`${live.baseUrl}/api/designs/${certDesign.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        elements: [
          ...certDesign.elements,
          {
            id: "org-logo",
            type: "logo",
            x: 520,
            y: 40,
            width: 160,
            height: 60,
            objectFit: "contain",
          },
        ],
      }),
    });
    expect(patchCertRes.status).toBe(200);

    const mutateKindRes = await fetch(`${live.baseUrl}/api/designs/${certDesign.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ kind: "BADGE" }),
    });
    expect(mutateKindRes.status).toBe(400);

    // 2c. Create transparent Starter Badge Design (permits 0 overlay elements & rejects PDF preview with 400)
    const createBadgeRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Distributed Systems Hex Badge",
        kind: "BADGE",
        starterKey: "badge_tech_hex",
        tintMode: "ORG_BRAND",
        transparentBg: true,
        elements: [],
      }),
    });
    expect(createBadgeRes.status).toBe(201);
    const badgeDesign = (await createBadgeRes.json()) as { id: string; kind: string };
    expect(badgeDesign.kind).toBe("BADGE");

    // Private unissued badge emblem returns 404 before any achievement/credential links it
    const unissuedEmblemRes = await fetch(
      `${live.baseUrl}/api/public/designs/${badgeDesign.id}/emblem.png`,
    );
    expect(unissuedEmblemRes.status).toBe(404);

    // Badge PDF preview rejected with 400
    const badBadgePdfPreview = await fetch(
      `${live.baseUrl}/api/designs/${badgeDesign.id}/preview`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ format: "pdf" }),
      },
    );
    expect(badBadgePdfPreview.status).toBe(400);

    // 3. Preview render returns PNG data URL + warnings array, and raw SVG sets sandboxed CSP
    const previewRes = await fetch(`${live.baseUrl}/api/designs/${certDesign.id}/preview`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        format: "png",
        sampleData: { recipientName: "გამარჯობა Ada Lovelace 张伟" },
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewBody = (await previewRes.json()) as {
      contentType: string;
      dataUrlOrSvg: string;
      warnings: unknown[];
    };
    expect(previewBody.contentType).toBe("image/png");
    expect(previewBody.dataUrlOrSvg.startsWith("data:image/png;base64,")).toBe(true);
    expect(Array.isArray(previewBody.warnings)).toBe(true);

    const rawSvgPreviewRes = await fetch(
      `${live.baseUrl}/api/designs/${certDesign.id}/preview?raw=true`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ format: "svg" }),
      },
    );
    expect(rawSvgPreviewRes.status).toBe(200);
    expect(rawSvgPreviewRes.headers.get("content-security-policy")).toContain("sandbox");

    // 4. Create Paired Achievement (Certificate + Badge + defaultExpiresInDays: 365) & issue 1 credential
    const pairedAchRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Distributed Systems Honors",
        description: "Awarded for excellence in distributed systems.",
        certificateDesignId: certDesign.id,
        badgeDesignId: badgeDesign.id,
        defaultExpiresInDays: 365,
      }),
    });
    expect(pairedAchRes.status).toBe(201);
    const pairedAch = (await pairedAchRes.json()) as {
      id: string;
      publicBadgeImageUrl: string | null;
    };
    expect(pairedAch.publicBadgeImageUrl).toContain(
      `/api/public/achievements/${pairedAch.id}/image`,
    );

    // Public achievement image & linked design emblem now return 200 image/png
    const achImageRes = await fetch(
      `${live.baseUrl}/api/public/achievements/${pairedAch.id}/image`,
    );
    expect(achImageRes.status).toBe(200);
    expect(achImageRes.headers.get("content-type")).toContain("image/png");

    const linkedEmblemRes = await fetch(
      `${live.baseUrl}/api/public/designs/${badgeDesign.id}/emblem.png`,
    );
    expect(linkedEmblemRes.status).toBe(200);
    expect(linkedEmblemRes.headers.get("content-type")).toContain("image/png");

    // Issue paired credential (inherits defaultExpiresInDays)
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        achievementId: pairedAch.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@studio.edu",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as {
      id: string;
      revision: number;
      expiresAt: string | null;
      achievementImageUrl: string | null;
    };
    expect(issued.expiresAt).not.toBeNull();
    expect(issued.achievementImageUrl).toContain(`/api/public/achievements/${pairedAch.id}/image`);

    // Explicit expiresAt: null overrides defaultExpiresInDays
    const noExpRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        achievementId: pairedAch.id,
        recipientName: "Grace Hopper",
        recipientEmail: "grace@studio.edu",
        expiresAt: null,
      }),
    });
    expect(noExpRes.status).toBe(201);
    const noExpCred = (await noExpRes.json()) as { id: string; expiresAt: string | null };
    expect(noExpCred.expiresAt).toBeNull();

    // Render & bake all 5 paired artifacts + og.png via CredentialArtifactService
    const rendered = await artifactService.renderAndBakeAndStore({
      organizationId: owner.orgId,
      workspaceId: owner.workspaceId,
      credentialId: issued.id,
      revision: issued.revision,
      certificateDesignId: certDesign.id,
      badgeDesignId: badgeDesign.id,
    });
    expect(rendered.certificatePdfKey).toContain(
      `credentials/${owner.orgId}/${issued.id}/r1/certificate.pdf`,
    );
    expect(rendered.certificatePngKey).toContain(
      `credentials/${owner.orgId}/${issued.id}/r1/certificate.png`,
    );
    expect(rendered.certificateSvgKey).toContain(
      `credentials/${owner.orgId}/${issued.id}/r1/certificate.svg`,
    );
    expect(rendered.badgePngKey).toContain(`credentials/${owner.orgId}/${issued.id}/r1/badge.png`);
    expect(rendered.badgeSvgKey).toContain(`credentials/${owner.orgId}/${issued.id}/r1/badge.svg`);

    // 5. Direct unauthenticated access to local storage key must fail with 403
    const directStorageRes = await fetch(
      `${live.baseUrl}/api/storage/${rendered.certificatePngKey}`,
    );
    expect(directStorageRes.status).toBe(403);

    // 6. Download all 5 baked formats (3 certificate + 2 badge) and verify each through POST /api/verify/file
    const downloadsToVerify: Array<{
      query: string;
      mime: string;
      filename: string;
    }> = [
      { query: "artifact=certificate&format=png", mime: "image/png", filename: "certificate.png" },
      {
        query: "artifact=certificate&format=svg",
        mime: "image/svg+xml",
        filename: "certificate.svg",
      },
      {
        query: "artifact=certificate&format=pdf",
        mime: "application/pdf",
        filename: "certificate.pdf",
      },
      { query: "artifact=badge&format=png", mime: "image/png", filename: "badge.png" },
      { query: "artifact=badge&format=svg", mime: "image/svg+xml", filename: "badge.svg" },
    ];

    for (const item of downloadsToVerify) {
      const dlRes = await fetch(
        `${live.baseUrl}/api/public/credentials/${issued.id}/download?${item.query}`,
      );
      expect(dlRes.status).toBe(200);
      expect(dlRes.headers.get("content-type")).toContain(item.mime);
      expect(dlRes.headers.get("content-disposition")).toContain("attachment;");
      expect(dlRes.headers.get("x-content-type-options")).toBe("nosniff");

      const bytes = Buffer.from(await dlRes.arrayBuffer());
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: item.mime }), item.filename);

      const verifyRes = await fetch(`${live.baseUrl}/api/verify/file`, {
        method: "POST",
        body: form,
      });
      expect(verifyRes.status).toBe(200);
      const verified = (await verifyRes.json()) as { valid: boolean; status: string };
      expect(verified.valid).toBe(true);
      expect(verified.status).toBe("VALID");
    }

    // 6b. Badge-only Achievement renders only badge artifacts; ?format=pdf -> 404, ?artifact=badge&format=pdf -> 400
    const badgeOnlyAchRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Badge-Only Cloud Skill",
        description: "Earned digital badge.",
        badgeDesignId: badgeDesign.id,
      }),
    });
    expect(badgeOnlyAchRes.status).toBe(201);
    const badgeOnlyAch = (await badgeOnlyAchRes.json()) as { id: string };

    const badgeOnlyIssueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        achievementId: badgeOnlyAch.id,
        recipientName: "Alan Turing",
        recipientEmail: "alan@studio.edu",
      }),
    });
    expect(badgeOnlyIssueRes.status).toBe(201);
    const badgeOnlyCred = (await badgeOnlyIssueRes.json()) as { id: string; revision: number };

    const badgeOnlyRendered = await artifactService.renderAndBakeAndStore({
      organizationId: owner.orgId,
      workspaceId: owner.workspaceId,
      credentialId: badgeOnlyCred.id,
      revision: badgeOnlyCred.revision,
      badgeDesignId: badgeDesign.id,
    });
    expect(badgeOnlyRendered.certificatePdfKey).toBeNull();
    expect(badgeOnlyRendered.badgePngKey).toContain("/badge.png");

    const badgeOnlyPdf404 = await fetch(
      `${live.baseUrl}/api/public/credentials/${badgeOnlyCred.id}/download?format=pdf`,
    );
    expect(badgeOnlyPdf404.status).toBe(404);

    const badgeExplicitPdf400 = await fetch(
      `${live.baseUrl}/api/public/credentials/${badgeOnlyCred.id}/download?artifact=badge&format=pdf`,
    );
    expect(badgeExplicitPdf400.status).toBe(400);

    const badgeOnlyPortalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${badgeOnlyCred.id}`,
    );
    expect(badgeOnlyPortalRes.status).toBe(200);
    const badgeOnlyPortal = (await badgeOnlyPortalRes.json()) as {
      deliverables: { hasCertificate: boolean; hasBadge: boolean; badgeEmbedHtml: string | null };
      downloads: { certificatePdfUrl: string | null; badgePngUrl: string | null };
    };
    expect(badgeOnlyPortal.deliverables.hasCertificate).toBe(false);
    expect(badgeOnlyPortal.deliverables.hasBadge).toBe(true);
    expect(badgeOnlyPortal.deliverables.badgeEmbedHtml).toContain("preview?artifact=badge");
    expect(badgeOnlyPortal.downloads.certificatePdfUrl).toBeNull();
    expect(badgeOnlyPortal.downloads.badgePngUrl).toContain("artifact=badge&format=png");

    // 7. Revoke paired credential -> BOTH certificate and badge previews/downloads return 409 CREDENTIAL_REVOKED while public JSON returns 200
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}/revoke`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ reason: "Revoked during E2E download gate test" }),
    });
    expect(revokeRes.status).toBe(200);

    for (const url of [
      `${live.baseUrl}/api/public/credentials/${issued.id}/download?artifact=certificate&format=pdf`,
      `${live.baseUrl}/api/public/credentials/${issued.id}/download?artifact=badge&format=png`,
      `${live.baseUrl}/api/public/credentials/${issued.id}/preview?artifact=certificate`,
      `${live.baseUrl}/api/public/credentials/${issued.id}/preview?artifact=badge`,
    ]) {
      const revokedRes = await fetch(url);
      expect(revokedRes.status).toBe(409);
      const body = (await revokedRes.json()) as { code?: string };
      expect(body.code).toBe("CREDENTIAL_REVOKED");
    }

    const publicStill200 = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}`);
    expect(publicStill200.status).toBe(200);

    // 8. Cloud mode 5-design FREE tier quota enforcement + delete releases quota
    process.env.BILLING_ENABLED = "true";
    const cloudOwner = await bootstrapOwner("cloud-owner@f030.test", "cloud-studio-edu");
    const cloudHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cloudOwner.token}`,
      "x-credify-org": cloudOwner.orgId,
      "x-credify-workspace": cloudOwner.workspaceId,
    };

    const createdIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`${live.baseUrl}/api/designs`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          name: `Quota Design ${i + 1}`,
          kind: i % 2 === 0 ? "CERTIFICATE" : "BADGE",
        }),
      });
      expect(r.status).toBe(201);
      const body = (await r.json()) as { id: string };
      createdIds.push(body.id);
    }

    // 6th design fails with 402
    const overLimitRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        name: "Quota Design 6",
        kind: "CERTIFICATE",
      }),
    });
    expect(overLimitRes.status).toBe(402);

    // Delete 1 design -> quota released -> creating another succeeds with 201
    const delRes = await fetch(`${live.baseUrl}/api/designs/${createdIds[createdIds.length - 1]}`, {
      method: "DELETE",
      headers: cloudHeaders,
    });
    expect(delRes.status).toBe(200);

    const afterReleaseRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        name: "Quota Design Replaced",
        kind: "BADGE",
      }),
    });
    expect(afterReleaseRes.status).toBe(201);
  });
});
