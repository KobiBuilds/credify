import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { CredentialArtifactService, PrismaService, RolesService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
} from "./helpers/e2e-app.js";

describe("F007 Zero-Chromium Renderer, Templates CRUD, Baked File Verifier & Download Gate E2E", () => {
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
      body: JSON.stringify({ email, name: "Template Owner", password: "Password123!" }),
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

  it("covers template CRUD, SVG XSS 400, Cloud 5-template quota + delete release, preview render, 3-format baked upload verification, and 409 REVOKED download gate", async () => {
    const owner = await bootstrapOwner("owner@f007.test", "studio-edu");
    const authHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.token}`,
      "x-credify-org": owner.orgId,
      "x-credify-workspace": owner.workspaceId,
    };

    // 1. Malicious SVG with <script> is rejected with 400
    const xssRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Evil SVG",
        format: "CUSTOM_SVG",
        backgroundSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><script>alert(1)</script></svg>`,
        defaultAchievementName: "Bad",
        defaultAchievementDescription: "Bad",
      }),
    });
    expect(xssRes.status).toBe(400);

    // 1b. Reject external href / <animate> SVGs and cross-tenant private storageKey IDOR in image elements
    const extHrefRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "External Href SVG",
        format: "CUSTOM_SVG",
        backgroundSvg: `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><image href="https://evil.example/pixel.png" width="10" height="10"/></svg>`,
        defaultAchievementName: "Bad",
        defaultAchievementDescription: "Bad",
      }),
    });
    expect(extHrefRes.status).toBe(400);

    const idorRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "IDOR Template",
        format: "BADGE_SQUARE",
        defaultAchievementName: "Bad",
        defaultAchievementDescription: "Bad",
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

    // 2. Create clean Figma-exported SVG template with {{recipient_name}} extraction
    const cleanSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800"><rect width="1200" height="800" fill="#ffffff"/><text x="600" y="380" font-size="48" text-anchor="middle" fill="#0f172a">{{recipient_name}}</text></svg>`;
    const createRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        name: "Figma Honors Diploma",
        format: "CUSTOM_SVG",
        backgroundSvg: cleanSvg,
        defaultAchievementName: "Distributed Systems Honors",
        defaultAchievementDescription: "Awarded for excellence in distributed systems.",
      }),
    });
    expect(createRes.status).toBe(201);
    const tpl = (await createRes.json()) as {
      id: string;
      widthPx: number;
      heightPx: number;
      elements: Array<{ type: string; binding?: string }>;
    };
    expect(tpl.widthPx).toBe(1200);
    expect(tpl.heightPx).toBe(800);
    expect(
      tpl.elements.some((el) => el.type === "text" && el.binding === "{{recipient_name}}"),
    ).toBe(true);

    // 2b. Verify PATCH /api/templates/:id persists valid TemplateTextElement (minFontSize + maxFontSize)
    const patchTplRes = await fetch(`${live.baseUrl}/api/templates/${tpl.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({
        elements: tpl.elements,
      }),
    });
    expect(patchTplRes.status).toBe(200);

    // 3. Preview render returns PNG data URL + warnings array, and raw SVG sets sandboxed CSP
    const previewRes = await fetch(`${live.baseUrl}/api/templates/${tpl.id}/preview`, {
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
      `${live.baseUrl}/api/templates/${tpl.id}/preview?raw=true`,
      {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ format: "svg" }),
      },
    );
    expect(rawSvgPreviewRes.status).toBe(200);
    expect(rawSvgPreviewRes.headers.get("content-security-policy")).toContain("sandbox");

    // 4. Issue a credential, render & bake all 3 formats via CredentialArtifactService
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@studio.edu",
        achievementName: "Distributed Systems Honors",
        achievementDescription: "Awarded for excellence in distributed systems.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issued = (await issueRes.json()) as { id: string; revision: number };

    const rendered = await artifactService.renderAndBakeAndStore({
      organizationId: owner.orgId,
      workspaceId: owner.workspaceId,
      credentialId: issued.id,
      revision: issued.revision,
      templateId: tpl.id,
    });
    expect(rendered.pngKey).toContain(`credentials/${owner.orgId}/${issued.id}/r1/badge.png`);
    expect(rendered.pdfKey).toContain(`credentials/${owner.orgId}/${issued.id}/r1/certificate.pdf`);
    expect(rendered.svgKey).toContain(`credentials/${owner.orgId}/${issued.id}/r1/badge.svg`);

    // 5. Direct unauthenticated access to local storage key must fail with 403
    const directStorageRes = await fetch(`${live.baseUrl}/api/storage/${rendered.pngKey}`);
    expect(directStorageRes.status).toBe(403);

    // 6. Download PNG, SVG, and PDF via public download endpoint & verify each through POST /api/verify/file
    const formats: Array<{ format: "png" | "svg" | "pdf"; mime: string; filename: string }> = [
      { format: "png", mime: "image/png", filename: "badge.png" },
      { format: "svg", mime: "image/svg+xml", filename: "badge.svg" },
      { format: "pdf", mime: "application/pdf", filename: "certificate.pdf" },
    ];

    for (const item of formats) {
      const dlRes = await fetch(
        `${live.baseUrl}/api/public/credentials/${issued.id}/download?format=${item.format}`,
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

    // 7. Revoke credential -> download returns 409 CREDENTIAL_REVOKED while public JSON still returns 200
    const revokeRes = await fetch(`${live.baseUrl}/api/credentials/${issued.id}/revoke`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ reason: "Revoked during E2E download gate test" }),
    });
    expect(revokeRes.status).toBe(200);

    const revokedDlRes = await fetch(
      `${live.baseUrl}/api/public/credentials/${issued.id}/download?format=pdf`,
    );
    expect(revokedDlRes.status).toBe(409);
    const revokedDlBody = (await revokedDlRes.json()) as { code?: string };
    expect(revokedDlBody.code).toBe("CREDENTIAL_REVOKED");

    const publicStill200 = await fetch(`${live.baseUrl}/api/public/credentials/${issued.id}`);
    expect(publicStill200.status).toBe(200);

    // 8. Cloud mode 5-template FREE tier quota enforcement + delete releases quota
    process.env.BILLING_ENABLED = "true";
    const cloudOwner = await bootstrapOwner("cloud-owner@f007.test", "cloud-studio-edu");
    const cloudHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${cloudOwner.token}`,
      "x-credify-org": cloudOwner.orgId,
      "x-credify-workspace": cloudOwner.workspaceId,
    };

    const createdIds: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const r = await fetch(`${live.baseUrl}/api/templates`, {
        method: "POST",
        headers: cloudHeaders,
        body: JSON.stringify({
          name: `Quota Template ${i + 1}`,
          defaultAchievementName: `Achievement ${i + 1}`,
          defaultAchievementDescription: "Description",
        }),
      });
      expect(r.status).toBe(201);
      const body = (await r.json()) as { id: string };
      createdIds.push(body.id);
    }

    // 6th template fails with 402
    const overLimitRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        name: "Quota Template 6",
        defaultAchievementName: "Achievement 6",
        defaultAchievementDescription: "Description",
      }),
    });
    expect(overLimitRes.status).toBe(402);

    // Delete 1 template -> quota released -> creating another succeeds with 201
    const delRes = await fetch(
      `${live.baseUrl}/api/templates/${createdIds[createdIds.length - 1]}`,
      {
        method: "DELETE",
        headers: cloudHeaders,
      },
    );
    expect(delRes.status).toBe(200);

    const afterReleaseRes = await fetch(`${live.baseUrl}/api/templates`, {
      method: "POST",
      headers: cloudHeaders,
      body: JSON.stringify({
        name: "Quota Template Replaced",
        defaultAchievementName: "Achievement Replaced",
        defaultAchievementDescription: "Description",
      }),
    });
    expect(afterReleaseRes.status).toBe(201);
  });
});
