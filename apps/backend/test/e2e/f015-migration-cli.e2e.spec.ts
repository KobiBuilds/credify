import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { crc32 } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  B2bCredentialsService,
  PrismaService,
  TemporalClientService,
  WebhooksService,
} from "@credify/server";
import { runDesignPreview, runDesignPush, runMigrateCommand } from "@credify/cli";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function buildStoredZipBuffer(entries: Record<string, Buffer>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const [name, data] of Object.entries(entries)) {
    const nameBuf = Buffer.from(name, "utf8");
    const crc = crc32(data) >>> 0;

    const local = Buffer.alloc(30 + nameBuf.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8); // store
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);

    const central = Buffer.alloc(46 + nameBuf.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    nameBuf.copy(central, 46);

    localParts.push(local, data);
    centralParts.push(central);
    offset += local.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(entries).length, 8);
  eocd.writeUInt16LE(Object.keys(entries).length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe("F015 Live E2E: Migration CLI, Historical/Pre-Revoked Import, Cloud Quota Re-Run & 5-Format Redirects", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let b2bService: B2bCredentialsService;
  let temporalClient: TemporalClientService;
  let webhooksService: WebhooksService;
  const originalEnv = { ...process.env };
  const tempDirs: string[] = [];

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

  async function bootstrapWorkspace(): Promise<{
    token: string;
    orgId: string;
    workspaceId: string;
    apiKey: string;
  }> {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Migration Admin",
        email: "mig-admin@acme.edu",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "mig-admin@acme.edu");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Migration Univ", slug: "migration-univ" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };

    const keyRes = await fetch(`${live.baseUrl}/api/api-keys`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
        "x-credify-org": orgBody.organization.id,
        "x-credify-workspace": orgBody.defaultWorkspace.id,
      },
      body: JSON.stringify({
        name: "Migration Full Key",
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
    const keyBody = (await keyRes.json()) as { rawKey: string };

    return {
      token: accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
      apiKey: keyBody.rawKey,
    };
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
    b2bService = live.app.get(B2bCredentialsService);
    temporalClient = live.app.get(TemporalClientService);
    webhooksService = live.app.get(WebhooksService);
  });

  afterAll(async () => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
    await live.close();
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    vi.restoreAllMocks();
    await resetDbAndRedis();
  });

  it("AC-1..AC-6: design push/preview --push-temp, Badgr ZIP + Certifier API migrations, historical OBv3 validFrom, pre-revoked Law #5 portal 200, 0 emails/webhooks, stateless Cloud 0-quota re-run & byte-identical 5-format redirects", async () => {
    const { token, orgId, workspaceId, apiKey } = await bootstrapWorkspace();
    const dir = mkdtempSync(path.join(os.tmpdir(), "credify-f015-e2e-"));
    tempDirs.push(dir);
    const v1BaseUrl = `${live.baseUrl}/api/v1`;

    // Track workflow/webhook calls cleanly while running the real V3 batch activities in-process
    const issuedWebhookEvents: string[] = [];
    const childWorkflowCalls: Array<{ credentialId: string; sendRecipientEmail: boolean }> = [];

    const origEnqueue = webhooksService.enqueueDeliveriesForEvent.bind(webhooksService);
    vi.spyOn(webhooksService, "enqueueDeliveriesForEvent").mockImplementation(async (params) => {
      if (params.eventType === "credential.issued" && params.eventId) {
        issuedWebhookEvents.push(params.eventId);
      }
      return origEnqueue(params);
    });

    vi.spyOn(temporalClient, "startIssueCredentialWorkflow").mockImplementation(async (input) => {
      childWorkflowCalls.push({
        credentialId: input.credentialId,
        sendRecipientEmail: Boolean(input.sendRecipientEmail),
      });
      return { workflowId: `mock-child-v1-${input.credentialId}` };
    });

    vi.spyOn(temporalClient, "startIssueBatchWorkflow").mockImplementation(async (input) => {
      void (async () => {
        const { totalCount } = await b2bService.markBatchProcessing(input.batchId);
        let processed = 0;
        let failed = 0;
        const errors: Array<{ index: number; reason: string }> = [];
        for (let offset = 0; offset < totalCount; offset += 25) {
          const slice = await b2bService.loadBatchSlice(input.itemsStorageKey, offset, 25);
          for (const item of slice) {
            try {
              const signed = await b2bService.signSingleBatchItem({
                organizationId: input.organizationId,
                workspaceId: input.workspaceId,
                batchId: input.batchId,
                achievementId: input.achievementId,
                certificateDesignId: input.certificateDesignId,
                badgeDesignId: input.badgeDesignId,
                isTest: input.isTest,
                item,
              });
              if (!signed.skipChildWorkflow) {
                childWorkflowCalls.push({
                  credentialId: signed.credentialId,
                  sendRecipientEmail: signed.sendRecipientEmail,
                });
                await webhooksService.enqueueDeliveriesForEvent({
                  organizationId: input.organizationId,
                  workspaceId: input.workspaceId,
                  isTest: input.isTest,
                  eventType: "credential.issued",
                  eventId: signed.credentialId,
                  payload: { credentialId: signed.credentialId },
                });
              }
              processed += 1;
            } catch (err) {
              failed += 1;
              errors.push({
                index: item.index,
                reason: err instanceof Error ? err.message : String(err),
              });
            }
          }
          await b2bService.recordBatchProgress(input.batchId, processed, failed);
        }
        await b2bService.finalizeBatch({
          batchId: input.batchId,
          processedCount: processed,
          failedCount: failed,
          errors,
        });
      })();
      return { workflowId: `mock-batch-v5-${input.batchId}` };
    });

    // 1. AC-1: credify design push + credify design preview --push-temp cleanup
    const tsxPath = path.join(dir, "migration-design.tsx");
    writeFileSync(
      tsxPath,
      [
        `import React from "react";`,
        `import { Certificate, AutoShrinkText, TextField } from "@credify/react-certificate";`,
        `export default function MigrationCert() {`,
        `  return (`,
        `    <Certificate name="Migration Official Cert" preset="LETTER_LANDSCAPE">`,
        `      <AutoShrinkText id="recipient" binding="{{recipient_name}}" x={120} y={240} width={960} height={80} />`,
        `      <TextField id="title" binding="{{achievement_name}}" x={120} y={360} width={960} height={60} />`,
        `    </Certificate>`,
        `  );`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const pushed = await runDesignPush({
      inputPath: tsxPath,
      apiKey,
      baseUrl: v1BaseUrl,
    });
    expect(pushed.action).toBe("created");
    expect(pushed.design.name).toBe("Migration Official Cert");

    const previewOut = path.join(dir, "preview.svg");
    const previewRes = await runDesignPreview({
      inputPath: tsxPath,
      apiKey,
      baseUrl: v1BaseUrl,
      pushTemp: true,
      format: "svg",
      outPath: previewOut,
    });
    expect(existsSync(previewOut)).toBe(true);
    expect(previewRes.preview?.contentType).toBe("image/svg+xml");

    // Verify 0 temporary designs remain in workspace
    const activeDesigns = await prisma.designTemplate.findMany({
      where: { workspaceId, deletedAt: null },
      select: { id: true, name: true },
    });
    expect(activeDesigns).toHaveLength(1);
    expect(activeDesigns[0]?.id).toBe(pushed.design.id);

    // Create an Achievement linked to the pushed Certificate Design
    const achCreateRes = await fetch(`${live.baseUrl}/api/achievements`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
        "x-credify-org": orgId,
        "x-credify-workspace": workspaceId,
      },
      body: JSON.stringify({
        name: "Migration Track",
        description: "Imported achievement",
        certificateDesignId: pushed.design.id,
      }),
    });
    expect(achCreateRes.status).toBe(201);
    const migrationAchievement = (await achCreateRes.json()) as { id: string };

    // 2. AC-2/AC-3: Badgr .zip with 2 active + 1 pre-revoked assertion (sha256$ hashed recipients)
    const salt = "badgr-e2e-salt";
    const hashEmail = (email: string) =>
      "sha256$" + createHash("sha256").update(`${email}${salt}`).digest("hex");

    const badgrZipPath = path.join(dir, "badgr.zip");
    writeFileSync(
      badgrZipPath,
      buildStoredZipBuffer({
        "badgeclasses.json": Buffer.from(
          JSON.stringify([
            {
              id: "https://badgr.com/public/badges/cls-sec",
              type: "BadgeClass",
              name: "Security Foundations",
              description: "Completed security engineering foundations",
            },
          ]),
          "utf8",
        ),
        "assertions.json": Buffer.from(
          JSON.stringify([
            {
              id: "https://badgr.com/public/assertions/asrt-active-1",
              type: "Assertion",
              badge: "https://badgr.com/public/badges/cls-sec",
              recipient: { type: "email", hashed: true, salt, identity: hashEmail("ada@acme.edu") },
              issuedOn: "2022-06-15T09:30:00Z",
            },
            {
              id: "https://badgr.com/public/assertions/asrt-active-2",
              type: "Assertion",
              badge: "https://badgr.com/public/badges/cls-sec",
              recipient: {
                type: "email",
                hashed: true,
                salt,
                identity: hashEmail("Grace.Hopper@Acme.Edu"),
              },
              issuedOn: "2022-07-20T14:00:00Z",
            },
            {
              id: "https://badgr.com/public/assertions/asrt-revoked-3",
              type: "Assertion",
              badge: "https://badgr.com/public/badges/cls-sec",
              recipient: {
                type: "email",
                hashed: true,
                salt,
                identity: hashEmail("revoked@acme.edu"),
              },
              issuedOn: "2022-08-01T10:00:00Z",
              revoked: true,
              revokedAt: "2022-09-01T10:00:00Z",
              revocationReason: "Withdrawn in legacy Badgr",
            },
          ]),
          "utf8",
        ),
      }),
    );

    const rosterPath = path.join(dir, "roster.csv");
    writeFileSync(
      rosterPath,
      [
        "name,email",
        "Ada Lovelace,ADA@ACME.EDU",
        "Grace Hopper,Grace.Hopper@Acme.Edu",
        "Revoked Earner,revoked@acme.edu",
      ].join("\n"),
      "utf8",
    );

    // Dry-run validates without writing DB rows
    const dryRunRes = await runMigrateCommand({
      source: "badgr",
      inputPath: badgrZipPath,
      rosterPath,
      apiKey,
      baseUrl: v1BaseUrl,
      achievementId: migrationAchievement.id,
      dryRun: true,
    });
    expect(dryRunRes.dryRun).toBe(true);
    expect(dryRunRes.totalAssertions).toBe(3);
    expect(dryRunRes.activeCount).toBe(2);
    expect(dryRunRes.revokedCount).toBe(1);
    expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(0);

    // Live Badgr migration
    const stateFile = path.join(dir, ".credify-migration-state.json");
    const redirectsRun1 = path.join(dir, "redirects-run-1");
    const badgrLiveRes = await runMigrateCommand({
      source: "badgr",
      inputPath: badgrZipPath,
      rosterPath,
      apiKey,
      baseUrl: v1BaseUrl,
      achievementId: migrationAchievement.id,
      stateFile,
      redirectsOutDir: redirectsRun1,
      pollIntervalMs: 50,
    });
    expect(badgrLiveRes.submittedCount).toBe(3);
    expect(badgrLiveRes.redirectCount).toBe(3);
    expect(badgrLiveRes.redirectFiles).toHaveLength(5);

    // Verify DB records: exact historical issuedAt, signed OBv3 validFrom, 0 emails, 0 webhooks for pre-revoked
    const dbCreds = await prisma.issuedCredential.findMany({
      where: { workspaceId },
      select: {
        id: true,
        externalId: true,
        status: true,
        issuedAt: true,
        revokedAt: true,
        revocationReason: true,
        deletedAt: true,
        signedPayloadJson: true,
      },
      orderBy: { externalId: "asc" },
    });
    expect(dbCreds).toHaveLength(3);

    const active1 = dbCreds.find((c) => c.externalId?.endsWith("asrt-active-1"))!;
    expect(active1.status).toBe("ACTIVE");
    expect(active1.issuedAt.toISOString()).toBe("2022-06-15T09:30:00.000Z");
    expect((active1.signedPayloadJson as { validFrom?: string }).validFrom).toBe(
      "2022-06-15T09:30:00.000Z",
    );

    const revoked3 = dbCreds.find((c) => c.externalId?.endsWith("asrt-revoked-3"))!;
    expect(revoked3.status).toBe("REVOKED");
    expect(revoked3.deletedAt).toBeNull(); // Law #5: revoked credentials are never soft-deleted
    expect(revoked3.revokedAt?.toISOString()).toBe("2022-09-01T10:00:00.000Z");
    expect(revoked3.revocationReason).toBe("Withdrawn in legacy Badgr");

    // Pre-revoked credential must NOT trigger credential.issued webhook or email workflow
    expect(issuedWebhookEvents).not.toContain(revoked3.id);
    expect(childWorkflowCalls.every((c) => c.sendRecipientEmail === false)).toBe(true);
    expect(childWorkflowCalls.some((c) => c.credentialId === revoked3.id)).toBe(false);

    // Public portal returns HTTP 200 with status: "REVOKED" and strictly omits externalId
    const revokedPortalRes = await fetch(
      `${live.baseUrl}/api/public/portal/credentials/${revoked3.id}`,
    );
    expect(revokedPortalRes.status).toBe(200);
    const revokedPortal = (await revokedPortalRes.json()) as {
      credential: Record<string, unknown>;
      verification: { status: string };
    };
    expect(revokedPortal.credential.status).toBe("REVOKED");
    expect(revokedPortal.verification.status).toBe("REVOKED");
    expect("externalId" in revokedPortal.credential).toBe(false);

    // 3. AC-4 & AC-5: Delete local state file, enable BILLING_ENABLED="true" with 0 remaining quota, re-run Badgr migration
    unlinkSync(stateFile);
    process.env.BILLING_ENABLED = "true";
    await prisma.organization.update({
      where: { id: orgId },
      data: { periodCredentialsIssued: 250 },
    });

    const redirectsRun2 = path.join(dir, "redirects-run-2");
    const rerunRes = await runMigrateCommand({
      source: "badgr",
      inputPath: badgrZipPath,
      rosterPath,
      apiKey,
      baseUrl: v1BaseUrl,
      achievementId: migrationAchievement.id,
      stateFile,
      redirectsOutDir: redirectsRun2,
      pollIntervalMs: 50,
    });
    expect(rerunRes.hydratedExistingCount).toBe(3);
    expect(rerunRes.submittedCount).toBe(0);
    expect(rerunRes.redirectCount).toBe(3);
    expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(3);

    // Byte-identical 5-format redirect maps across runs!
    for (const fileName of [
      "redirects.nginx.conf",
      "redirects.Caddyfile",
      "_redirects",
      "vercel.json",
      "redirects.csv",
    ]) {
      expect(readFileSync(path.join(redirectsRun2, fileName), "utf8")).toBe(
        readFileSync(path.join(redirectsRun1, fileName), "utf8"),
      );
    }

    // Also test direct POST /api/v1/credentials deduplication under 0 remaining Cloud quota -> 200 + X-Credify-External-Deduplicated: true
    const directDedup = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "dedup-1",
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@acme.edu",
        achievementName: "Security Foundations",
        achievementDescription: "Completed security engineering foundations",
        externalId: "badgr:https://badgr.com/public/assertions/asrt-active-1",
        issuedAt: "2022-06-15T09:30:00Z",
      }),
    });
    expect(directDedup.status).toBe(200);
    expect(directDedup.headers.get("x-credify-external-deduplicated")).toBe("true");

    // Replaying same Idempotency-Key preserves 200 status (not 201!)
    const directDedupReplay = await fetch(`${live.baseUrl}/api/v1/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
        "Idempotency-Key": "dedup-1",
      },
      body: JSON.stringify({
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@acme.edu",
        achievementName: "Security Foundations",
        achievementDescription: "Completed security engineering foundations",
        externalId: "badgr:https://badgr.com/public/assertions/asrt-active-1",
        issuedAt: "2022-06-15T09:30:00Z",
      }),
    });
    expect(directDedupReplay.status).toBe(200);
    expect(directDedupReplay.headers.get("idempotency-replayed")).toBe("true");

    // 4. AC-3: Live mock Certifier API migration (--from-api)
    process.env.BILLING_ENABLED = "false";
    const mockCertifier = http.createServer((_req, res) => {
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({
          data: [
            {
              id: "certifier-live-1",
              group: {
                name: "Certifier Imported Track",
                description: "Imported via Certifier API",
              },
              recipient: { name: "Dorothy Vaughan", email: "dorothy@acme.edu" },
              issueDate: "2023-11-11",
              status: "issued",
              publicUrl: "https://credsverse.com/credentials/certifier-live-1",
            },
          ],
          pagination: { next: null, hasMore: false },
        }),
      );
    });

    await new Promise<void>((resolve) => mockCertifier.listen(0, "127.0.0.1", () => resolve()));
    const certAddr = mockCertifier.address();
    const certBaseUrl =
      certAddr && typeof certAddr !== "string" ? `http://127.0.0.1:${certAddr.port}/v1` : "";
    try {
      const certRes = await runMigrateCommand({
        source: "certifier",
        fromApi: true,
        certifierApiKey: "certifier_e2e_token",
        certifierBaseUrl: certBaseUrl,
        apiKey,
        baseUrl: v1BaseUrl,
        stateFile: path.join(dir, ".certifier-state.json"),
        redirectsOutDir: path.join(dir, "certifier-redirects"),
        pollIntervalMs: 50,
      });
      expect(certRes.submittedCount).toBe(1);
      expect(certRes.redirectCount).toBe(1);
      expect(await prisma.issuedCredential.count({ where: { workspaceId } })).toBe(4);
    } finally {
      await new Promise<void>((resolve) => mockCertifier.close(() => resolve()));
    }
  });
});
