import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AsyncJobsService, type AsyncJobScopeContext } from "./async-jobs.service.js";
import type { AsyncJobRecord } from "../../database/repositories/async-job.repository.js";

function makeJobRecord(overrides: Partial<AsyncJobRecord> = {}): AsyncJobRecord {
  const now = new Date("2026-12-01T12:00:00.000Z");
  return {
    id: "job-1",
    organizationId: "org-1",
    workspaceId: "ws-1",
    type: "BATCH_ISSUANCE",
    status: "RUNNING",
    isTest: false,
    resourceType: "batch",
    resourceId: "batch-1",
    title: "Batch Issuance (5 credentials)",
    progressCurrent: 2,
    progressTotal: 5,
    failedCount: 0,
    attemptCount: 1,
    temporalWorkflowId: "issue-batch-v4:batch-1",
    createdByUserId: "user-1",
    errorSummary: null,
    metadataJson: null,
    cancelRequestedAt: null,
    startedAt: now,
    finishedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("AsyncJobsService (F022)", () => {
  const scope: AsyncJobScopeContext = {
    organizationId: "org-1",
    workspaceId: "ws-1",
    includeOrgDataExports: false,
    actorUserId: "user-1",
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("enforces non-null workspaceId for workspace jobs and permits null workspaceId only for DATA_EXPORT", async () => {
    const repo = {
      create: vi.fn(async (data: Record<string, unknown>) =>
        makeJobRecord({
          id: "job-export-1",
          workspaceId: (data.workspaceId as string | null) ?? null,
          type: data.type as AsyncJobRecord["type"],
          status: "QUEUED",
        }),
      ),
      createEvent: vi.fn().mockResolvedValue({
        id: "ev-1",
        jobId: "job-export-1",
        step: "queued",
        status: "info",
        message: "Queued",
        detailJson: null,
        createdAt: new Date(),
      }),
    };

    const service = new AsyncJobsService(repo as never);

    await expect(
      service.createJob({
        organizationId: "org-1",
        workspaceId: null,
        type: "BATCH_ISSUANCE",
        resourceType: "batch",
        resourceId: "batch-1",
        title: "Invalid",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    const exportJob = await service.createJob({
      organizationId: "org-1",
      workspaceId: null,
      type: "DATA_EXPORT",
      resourceType: "dsar_request",
      resourceId: "dsar-1",
      title: "DSAR Export",
    });
    expect(exportJob.workspaceId).toBeNull();
    expect(exportJob.type).toBe("DATA_EXPORT");
    await service.onModuleDestroy();
  });

  it("isolates SSE pub/sub stream events by workspace, mode, and org-admin DATA_EXPORT permission", async () => {
    const repo = {
      create: vi.fn(async (data: Record<string, unknown>) =>
        makeJobRecord({
          id: String(data.id ?? "job-stream"),
          organizationId: String(data.organizationId),
          workspaceId: (data.workspaceId as string | null) ?? null,
          type: data.type as AsyncJobRecord["type"],
          isTest: Boolean(data.isTest),
          status: "QUEUED",
        }),
      ),
      createEvent: vi.fn().mockResolvedValue({
        id: "ev-1",
        jobId: "job-stream",
        step: "queued",
        status: "info",
        message: "Queued",
        detailJson: null,
        createdAt: new Date(),
      }),
    };

    const service = new AsyncJobsService(repo as never);
    const memberEvents: string[] = [];
    const adminEvents: string[] = [];

    const unsubMember = await service.subscribeWorkspaceStream(
      { organizationId: "org-1", workspaceId: "ws-1", includeOrgDataExports: false },
      (ev) => {
        if (ev.job) memberEvents.push(ev.job.id);
      },
    );
    const unsubAdmin = await service.subscribeWorkspaceStream(
      { organizationId: "org-1", workspaceId: "ws-1", includeOrgDataExports: true },
      (ev) => {
        if (ev.job) adminEvents.push(ev.job.id);
      },
    );

    await service.createJob({
      id: "ws-job",
      organizationId: "org-1",
      workspaceId: "ws-1",
      type: "CREDENTIAL_RENDER",
      resourceType: "credential",
      resourceId: "cred-1",
      title: "Render",
    });
    await service.createJob({
      id: "other-ws-job",
      organizationId: "org-1",
      workspaceId: "ws-2",
      type: "CREDENTIAL_RENDER",
      resourceType: "credential",
      resourceId: "cred-2",
      title: "Other WS",
    });
    await service.createJob({
      id: "dsar-job",
      organizationId: "org-1",
      workspaceId: null,
      type: "DATA_EXPORT",
      resourceType: "dsar_request",
      resourceId: "dsar-1",
      title: "Admin DSAR",
    });

    expect(memberEvents).toEqual(["ws-job"]);
    expect(adminEvents).toEqual(["ws-job", "dsar-job"]);

    await unsubMember();
    await unsubAdmin();
    await service.onModuleDestroy();
  });

  it("signals cancelBatch on V4 workflows, handles WorkflowNotFoundError as 409 when terminal, and rejects non-batch cancel", async () => {
    const activeJob = makeJobRecord({
      id: "job-v4",
      status: "RUNNING",
      temporalWorkflowId: "issue-batch-v4:batch-1",
    });
    const repo = {
      findByIdScoped: vi.fn().mockResolvedValue(activeJob),
      findById: vi.fn().mockResolvedValue(activeJob),
      update: vi.fn().mockResolvedValue(activeJob),
      createEvent: vi.fn().mockResolvedValue({
        id: "ev-cancel",
        jobId: "job-v4",
        step: "cancelled",
        status: "warning",
        message: "Cancelled",
        detailJson: null,
        createdAt: new Date(),
      }),
    };
    const temporalClient = {
      signalCancelBatchWorkflow: vi.fn().mockResolvedValue(undefined),
      cancelWorkflow: vi.fn().mockResolvedValue(undefined),
    };

    const service = new AsyncJobsService(
      repo as never,
      undefined,
      undefined,
      undefined,
      temporalClient as never,
    );

    await service.cancelJob(scope, "job-v4");
    expect(temporalClient.signalCancelBatchWorkflow).toHaveBeenCalledWith("issue-batch-v4:batch-1");

    // Workflow already completed before cancel arrived -> 409 Conflict
    temporalClient.signalCancelBatchWorkflow.mockRejectedValueOnce(
      Object.assign(new Error("Workflow execution already completed"), {
        name: "WorkflowNotFoundError",
      }),
    );
    repo.findById.mockResolvedValueOnce(makeJobRecord({ id: "job-v4", status: "SUCCEEDED" }));
    await expect(service.cancelJob(scope, "job-v4")).rejects.toBeInstanceOf(ConflictException);

    // Non-batch job cannot be cancelled
    repo.findByIdScoped.mockResolvedValueOnce(
      makeJobRecord({ id: "job-email", type: "RECIPIENT_EMAIL", status: "RUNNING" }),
    );
    await expect(service.cancelJob(scope, "job-email")).rejects.toBeInstanceOf(ConflictException);
    await service.onModuleDestroy();
  });

  it("retries failed batch rows from errorsStorageKey with skipQuotaReservation=true and retries failed renders with unique workflowIdSuffix", async () => {
    const failedBatchJob = makeJobRecord({
      id: "job-batch-fail",
      type: "BATCH_ISSUANCE",
      status: "PARTIAL_FAILURE",
      resourceId: "batch-old",
      attemptCount: 1,
      failedCount: 2,
    });
    const repo = {
      findByIdScoped: vi.fn().mockResolvedValue(failedBatchJob),
      create: vi.fn(async (data: Record<string, unknown>) =>
        makeJobRecord({
          id: String(data.id ?? "job-retry-1"),
          type: data.type as AsyncJobRecord["type"],
          status: "QUEUED",
          attemptCount: Number(data.attemptCount ?? 2),
          metadataJson: data.metadataJson as AsyncJobRecord["metadataJson"],
        }),
      ),
      update: vi.fn(async (_id: string, data: Record<string, unknown>) =>
        makeJobRecord({
          id: "job-retry-1",
          status: "QUEUED",
          attemptCount: 2,
          temporalWorkflowId: String(data.temporalWorkflowId ?? ""),
        }),
      ),
      createEvent: vi.fn().mockResolvedValue({
        id: "ev-1",
        jobId: "job-retry-1",
        step: "queued",
        status: "info",
        message: "Queued",
        detailJson: null,
        createdAt: new Date(),
      }),
    };
    const batchRepo = {
      findByIdInWorkspace: vi.fn().mockResolvedValue({
        id: "batch-old",
        organizationId: "org-1",
        workspaceId: "ws-1",
        achievementId: "ach-1",
        certificateDesignId: "cert-design-1",
        badgeDesignId: "badge-design-1",
        isTest: false,
        sourceFileName: "cohort.csv",
        itemsStorageKey: "batches/org-1/batch-old/items.json",
        errorsStorageKey: "private/batches/org-1/batch-old/errors.json",
        errorsJson: [{ index: 1, recipientEmail: "b@acme.edu", reason: "Old truncated" }],
      }),
      create: vi.fn().mockResolvedValue({}),
      setWorkflowId: vi.fn().mockResolvedValue({}),
    };
    const credRepo = {
      findIssuerByIdInWorkspace: vi.fn().mockResolvedValue({
        id: "cred-1",
        achievementName: "Cloud Architect",
        certificateDesignId: "cert-design-1",
        badgeDesignId: null,
        isTest: false,
        revision: 3,
      }),
    };
    const storage = {
      get: vi.fn(async (key: string) => {
        if (key.endsWith("errors.json")) {
          return {
            body: Buffer.from(
              JSON.stringify([
                { index: 0, recipientEmail: "=SUM(A1)", reason: "Bad field" },
                { index: 2, recipientEmail: "c@acme.edu", reason: "Timeout" },
              ]),
            ),
          };
        }
        return {
          body: Buffer.from(
            JSON.stringify([
              { index: 0, recipientName: "A", recipientEmail: "=SUM(A1)" },
              { index: 1, recipientName: "B", recipientEmail: "b@acme.edu" },
              { index: 2, recipientName: "C", recipientEmail: "c@acme.edu" },
            ]),
          ),
        };
      }),
      upload: vi.fn().mockResolvedValue({ key: "uploaded" }),
    };
    const temporal = {
      startIssueBatchWorkflowV5: vi
        .fn()
        .mockResolvedValue({ workflowId: "issue-batch-v5:new-batch" }),
      startReRenderCredentialWorkflowV2: vi
        .fn()
        .mockResolvedValue({ workflowId: "re-render-credential-v2:cred-1:r3:retry-xyz" }),
    };

    const service = new AsyncJobsService(
      repo as never,
      batchRepo as never,
      credRepo as never,
      storage as never,
      temporal as never,
    );

    // 1. Batch retry
    const retriedBatch = await service.retryJob(scope, "job-batch-fail");
    expect(retriedBatch.attemptCount).toBe(2);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    const uploadedPayload = JSON.parse(
      (storage.upload.mock.calls[0]![0] as { body: Buffer }).body.toString("utf8"),
    ) as Array<{ recipientEmail: string }>;
    expect(uploadedPayload).toHaveLength(2);
    expect(temporal.startIssueBatchWorkflowV5).toHaveBeenCalledTimes(1);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        attemptCount: 2,
        metadataJson: expect.objectContaining({ skipQuotaReservation: true }),
      }),
    );

    // 2. Render retry uses workflowIdSuffix
    repo.findByIdScoped.mockResolvedValueOnce(
      makeJobRecord({
        id: "job-render-fail",
        type: "CREDENTIAL_RENDER",
        status: "FAILED",
        resourceType: "credential",
        resourceId: "cred-1",
      }),
    );
    await service.retryJob(scope, "job-render-fail");
    expect(temporal.startReRenderCredentialWorkflowV2).toHaveBeenCalledWith(
      expect.objectContaining({ credentialId: "cred-1", revision: 3 }),
      expect.objectContaining({ workflowIdSuffix: expect.stringMatching(/^retry-/) }),
    );

    // 3. Formula-safe CSV export
    repo.findByIdScoped.mockResolvedValueOnce(failedBatchJob);
    const { filename, csv } = await service.exportFailedRowsCsv(scope, "job-batch-fail");
    expect(filename).toBe("job-job-batch-fail-errors.csv");
    expect(csv).toContain("row_index,recipient_email,reason");
    expect(csv).toContain("'=SUM(A1)");

    // 4. 404 on unknown job and 400 on non-batch CSV
    repo.findByIdScoped.mockResolvedValueOnce(null);
    await expect(service.exportFailedRowsCsv(scope, "missing")).rejects.toBeInstanceOf(
      NotFoundException,
    );

    repo.findByIdScoped.mockResolvedValueOnce(
      makeJobRecord({ id: "job-email", type: "RECIPIENT_EMAIL" }),
    );
    await expect(service.exportFailedRowsCsv(scope, "job-email")).rejects.toBeInstanceOf(
      BadRequestException,
    );

    await service.onModuleDestroy();
  });
});
