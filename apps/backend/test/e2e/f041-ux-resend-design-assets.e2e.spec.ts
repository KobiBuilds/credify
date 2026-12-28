import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  B2bCredentialsService,
  EmailService,
  EmailSuppressionRepository,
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

// Valid 1x1 transparent PNG
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

describe("F041 Day-1 UX — Resend Claim Email, Overlay Assets, Non-Destructive Draft Preview & Quick-Issue Badge Reuse E2E", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let b2bCredentialsService: B2bCredentialsService;
  let emailService: EmailService;
  let emailSuppressionRepo: EmailSuppressionRepository;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.ISSUER_DID_BASE_URL = "http://localhost:4000";
    process.env.BILLING_ENABLED = "false";
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    b2bCredentialsService = live.app.get(B2bCredentialsService);
    emailService = live.app.get(EmailService);
    emailSuppressionRepo = live.app.get(EmailSuppressionRepository);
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
    if (live) {
      await live.close();
    }
  });

  async function bootstrapOwner(email = "f041-owner@acme.edu", slug = "f041-academy") {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name: "F041 Owner", password: "Password123!" }),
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
      body: JSON.stringify({ name: "F041 Academy", slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgJson = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };

    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${regJson.accessToken}`,
        "x-credify-org": orgJson.organization.id,
        "x-credify-workspace": orgJson.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "F041 Key",
        mode: "LIVE",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "designs:read",
          "designs:manage",
          "achievements:read",
          "achievements:manage",
        ],
      }),
    });
    expect(keyRes.status).toBe(201);
    const keyJson = (await keyRes.json()) as { rawKey: string };

    return {
      token: regJson.accessToken,
      orgId: orgJson.organization.id,
      workspaceId: orgJson.defaultWorkspace.id,
      apiKey: keyJson.rawKey,
    };
  }

  it("enforces AC-1: resend-email on dashboard & v1 (with idempotency), 409 on test/revoked/suspended/scheduled/suppressed, emailIntroText interpolation + WCAG CTA contrast, and RECIPIENT_EMAIL job retry", async () => {
    const owner = await bootstrapOwner();
    const dashHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.token}`,
      "x-credify-org": owner.orgId,
      "x-credify-workspace": owner.workspaceId,
    };
    const v1Headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.apiKey}`,
    };

    // Set a light brand color (#FACC15) to verify WCAG contrasting dark button text (#0f172a) in claim email
    const brandRes = await fetch(`${live.baseUrl}/api/orgs/current/branding`, {
      method: "PATCH",
      headers: dashHeaders,
      body: JSON.stringify({ brandPrimaryColor: "#FACC15" }),
    });
    expect(brandRes.status).toBe(200);

    // Create Achievement with emailIntroText containing all 4 template variables
    const achRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        name: "Cloud Architecture Honors",
        description: "Mastered resilient multi-region architectures.",
        emailIntroText:
          "Hi {{recipient_name}}, {{issuer_name}} awarded you {{achievement_name}} (code {{public_code}})!",
      }),
    });
    expect(achRes.status).toBe(201);
    const ach = (await achRes.json()) as { id: string };

    // Issue live ACTIVE credential with sendRecipientEmail: false
    const liveCredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Ada Lovelace",
        recipientEmail: "ada-f041@example.edu",
        sendRecipientEmail: false,
      }),
    });
    expect(liveCredRes.status).toBe(201);
    const liveCred = (await liveCredRes.json()) as { id: string; publicCode: string };

    // Dashboard resend-email -> 202 Accepted + AsyncJob + AuditLog
    const dashResend = await fetch(`${live.baseUrl}/api/credentials/${liveCred.id}/resend-email`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({}),
    });
    expect(dashResend.status).toBe(202);
    const dashResendJson = (await dashResend.json()) as {
      credentialId: string;
      jobId: string;
      status: string;
    };
    expect(dashResendJson.credentialId).toBe(liveCred.id);
    expect(dashResendJson.status).toBe("QUEUED");
    expect(dashResendJson.jobId).toMatch(/^job_/);

    // Verify audit log recorded credential.email_resent
    const auditRow = await prisma.auditLog.findFirst({
      where: {
        organizationId: owner.orgId,
        action: "credential.email_resent",
        resourceId: liveCred.id,
      },
      select: { id: true, action: true },
    });
    expect(auditRow?.action).toBe("credential.email_resent");

    // V1 resend-email with Idempotency-Key replay
    const v1Resend1 = await fetch(
      `${live.baseUrl}/api/v1/credentials/${liveCred.id}/resend-email`,
      {
        method: "POST",
        headers: { ...v1Headers, "Idempotency-Key": "f041-resend-idem-1" },
        body: JSON.stringify({}),
      },
    );
    expect(v1Resend1.status).toBe(202);
    const v1Body1 = (await v1Resend1.json()) as { jobId: string };

    const v1Resend2 = await fetch(
      `${live.baseUrl}/api/v1/credentials/${liveCred.id}/resend-email`,
      {
        method: "POST",
        headers: { ...v1Headers, "Idempotency-Key": "f041-resend-idem-1" },
        body: JSON.stringify({}),
      },
    );
    expect(v1Resend2.status).toBe(202);
    expect(v1Resend2.headers.get("idempotency-replayed")).toBe("true");
    const v1Body2 = (await v1Resend2.json()) as { jobId: string };
    expect(v1Body2.jobId).toBe(v1Body1.jobId);

    // Capture rendered email HTML & text directly via sendCredentialEmail with forceResend: true
    const capturedEmails: Array<{
      to: string | string[];
      subject: string;
      text: string;
      html?: string;
    }> = [];
    const origSend = emailService.sendForOrganization.bind(emailService);
    emailService.sendForOrganization = (async (_orgId, payload) => {
      capturedEmails.push({
        to: payload.to,
        subject: payload.subject,
        text: payload.text,
        html: payload.html,
      });
      return { messageId: "msg-f041-test", provider: "console" };
    }) as typeof emailService.sendForOrganization;
    try {
      await b2bCredentialsService.sendCredentialEmail({
        organizationId: owner.orgId,
        workspaceId: owner.workspaceId,
        credentialId: liveCred.id,
        forceResend: true,
        existingJobId: dashResendJson.jobId,
      });
    } finally {
      emailService.sendForOrganization = origSend;
    }

    expect(capturedEmails).toHaveLength(1);
    const sent = capturedEmails[0]!;
    const expectedIntro = `Hi Ada Lovelace, F041 Academy awarded you Cloud Architecture Honors (code ${liveCred.publicCode})!`;
    expect(sent.html).toContain(expectedIntro);
    expect(sent.text).toContain(expectedIntro);
    // WCAG contrasting dark text (#0f172a) on light #FACC15 brand primary color
    expect(sent.html).toContain("background:#FACC15;color:#0f172a");

    // Mark a RECIPIENT_EMAIL job FAILED and verify POST /api/jobs/:id/retry re-queues it cleanly
    await prisma.asyncJob.update({
      where: { id: dashResendJson.jobId },
      data: { status: "FAILED", errorSummary: "Simulated SMTP transient failure" },
    });
    const retryRes = await fetch(`${live.baseUrl}/api/jobs/${dashResendJson.jobId}/retry`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({}),
    });
    expect(retryRes.status).toBe(202);

    // 409 EMAIL_SUPPRESSED when recipient address is suppressed
    await emailSuppressionRepo.upsertSuppression({
      email: "ada-f041@example.edu",
      reason: "HARD_BOUNCE",
      provider: "resend",
    });
    const suppressedRes = await fetch(
      `${live.baseUrl}/api/credentials/${liveCred.id}/resend-email`,
      { method: "POST", headers: dashHeaders, body: JSON.stringify({}) },
    );
    expect(suppressedRes.status).toBe(409);
    const suppressedJson = (await suppressedRes.json()) as { code?: string };
    expect(suppressedJson.code).toBe("EMAIL_SUPPRESSED");

    // 409 CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL for isTest, NOT_YET_VALID, SUSPENDED, and REVOKED
    const testCredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Sandbox User",
        recipientEmail: "sandbox-f041@example.edu",
        isTest: true,
        sendRecipientEmail: false,
      }),
    });
    expect(testCredRes.status).toBe(201);
    const testCred = (await testCredRes.json()) as { id: string };
    const testResend = await fetch(`${live.baseUrl}/api/credentials/${testCred.id}/resend-email`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({}),
    });
    expect(testResend.status).toBe(409);
    expect(((await testResend.json()) as { code?: string }).code).toBe(
      "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
    );

    const futureDate = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const scheduledRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Future Earner",
        recipientEmail: "future-f041@example.edu",
        validFrom: futureDate,
        sendRecipientEmail: false,
      }),
    });
    expect(scheduledRes.status).toBe(201);
    const scheduledCred = (await scheduledRes.json()) as { id: string };
    const scheduledResend = await fetch(
      `${live.baseUrl}/api/credentials/${scheduledCred.id}/resend-email`,
      { method: "POST", headers: dashHeaders, body: JSON.stringify({}) },
    );
    expect(scheduledResend.status).toBe(409);
    expect(((await scheduledResend.json()) as { code?: string }).code).toBe(
      "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
    );

    // Suspend & Revoke live credentials -> both return 409 CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL
    const suspCredRes = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        achievementId: ach.id,
        recipientName: "Suspended Earner",
        recipientEmail: "suspended-f041@example.edu",
        statusMode: "REVOCATION_AND_SUSPENSION",
        sendRecipientEmail: false,
      }),
    });
    expect(suspCredRes.status).toBe(201);
    const suspCred = (await suspCredRes.json()) as { id: string };
    const suspAction = await fetch(`${live.baseUrl}/api/credentials/${suspCred.id}/suspend`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({ reason: "Pending audit" }),
    });
    expect(suspAction.status).toBe(200);
    const suspResend = await fetch(`${live.baseUrl}/api/credentials/${suspCred.id}/resend-email`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({}),
    });
    expect(suspResend.status).toBe(409);
    expect(((await suspResend.json()) as { code?: string }).code).toBe(
      "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
    );

    const revAction = await fetch(`${live.baseUrl}/api/credentials/${suspCred.id}/revoke`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({ reason: "Revoked in F041 test" }),
    });
    expect(revAction.status).toBe(200);
    const revResend = await fetch(`${live.baseUrl}/api/credentials/${suspCred.id}/resend-email`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({}),
    });
    expect(revResend.status).toBe(409);
    expect(((await revResend.json()) as { code?: string }).code).toBe(
      "CREDENTIAL_NOT_ELIGIBLE_FOR_EMAIL",
    );
  });

  it("enforces AC-2 & AC-3: overlay asset upload (PNG & SVG) + public serving headers + security rejections, non-destructive draft preview with tenant isolation, and quickIssueSelf badge reuse", async () => {
    const owner = await bootstrapOwner("f041-studio@acme.edu", "f041-studio");
    const otherOwner = await bootstrapOwner("f041-other@other.edu", "f041-other");
    const dashHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.token}`,
      "x-credify-org": owner.orgId,
      "x-credify-workspace": owner.workspaceId,
    };
    const v1Headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${owner.apiKey}`,
    };

    // 1. Upload valid PNG overlay asset via dashboard endpoint
    const uploadPngRes = await fetch(`${live.baseUrl}/api/designs/assets`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        fileName: "dean-seal.png",
        mimeType: "image/png",
        dataBase64: TINY_PNG_BASE64,
      }),
    });
    expect(uploadPngRes.status).toBe(201);
    const uploadedPng = (await uploadPngRes.json()) as {
      storageKey: string;
      contentType: string;
      sizeBytes: number;
      url: string;
    };
    expect(uploadedPng.storageKey).toMatch(
      new RegExp(`^public/designs/${owner.orgId}/assets/[0-9a-f-]+\\.png$`),
    );
    expect(uploadedPng.contentType).toBe("image/png");
    expect(uploadedPng.sizeBytes).toBeGreaterThan(0);

    // 2. Fetch uploaded asset via public endpoint & verify security + immutable cache headers
    const getAssetRes = await fetch(`${live.baseUrl}${uploadedPng.url}`);
    expect(getAssetRes.status).toBe(200);
    expect(getAssetRes.headers.get("content-type")).toBe("image/png");
    expect(getAssetRes.headers.get("cache-control")).toContain("immutable");
    expect(getAssetRes.headers.get("x-content-type-options")).toBe("nosniff");
    expect(getAssetRes.headers.get("cross-origin-resource-policy")).toBe("cross-origin");
    expect(getAssetRes.headers.get("content-security-policy")).toContain("sandbox");

    // Path traversal / invalid filename rejected with 404
    const badAssetRes = await fetch(
      `${live.baseUrl}/api/public/designs/assets/${owner.orgId}/not-a-uuid.png`,
    );
    expect(badAssetRes.status).toBe(404);

    // 3. Reject invalid PNG magic bytes and unsafe SVG (<script> & external <image href>)
    const badMagic = await fetch(`${live.baseUrl}/api/v1/designs/assets`, {
      method: "POST",
      headers: v1Headers,
      body: JSON.stringify({
        mimeType: "image/png",
        dataBase64: Buffer.from("not actually a png").toString("base64"),
      }),
    });
    expect(badMagic.status).toBe(400);

    const xssSvg = await fetch(`${live.baseUrl}/api/designs/assets`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        mimeType: "image/svg+xml",
        dataBase64: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`,
        ).toString("base64"),
      }),
    });
    expect(xssSvg.status).toBe(400);

    const ssrfSvg = await fetch(`${live.baseUrl}/api/designs/assets`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        mimeType: "image/svg+xml",
        dataBase64: Buffer.from(
          `<svg xmlns="http://www.w3.org/2000/svg"><image href="http://169.254.169.254/latest/meta-data/" /></svg>`,
        ).toString("base64"),
      }),
    });
    expect(ssrfSvg.status).toBe(400);

    // 4. Create a BADGE design and verify non-destructive draft preview + cross-tenant storageKey block
    const createBadgeRes = await fetch(`${live.baseUrl}/api/designs`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        name: "Original Badge Title",
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        transparentBg: true,
        starterKey: "badge_academic_seal",
        tintMode: "ORG_BRAND",
        elements: [],
      }),
    });
    expect(createBadgeRes.status).toBe(201);
    const badgeDesign = (await createBadgeRes.json()) as { id: string; name: string };

    // Non-destructive draft preview with NotoSerif + uploaded image layer
    const previewRes = await fetch(`${live.baseUrl}/api/designs/${badgeDesign.id}/preview`, {
      method: "POST",
      headers: dashHeaders,
      body: JSON.stringify({
        format: "png",
        draft: {
          name: "Unsaved Draft Title",
          elements: [
            {
              id: "t_serif",
              type: "text",
              binding: "{{recipient_name}} · {{public_code}}",
              x: 80,
              y: 420,
              width: 440,
              height: 60,
              fontFamily: "NotoSerif",
              minFontSize: 16,
              maxFontSize: 32,
              fontWeight: 700,
              color: "#0F172A",
              align: "center",
              maxLines: 1,
            },
            {
              id: "img_seal",
              type: "image",
              storageKey: uploadedPng.storageKey,
              x: 40,
              y: 40,
              width: 100,
              height: 100,
              objectFit: "contain",
            },
          ],
        },
      }),
    });
    expect(previewRes.status).toBe(200);
    const previewJson = (await previewRes.json()) as { contentType: string; dataUrlOrSvg: string };
    expect(previewJson.contentType).toBe("image/png");
    expect(previewJson.dataUrlOrSvg.startsWith("data:image/png;base64,")).toBe(true);

    // Persisted DB design MUST NOT be mutated by draft preview
    const persistedAfterPreview = await prisma.designTemplate.findUnique({
      where: { id: badgeDesign.id },
      select: { name: true, elementsJson: true },
    });
    expect(persistedAfterPreview?.name).toBe("Original Badge Title");
    expect(persistedAfterPreview?.elementsJson).toEqual([]);

    // Cross-tenant storageKey inside draft.elements MUST be rejected (400)
    const crossTenantPreview = await fetch(
      `${live.baseUrl}/api/designs/${badgeDesign.id}/preview`,
      {
        method: "POST",
        headers: dashHeaders,
        body: JSON.stringify({
          format: "png",
          draft: {
            elements: [
              {
                id: "img_evil",
                type: "image",
                storageKey: `public/designs/${otherOwner.orgId}/assets/123e4567-e89b-12d3-a456-426614174000.png`,
                x: 40,
                y: 40,
                width: 100,
                height: 100,
              },
            ],
          },
        }),
      },
    );
    expect(crossTenantPreview.status).toBe(400);

    // 5. AC-3: quickIssueSelf reuses existing BADGE design instead of creating a Starter Certificate
    const quickRes = await fetch(
      `${live.baseUrl}/api/workspaces/current/activation/quick-issue-self`,
      {
        method: "POST",
        headers: dashHeaders,
        body: JSON.stringify({}),
      },
    );
    expect(quickRes.status).toBe(201);
    const allDesigns = await prisma.designTemplate.findMany({
      where: { organizationId: owner.orgId, workspaceId: owner.workspaceId, deletedAt: null },
      select: { id: true, kind: true, name: true },
    });
    expect(allDesigns).toHaveLength(1);
    expect(allDesigns[0]!.id).toBe(badgeDesign.id);
    expect(allDesigns[0]!.kind).toBe("BADGE");
  });
});
