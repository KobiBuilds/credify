import { ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { Prisma } from "../../database/generated/prisma/client.js";
import { RateLimiterService } from "../auth/rate-limiter.service.js";
import { EmailVelocityRampService } from "../mail/email-velocity-ramp.service.js";
import { PlaygroundService } from "../playground/playground.service.js";
import { SafetyLimitExceededException } from "../billing/safety-limit-exceeded.exception.js";
import { OrgStorageAccountingService } from "../../providers/storage/org-storage-accounting.service.js";
import { B2bCredentialsService } from "./b2b-credentials.service.js";
import { IdempotencyService } from "./idempotency.service.js";

describe("F040 Runtime Resilience — Idempotency Leases, Redis Recovery, Storage Batching, Batch Refunds & Playground Caps", () => {
  it("reclaims stale (>120s) statusCode=null idempotency locks in both lookupReadOnly and acquireInFlightLock and caps Redis cache size at 16 KiB with 300s TTL", async () => {
    const staleDate = new Date(Date.now() - 180_000);
    const deleteStaleInFlightById = vi.fn().mockResolvedValue(1);
    const deleteStaleInFlightByCompositeKey = vi.fn().mockResolvedValue(1);
    const createInFlight = vi
      .fn()
      .mockRejectedValueOnce(
        new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
          code: "P2002",
          clientVersion: "7.0.0",
        }),
      )
      .mockResolvedValueOnce({ id: "idem_reclaimed" });
    const complete = vi.fn().mockResolvedValue({});

    const repo = {
      findByCompositeKey: vi.fn().mockResolvedValue({
        id: "idem_stale",
        workspaceId: "ws_1",
        method: "POST",
        path: "/api/v1/credentials",
        idempotencyKey: "k-stale",
        requestHash: "hash-1",
        statusCode: null,
        responseJson: null,
        createdAt: staleDate,
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
      deleteById: vi.fn(),
      deleteStaleInFlightById,
      deleteStaleInFlightByCompositeKey,
      createInFlight,
      complete,
    };

    const redisSet = vi.fn().mockResolvedValue("OK");
    const fakeIdemRedis = {
      status: "ready",
      get: vi.fn().mockResolvedValue(null),
      set: redisSet,
      quit: vi.fn().mockResolvedValue("OK"),
    };
    const service = new IdempotencyService(
      repo as never,
      {
        isEnabled: () => true,
        getCommandClient: () => fakeIdemRedis,
      } as never,
    );

    // 1. lookupReadOnly reclaims stale lock (>120s) and returns NONE
    const lookup = await service.lookupReadOnly({
      workspaceId: "ws_1",
      method: "POST",
      path: "/api/v1/credentials",
      idempotencyKey: "k-stale",
      requestHash: "hash-1",
    });
    expect(lookup).toEqual({ kind: "NONE" });
    expect(deleteStaleInFlightById).toHaveBeenCalledWith("idem_stale", expect.any(Date));

    // 2. acquireInFlightLock reclaims stale lock on P2002 and retries insert cleanly
    const lock = await service.acquireInFlightLock({
      workspaceId: "ws_1",
      method: "POST",
      path: "/api/v1/credentials",
      idempotencyKey: "k-stale",
      requestHash: "hash-1",
    });
    expect(lock).toEqual({ recordId: "idem_reclaimed" });
    expect(deleteStaleInFlightByCompositeKey).toHaveBeenCalledTimes(1);
    expect(createInFlight).toHaveBeenCalledTimes(2);

    // 3. Small response cached in Redis with 300s TTL; >16 KiB response skipped in Redis
    await service.commitResponse({
      recordId: "idem_reclaimed",
      workspaceId: "ws_1",
      method: "POST",
      path: "/api/v1/credentials",
      idempotencyKey: "k-small",
      requestHash: "hash-1",
      statusCode: 201,
      responseJson: { id: "crd_1" },
    });
    expect(redisSet).toHaveBeenCalledWith(expect.any(String), expect.any(String), "EX", 300);

    redisSet.mockClear();
    await service.commitResponse({
      recordId: "idem_big",
      workspaceId: "ws_1",
      method: "POST",
      path: "/api/v1/credentials",
      idempotencyKey: "k-big",
      requestHash: "hash-2",
      statusCode: 201,
      responseJson: { huge: "x".repeat(20_000) },
    });
    expect(redisSet).not.toHaveBeenCalled();

    await service.onModuleDestroy();
  });

  it("recovers automatically after transient Redis command errors without permanently latching redisReady=false", async () => {
    const rateEvalMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("LOADING Redis is loading the dataset"))
      .mockResolvedValueOnce([1, 59_000]);
    const fakeRateRedis = {
      status: "ready",
      eval: rateEvalMock,
      quit: vi.fn().mockResolvedValue("OK"),
    };
    const rateLimiter = new RateLimiterService({
      isEnabled: () => true,
      getCommandClient: () => fakeRateRedis,
    } as never);

    // Call 1 falls back to in-memory cleanly on transient Redis error
    const r1 = await rateLimiter.consume("k:transient", 5, 60);
    expect(r1.allowed).toBe(true);
    // Call 2 uses Redis again (no permanent latch!)
    const r2 = await rateLimiter.consume("k:transient", 5, 60);
    expect(r2.allowed).toBe(true);
    expect(rateEvalMock).toHaveBeenCalledTimes(2);
    await rateLimiter.onModuleDestroy();

    // Same live readiness recovery for EmailVelocityRampService
    const velEvalMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce([1, 1, 86_400]);
    const fakeVelRedis = {
      status: "ready",
      eval: velEvalMock,
      quit: vi.fn().mockResolvedValue("OK"),
    };
    const velocity = new EmailVelocityRampService(
      {
        findEmailRampStateById: vi.fn().mockResolvedValue({
          id: "org_1",
          planKey: "free",
          createdAt: new Date(),
          verifiedDomain: null,
          smtpConfig: null,
        }),
      } as never,
      { isBillingEnabled: () => true } as never,
      undefined,
      {
        isEnabled: () => true,
        getCommandClient: () => fakeVelRedis,
      } as never,
    );
    await velocity.assertWithinVelocityRamp("org_1", ["a@example.org"], { mode: "sync" });
    await velocity.assertWithinVelocityRamp("org_1", ["b@example.org"], { mode: "sync" });
    expect(velEvalMock).toHaveBeenCalledTimes(2);
    await velocity.onModuleDestroy();
  });

  it("batches multiple artifact StorageObjectStat upserts into a single DB transaction and single org increment", async () => {
    const upsertMock = vi.fn().mockResolvedValue({ storageKey: "k" });
    const orgUpdateMock = vi.fn().mockResolvedValue({ storageUsedBytes: 600n });
    const tx = {
      organization: {
        findFirst: vi.fn().mockResolvedValue({ id: "org_1" }),
        update: orgUpdateMock,
      },
      storageObjectStat: {
        findMany: vi.fn().mockResolvedValue([]),
        upsert: upsertMock,
      },
    };
    const transactionMock = vi.fn(async (cb: (client: typeof tx) => Promise<void>) => cb(tx));
    const prisma = {
      $transaction: transactionMock,
      storageObjectStat: { findUnique: vi.fn(), findMany: vi.fn() },
    };

    const accounting = new OrgStorageAccountingService({} as never, prisma as never);
    await accounting.recordBatchUploadsForOrg("org_1", [
      {
        key: "orgs/org_1/credentials/crd_1/cert.pdf",
        sizeBytes: 100,
        category: "artifact",
      },
      {
        key: "orgs/org_1/credentials/crd_1/cert.png",
        sizeBytes: 100,
        category: "artifact",
      },
      {
        key: "orgs/org_1/credentials/crd_1/cert.svg",
        sizeBytes: 100,
        category: "artifact",
      },
      {
        key: "orgs/org_1/credentials/crd_1/badge.png",
        sizeBytes: 100,
        category: "artifact",
      },
      {
        key: "orgs/org_1/credentials/crd_1/badge.svg",
        sizeBytes: 100,
        category: "artifact",
      },
      {
        key: "orgs/org_1/credentials/crd_1/og.png",
        sizeBytes: 100,
        category: "artifact",
      },
    ]);

    expect(transactionMock).toHaveBeenCalledTimes(1);
    expect(upsertMock).toHaveBeenCalledTimes(6);
    expect(orgUpdateMock).toHaveBeenCalledTimes(1);
    expect(orgUpdateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "org_1" },
        data: { storageUsedBytes: { increment: 600n } },
      }),
    );
  });

  it("enforces both concurrency (503 PLAYGROUND_BUSY) and global rate limit (429 PLAYGROUND_GLOBAL_RATE_LIMIT) in PlaygroundService", async () => {
    const starterAssetService = {
      assertValidStarterKey: vi.fn((k: string) => k),
      getStarterDefinition: vi.fn(() => ({
        key: "cert_classic_gold",
        kind: "CERTIFICATE",
        preset: "LETTER_LANDSCAPE",
        widthPx: 800,
        heightPx: 600,
        transparentBg: false,
        defaultElements: [],
      })),
    };

    // 1. Global rate cap rejection -> 429 PLAYGROUND_GLOBAL_RATE_LIMIT
    const blockedRateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: false,
        remaining: 0,
        retryAfterSeconds: 42,
        resetAtUnix: Math.floor(Date.now() / 1000) + 42,
        currentCount: 61,
      }),
    };
    const svcGlobal = new PlaygroundService(
      starterAssetService as never,
      { renderPreview: vi.fn() } as never,
      blockedRateLimiter as never,
    );

    await expect(
      svcGlobal.renderPreviewPng({
        starterKey: "cert_classic_gold",
        recipientName: "Ada",
        achievementName: "Test",
        issuerName: "Acme",
      } as never),
    ).rejects.toThrow(SafetyLimitExceededException);

    // 2. Concurrency cap rejection -> 503 PLAYGROUND_BUSY
    let releaseRender!: () => void;
    const slowRender = vi.fn(
      () =>
        new Promise<{ pngBuffer: Buffer }>((resolve) => {
          releaseRender = () => resolve({ pngBuffer: Buffer.from("png") });
        }),
    );
    const allowedRateLimiter = {
      consume: vi.fn().mockResolvedValue({
        allowed: true,
        remaining: 59,
        retryAfterSeconds: 60,
        resetAtUnix: Math.floor(Date.now() / 1000) + 60,
        currentCount: 1,
      }),
    };
    const prevMax = process.env.TRY_PLAYGROUND_MAX_CONCURRENT;
    process.env.TRY_PLAYGROUND_MAX_CONCURRENT = "1";
    try {
      const svcConc = new PlaygroundService(
        starterAssetService as never,
        { renderPreview: slowRender } as never,
        allowedRateLimiter as never,
      );
      const first = svcConc.renderPreviewPng({
        starterKey: "cert_classic_gold",
        recipientName: "Ada",
        achievementName: "Test",
        issuerName: "Acme",
      } as never);

      // Yield microtasks so first enters renderPreview and increments activeRenders
      await vi.waitFor(() => {
        expect(svcConc.getActiveRenderCount()).toBe(1);
      });

      await expect(
        svcConc.renderPreviewPng({
          starterKey: "cert_classic_gold",
          recipientName: "Grace",
          achievementName: "Test",
          issuerName: "Acme",
        } as never),
      ).rejects.toThrow(ServiceUnavailableException);

      releaseRender();
      await first;
    } finally {
      if (prevMax === undefined) delete process.env.TRY_PLAYGROUND_MAX_CONCURRENT;
      else process.env.TRY_PLAYGROUND_MAX_CONCURRENT = prevMax;
    }
  });

  it("re-checks credential eligibility on deferred sendCredentialEmail wakeup and reuses existingJobId", async () => {
    const sendForOrganization = vi
      .fn()
      .mockResolvedValue({ provider: "console", messageId: "m-1" });
    const markFailed = vi.fn().mockResolvedValue({});
    const recordStep = vi.fn().mockResolvedValue({});
    const markRunning = vi.fn().mockResolvedValue({});
    const markSucceeded = vi.fn().mockResolvedValue({});
    const createJob = vi.fn();

    const makeCred = (overrides: Record<string, unknown> = {}) => ({
      id: "crd_1",
      publicCode: "abc123",
      organizationId: "org_1",
      workspaceId: "ws_1",
      achievementId: null,
      recipientName: "Ada",
      recipientEmail: "ada@example.org",
      achievementName: "Honors",
      identitySalt: "salt-1",
      badgePngKey: null,
      certificatePngKey: null,
      isTest: false,
      sendRecipientEmail: true,
      status: "ACTIVE",
      validFrom: new Date(Date.now() - 60_000),
      expiresAt: null,
      erasedAt: null,
      ...overrides,
    });

    const findInternalForClaimEmail = vi.fn();
    const svc = new B2bCredentialsService(
      {} as never,
      {
        findSuspensionStateById: vi.fn().mockResolvedValue(null),
        findPortalProfileById: vi.fn().mockResolvedValue({
          id: "org_1",
          name: "Acme",
          logoUrl: null,
          brandPrimaryColor: null,
          portalFooterText: null,
          portalSupportEmail: null,
          hideCredifyBranding: false,
        }),
      } as never,
      {} as never,
      {} as never,
      { findInternalForClaimEmail } as never,
      {} as never,
      {} as never,
      {
        getEffectiveEntitlements: vi.fn().mockResolvedValue({ hideCredifyBranding: false }),
      } as never,
      { getConfiguredBaseOrigin: vi.fn().mockReturnValue("https://certs.example.org") } as never,
      {} as never,
      {} as never,
      { sendForOrganization } as never,
      {} as never,
      undefined,
      undefined,
      {
        markFailed,
        recordStep,
        markRunning,
        markSucceeded,
        createJob,
        findLatestByResource: vi.fn().mockResolvedValue(null),
      } as never,
    );

    // 1. Revoked credential skipped cleanly (and marks existingJobId failed)
    findInternalForClaimEmail.mockResolvedValueOnce(makeCred({ status: "REVOKED" }));
    const revokedRes = await svc.sendCredentialEmail({
      organizationId: "org_1",
      workspaceId: "ws_1",
      credentialId: "crd_1",
      existingJobId: "job_existing_1",
    });
    expect(revokedRes).toEqual({ sent: false, skipped: true, skipReason: "STATUS_REVOKED" });
    expect(sendForOrganization).not.toHaveBeenCalled();
    expect(markFailed).toHaveBeenCalledWith(
      "job_existing_1",
      expect.stringContaining("REVOKED"),
      expect.any(Object),
    );

    // 2. Erased / Expired / Not-Yet-Valid credentials all skipped
    for (const [override, expectedReason] of [
      [{ erasedAt: new Date() }, "ERASED"],
      [{ status: "SUSPENDED" }, "STATUS_SUSPENDED"],
      [{ validFrom: new Date(Date.now() + 3_600_000) }, "NOT_YET_VALID"],
      [{ expiresAt: new Date(Date.now() - 1_000) }, "EXPIRED"],
    ] as const) {
      findInternalForClaimEmail.mockResolvedValueOnce(makeCred(override));
      const res = await svc.sendCredentialEmail({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
      });
      expect(res).toEqual({ sent: false, skipped: true, skipReason: expectedReason });
    }

    // 3. Active credential with forceResend + existingJobId reuses existingJobId (never creates duplicate)
    const prevJwtSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = "test-f040-jwt-secret-minimum-32-bytes";
    try {
      findInternalForClaimEmail.mockResolvedValueOnce(makeCred({ sendRecipientEmail: false }));
      const sentRes = await svc.sendCredentialEmail({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
        forceResend: true,
        existingJobId: "job_resend_2",
      });
      expect(sentRes).toEqual({ sent: true, messageId: "m-1" });
      expect(markRunning).toHaveBeenCalledWith("job_resend_2", expect.any(String));
      expect(createJob).not.toHaveBeenCalled();
      expect(markSucceeded).toHaveBeenCalledWith("job_resend_2", expect.any(Object));
    } finally {
      if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevJwtSecret;
    }
  });

  it("stages batch items before reserving quota and refunds quota + marks FAILED (503) if Temporal fails", async () => {
    const order: string[] = [];
    const uploadMock = vi.fn().mockImplementation(async () => {
      order.push("storage.upload");
      return { key: "k", sizeBytes: 128 };
    });
    const deleteMock = vi.fn().mockImplementation(async () => {
      order.push("storage.delete");
    });
    const reserveCredentialsQuota = vi.fn().mockImplementation(async () => {
      order.push("billing.reserve");
      return { meterQueued: false };
    });
    const refundCredentialsQuota = vi.fn().mockImplementation(async () => {
      order.push("billing.refund");
    });
    const batchCreate = vi.fn().mockResolvedValue({
      id: "bat_fail_1",
      status: "QUEUED",
      totalCount: 1,
      isTest: false,
    });
    const batchUpdateProgress = vi.fn().mockResolvedValue({});
    const startIssueBatchWorkflow = vi
      .fn()
      .mockRejectedValue(new Error("Temporal frontend unreachable"));

    const prisma = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    };

    const flushPostCommitReservationEffects = vi.fn().mockResolvedValue(undefined);
    const svc = new B2bCredentialsService(
      prisma as never,
      {
        findActiveById: vi.fn().mockResolvedValue({ id: "org_1", suspendedAt: null }),
        findSuspensionStateById: vi.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      { findExistingExternalIdsInWorkspace: vi.fn().mockResolvedValue([]) } as never,
      {
        create: batchCreate,
        updateProgress: batchUpdateProgress,
        setWorkflowId: vi.fn(),
      } as never,
      {
        parseHistoricalImportFields: vi.fn(() => ({
          externalId: null,
          issuedAt: new Date(),
          validFrom: new Date(),
          expiresAt: null,
          revokedAt: null,
          revocationReason: null,
        })),
      } as never,
      {
        assertPlanLimit: vi.fn().mockResolvedValue(undefined),
        assertBatchSizeLimit: vi.fn().mockResolvedValue(undefined),
        assertConcurrentBatchesLimit: vi.fn().mockResolvedValue(undefined),
        assertSafetyCeiling: vi.fn().mockResolvedValue(undefined),
        reserveCredentialsQuota,
        refundCredentialsQuota,
        flushPostCommitReservationEffects,
      } as never,
      {} as never,
      {} as never,
      { upload: uploadMock, delete: deleteMock } as never,
      {} as never,
      { startIssueBatchWorkflow } as never,
    );

    await expect(
      svc.issueBatchV1("org_1", "ws_1", null, {
        items: [
          {
            recipientName: "Ada",
            recipientEmail: "ada@example.org",
            achievementName: "Batch Course",
            achievementDescription: "Test batch refund",
          },
        ],
      }),
    ).rejects.toThrow(ServiceUnavailableException);

    // Storage upload happened strictly BEFORE quota reservation
    expect(order.indexOf("storage.upload")).toBeGreaterThanOrEqual(0);
    expect(order.indexOf("billing.reserve")).toBeGreaterThan(order.indexOf("storage.upload"));
    expect(order).toContain("storage.delete");
    expect(order).toContain("billing.refund");
    expect(flushPostCommitReservationEffects).not.toHaveBeenCalled();
    expect(batchUpdateProgress).toHaveBeenCalledWith(
      expect.stringMatching(/^bat_/),
      expect.objectContaining({ status: "FAILED" }),
    );
  });

  it("creates and marks a FAILED RECIPIENT_EMAIL AsyncJob when velocity ramp rejects initial issuance email", async () => {
    const createJob = vi.fn().mockResolvedValue({ id: "job_ramp_1" });
    const markFailed = vi.fn().mockResolvedValue({});
    const assertWithinVelocityRamp = vi
      .fn()
      .mockRejectedValue(new Error("EMAIL_VELOCITY_RAMP_EXCEEDED"));

    const svc = new B2bCredentialsService(
      {} as never,
      {
        findSuspensionStateById: vi.fn().mockResolvedValue(null),
        findPortalProfileById: vi.fn().mockResolvedValue({
          id: "org_1",
          name: "Acme",
          logoUrl: null,
          brandPrimaryColor: null,
          portalFooterText: null,
          portalSupportEmail: null,
          hideCredifyBranding: false,
        }),
      } as never,
      {} as never,
      {} as never,
      {
        findInternalForClaimEmail: vi.fn().mockResolvedValue({
          id: "crd_1",
          publicCode: "abc123",
          organizationId: "org_1",
          workspaceId: "ws_1",
          achievementId: null,
          recipientName: "Ada",
          recipientEmail: "ada@example.org",
          achievementName: "Honors",
          identitySalt: "salt-1",
          badgePngKey: null,
          certificatePngKey: null,
          isTest: false,
          sendRecipientEmail: true,
          status: "ACTIVE",
          validFrom: new Date(Date.now() - 60_000),
          expiresAt: null,
          erasedAt: null,
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      undefined,
      { createJob, markFailed } as never,
      undefined,
      undefined,
      undefined,
      { assertWithinVelocityRamp } as never,
    );

    await expect(
      svc.sendCredentialEmail({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
      }),
    ).rejects.toThrow("EMAIL_VELOCITY_RAMP_EXCEEDED");

    expect(createJob).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "RECIPIENT_EMAIL",
        status: "RUNNING",
        resourceId: "crd_1",
      }),
    );
    expect(markFailed).toHaveBeenCalledWith(
      "job_ramp_1",
      expect.stringContaining("EMAIL_VELOCITY_RAMP_EXCEEDED"),
      expect.objectContaining({ failedCount: 1 }),
    );
  });

  it("marks RECIPIENT_EMAIL job FAILED and throws 503 when resendCredentialEmail Temporal dispatch fails", async () => {
    const createJob = vi.fn().mockResolvedValue({ id: "job_resend_fail" });
    const markFailed = vi.fn().mockResolvedValue({});
    const startSendCredentialEmailWorkflow = vi
      .fn()
      .mockRejectedValue(new Error("Temporal unavailable"));

    const svc = new B2bCredentialsService(
      {} as never,
      { findSuspensionStateById: vi.fn().mockResolvedValue(null) } as never,
      {} as never,
      {} as never,
      {
        findInternalForClaimEmail: vi.fn().mockResolvedValue({
          id: "crd_1",
          publicCode: "abc123",
          organizationId: "org_1",
          workspaceId: "ws_1",
          achievementId: null,
          recipientName: "Ada",
          recipientEmail: "ada@example.org",
          achievementName: "Honors",
          identitySalt: "salt-1",
          badgePngKey: null,
          certificatePngKey: null,
          isTest: false,
          sendRecipientEmail: true,
          status: "ACTIVE",
          validFrom: new Date(Date.now() - 60_000),
          expiresAt: null,
          erasedAt: null,
        }),
      } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { startSendCredentialEmailWorkflow } as never,
      undefined,
      undefined,
      { createJob, markFailed } as never,
    );

    await expect(svc.resendCredentialEmail("org_1", "ws_1", "crd_1")).rejects.toThrow(
      ServiceUnavailableException,
    );

    expect(markFailed).toHaveBeenCalledWith(
      expect.stringMatching(/^job_/),
      expect.stringContaining("Temporal unavailable"),
      expect.objectContaining({ failedCount: 1 }),
    );
  });

  it("persists deterministic temporalWorkflowId upfront without post-dispatch setWorkflowId updates and enforces deterministic preflight error precedence (F042 AC-5)", async () => {
    const batchCreate = vi.fn().mockResolvedValue({
      id: "bat_ok_1",
      status: "QUEUED",
      totalCount: 1,
      isTest: false,
    });
    const batchSetWorkflowId = vi.fn();
    const jobCreate = vi.fn().mockResolvedValue({ id: "job_ok_1" });
    const jobSetWorkflowId = vi.fn();
    const startIssueBatchWorkflow = vi
      .fn()
      .mockImplementation(async (input: { batchId: string }) => ({
        workflowId: `issue-batch:${input.batchId}`,
      }));

    const prisma = {
      $transaction: vi.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb({})),
    };

    const assertBatchSizeLimit = vi.fn().mockResolvedValue(undefined);
    const assertConcurrentBatchesLimit = vi.fn().mockResolvedValue(undefined);

    const svc = new B2bCredentialsService(
      prisma as never,
      {
        findActiveById: vi.fn().mockResolvedValue({ id: "org_1", suspendedAt: null }),
        findSuspensionStateById: vi.fn().mockResolvedValue(null),
      } as never,
      {} as never,
      {} as never,
      { findExistingExternalIdsInWorkspace: vi.fn().mockResolvedValue([]) } as never,
      {
        create: batchCreate,
        updateProgress: vi.fn(),
        setWorkflowId: batchSetWorkflowId,
      } as never,
      {
        parseHistoricalImportFields: vi.fn(() => ({
          externalId: null,
          issuedAt: new Date(),
          validFrom: new Date(),
          expiresAt: null,
          revokedAt: null,
          revocationReason: null,
        })),
      } as never,
      {
        assertPlanLimit: vi.fn().mockResolvedValue(undefined),
        assertBatchSizeLimit,
        assertConcurrentBatchesLimit,
        assertSafetyCeiling: vi.fn().mockResolvedValue(undefined),
        reserveCredentialsQuota: vi.fn().mockResolvedValue({ meterQueued: false }),
        flushPostCommitReservationEffects: vi.fn().mockResolvedValue(undefined),
      } as never,
      {} as never,
      {} as never,
      {
        upload: vi.fn().mockResolvedValue({ key: "k", sizeBytes: 128 }),
        delete: vi.fn().mockResolvedValue(undefined),
      } as never,
      {} as never,
      { startIssueBatchWorkflow } as never,
      undefined,
      undefined,
      { createJob: jobCreate, setWorkflowId: jobSetWorkflowId, markFailed: vi.fn() } as never,
    );

    // 1. Happy path issueBatchV1 persists temporalWorkflowId upfront & skips post-dispatch setWorkflowId
    const v1Res = await svc.issueBatchV1("org_1", "ws_1", "usr_1", {
      items: [
        {
          recipientName: "Ada",
          recipientEmail: "ada@example.org",
          achievementName: "Batch Course",
          achievementDescription: "Upfront workflowId test",
        },
      ],
    });
    expect(batchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: v1Res.batchId,
        temporalWorkflowId: `issue-batch:${v1Res.batchId}`,
      }),
      expect.anything(),
    );
    expect(jobCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: v1Res.batchId,
        temporalWorkflowId: `issue-batch:${v1Res.batchId}`,
      }),
    );
    expect(batchSetWorkflowId).not.toHaveBeenCalled();
    expect(jobSetWorkflowId).not.toHaveBeenCalled();

    // 2. Happy path enqueuePreparedBatchV2 also persists temporalWorkflowId upfront & skips setWorkflowId
    batchCreate.mockClear();
    jobCreate.mockClear();
    const v2Res = await svc.enqueuePreparedBatchV2({
      organizationId: "org_1",
      workspaceId: "ws_1",
      createdByUserId: "usr_1",
      achievementId: null,
      isTest: false,
      sourceFileName: "roster.csv",
      items: [
        {
          index: 0,
          recipientName: "Grace",
          recipientEmail: "grace@example.org",
          achievementName: "Roster Course",
          achievementDescription: "Prepared batch test",
          statusMode: "REVOCATION_ONLY",
          sendRecipientEmail: true,
        },
      ],
    });
    expect(batchCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        id: v2Res.batchId,
        temporalWorkflowId: `issue-batch:${v2Res.batchId}`,
      }),
      expect.anything(),
    );
    expect(jobCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        resourceId: v2Res.batchId,
        temporalWorkflowId: `issue-batch:${v2Res.batchId}`,
      }),
    );
    expect(batchSetWorkflowId).not.toHaveBeenCalled();
    expect(jobSetWorkflowId).not.toHaveBeenCalled();

    // 3. Deterministic preflight rejection precedence: batchSize error wins even when concurrentBatches rejects faster
    assertBatchSizeLimit.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          setTimeout(() => reject(new Error("BATCH_SIZE_FIRST")), 10);
        }),
    );
    assertConcurrentBatchesLimit.mockRejectedValueOnce(new Error("CONCURRENT_SECOND"));

    await expect(
      svc.issueBatchV1("org_1", "ws_1", "usr_1", {
        items: [
          {
            recipientName: "Ada",
            recipientEmail: "ada@example.org",
            achievementName: "Course",
            achievementDescription: "Desc",
          },
        ],
      }),
    ).rejects.toThrow("BATCH_SIZE_FIRST");
  });
});
