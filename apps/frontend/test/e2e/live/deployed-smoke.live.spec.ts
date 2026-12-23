import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { CertifierCompatClient, CredifyClient } from "@credify/sdk";
import {
  isExpectedUnauthConsoleError,
  resolveAndValidateLiveTarget,
  type LiveTargetConfig,
} from "./live-safety.util";
import { validateLiveCredentialBundleWith1EdTech } from "./obv3-external-validator.util";

interface CleanupState {
  cookie: string;
  orgId: string;
  workspaceId: string;
  apiKeyIds: string[];
  webhookIds: string[];
  achievementIds: string[];
  designIds: string[];
  activeCredentialIds: string[];
}

function extractCookieHeader(headers: Record<string, string>, setCookies: string[]): string {
  const fromArray = setCookies
    .map((entry) => entry.split(";")[0]?.trim())
    .filter((v): v is string => Boolean(v));
  if (fromArray.length > 0) return fromArray.join("; ");
  const raw = headers["set-cookie"] ?? "";
  return raw
    .split(/,(?=\s*[A-Za-z0-9_-]+=)/)
    .map((part) => part.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

test.describe("F024 Pillar 1 — Deployed-Environment 12-Journey Live E2E Suite", () => {
  let target: LiveTargetConfig;
  let cleanup: CleanupState | null = null;

  test.beforeAll(() => {
    target = resolveAndValidateLiveTarget(process.env);
  });

  test.afterAll(async ({ request }) => {
    if (!cleanup) return;
    const baseHeaders = {
      Cookie: cleanup.cookie,
      "x-credify-org": cleanup.orgId,
      "x-credify-workspace": cleanup.workspaceId,
    };

    // Deterministic API-only teardown (Law #5: revoke active synthetic credentials, delete achievements/designs/webhooks, revoke keys)
    for (const keyId of cleanup.apiKeyIds) {
      await request
        .delete(`${target.apiBaseUrl}/api-keys/${encodeURIComponent(keyId)}`, {
          headers: baseHeaders,
        })
        .catch(() => undefined);
    }
    for (const webhookId of cleanup.webhookIds) {
      await request
        .delete(`${target.apiBaseUrl}/webhooks/${encodeURIComponent(webhookId)}`, {
          headers: baseHeaders,
        })
        .catch(() => undefined);
    }
    for (const achievementId of cleanup.achievementIds) {
      await request
        .delete(`${target.apiBaseUrl}/achievements/${encodeURIComponent(achievementId)}`, {
          headers: baseHeaders,
        })
        .catch(() => undefined);
    }
    for (const designId of cleanup.designIds) {
      await request
        .delete(`${target.apiBaseUrl}/designs/${encodeURIComponent(designId)}`, {
          headers: baseHeaders,
        })
        .catch(() => undefined);
    }
    for (const credId of cleanup.activeCredentialIds) {
      await request
        .post(`${target.apiBaseUrl}/credentials/${encodeURIComponent(credId)}/revoke`, {
          headers: { ...baseHeaders, "Content-Type": "application/json" },
          data: { reason: "Synthetic live QA post-run teardown" },
        })
        .catch(() => undefined);
    }
  });

  test("executes all 12 deployed-environment verification journeys with zero console/pageerror/5xx", async ({
    page,
    request,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const unexpected5xx: string[] = [];

    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const text = msg.text();
        const url = msg.location().url ?? "";
        if (!isExpectedUnauthConsoleError(text, url)) {
          consoleErrors.push(`${text}${url ? ` (${url})` : ""}`);
        }
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });
    page.on("response", (res) => {
      if (res.status() >= 500) {
        unexpected5xx.push(`${res.status()} ${res.url()}`);
      }
    });

    // Journey 1: Health & Readiness probes + Defense-in-Depth Security Headers
    const liveProbe = await request.get(`${target.apiBaseUrl}/health/live`);
    expect(liveProbe.status()).toBe(200);
    expect(liveProbe.headers()["x-content-type-options"]).toBe("nosniff");
    expect(liveProbe.headers()["x-powered-by"]).toBeUndefined();

    const readyProbe = await request.get(`${target.apiBaseUrl}/health/ready`);
    expect(readyProbe.status()).toBe(200);

    const feHealth = await request.get(`${target.frontendUrl}/api/health`);
    expect(feHealth.status()).toBe(200);

    // Journey 2: Auth Register/Login + Org Setup + Cross-Tenant Negative Probe
    const suffix = `${Date.now()}-${randomBytes(3).toString("hex")}`;
    const preEmail = process.env.LIVE_QA_EMAIL?.trim();
    const prePassword = process.env.LIVE_QA_PASSWORD?.trim();
    const syntheticEmail = preEmail || `qa-synthetic-${suffix}@credify.test`;
    const syntheticPassword = prePassword || `QaLive!${randomBytes(12).toString("base64url")}`;
    const orgSlug = `qa-synthetic-${suffix}`.slice(0, 50);

    let authCookie: string;
    if (preEmail && prePassword) {
      const loginRes = await request.post(`${target.apiBaseUrl}/auth/login`, {
        data: { email: preEmail, password: prePassword },
      });
      expect(loginRes.status()).toBe(200);
      authCookie = extractCookieHeader(
        loginRes.headers(),
        loginRes
          .headersArray()
          .filter((h) => h.name.toLowerCase() === "set-cookie")
          .map((h) => h.value),
      );
    } else {
      const regRes = await request.post(`${target.apiBaseUrl}/auth/register`, {
        data: {
          email: syntheticEmail,
          password: syntheticPassword,
          name: `Live QA ${suffix}`,
        },
      });
      expect(regRes.status()).toBe(201);
      authCookie = extractCookieHeader(
        regRes.headers(),
        regRes
          .headersArray()
          .filter((h) => h.name.toLowerCase() === "set-cookie")
          .map((h) => h.value),
      );
    }

    const orgRes = await request.post(`${target.apiBaseUrl}/orgs`, {
      headers: { Cookie: authCookie },
      data: { name: `QA Live Org ${suffix}`, slug: orgSlug },
    });
    expect(orgRes.status()).toBe(201);
    const orgPayload = (await orgRes.json()) as {
      organization: { id: string; slug: string };
      defaultWorkspace: { id: string };
    };
    const orgId = orgPayload.organization.id;
    const workspaceId = orgPayload.defaultWorkspace.id;

    cleanup = {
      cookie: authCookie,
      orgId,
      workspaceId,
      apiKeyIds: [],
      webhookIds: [],
      achievementIds: [],
      designIds: [],
      activeCredentialIds: [],
    };

    const tenantHeaders = {
      Cookie: authCookie,
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
    };

    // Negative cross-tenant isolation probe (unknown prefixed org ID must return 403/404)
    const crossTenantProbe = await request.get(`${target.apiBaseUrl}/orgs/current`, {
      headers: {
        Cookie: authCookie,
        "x-credify-org": "org_00000000000000000000000099",
      },
    });
    expect([403, 404]).toContain(crossTenantProbe.status());

    // Journey 3: Signing Key & did:web Ed25519 Resolution
    const rotateRes = await request.post(`${target.apiBaseUrl}/orgs/current/keys/rotate`, {
      headers: { Cookie: authCookie, "x-credify-org": orgId },
      data: {},
    });
    expect(rotateRes.status()).toBe(201);

    const didDocRes = await request.get(
      `${target.apiOrigin}/orgs/${encodeURIComponent(orgId)}/did.json`,
    );
    expect(didDocRes.status()).toBe(200);
    const didDoc = (await didDocRes.json()) as { verificationMethod?: unknown[] };
    expect(Array.isArray(didDoc.verificationMethod)).toBe(true);
    expect(didDoc.verificationMethod!.length).toBeGreaterThanOrEqual(1);

    // Journey 4: Certificate Design + Badge Design + Paired Achievement + Deterministic Preview Render
    const certDesignRes = await request.post(`${target.apiBaseUrl}/designs`, {
      headers: tenantHeaders,
      data: {
        name: `Live QA Cert ${suffix}`,
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        starterKey: "cert_classic_academic",
        tintMode: "ORG_BRAND",
      },
    });
    expect(certDesignRes.status()).toBe(201);
    const certDesign = (await certDesignRes.json()) as { id: string };
    cleanup.designIds.push(certDesign.id);

    const badgeDesignRes = await request.post(`${target.apiBaseUrl}/designs`, {
      headers: tenantHeaders,
      data: {
        name: `Live QA Badge ${suffix}`,
        kind: "BADGE",
        preset: "BADGE_SQUARE",
        transparentBg: true,
        starterKey: "badge_tech_hex",
        tintMode: "ORG_BRAND",
      },
    });
    expect(badgeDesignRes.status()).toBe(201);
    const badgeDesign = (await badgeDesignRes.json()) as { id: string };
    cleanup.designIds.push(badgeDesign.id);

    const previewRes = await request.post(`${target.apiBaseUrl}/designs/${certDesign.id}/preview`, {
      headers: tenantHeaders,
      data: { format: "svg", sampleData: { recipientName: "Live QA Preview" } },
    });
    expect(previewRes.status()).toBe(200);
    const previewBody = (await previewRes.json()) as {
      contentType: string;
      dataUrlOrSvg: string;
    };
    expect(previewBody.contentType).toContain("svg");
    expect(previewBody.dataUrlOrSvg.length).toBeGreaterThan(50);

    const achRes = await request.post(`${target.apiBaseUrl}/achievements`, {
      headers: tenantHeaders,
      data: {
        name: "Live QA Verification Honors",
        description: "Automated deployed-environment smoke credential.",
        certificateDesignId: certDesign.id,
        badgeDesignId: badgeDesign.id,
      },
    });
    expect(achRes.status()).toBe(201);
    const achievement = (await achRes.json()) as { id: string };
    cleanup.achievementIds.push(achievement.id);

    // Journey 5: Active Non-Test Credential Issuance (via /v1/credentials to trigger Temporal baking) ->
    // Public /c/[id] SSR + OG + External 1EdTech vc.1ed.tech 4-target validation + Google Wallet check BEFORE revocation
    const activeRecipientEmail = `qa-recipient-${suffix}@credify.test`;
    const issueRes = await request.post(`${target.apiBaseUrl}/v1/credentials`, {
      headers: tenantHeaders,
      data: {
        achievementId: achievement.id,
        isTest: false,
        sendRecipientEmail: false,
        recipientName: "Live QA Recipient",
        recipientEmail: activeRecipientEmail,
      },
    });
    expect(issueRes.status()).toBe(201);
    const activeCred = (await issueRes.json()) as {
      id: string;
      signedPayloadJson: Record<string, unknown>;
    };
    cleanup.activeCredentialIds.push(activeCred.id);

    // Public SSR portal page & OpenGraph tags
    await page.goto(`${target.frontendUrl}/c/${activeCred.id}`);
    await expect(page.getByText("Live QA Verification Honors").first()).toBeVisible();
    const ogTitle = await page.locator('meta[property="og:title"]').getAttribute("content");
    expect(ogTitle).toBeTruthy();

    // Official 1EdTech vc.1ed.tech (OB30Inspector) 4-target conformance gate BEFORE revocation (F025 §4.6)
    if (process.env.OBV3_EXTERNAL_VALIDATOR_ENABLED !== "false") {
      const credentialApiUrl = `${target.apiBaseUrl}/public/credentials/${encodeURIComponent(activeCred.id)}`;
      const deadline = Date.now() + 30_000;
      let pngBytes: Buffer | null = null;
      let svgBytes: Buffer | null = null;
      while (Date.now() < deadline && (!pngBytes || !svgBytes)) {
        if (!pngBytes) {
          const pngRes = await request.get(
            `${credentialApiUrl}/download?artifact=certificate&format=png`,
          );
          if (pngRes.status() === 200) {
            pngBytes = await pngRes.body();
          }
        }
        if (!svgBytes) {
          const svgRes = await request.get(
            `${credentialApiUrl}/download?artifact=certificate&format=svg`,
          );
          if (svgRes.status() === 200) {
            svgBytes = await svgRes.body();
          }
        }
        if (!pngBytes || !svgBytes) {
          await new Promise((resolve) => setTimeout(resolve, 1_500));
        }
      }
      expect(pngBytes, "Baked PNG artifact should render within 30s").not.toBeNull();
      expect(svgBytes, "Baked SVG artifact should render within 30s").not.toBeNull();

      const jsonLdRes = await request.get(`${credentialApiUrl}?format=jsonld&download=1`);
      expect(jsonLdRes.status()).toBe(200);
      const jsonLdBytes = await jsonLdRes.body();

      const bundleValidation = await validateLiveCredentialBundleWith1EdTech({
        credentialApiUrl,
        jsonLdBytes,
        pngBytes: pngBytes!,
        svgBytes: svgBytes!,
      });

      if (bundleValidation.unavailable) {
        const message = `External 1EdTech vc.1ed.tech validator unreachable: ${bundleValidation.unavailableReason ?? "unknown"}`;
        if (process.env.OBV3_EXTERNAL_VALIDATOR_STRICT === "true") {
          throw new Error(message);
        }
        test.info().annotations.push({ type: "warning", description: message });
      } else {
        for (const t of bundleValidation.targets) {
          expect(
            t.valid,
            `1EdTech OB30Inspector failed on ${t.label} (outcome=${t.outcome}, fatals=${t.fatals}, errors=${t.errors}, warnings=${t.warnings}, exceptions=${t.exceptions}): ${t.issues.join(" | ")}`,
          ).toBe(true);
        }
      }
    }

    // Google Wallet check on active non-test credential prior to revocation (graceful 404 skip if unconfigured)
    const googleWalletRes = await request.get(
      `${target.apiBaseUrl}/public/credentials/${activeCred.id}/wallet/google`,
      { maxRedirects: 0 },
    );
    expect([302, 404]).toContain(googleWalletRes.status());
    if (googleWalletRes.status() === 302) {
      expect(googleWalletRes.headers()["location"]).toContain("https://pay.google.com/gp/v/save/");
    }

    // Journey 6: Live PATCH Revision Bump -> Bitstring Status List Revocation -> Public POST /api/verify REVOKED
    const patchRes = await request.patch(`${target.apiBaseUrl}/credentials/${activeCred.id}`, {
      headers: tenantHeaders,
      data: { recipientName: "Live QA Recipient Patched" },
    });
    expect(patchRes.status()).toBe(200);
    const patchedCred = (await patchRes.json()) as {
      revision: number;
      signedPayloadJson: Record<string, unknown>;
    };
    expect(patchedCred.revision).toBe(2);

    const revokeRes = await request.post(
      `${target.apiBaseUrl}/credentials/${activeCred.id}/revoke`,
      {
        headers: tenantHeaders,
        data: { reason: "Live QA Revocation Journey" },
      },
    );
    expect(revokeRes.status()).toBe(200);
    cleanup.activeCredentialIds = cleanup.activeCredentialIds.filter((id) => id !== activeCred.id);

    const verifyRevokedRes = await request.post(`${target.apiBaseUrl}/verify`, {
      data: { credential: patchedCred.signedPayloadJson },
    });
    expect(verifyRevokedRes.status()).toBe(200);
    const verifyRevoked = (await verifyRevokedRes.json()) as { valid: boolean; status: string };
    expect(verifyRevoked.valid).toBe(false);
    expect(verifyRevoked.status).toBe("REVOKED");

    // Journey 7: Fuzzy CSV Roster Preflight -> Batch Dispatch -> /jobs Activity Center
    const csvText = [
      "Full Name,Email Address,Course Title,Description",
      `Roster Learner One,roster1-${suffix}@credify.test,Live QA Roster Cert,Issued via fuzzy CSV preflight`,
    ].join("\n");
    const preflightRes = await request.post(`${target.apiBaseUrl}/v1/rosters/preflight`, {
      headers: tenantHeaders,
      data: {
        fileName: "live-qa-roster.csv",
        csvText,
        achievementId: achievement.id,
        isTest: true,
      },
    });
    expect(preflightRes.status()).toBe(201);
    const preflight = (await preflightRes.json()) as { id: string };

    const dispatchRes = await request.post(
      `${target.apiBaseUrl}/v1/rosters/${preflight.id}/dispatch`,
      {
        headers: { ...tenantHeaders, "Idempotency-Key": `live-roster-${suffix}` },
        data: { sendRecipientEmail: false },
      },
    );
    expect(dispatchRes.status()).toBe(202);

    const jobsListRes = await request.get(`${target.apiBaseUrl}/jobs?limit=10`, {
      headers: tenantHeaders,
    });
    expect(jobsListRes.status()).toBe(200);
    const jobsPayload = (await jobsListRes.json()) as { items: Array<{ type: string }> };
    expect(jobsPayload.items.some((j) => j.type === "BATCH_ISSUANCE")).toBe(true);

    // Journey 8: B2B /api/v1/* Idempotency + MIT @credify/sdk CredifyClient & CertifierCompatClient
    const apiKeyRes = await request.post(`${target.apiBaseUrl}/api-keys`, {
      headers: tenantHeaders,
      data: {
        name: `Live QA SDK Key ${suffix}`,
        mode: "TEST",
        scopes: [
          "credentials:read",
          "credentials:write",
          "credentials:revoke",
          "designs:read",
          "achievements:read",
          "jobs:read",
          "webhooks:read",
          "webhooks:manage",
        ],
      },
    });
    expect(apiKeyRes.status()).toBe(201);
    const createdKey = (await apiKeyRes.json()) as { rawKey: string; apiKey: { id: string } };
    cleanup.apiKeyIds.push(createdKey.apiKey.id);

    const sdkClient = new CredifyClient({
      apiKey: createdKey.rawKey,
      baseUrl: `${target.apiBaseUrl}/v1`,
    });

    const dryRun = await sdkClient.credentials.dryRun({
      recipientName: "SDK DryRun Learner",
      recipientEmail: `sdk-dry-${suffix}@credify.test`,
      achievementId: achievement.id,
      isTest: true,
    });
    expect(dryRun.dryRun).toBe(true);
    expect(dryRun.valid).toBe(true);

    const idemKey = `live-sdk-idem-${suffix}`;
    const sdkIssued1 = await sdkClient.credentials.issue(
      {
        recipientName: "SDK Live Learner",
        recipientEmail: `sdk-live-${suffix}@credify.test`,
        achievementId: achievement.id,
        isTest: true,
        sendRecipientEmail: false,
      },
      { idempotencyKey: idemKey },
    );
    const sdkIssued2 = await sdkClient.credentials.issue(
      {
        recipientName: "SDK Live Learner",
        recipientEmail: `sdk-live-${suffix}@credify.test`,
        achievementId: achievement.id,
        isTest: true,
        sendRecipientEmail: false,
      },
      { idempotencyKey: idemKey },
    );
    expect(sdkIssued2.id).toBe(sdkIssued1.id);

    const compat = new CertifierCompatClient({
      apiKey: createdKey.rawKey,
      baseUrl: `${target.apiBaseUrl}/v1`,
      defaultAchievementId: achievement.id,
      defaultDesignId: certDesign.id,
    });
    const designs = await compat.designs.list();
    expect(designs.items.some((d) => d.id === certDesign.id)).toBe(true);

    // Journey 9: Outbound Webhook Lifecycle
    const echoUrl = process.env.LIVE_WEBHOOK_ECHO_URL?.trim();
    if (echoUrl) {
      const whCreate = await sdkClient.webhooks.createEndpoint({
        url: echoUrl,
        events: ["credential.issued"],
      });
      cleanup.webhookIds.push(whCreate.endpoint.id);
      expect(whCreate.secret).toMatch(/^cred_whs_/);
    } else {
      const whList = await sdkClient.webhooks.listEndpoints();
      expect(Array.isArray(whList.items)).toBe(true);
    }

    // Journey 10: MCP OAuth 2.1 Discovery + Streamable HTTP Tool Execution (get_workspace_context, list_jobs)
    const mcpMetaRes = await request.get(
      `${target.apiOrigin}/.well-known/oauth-protected-resource`,
    );
    expect(mcpMetaRes.status()).toBe(200);
    const mcpMeta = (await mcpMetaRes.json()) as { scopes_supported: string[] };
    expect(mcpMeta.scopes_supported).not.toContain("audit:read");

    const mcpToolRes = await request.post(`${target.apiBaseUrl}/mcp`, {
      headers: {
        Authorization: `Bearer ${createdKey.rawKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "get_workspace_context", arguments: {} },
      },
    });
    expect(mcpToolRes.status()).toBe(200);

    const mcpJobsRes = await request.post(`${target.apiBaseUrl}/mcp`, {
      headers: {
        Authorization: `Bearer ${createdKey.rawKey}`,
        Accept: "application/json, text/event-stream",
        "Content-Type": "application/json",
      },
      data: {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "list_jobs", arguments: { limit: 5 } },
      },
    });
    expect(mcpJobsRes.status()).toBe(200);

    // Journey 11: Public /verify & /backpack + Magic-Link Anti-Enumeration + Nonexistent Profile 404
    await page.goto(`${target.frontendUrl}/verify`);
    await expect(page.getByRole("heading").first()).toBeVisible();

    await page.goto(`${target.frontendUrl}/backpack`);
    await expect(page.getByRole("heading").first()).toBeVisible();

    const magicLinkRes = await request.post(`${target.apiBaseUrl}/learner/auth/magic-link`, {
      data: { email: `nonexistent-${suffix}@credify.test` },
    });
    expect(magicLinkRes.status()).toBe(200);

    const missingProfileRes = await request.get(
      `${target.apiBaseUrl}/public/profiles/nonexistent-${suffix}`,
    );
    expect(missingProfileRes.status()).toBe(404);

    const publicUsername = process.env.LIVE_QA_PUBLIC_USERNAME?.trim();
    if (publicUsername) {
      await page.goto(`${target.frontendUrl}/p/${encodeURIComponent(publicUsername)}`);
      await expect(page.getByRole("heading").first()).toBeVisible();
    }

    // Journey 12: Admin Audit Trail + Encrypted GDPR DSAR Export & Download (F023)
    const auditListRes = await request.get(
      `${target.apiBaseUrl}/orgs/current/audit-logs?limit=25`,
      {
        headers: { Cookie: authCookie, "x-credify-org": orgId },
      },
    );
    expect(auditListRes.status()).toBe(200);
    const auditList = (await auditListRes.json()) as { items: Array<{ action: string }> };
    expect(auditList.items.some((entry) => entry.action === "credential.revoked")).toBe(true);

    const dsarExportRes = await request.post(
      `${target.apiBaseUrl}/orgs/current/privacy/dsar/export`,
      {
        headers: { Cookie: authCookie, "x-credify-org": orgId },
        data: { email: activeRecipientEmail },
      },
    );
    expect(dsarExportRes.status()).toBe(201);
    const dsarRecord = (await dsarExportRes.json()) as {
      id: string;
      hasDownloadableExport: boolean;
    };
    expect(dsarRecord.hasDownloadableExport).toBe(true);

    const dsarDownloadRes = await request.get(
      `${target.apiBaseUrl}/orgs/current/privacy/dsar/${dsarRecord.id}/download`,
      {
        headers: { Cookie: authCookie, "x-credify-org": orgId },
      },
    );
    expect(dsarDownloadRes.status()).toBe(200);
    expect(dsarDownloadRes.headers()["cache-control"]).toContain("no-store");
    const dsarJson = (await dsarDownloadRes.json()) as { subjectEmail: string };
    expect(dsarJson.subjectEmail).toBe(activeRecipientEmail);

    expect(consoleErrors, `Unexpected browser console errors: ${consoleErrors.join("; ")}`).toEqual(
      [],
    );
    expect(pageErrors, `Unexpected uncaught page errors: ${pageErrors.join("; ")}`).toEqual([]);
    expect(unexpected5xx, `Unexpected HTTP 5xx responses: ${unexpected5xx.join("; ")}`).toEqual([]);
  });
});
