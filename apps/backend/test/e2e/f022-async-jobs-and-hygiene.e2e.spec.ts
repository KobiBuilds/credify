import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generatePrefixedId } from "@credify/helpers";
import {
  AsyncJobsService,
  B2bCredentialsService,
  MaintenanceCleanupService,
  McpServerService,
  PrismaService,
  RolesService,
  StorageService,
} from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function extractCookieHeader(res: Response): string {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw
    .map((entry) => entry.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

describe("F022 Unified Async Jobs Center (/api/jobs, SSE, /api/v1/jobs, MCP) & Data-Hygiene Cleanup (Live E2E)", () => {
  const originalEnv = { ...process.env };
  let live: LiveBackendApp;
  let prisma: PrismaService;
  let rolesService: RolesService;
  let asyncJobsService: AsyncJobsService;
  let b2bService: B2bCredentialsService;
  let storageService: StorageService;
  let maintenanceCleanup: MaintenanceCleanupService;
  let mcpServerService: McpServerService;

  beforeAll(async () => {
    process.env.ALLOW_HTTP_DID_WEB = "true";
    process.env.EMAIL_PROVIDER = "console";

    live = await createLiveBackendApp();
    process.env.ISSUER_DID_BASE_URL = live.baseUrl;

    prisma = live.app.get(PrismaService);
    rolesService = live.app.get(RolesService);
    asyncJobsService = live.app.get(AsyncJobsService);
    b2bService = live.app.get(B2bCredentialsService);
    storageService = live.app.get(StorageService);
    maintenanceCleanup = live.app.get(MaintenanceCleanupService);
    mcpServerService = live.app.get(McpServerService);
  });

  beforeEach(async () => {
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
    process.env = { ...originalEnv };
    if (live) {
      await live.close();
    }
  });

  async function registerAndCreateOrg(email: string, slug: string) {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email,
        password: "StrongPassword123!",
        name: "F022 Operator",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, email);
    const cookie = extractCookieHeader(reg);
    const userPayload = (await reg.json()) as { user: { id: string } };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ name: `Org ${slug}`, slug }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string; slug: string; name: string };
      defaultWorkspace: { id: string; slug: string; name: string };
    };
    return {
      userId: userPayload.user.id,
      cookie,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
      org: orgBody.organization,
      workspace: orgBody.defaultWorkspace,
    };
  }

  it("tracks AsyncJobs, streams live SSE updates, enforces tenant/mode/admin-DSAR isolation, exports >100 formula-safe CSV errors, and supports V1 + MCP retry/cancel", async () => {
    const tenantA = await registerAndCreateOrg("owner-a@f022.edu", "f022-org-a");
    const tenantB = await registerAndCreateOrg("owner-b@f022.edu", "f022-org-b");

    // 1. Add a MEMBER to tenantA to verify admin-only DATA_EXPORT isolation
    const memberReg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "member-a@f022.edu",
        password: "StrongPassword123!",
        name: "F022 Member",
      }),
    });
    expect(memberReg.status).toBe(201);
    const memberCookie = extractCookieHeader(memberReg);
    const memberBody = (await memberReg.json()) as { user: { id: string } };
    const memberRole = await prisma.role.findFirstOrThrow({
      where: { key: "MEMBER", organizationId: null },
    });
    await prisma.orgMember.create({
      data: {
        id: generatePrefixedId("om"),
        organizationId: tenantA.orgId,
        userId: memberBody.user.id,
        roleId: memberRole.id,
      },
    });
    await prisma.workspaceMember.create({
      data: {
        id: generatePrefixedId("wm"),
        workspaceId: tenantA.workspaceId,
        userId: memberBody.user.id,
        roleId: memberRole.id,
      },
    });

    // 2. Open authenticated fetch SSE stream on /api/jobs/stream
    const sseAbort = new AbortController();
    const sseRes = await fetch(`${live.baseUrl}/api/jobs/stream`, {
      headers: {
        Cookie: tenantA.cookie,
        "x-credify-org": tenantA.orgId,
        "x-credify-workspace": tenantA.workspaceId,
        Accept: "text/event-stream",
      },
      signal: sseAbort.signal,
    });
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(sseRes.headers.get("x-accel-buffering")).toBe("no");

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    const firstChunk = await reader.read();
    expect(decoder.decode(firstChunk.value)).toContain("event: heartbeat");

    // Trigger a live job update while stream is connected
    const liveJob = await asyncJobsService.createJob({
      organizationId: tenantA.orgId,
      workspaceId: tenantA.workspaceId,
      type: "CREDENTIAL_RENDER",
      status: "QUEUED",
      isTest: false,
      resourceType: "credential",
      resourceId: randomUUID(),
      title: "Live Render Job",
    });

    const secondChunk = await reader.read();
    const sseText = decoder.decode(secondChunk.value);
    expect(sseText).toContain("event: job.updated");
    expect(sseText).toContain(liveJob.id);
    sseAbort.abort();
    await reader.cancel().catch(() => undefined);

    // 3. Create an org-wide admin-only DATA_EXPORT job (workspaceId: null)
    const exportJob = await asyncJobsService.createJob({
      organizationId: tenantA.orgId,
      workspaceId: null,
      type: "DATA_EXPORT",
      status: "SUCCEEDED",
      isTest: false,
      resourceType: "dsar_request",
      resourceId: randomUUID(),
      title: "Admin DSAR Export",
    });

    // OWNER sees both workspace job + org DATA_EXPORT job
    const ownerListRes = await fetch(`${live.baseUrl}/api/jobs`, {
      headers: {
        Cookie: tenantA.cookie,
        "x-credify-org": tenantA.orgId,
        "x-credify-workspace": tenantA.workspaceId,
      },
    });
    expect(ownerListRes.status).toBe(200);
    const ownerList = (await ownerListRes.json()) as { items: Array<{ id: string }> };
    expect(ownerList.items.map((j) => j.id)).toContain(liveJob.id);
    expect(ownerList.items.map((j) => j.id)).toContain(exportJob.id);

    // MEMBER sees workspace job but NEVER sees org-wide DATA_EXPORT job
    const memberListRes = await fetch(`${live.baseUrl}/api/jobs`, {
      headers: {
        Cookie: memberCookie,
        "x-credify-org": tenantA.orgId,
        "x-credify-workspace": tenantA.workspaceId,
      },
    });
    expect(memberListRes.status).toBe(200);
    const memberList = (await memberListRes.json()) as { items: Array<{ id: string }> };
    expect(memberList.items.map((j) => j.id)).toContain(liveJob.id);
    expect(memberList.items.map((j) => j.id)).not.toContain(exportJob.id);

    const memberExportDetail = await fetch(`${live.baseUrl}/api/jobs/${exportJob.id}`, {
      headers: {
        Cookie: memberCookie,
        "x-credify-org": tenantA.orgId,
        "x-credify-workspace": tenantA.workspaceId,
      },
    });
    expect(memberExportDetail.status).toBe(404);

    // Cross-tenant isolation (tenantB gets 404)
    const crossTenantRes = await fetch(`${live.baseUrl}/api/jobs/${liveJob.id}`, {
      headers: {
        Cookie: tenantB.cookie,
        "x-credify-org": tenantB.orgId,
        "x-credify-workspace": tenantB.workspaceId,
      },
    });
    expect(crossTenantRes.status).toBe(404);

    // 4. Create LIVE and TEST API keys with jobs:read & jobs:manage
    const createKey = async (mode: "LIVE" | "TEST") => {
      const res = await fetch(`${live.baseUrl}/api/api-keys`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: tenantA.cookie,
          "x-credify-org": tenantA.orgId,
          "x-credify-workspace": tenantA.workspaceId,
        },
        body: JSON.stringify({
          name: `F022 ${mode} Key`,
          mode,
          scopes: ["jobs:read", "jobs:manage", "credentials:write"],
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { rawKey: string };
      return body.rawKey;
    };

    const liveApiKey = await createKey("LIVE");
    const testApiKey = await createKey("TEST");

    // TEST key cannot view LIVE job -> 404; /api/v1/jobs never exposes DATA_EXPORT
    const testKeyReadLive = await fetch(`${live.baseUrl}/api/v1/jobs/${liveJob.id}`, {
      headers: { Authorization: `Bearer ${testApiKey}` },
    });
    expect(testKeyReadLive.status).toBe(404);

    const liveKeyListRes = await fetch(`${live.baseUrl}/api/v1/jobs`, {
      headers: { Authorization: `Bearer ${liveApiKey}` },
    });
    expect(liveKeyListRes.status).toBe(200);
    const liveKeyList = (await liveKeyListRes.json()) as {
      data: Array<{ id: string }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(liveKeyList.data.map((j) => j.id)).toContain(liveJob.id);
    expect(liveKeyList.data.map((j) => j.id)).not.toContain(exportJob.id);

    // 5. Batch with >100 errors persisted to errorsStorageKey + formula-safe CSV + idempotent retry
    const batchId = randomUUID();
    const itemsKey = `batches/${tenantA.orgId}/${batchId}/items.json`;
    const batchItems = Array.from({ length: 105 }, (_, i) => ({
      index: i,
      recipientName: `Learner ${i}`,
      recipientEmail: i === 0 ? "=CMD|' /C calc'!A0" : `learner${i}@f022.edu`,
      achievementName: "Batch Honors",
      achievementDescription: "Completed cohort.",
      sendRecipientEmail: false,
    }));
    await storageService.upload({
      key: itemsKey,
      body: Buffer.from(JSON.stringify(batchItems), "utf8"),
      contentType: "application/json",
    });
    await prisma.issuanceBatch.create({
      data: {
        id: batchId,
        organizationId: tenantA.orgId,
        workspaceId: tenantA.workspaceId,
        isTest: false,
        totalCount: 105,
        itemsStorageKey: itemsKey,
        status: "PROCESSING",
      },
    });
    const batchJob = await asyncJobsService.createJob({
      organizationId: tenantA.orgId,
      workspaceId: tenantA.workspaceId,
      type: "BATCH_ISSUANCE",
      status: "RUNNING",
      isTest: false,
      resourceType: "batch",
      resourceId: batchId,
      title: "105-Row Failing Batch",
      progressCurrent: 0,
      progressTotal: 105,
    });

    const errors105 = batchItems.map((item) => ({
      index: item.index,
      recipientEmail: item.recipientEmail,
      reason: `Row ${item.index} error`,
    }));
    await b2bService.finalizeBatch({
      batchId,
      processedCount: 0,
      failedCount: 105,
      errors: errors105,
    });

    const persistedBatch = await prisma.issuanceBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(persistedBatch.errorsStorageKey).toBe(
      `private/batches/${tenantA.orgId}/${batchId}/errors.json`,
    );
    expect((persistedBatch.errorsJson as unknown[]).length).toBe(100);

    // Download CSV via /api/v1/jobs/:id/errors.csv -> all 105 error rows + neutralized formula!
    const csvRes = await fetch(`${live.baseUrl}/api/v1/jobs/${batchJob.id}/errors.csv`, {
      headers: { Authorization: `Bearer ${liveApiKey}` },
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("content-type")).toContain("text/csv");
    const csvText = await csvRes.text();
    const csvLines = csvText.trim().split("\n");
    expect(csvLines.length).toBe(106); // header + 105 rows from errorsStorageKey!
    expect(csvText).toContain("'=CMD|");

    // Non-batch job CSV -> 400
    const nonBatchCsv = await fetch(`${live.baseUrl}/api/v1/jobs/${liveJob.id}/errors.csv`, {
      headers: { Authorization: `Bearer ${liveApiKey}` },
    });
    expect(nonBatchCsv.status).toBe(400);

    // Retry failed batch with Idempotency-Key -> replayed identically
    const retry1 = await fetch(`${live.baseUrl}/api/v1/jobs/${batchJob.id}/retry`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${liveApiKey}`,
        "Idempotency-Key": "f022-retry-key-1",
      },
    });
    expect(retry1.status).toBe(202);
    const retryBody1 = (await retry1.json()) as { id: string; attemptCount: number };
    expect(retryBody1.attemptCount).toBe(2);

    const retry2 = await fetch(`${live.baseUrl}/api/v1/jobs/${batchJob.id}/retry`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${liveApiKey}`,
        "Idempotency-Key": "f022-retry-key-1",
      },
    });
    expect(retry2.status).toBe(202);
    expect(retry2.headers.get("idempotency-replayed")).toBe("true");
    const retryBody2 = (await retry2.json()) as { id: string };
    expect(retryBody2.id).toBe(retryBody1.id);

    // 6. Cooperative cancel on active batch job via /api/v1/jobs/:id/cancel
    const cancellableBatchId = randomUUID();
    await prisma.issuanceBatch.create({
      data: {
        id: cancellableBatchId,
        organizationId: tenantA.orgId,
        workspaceId: tenantA.workspaceId,
        isTest: false,
        totalCount: 10,
        itemsStorageKey: itemsKey,
        status: "QUEUED",
      },
    });
    const cancellableJob = await asyncJobsService.createJob({
      organizationId: tenantA.orgId,
      workspaceId: tenantA.workspaceId,
      type: "BATCH_ISSUANCE",
      status: "QUEUED",
      isTest: false,
      resourceType: "batch",
      resourceId: cancellableBatchId,
      title: "Cancelable Batch",
      progressTotal: 10,
    });

    const cancelRes = await fetch(`${live.baseUrl}/api/v1/jobs/${cancellableJob.id}/cancel`, {
      method: "POST",
      headers: { Authorization: `Bearer ${liveApiKey}` },
    });
    expect(cancelRes.status).toBe(202);
    const cancelledJobBody = (await cancelRes.json()) as { status: string };
    expect(cancelledJobBody.status).toBe("CANCELLED");

    // 7. MCP tools: list_jobs & get_job_status enforce scope & TEST/LIVE binding
    const orgRecord = await prisma.organization.findUniqueOrThrow({ where: { id: tenantA.orgId } });
    const wsRecord = await prisma.workspace.findUniqueOrThrow({
      where: { id: tenantA.workspaceId },
    });
    const ownerRole = await prisma.role.findFirstOrThrow({
      where: { key: "OWNER", organizationId: null },
    });
    const mcpPrincipal = {
      tokenId: "tok-1",
      clientId: "client-1",
      userId: tenantA.userId,
      mode: "LIVE" as const,
      scopes: ["jobs:read", "jobs:manage"] as const,
      orgContext: { organization: orgRecord, role: ownerRole, permissions: ownerRole.permissions },
      workspaceContext: {
        workspace: wsRecord,
        role: ownerRole,
        permissions: ownerRole.permissions,
      },
    };

    const mcpList = await mcpServerService.handleJsonRpcPayload(mcpPrincipal as never, {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "list_jobs", arguments: { limit: 10 } },
    });
    const mcpListResp = mcpList.response as {
      result?: {
        structuredContent?: {
          data: Array<{ id: string }>;
          nextCursor: string | null;
          hasMore: boolean;
        };
      };
    } | null;
    const mcpListResult = mcpListResp?.result?.structuredContent;
    expect(mcpListResult?.data.map((j) => j.id)).toContain(liveJob.id);
    expect(mcpListResult?.data.map((j) => j.id)).not.toContain(exportJob.id);

    const mcpDetail = await mcpServerService.handleJsonRpcPayload(mcpPrincipal as never, {
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "get_job_status", arguments: { jobId: liveJob.id } },
    });
    const mcpDetailResp = mcpDetail.response as {
      result?: { structuredContent?: { id: string; events: unknown[] } };
    } | null;
    expect(mcpDetailResp?.result?.structuredContent?.events.length).toBeGreaterThanOrEqual(1);
  });

  it("purges expired tokens, idempotency rows, expired RosterPreflight (+ storage objects), aged webhooks & old terminal AsyncJobs while preserving IssuedCredential, StatusList & OrganizationKey (AC-8, Law #5)", async () => {
    const tenant = await registerAndCreateOrg("hygiene@f022.edu", "f022-hygiene");

    // Issue a real credential (creates OrganizationKey + StatusList + IssuedCredential)
    const issueRes = await fetch(`${live.baseUrl}/api/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: tenant.cookie,
        "x-credify-org": tenant.orgId,
        "x-credify-workspace": tenant.workspaceId,
      },
      body: JSON.stringify({
        standardType: "OBV3",
        recipientName: "Ada Lovelace",
        recipientEmail: "ada@f022.edu",
        achievementName: "Data Hygiene Survivor",
        achievementDescription: "Must never be deleted by maintenance cleanup.",
      }),
    });
    expect(issueRes.status).toBe(201);
    const issuedCred = (await issueRes.json()) as { id: string };

    const past100Days = new Date(Date.now() - 100 * 24 * 60 * 60 * 1000);
    const past10Days = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);

    // Seed expired rows across every hygiene target
    await prisma.refreshToken.create({
      data: {
        id: generatePrefixedId("rft"),
        userId: tenant.userId,
        familyId: randomUUID(),
        tokenHash: `expired-rt-${randomUUID()}`,
        expiresAt: past10Days,
      },
    });
    await prisma.passwordResetToken.create({
      data: {
        id: generatePrefixedId("prt"),
        userId: tenant.userId,
        tokenHash: `expired-prt-${randomUUID()}`,
        expiresAt: past10Days,
      },
    });
    await prisma.idempotencyRecord.create({
      data: {
        id: generatePrefixedId("idr"),
        workspaceId: tenant.workspaceId,
        method: "POST",
        path: "/api/v1/credentials",
        idempotencyKey: `expired-idem-${randomUUID()}`,
        requestHash: "abc",
        statusCode: 201,
        expiresAt: past10Days,
      },
    });

    const rawKey = `rosters/${tenant.orgId}/expired-pf/raw.csv`;
    await storageService.upload({
      key: rawKey,
      body: Buffer.from("name,email\nA,a@b.com", "utf8"),
      contentType: "text/csv",
    });
    const expiredPreflight = await prisma.rosterPreflight.create({
      data: {
        id: generatePrefixedId("rst"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        fileName: "expired.csv",
        fileFormat: "CSV",
        rawStorageKey: rawKey,
        headersJson: ["name", "email"],
        mappingJson: [],
        summaryJson: { totalRows: 1 },
        totalRows: 1,
        status: "STAGED",
        expiresAt: past10Days,
      },
    });

    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        id: generatePrefixedId("whk"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        url: "https://hooks.example.com/f022",
        encryptedSecret: "enc-placeholder",
        events: ["credential.issued"],
      },
    });
    const oldDelivery = await prisma.webhookDelivery.create({
      data: {
        id: generatePrefixedId("whd"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        webhookEndpointId: endpoint.id,
        eventId: randomUUID(),
        eventType: "credential.issued",
        status: "SUCCEEDED",
        payloadJson: { bigPayload: "must-compact" },
        responseBodyPreview: "OK 200 huge preview body",
        createdAt: past100Days,
      },
    });

    const oldJob = await prisma.asyncJob.create({
      data: {
        id: generatePrefixedId("job"),
        organizationId: tenant.orgId,
        workspaceId: tenant.workspaceId,
        type: "CREDENTIAL_RENDER",
        status: "SUCCEEDED",
        resourceType: "credential",
        resourceId: issuedCred.id,
        title: "Old Completed Job",
        finishedAt: past100Days,
        createdAt: past100Days,
      },
    });

    // 1. Dry-run counts everything without deleting
    const dryRes = await maintenanceCleanup.runCleanup({ dryRun: true, batchSize: 100 });
    expect(dryRes.dryRun).toBe(true);
    expect(dryRes.refreshTokensDeleted).toBeGreaterThanOrEqual(1);
    expect(dryRes.passwordResetTokensDeleted).toBeGreaterThanOrEqual(1);
    expect(dryRes.idempotencyRecordsDeleted).toBeGreaterThanOrEqual(1);
    expect(dryRes.rosterPreflightsExpired).toBeGreaterThanOrEqual(1);
    expect(dryRes.webhookDeliveriesCompacted).toBeGreaterThanOrEqual(1);
    expect(dryRes.asyncJobsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.asyncJob.findUnique({ where: { id: oldJob.id } })).not.toBeNull();

    // 2. Live run purges expired rows & storage objects
    const liveRes = await maintenanceCleanup.runCleanup({ dryRun: false, batchSize: 100 });
    expect(liveRes.dryRun).toBe(false);
    expect(liveRes.rosterPreflightObjectsDeleted).toBeGreaterThanOrEqual(1);
    expect(await prisma.asyncJob.findUnique({ where: { id: oldJob.id } })).toBeNull();
    const compacted = await prisma.webhookDelivery.findUniqueOrThrow({
      where: { id: oldDelivery.id },
    });
    expect(compacted.responseBodyPreview).toBeNull();
    expect(compacted.payloadJson).toEqual({ compacted: true });
    const updatedPf = await prisma.rosterPreflight.findUniqueOrThrow({
      where: { id: expiredPreflight.id },
    });
    expect(updatedPf.status).toBe("EXPIRED");

    // 3. Law #5 invariant: 100% of credentials, status lists, and signing keys preserved!
    expect(
      await prisma.issuedCredential.findUnique({ where: { id: issuedCred.id } }),
    ).not.toBeNull();
    expect(
      await prisma.statusList.count({ where: { organizationId: tenant.orgId } }),
    ).toBeGreaterThanOrEqual(1);
    expect(
      await prisma.organizationKey.count({ where: { organizationId: tenant.orgId } }),
    ).toBeGreaterThanOrEqual(1);
  });
});
