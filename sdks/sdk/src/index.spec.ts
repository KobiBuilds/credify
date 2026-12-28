import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { describe, expect, it, vi } from "vitest";
import {
  CertifierCompatClient,
  CredifyApiError,
  CredifyClient,
  CredifySignatureVerificationError,
  PlanLimitExceededError,
  RateLimitExceededError,
  SDK_VERSION,
  WEBHOOK_SIGNATURE_HEADER,
  verifyWebhookSignature,
} from "./index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sdkRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(sdkRoot, "../..");

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

describe("@credify/sdk", () => {
  it("normalizes trailing slashes, formats request headers, and requires apiKey", () => {
    const client = new CredifyClient({
      apiKey: "cred_test_example",
      baseUrl: "https://certs.example.com/api/v1/",
    });

    expect(SDK_VERSION).toBe("1.0.0");
    expect(client.baseUrl).toBe("https://certs.example.com/api/v1");
    expect(client.getHeaders("idem-123")).toMatchObject({
      Authorization: "Bearer cred_test_example",
      "Credify-Version": "2027-01-01",
      "Idempotency-Key": "idem-123",
    });

    expect(
      () => new CredifyClient({ apiKey: "", baseUrl: "https://certs.example.com/api/v1" }),
    ).toThrow("CredifyClient requires an apiKey.");
    expect(() => new CredifyClient({ apiKey: "cred_test_example", baseUrl: "" })).toThrow(
      "CredifyClient requires a baseUrl",
    );
    expect(
      () => new CredifyClient({ apiKey: "cred_test_example", baseUrl: "javascript:alert(1)" }),
    ).toThrow("CredifyClient baseUrl must use http:// or https://");
  });

  it("auto-generates Idempotency-Key, retries 429 honoring Retry-After, handles FormData, 0-based patchRow, and verify.json envelope", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    let issueAttempts = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });

      if (url.endsWith("/api/v1/credentials") && init.method === "POST") {
        issueAttempts += 1;
        if (issueAttempts === 1) {
          return jsonResponse({ message: "Rate limited" }, 429, { "Retry-After": "0" });
        }
        return jsonResponse(
          {
            id: "crd_0196f8a2b3c47abc8def012345",
            publicCode: "7xKpQ9mN2bR4",
            status: "ACTIVE",
          },
          201,
        );
      }

      if (
        url.endsWith("/api/v1/credentials/crd_0196f8a2b3c47abc8def012345/re-render") &&
        init.method === "POST"
      ) {
        return jsonResponse(
          {
            credentialId: "crd_0196f8a2b3c47abc8def012345",
            jobId: "job_0196f8a2b3c47abc8def012399",
            temporalWorkflowId: "re-render-credential:crd_0196f8a2b3c47abc8def012345:r1:job_01",
            designSource: "snapshot",
            status: "QUEUED",
          },
          202,
        );
      }

      if (url.endsWith("/api/v1/rosters/preflight") && init.method === "POST") {
        return jsonResponse({ id: "rst_0196f8a2b3c47abc8def012346" }, 201);
      }

      if (
        url.endsWith("/api/v1/rosters/rst_0196f8a2b3c47abc8def012346/rows/0") &&
        init.method === "PATCH"
      ) {
        return jsonResponse({ row: { rowIndex: 0 }, summary: { totalRows: 1 } }, 200);
      }

      if (url.endsWith("/subpath/api/verify") && init.method === "POST") {
        return jsonResponse({ valid: true, status: "VALID", checks: [] }, 200);
      }

      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://certs.example.edu/subpath/api/v1/",
      fetch: mockFetch as typeof globalThis.fetch,
      maxRetries: 2,
    });

    // 1. Auto Idempotency-Key + 429 retry preserves exact same key
    const issued = await client.credentials.issue({
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.edu",
      achievementName: "Honors",
      achievementDescription: "Completed with honors.",
    });
    expect(issued.id).toBe("crd_0196f8a2b3c47abc8def012345");
    expect(issued.publicCode).toBe("7xKpQ9mN2bR4");
    expect(issueAttempts).toBe(2);
    const firstHeaders = calls[0]!.init.headers as Record<string, string>;
    const secondHeaders = calls[1]!.init.headers as Record<string, string>;
    expect(firstHeaders["Idempotency-Key"]).toMatch(/^cred_idem_/);
    expect(secondHeaders["Idempotency-Key"]).toBe(firstHeaders["Idempotency-Key"]);

    // 1b. credentials.reRender dispatches POST /credentials/:id/re-render with designSource
    const reRendered = await client.credentials.reRender(issued.id, {
      designSource: "snapshot",
    });
    expect(reRendered.status).toBe("QUEUED");
    expect(reRendered.designSource).toBe("snapshot");
    expect(reRendered.credentialId).toBe(issued.id);

    // 2. FormData omits Content-Type header
    const form = new FormData();
    form.append(
      "file",
      new Blob(["name,email\nAda,ada@example.edu"], { type: "text/csv" }),
      "r.csv",
    );
    await client.rosters.preflight(form);
    const formHeaders = calls[3]!.init.headers as Record<string, string>;
    expect(formHeaders["Content-Type"]).toBeUndefined();

    // 3. 0-based rowIndex on rosters.patchRow
    await client.rosters.patchRow("rst_0196f8a2b3c47abc8def012346", 0, {
      recipientName: "Grace Hopper",
    });
    expect(calls[4]!.url).toBe(
      "https://certs.example.edu/subpath/api/v1/rosters/rst_0196f8a2b3c47abc8def012346/rows/0",
    );

    // 4. subpath-safe verify.json wraps payload in { credential } and supports VerifyJsonOptions + VC-JWT string (F026)
    const verifyRes = await client.verify.json(
      { "@context": ["https://www.w3.org/ns/credentials/v2"] },
      { recipientIdentifier: "ada@example.edu", skipRefresh: true },
    );
    expect(verifyRes.valid).toBe(true);
    expect(calls[5]!.url).toBe("https://certs.example.edu/subpath/api/verify");
    expect(JSON.parse(String(calls[5]!.init.body))).toEqual({
      credential: { "@context": ["https://www.w3.org/ns/credentials/v2"] },
      skipRefresh: true,
      recipientIdentifier: "ada@example.edu",
    });
  });

  it("polls batches.waitForCompletion until terminal state and surfaces CredifyApiError on 4xx", async () => {
    let polls = 0;
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/batches/b-1")) {
        polls += 1;
        return jsonResponse({
          id: "b-1",
          status: polls < 2 ? "PROCESSING" : "COMPLETED",
          totalCount: 10,
          processedCount: polls < 2 ? 5 : 10,
          failedCount: 0,
        });
      }
      return jsonResponse({ message: "Forbidden", error: "Forbidden" }, 403);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const seenStatuses: string[] = [];
    const finalBatch = await client.batches.waitForCompletion("b-1", {
      pollIntervalMs: 5,
      timeoutMs: 2_000,
      onProgress: (b) => seenStatuses.push(b.status),
    });
    expect(finalBatch.status).toBe("COMPLETED");
    expect(seenStatuses).toEqual(["PROCESSING", "COMPLETED"]);

    await expect(client.credentials.get("missing")).rejects.toBeInstanceOf(CredifyApiError);
  });

  it("maps CertifierCompatClient create, createAndIssue, retrieve, list (cursor + emulated page 1..20), revoke, and designs methods", async () => {
    const requests: Array<{ url: string; method: string; body?: Record<string, unknown> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      const body = init.body
        ? (JSON.parse(String(init.body)) as Record<string, unknown>)
        : undefined;
      requests.push({ url, method: init.method ?? "GET", body });

      if (url.endsWith("/credentials") && init.method === "POST") {
        return jsonResponse({ id: "cred-certifier", status: "ACTIVE" }, 201);
      }
      if (url.includes("/credentials?") && (init.method ?? "GET") === "GET") {
        const parsed = new URL(url);
        expect(parsed.searchParams.has("page")).toBe(false);
        const cursor = parsed.searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse({
            data: [{ id: "crd-1", status: "ACTIVE" }],
            nextCursor: "cur-cred-2",
            hasMore: true,
          });
        }
        return jsonResponse({
          data: [{ id: "crd-2", status: "ACTIVE" }],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (url.endsWith("/credentials/cred-certifier/revoke")) {
        return jsonResponse({ id: "cred-certifier", status: "REVOKED" }, 200);
      }
      if (url.includes("/designs") && !url.endsWith("/designs/des-1")) {
        const parsed = new URL(url);
        expect(parsed.searchParams.has("page")).toBe(false);
        const cursor = parsed.searchParams.get("cursor");
        if (!cursor) {
          return jsonResponse({
            data: [{ id: "des-1", name: "Diploma", kind: "CERTIFICATE" }],
            nextCursor: "cur-des-2",
            hasMore: true,
          });
        }
        return jsonResponse({
          data: [{ id: "des-2", name: "Badge", kind: "BADGE" }],
          nextCursor: null,
          hasMore: false,
        });
      }
      return jsonResponse({ id: "des-1", name: "Diploma", kind: "CERTIFICATE" }, 200);
    });

    const compat = new CertifierCompatClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      defaultDesignId: "des-default",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    await compat.credentials.create({
      recipient: { name: "Ada", email: "ada@example.edu" },
      designId: "des-custom",
      achievementName: "Diploma",
      achievementDescription: "Completed track",
      customAttributes: { cohort: "2026" },
    });
    expect(requests[0]!.body).toMatchObject({
      recipientName: "Ada",
      recipientEmail: "ada@example.edu",
      certificateDesignId: "des-custom",
      sendRecipientEmail: false,
      customFields: { cohort: "2026" },
    });

    await compat.credentials.createAndIssue({
      recipient: { name: "Grace", email: "grace@example.edu" },
      groupId: "ach-group-1",
      designId: "ignored-when-group-set",
      expiryDate: "2030-01-01T00:00:00.000Z",
    });
    expect(requests[1]!.body).toMatchObject({
      achievementId: "ach-group-1",
      sendRecipientEmail: true,
      expiresAt: "2030-01-01T00:00:00.000Z",
    });
    expect(requests[1]!.body).not.toHaveProperty("certificateDesignId");

    await compat.credentials.revoke("cred-certifier");
    expect(requests[2]!.body).toEqual({ reason: "Revoked via CertifierCompatClient" });

    // Compat page=2 walks nextCursor internally without ever sending ?page=2
    const credsPage2 = await compat.credentials.list({ limit: 1, page: 2, groupId: "ach-group-1" });
    expect(credsPage2.data.map((c) => c.id)).toEqual(["crd-2"]);
    expect(credsPage2.hasMore).toBe(false);

    const designsPage1 = await compat.designs.list();
    expect(designsPage1.data).toHaveLength(1);
    expect(designsPage1.nextCursor).toBe("cur-des-2");

    const designsPage2 = await compat.designs.list({ page: 2, limit: 1 });
    expect(designsPage2.data.map((d) => d.id)).toEqual(["des-2"]);

    await expect(compat.credentials.list({ page: 21 })).rejects.toThrow("pages 1–20");

    const design = await compat.designs.retrieve("des-1");
    expect(design.id).toBe("des-1");
  });

  it("verifies X-Credify-Signature webhooks via WebCrypto and rejects tampered bodies or stale timestamps", async () => {
    const secret = "test_webhook_signing_secret_123456";
    const payload = JSON.stringify({ event: "credential.issued", credentialId: "c-1" });
    const now = 1_800_000_000;
    const digest = createHmac("sha256", secret).update(`${now}.${payload}`, "utf8").digest("hex");
    const sigHeader = `t=${now},v1=${digest}`;

    expect(WEBHOOK_SIGNATURE_HEADER).toBe("x-credify-signature");

    const verified = await verifyWebhookSignature({
      payload,
      headers: { "X-Credify-Signature": sigHeader },
      secret,
      nowSeconds: now + 30,
    });
    expect(verified).toEqual({ timestamp: now, signature: digest });

    await expect(
      verifyWebhookSignature({
        payload: `${payload} `,
        signatureHeader: sigHeader,
        secret,
        nowSeconds: now + 30,
      }),
    ).rejects.toBeInstanceOf(CredifySignatureVerificationError);

    await expect(
      verifyWebhookSignature({
        payload,
        signatureHeader: sigHeader,
        secret,
        nowSeconds: now + 301,
      }),
    ).rejects.toBeInstanceOf(CredifySignatureVerificationError);
  });

  it("maintains OpenAPI schema parity with specs/openapi/v1.openapi.json and stays < 15 KB gzipped", () => {
    const openapiPath = path.join(repoRoot, "specs/openapi/v1.openapi.json");
    const generatedPath = path.join(sdkRoot, "src/generated/v1-openapi.ts");

    const openapiRaw = readFileSync(openapiPath, "utf8");
    const openapi = JSON.parse(openapiRaw) as {
      openapi: string;
      info: { version: string };
      paths: Record<string, Record<string, { operationId?: string }>>;
      components: { schemas: Record<string, unknown> };
    };
    const generated = readFileSync(generatedPath, "utf8");

    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.info.version).toBe("2027-01-01");
    expect(openapiRaw).not.toMatch(/"nullable"\s*:/);
    expect(generated).toContain(
      'certificateDesign: components["schemas"]["DesignSummaryDto"] | null;',
    );
    expect(generated).toContain('badgeDesign: components["schemas"]["DesignSummaryDto"] | null;');

    for (const routePath of Object.keys(openapi.paths)) {
      expect(generated).toContain(`"${routePath}"`);
    }
    for (const schemaName of [
      "CreateDesignDto",
      "UpdateDesignDto",
      "PreviewDesignDto",
      "DesignTemplateDto",
      "DesignStarterCatalogItemDto",
      "DesignPreviewResponseDto",
      "CreateAchievementDto",
      "UpdateAchievementDto",
      "AchievementDto",
      "IssuedCredentialDto",
      "PaginatedCredentialsDto",
      "DryRunCredentialResponseDto",
      "EnqueueBatchResponseDto",
      "IssuanceBatchDto",
      "PaginatedBatchesDto",
      "RosterPreflightDto",
      "PaginatedRosterRowsDto",
      "DispatchRosterResponseDto",
      "WebhookEndpointDto",
      "CreateWebhookEndpointResponseDto",
      "RotateWebhookSecretDto",
      "RotateWebhookSecretResponseDto",
      "WebhookDeliveryDto",
      "CursorPaginatedWebhookDeliveriesDto",
      "AsyncJobDto",
      "AsyncJobEventDto",
      "AsyncJobDetailDto",
      "PaginatedAsyncJobsDto",
      "AuditLogDto",
      "PaginatedAuditLogsDto",
    ]) {
      expect(openapi.components.schemas).toHaveProperty(schemaName);
      expect(generated).toContain(`${schemaName}:`);
    }

    const pkg = JSON.parse(readFileSync(path.join(sdkRoot, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      license?: string;
    };
    expect(pkg.license).toBe("MIT");
    expect(Object.keys(pkg.dependencies ?? {})).toHaveLength(0);

    const distPath = path.join(sdkRoot, "dist/index.js");
    if (existsSync(distPath)) {
      const distBuf = readFileSync(distPath);
      expect(distBuf.byteLength).toBeLessThan(40 * 1024);
      expect(gzipSync(distBuf).byteLength).toBeLessThan(15 * 1024);
    }
  });

  it("supports client.jobs list, get, retry (with Idempotency-Key), cancel, and downloadErrorsCsv (F022)", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.includes("/jobs?") && init.method === "GET") {
        return jsonResponse({
          data: [{ id: "job-1", status: "FAILED" }],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (url.endsWith("/jobs/job-1") && init.method === "GET") {
        return jsonResponse({ id: "job-1", status: "FAILED", events: [] });
      }
      if (url.endsWith("/jobs/job-1/retry") && init.method === "POST") {
        return jsonResponse({ id: "job-2", status: "QUEUED", attemptCount: 2 }, 202);
      }
      if (url.endsWith("/jobs/job-1/cancel") && init.method === "POST") {
        return jsonResponse({ id: "job-1", status: "CANCELLED" }, 202);
      }
      if (url.endsWith("/jobs/job-1/errors.csv") && init.method === "GET") {
        return new Response("row_index,recipient_email,reason\n0,a@acme.edu,Invalid", {
          status: 200,
          headers: { "Content-Type": "text/csv; charset=utf-8" },
        });
      }
      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const list = await client.jobs.list({ type: "BATCH_ISSUANCE", status: "FAILED", limit: 10 });
    expect(list.data).toHaveLength(1);
    expect(list.hasMore).toBe(false);

    const detail = await client.jobs.get("job-1");
    expect(detail.id).toBe("job-1");
    expect(detail.events).toEqual([]);

    const retried = await client.jobs.retry("job-1", { idempotencyKey: "retry-idem-1" });
    expect(retried.id).toBe("job-2");
    expect((calls[2]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "retry-idem-1",
    );

    const cancelled = await client.jobs.cancel("job-1");
    expect(cancelled.status).toBe("CANCELLED");

    const csv = await client.jobs.downloadErrorsCsv("job-1");
    expect(csv).toContain("row_index,recipient_email,reason");
  });

  it("supports client.auditLogs.list with filters (F023)", async () => {
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      requestedUrls.push(url);
      return jsonResponse({
        data: [
          {
            id: "audit-1",
            organizationId: "org-1",
            workspaceId: "ws-1",
            actorType: "USER",
            actorId: "user-1",
            actorLabel: "user:user-1",
            action: "credential.revoked",
            resourceType: "credential",
            resourceId: "cred-1",
            metadataJson: { reason: "Expired" },
            ipHash: "deadbeef",
            requestId: "req-1",
            traceId: "trace-1",
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
        nextCursor: null,
        hasMore: false,
      });
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const res = await client.auditLogs.list({
      action: "credential.revoked",
      actorType: "USER",
      limit: 20,
    });
    expect(res.data).toHaveLength(1);
    expect(res.data[0]?.action).toBe("credential.revoked");
    expect(requestedUrls[0]).toContain("/audit-logs?");
    expect(requestedUrls[0]).toContain("action=credential.revoked");
    expect(requestedUrls[0]).toContain("actorType=USER");
  });

  it("supports client.endorsements CRUD/revoke, client.designs starters/CRUD, and client.achievements attach/detach endorsements (F027, F030)", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string> }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({
        url,
        method: init.method,
        headers: init.headers as Record<string, string> | undefined,
      });
      if (url.endsWith("/designs/starters?kind=BADGE") && init.method === "GET") {
        return jsonResponse({ items: [{ key: "badge_tech_hex", kind: "BADGE" }] });
      }
      if (url.endsWith("/designs") && init.method === "POST") {
        return jsonResponse({ id: "des-1", kind: "BADGE", name: "Tech Hex" }, 201);
      }
      if (url.endsWith("/achievements") && init.method === "POST") {
        return jsonResponse({ id: "ach-1", name: "Cloud Security" }, 201);
      }
      if (url.endsWith("/achievements/ach-1/endorsements") && init.method === "POST") {
        return jsonResponse({ attachment: { id: "att-1" }, items: [{ id: "att-1" }] }, 201);
      }
      if (url.endsWith("/achievements/ach-1/endorsements/att-1") && init.method === "DELETE") {
        return jsonResponse({ deleted: true, items: [] });
      }
      if (url.includes("/endorsements?") && init.method === "GET") {
        return jsonResponse({
          data: [{ id: "end-1", status: "ACTIVE" }],
          nextCursor: null,
          hasMore: false,
        });
      }
      if (url.endsWith("/endorsements") && init.method === "POST") {
        return jsonResponse({ id: "end-1", status: "ACTIVE", name: "Board Seal" }, 201);
      }
      if (url.endsWith("/endorsements/end-1") && init.method === "GET") {
        return jsonResponse({ id: "end-1", status: "ACTIVE", name: "Board Seal" });
      }
      if (url.endsWith("/endorsements/end-1/revoke") && init.method === "POST") {
        return jsonResponse({ id: "end-1", status: "REVOKED", revocationReason: "Withdrawn" });
      }
      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const created = await client.endorsements.create(
      {
        name: "Board Seal",
        endorsedTargetId: "https://issuer.example.edu/api/public/achievements/ach-1",
        endorsedTargetType: "ACHIEVEMENT",
      },
      { idempotencyKey: "end-idem-1" },
    );
    expect(created.id).toBe("end-1");
    expect(calls[0]?.headers?.["Idempotency-Key"]).toBe("end-idem-1");

    const listed = await client.endorsements.list({ status: "ACTIVE", limit: 20 });
    expect(listed.data).toHaveLength(1);

    const fetched = await client.endorsements.get("end-1");
    expect(fetched.id).toBe("end-1");

    const revoked = await client.endorsements.revoke("end-1", {
      reason: "Withdrawn",
      idempotencyKey: "end-rev-1",
    });
    expect(revoked.status).toBe("REVOKED");
    expect(calls[3]?.headers?.["Idempotency-Key"]).toBe("end-rev-1");

    const starters = await client.designs.listStarters({ kind: "BADGE" });
    expect(starters.items[0]?.key).toBe("badge_tech_hex");

    const design = await client.designs.create({
      name: "Tech Hex",
      kind: "BADGE",
      starterKey: "badge_tech_hex",
    });
    expect(design.id).toBe("des-1");

    const achievement = await client.achievements.create({
      name: "Cloud Security",
      description: "Completed security lab.",
      badgeDesignId: design.id,
    });
    expect(achievement.id).toBe("ach-1");

    const attached = await client.achievements.attachEndorsement("ach-1", {
      endorsement: { id: "https://endorser.example.edu/end-1" },
    });
    expect(attached.attachment.id).toBe("att-1");

    const detached = await client.achievements.detachEndorsement("ach-1", "att-1");
    expect(detached.deleted).toBe(true);
  });

  it("streams multi-page cursor results cleanly with .iterate() AsyncGenerator helpers (F033 AC-6)", async () => {
    const requestedCursors: Array<string | null> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(String(input));
      const cursor = url.searchParams.get("cursor");
      requestedCursors.push(cursor);
      if (!cursor) {
        return jsonResponse({
          data: [{ id: "crd-3" }, { id: "crd-2" }],
          nextCursor: "cur-page-2",
          hasMore: true,
        });
      }
      return jsonResponse({
        data: [{ id: "crd-1" }],
        nextCursor: null,
        hasMore: false,
      });
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const ids: string[] = [];
    for await (const cred of client.credentials.iterate({ limit: 2 })) {
      ids.push(cred.id);
    }

    expect(ids).toEqual(["crd-3", "crd-2", "crd-1"]);
    expect(requestedCursors).toEqual([null, "cur-page-2"]);
  });

  it("warns via console.warn when baseUrl uses non-localhost plaintext http:// (SEC-L8)", () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      new CredifyClient({
        apiKey: "cred_live_example",
        baseUrl: "https://certs.example.com/api/v1",
      });
      new CredifyClient({
        apiKey: "cred_test_example",
        baseUrl: "http://localhost:4000/api/v1",
      });
      new CredifyClient({
        apiKey: "cred_test_example",
        baseUrl: "http://127.0.0.1:4000/api/v1",
      });
      expect(warnSpy).not.toHaveBeenCalled();

      new CredifyClient({
        apiKey: "cred_live_example",
        baseUrl: "http://certs.example.com/api/v1",
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0]?.[0]).toContain("plaintext http://");
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("supports F032 validFrom, statusMode, credentials.suspend, credentials.reinstate, and suspended verification metadata", async () => {
    const calls: Array<{
      url: string;
      method?: string;
      headers?: Record<string, string>;
      body?: string;
    }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({
        url,
        method: init.method,
        headers: init.headers as Record<string, string> | undefined,
        body: typeof init.body === "string" ? init.body : undefined,
      });

      if (url.endsWith("/api/v1/credentials") && init.method === "POST") {
        return jsonResponse(
          {
            id: "crd_0196f8a2b3c47abc8def012350",
            publicCode: "8yLqR0nP3cS5",
            status: "ACTIVE",
            effectiveStatus: "NOT_YET_VALID",
            statusMode: "REVOCATION_AND_SUSPENSION",
            validFrom: "2030-06-01T00:00:00.000Z",
            suspendedAt: null,
            suspensionReason: null,
          },
          201,
        );
      }

      if (
        url.endsWith("/api/v1/credentials/crd_0196f8a2b3c47abc8def012350/suspend") &&
        init.method === "POST"
      ) {
        return jsonResponse(
          {
            id: "crd_0196f8a2b3c47abc8def012350",
            status: "SUSPENDED",
            effectiveStatus: "SUSPENDED",
            statusMode: "REVOCATION_AND_SUSPENSION",
            suspendedAt: "2026-12-23T18:00:00.000Z",
            suspensionReason: "Pending renewal audit",
          },
          200,
        );
      }

      if (
        url.endsWith("/api/v1/credentials/crd_0196f8a2b3c47abc8def012350/reinstate") &&
        init.method === "POST"
      ) {
        return jsonResponse(
          {
            id: "crd_0196f8a2b3c47abc8def012350",
            status: "ACTIVE",
            effectiveStatus: "ACTIVE",
            statusMode: "REVOCATION_AND_SUSPENSION",
            suspendedAt: null,
            suspensionReason: null,
          },
          200,
        );
      }

      if (url.endsWith("/api/verify") && init.method === "POST") {
        return jsonResponse(
          {
            valid: false,
            status: "SUSPENDED",
            suspendedAt: "2026-12-23T18:00:00.000Z",
            suspensionReason: "Pending renewal audit",
            checks: [],
          },
          200,
        );
      }

      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const issued = await client.credentials.issue({
      recipientName: "Ada Lovelace",
      recipientEmail: "ada@example.edu",
      achievementName: "Licensed Engineer",
      achievementDescription: "Professional engineering license.",
      validFrom: "2030-06-01T00:00:00.000Z",
      statusMode: "REVOCATION_AND_SUSPENSION",
    });
    expect(issued.statusMode).toBe("REVOCATION_AND_SUSPENSION");
    expect(issued.validFrom).toBe("2030-06-01T00:00:00.000Z");

    const suspended = await client.credentials.suspend(issued.id, {
      reason: "Pending renewal audit",
      idempotencyKey: "susp-idem-1",
    });
    expect(suspended.status).toBe("SUSPENDED");
    expect(suspended.suspensionReason).toBe("Pending renewal audit");
    expect(calls[1]?.headers?.["Idempotency-Key"]).toBe("susp-idem-1");
    expect(JSON.parse(calls[1]?.body ?? "{}")).toEqual({ reason: "Pending renewal audit" });

    const verified = await client.verify.json({
      "@context": ["https://www.w3.org/ns/credentials/v2"],
    });
    expect(verified.status).toBe("SUSPENDED");
    expect(verified.suspendedAt).toBe("2026-12-23T18:00:00.000Z");
    expect(verified.suspensionReason).toBe("Pending renewal audit");

    const reinstated = await client.credentials.reinstate(issued.id, {
      idempotencyKey: "reinst-idem-1",
    });
    expect(reinstated.status).toBe("ACTIVE");
    expect(reinstated.suspendedAt).toBeNull();
    expect(calls[3]?.headers?.["Idempotency-Key"]).toBe("reinst-idem-1");
  });

  it("throws typed PlanLimitExceededError (402) and RateLimitExceededError (429), prefers body.code over body.error, and never sleeps on SAFETY_LIMIT_EXCEEDED or long Retry-After (F035 AC-8)", async () => {
    let safetyAttempts = 0;
    let longRetryAttempts = 0;
    let shortRateLimitAttempts = 0;

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/designs") && !url.includes("?")) {
        return jsonResponse(
          {
            statusCode: 402,
            code: "PLAN_LIMIT_EXCEEDED",
            error: "Payment Required",
            message: "Plan limit exceeded for designs",
            metric: "designs",
            currentUsage: 5,
            effectiveLimit: 5,
            upgradeUrl: "/billing",
          },
          402,
        );
      }
      if (url.endsWith("/credentials/crd_safety/re-render")) {
        safetyAttempts += 1;
        return jsonResponse(
          {
            statusCode: 429,
            code: "SAFETY_LIMIT_EXCEEDED",
            error: "Too Many Requests",
            message: "Daily re-render safety ceiling exceeded",
            metric: "rerendersPerDay",
            currentUsage: 1000,
            effectiveLimit: 1000,
            retryAfterSeconds: 43200,
          },
          429,
          { "Retry-After": "43200" },
        );
      }
      if (url.endsWith("/credentials/crd_long")) {
        longRetryAttempts += 1;
        return jsonResponse(
          {
            statusCode: 429,
            code: "RATE_LIMIT_EXCEEDED",
            error: "Too Many Requests",
            message: "Rate limit exceeded",
            metric: "apiRateLimitPerMin",
            retryAfterSeconds: 120,
          },
          429,
          { "Retry-After": "120" },
        );
      }
      if (url.endsWith("/credentials/crd_short")) {
        shortRateLimitAttempts += 1;
        if (shortRateLimitAttempts === 1) {
          return jsonResponse(
            {
              statusCode: 429,
              code: "RATE_LIMIT_EXCEEDED",
              error: "Too Many Requests",
              message: "Try again shortly",
              metric: "apiRateLimitPerMin",
              retryAfterSeconds: 0,
            },
            429,
            { "Retry-After": "0" },
          );
        }
        return jsonResponse({ id: "crd_short", status: "ACTIVE" }, 200);
      }
      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
      maxRetries: 2,
    });

    // 1. 402 -> PlanLimitExceededError with body.code preferred over body.error
    let err402: unknown;
    try {
      await client.designs.create({
        name: "Over quota",
        kind: "BADGE",
        starterKey: "badge_tech_hex",
      });
    } catch (err) {
      err402 = err;
    }
    expect(err402).toBeInstanceOf(PlanLimitExceededError);
    expect(err402).toBeInstanceOf(CredifyApiError);
    const planErr = err402 as PlanLimitExceededError;
    expect(planErr.status).toBe(402);
    expect(planErr.code).toBe("PLAN_LIMIT_EXCEEDED");
    expect(planErr.metric).toBe("designs");
    expect(planErr.currentUsage).toBe(5);
    expect(planErr.effectiveLimit).toBe(5);
    expect(planErr.upgradeUrl).toBe("/billing");

    // 2. 429 SAFETY_LIMIT_EXCEEDED -> throws immediately (1 attempt, zero sleep)
    let errSafety: unknown;
    try {
      await client.credentials.reRender("crd_safety", { designSource: "snapshot" });
    } catch (err) {
      errSafety = err;
    }
    expect(safetyAttempts).toBe(1);
    expect(errSafety).toBeInstanceOf(RateLimitExceededError);
    const safetyErr = errSafety as RateLimitExceededError;
    expect(safetyErr.status).toBe(429);
    expect(safetyErr.code).toBe("SAFETY_LIMIT_EXCEEDED");
    expect(safetyErr.metric).toBe("rerendersPerDay");
    expect(safetyErr.retryAfterSeconds).toBe(43200);

    // 3. 429 RATE_LIMIT_EXCEEDED with Retry-After > 60 -> throws immediately (1 attempt, zero sleep)
    let errLong: unknown;
    try {
      await client.credentials.get("crd_long");
    } catch (err) {
      errLong = err;
    }
    expect(longRetryAttempts).toBe(1);
    expect(errLong).toBeInstanceOf(RateLimitExceededError);
    expect((errLong as RateLimitExceededError).code).toBe("RATE_LIMIT_EXCEEDED");
    expect((errLong as RateLimitExceededError).retryAfterSeconds).toBe(120);

    // 4. 429 RATE_LIMIT_EXCEEDED with Retry-After <= 60 -> retries automatically and succeeds
    const shortRes = await client.credentials.get("crd_short");
    expect(shortRes.id).toBe("crd_short");
    expect(shortRateLimitAttempts).toBe(2);
  });

  it("supports F040 dedicated /credentials/dry-run, webhooks.rotateSecret, dual-key signatures, NOT_YET_VALID status, and idempotency keys", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/api/v1/credentials/dry-run") && init.method === "POST") {
        return jsonResponse({
          dryRun: true,
          valid: true,
          isTest: false,
          issuerDid: "did:web:acme.edu",
        });
      }
      if (url.includes("/api/v1/credentials?status=NOT_YET_VALID") && init.method === "GET") {
        return jsonResponse({ data: [], nextCursor: null, hasMore: false });
      }
      if (url.includes("/api/v1/batches?isTest=true") && init.method === "GET") {
        return jsonResponse({ data: [], nextCursor: null, hasMore: false });
      }
      if (url.endsWith("/api/v1/webhooks") && init.method === "POST") {
        return jsonResponse({ endpoint: { id: "whk_1" }, secret: "cred_whs_new" }, 201);
      }
      if (url.endsWith("/api/v1/webhooks/whk_1/rotate-secret") && init.method === "POST") {
        return jsonResponse({
          endpoint: { id: "whk_1" },
          secret: "cred_whs_rotated",
          previousSecretExpiresAt: "2026-12-28T20:00:00.000Z",
        });
      }
      if (url.endsWith("/api/v1/webhooks/deliveries/whd_1/replay") && init.method === "POST") {
        return jsonResponse({ id: "whd_2", status: "PENDING" }, 202);
      }
      if (url.endsWith("/api/v1/achievements/ach_1/endorsements") && init.method === "POST") {
        return jsonResponse({ attachment: { id: "att-1" }, items: [] }, 201);
      }
      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const dryRes = await client.credentials.dryRun({
      recipientName: "Ada",
      recipientEmail: "ada@example.edu",
      achievementName: "Honors",
      achievementDescription: "Dry run check",
    });
    expect(dryRes.dryRun).toBe(true);
    expect(calls[0]!.url).toBe("https://api.example.edu/api/v1/credentials/dry-run");

    await client.credentials.list({ status: "NOT_YET_VALID" });
    await client.batches.list({ isTest: "true" });

    await client.webhooks.createEndpoint(
      { url: "https://hooks.example.edu/credify", events: ["credential.issued"] },
      { idempotencyKey: "idem-wh-create" },
    );
    expect((calls[3]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "idem-wh-create",
    );

    const rotated = await client.webhooks.rotateSecret(
      "whk_1",
      { gracePeriodHours: 24 },
      { idempotencyKey: "idem-wh-rotate" },
    );
    expect(rotated.secret).toBe("cred_whs_rotated");
    expect(rotated.previousSecretExpiresAt).toBe("2026-12-28T20:00:00.000Z");
    expect((calls[4]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "idem-wh-rotate",
    );

    await client.webhooks.replayDelivery("whd_1", { idempotencyKey: "idem-wh-replay" });
    expect((calls[5]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "idem-wh-replay",
    );

    await client.achievements.attachEndorsement(
      "ach_1",
      { endorsement: { type: ["VerifiableCredential", "EndorsementCredential"] } },
      { idempotencyKey: "idem-end-attach" },
    );
    expect((calls[6]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "idem-end-attach",
    );

    // Dual-key v1= header verifies under both new and previous secrets
    const payload = JSON.stringify({ event: "credential.issued" });
    const ts = 1_800_000_000;
    const newSecret = "cred_whs_new_secret_123456";
    const oldSecret = "cred_whs_old_secret_123456";
    const sigNew = createHmac("sha256", newSecret).update(`${ts}.${payload}`, "utf8").digest("hex");
    const sigOld = createHmac("sha256", oldSecret).update(`${ts}.${payload}`, "utf8").digest("hex");
    const dualHeader = `t=${ts},v1=${sigNew},v1=${sigOld}`;

    const verifiedNew = await verifyWebhookSignature({
      payload,
      signatureHeader: dualHeader,
      secret: newSecret,
      nowSeconds: ts + 5,
    });
    expect(verifiedNew.signature).toBe(sigNew);

    const verifiedOld = await verifyWebhookSignature({
      payload,
      signatureHeader: dualHeader,
      secret: oldSecret,
      nowSeconds: ts + 5,
    });
    expect(verifiedOld.signature).toBe(sigOld);
  });

  it("exposes F041 credentials.resendEmail (with Idempotency-Key) and designs.uploadAsset", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith("/api/v1/credentials/crd_1/resend-email") && init.method === "POST") {
        return jsonResponse({ credentialId: "crd_1", jobId: "job_1", status: "QUEUED" }, 202);
      }
      if (url.endsWith("/api/v1/designs/assets") && init.method === "POST") {
        return jsonResponse(
          {
            storageKey: "public/designs/org_1/assets/123e4567-e89b-12d3-a456-426614174000.png",
            contentType: "image/png",
            sizeBytes: 68,
            url: "/api/public/designs/assets/org_1/123e4567-e89b-12d3-a456-426614174000.png",
          },
          201,
        );
      }
      return jsonResponse({ message: "Not found" }, 404);
    });

    const client = new CredifyClient({
      apiKey: "cred_live_test",
      baseUrl: "https://api.example.edu/api/v1",
      fetch: mockFetch as typeof globalThis.fetch,
    });

    const resend = await client.credentials.resendEmail("crd_1", {
      idempotencyKey: "idem-resend-1",
    });
    expect(resend).toEqual({ credentialId: "crd_1", jobId: "job_1", status: "QUEUED" });
    expect((calls[0]!.init.headers as Record<string, string>)["Idempotency-Key"]).toBe(
      "idem-resend-1",
    );

    const uploaded = await client.designs.uploadAsset({
      fileName: "dean-signature.png",
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
    });
    expect(uploaded.contentType).toBe("image/png");
    expect(uploaded.storageKey).toContain("public/designs/org_1/assets/");
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({
      fileName: "dean-signature.png",
      mimeType: "image/png",
      dataBase64: "iVBORw0KGgo=",
    });
  });
});
