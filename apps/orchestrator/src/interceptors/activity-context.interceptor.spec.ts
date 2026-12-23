import { Logger } from "@nestjs/common";
import type { Context as ActivityContext } from "@temporalio/activity";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as serverPkg from "@credify/server";
import { RequestContextStore, type RequestContextData } from "@credify/server";
import {
  CredifyActivityContextInterceptor,
  sanitizeCorrelationId,
} from "./activity-context.interceptor.js";

function createFakeActivityContext(overrides?: {
  workflowId?: string;
  omitWorkflowExecution?: boolean;
  activityId?: string;
  activityType?: string;
  taskQueue?: string;
  attempt?: number;
}): ActivityContext {
  return {
    info: {
      ...(overrides?.omitWorkflowExecution
        ? {}
        : {
            workflowExecution: {
              workflowId: overrides?.workflowId ?? "issue-batch-v4:batch-1",
              runId: "run-1",
            },
          }),
      activityId: overrides?.activityId ?? "act-1",
      activityType: overrides?.activityType ?? "signSingleBatchItemV1",
      taskQueue: overrides?.taskQueue ?? "main",
      attempt: overrides?.attempt ?? 2,
    },
  } as unknown as ActivityContext;
}

describe("CredifyActivityContextInterceptor (F029 AC-4)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sanitizes opaque IDs and rejects emails, control characters, blank, or >128 char values", () => {
    expect(sanitizeCorrelationId("  batch-123  ")).toBe("batch-123");
    expect(sanitizeCorrelationId("student@example.com")).toBeUndefined();
    expect(sanitizeCorrelationId("bad\nvalue")).toBeUndefined();
    expect(sanitizeCorrelationId("bad\tvalue")).toBeUndefined();
    expect(sanitizeCorrelationId("   ")).toBeUndefined();
    expect(sanitizeCorrelationId("a".repeat(129))).toBeUndefined();
    expect(sanitizeCorrelationId(12345)).toBeUndefined();
  });

  it("binds allowlisted non-PII IDs into RequestContextStore and ignores PII fields on success", async () => {
    const ctx = createFakeActivityContext({ workflowId: "issue-batch-v4:batch-42" });
    const interceptor = new CredifyActivityContextInterceptor(ctx);

    let observedCtx: RequestContextData | undefined;
    const result = await interceptor.execute(
      {
        args: [
          {
            organizationId: "org-42",
            workspaceId: "ws-42",
            batchId: "batch-42",
            jobId: "job-42",
            credentialId: "cred-42",
            recipientEmail: "alice@example.com",
            recipientName: "Alice Student",
            email: "alice@example.com",
            payload: { secret: "should-never-be-read" },
          },
        ],
        headers: {},
      },
      async () => {
        observedCtx = { ...RequestContextStore.get()! };
        return "ok-result";
      },
    );

    expect(result).toBe("ok-result");
    expect(observedCtx).toEqual({
      requestId: "issue-batch-v4:batch-42",
      orgId: "org-42",
      workspaceId: "ws-42",
      batchId: "batch-42",
      asyncJobId: "job-42",
      workflowId: "issue-batch-v4:batch-42",
      credentialId: "cred-42",
    });
    expect(JSON.stringify(observedCtx)).not.toContain("alice@example.com");
    expect(JSON.stringify(observedCtx)).not.toContain("Alice Student");
  });

  it("handles missing ctx.info.workflowExecution gracefully and rejects @ in ID slots", async () => {
    const ctx = createFakeActivityContext({
      omitWorkflowExecution: true,
      activityId: "activity-fallback-9",
    });
    const interceptor = new CredifyActivityContextInterceptor(ctx);

    let observedCtx: RequestContextData | undefined;
    await interceptor.execute(
      {
        args: [
          {
            orgId: "not-an-org@example.com",
            asyncJobId: "job-99",
          },
        ],
        headers: {},
      },
      async () => {
        observedCtx = { ...RequestContextStore.get()! };
        return undefined;
      },
    );

    expect(observedCtx).toEqual({
      requestId: "activity-fallback-9",
      asyncJobId: "job-99",
    });
  });

  it("logs structured failure metadata and captures Sentry inside RequestContextStore.run before rethrowing untouched", async () => {
    const ctx = createFakeActivityContext({
      workflowId: "issue-credential:cred-77",
      activityType: "renderAndBakeCredentialV1",
      taskQueue: "render",
      attempt: 3,
    });
    const interceptor = new CredifyActivityContextInterceptor(ctx);

    let ctxAtLogTime: RequestContextData | undefined;
    let ctxAtSentryTime: RequestContextData | undefined;

    const loggerErrorSpy = vi.spyOn(Logger.prototype, "error").mockImplementation(() => {
      ctxAtLogTime = RequestContextStore.get() ? { ...RequestContextStore.get()! } : undefined;
    });
    const sentrySpy = vi.spyOn(serverPkg, "captureSentryException").mockImplementation(() => {
      ctxAtSentryTime = RequestContextStore.get() ? { ...RequestContextStore.get()! } : undefined;
      return "evt-act-1";
    });

    const boom = Object.assign(new Error("SVG render timeout"), { code: "RENDER_TIMEOUT" });

    await expect(
      interceptor.execute(
        {
          args: [
            {
              organizationId: "org-77",
              workspaceId: "ws-77",
              batchId: "batch-77",
              asyncJobId: "job-77",
              credentialId: "cred-77",
              recipientEmail: "hidden@example.com",
            },
          ],
          headers: {},
        },
        async () => {
          throw boom;
        },
      ),
    ).rejects.toBe(boom);

    const expectedCtx: RequestContextData = {
      requestId: "issue-credential:cred-77",
      orgId: "org-77",
      workspaceId: "ws-77",
      batchId: "batch-77",
      asyncJobId: "job-77",
      workflowId: "issue-credential:cred-77",
      credentialId: "cred-77",
    };

    expect(ctxAtLogTime).toEqual(expectedCtx);
    expect(ctxAtSentryTime).toEqual(expectedCtx);

    expect(loggerErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining('Temporal activity "renderAndBakeCredentialV1" failed'),
      boom.stack,
      {
        activityType: "renderAndBakeCredentialV1",
        taskQueue: "render",
        attempt: 3,
        workflowId: "issue-credential:cred-77",
        errorCode: "RENDER_TIMEOUT",
      },
    );
    expect(sentrySpy).toHaveBeenCalledWith(boom, {
      activityType: "renderAndBakeCredentialV1",
      taskQueue: "render",
      attempt: 3,
      workflowId: "issue-credential:cred-77",
      errorCode: "RENDER_TIMEOUT",
    });
  });

  it("falls back to Error.name or UNKNOWN_ERROR when error lacks a valid code", async () => {
    const ctx = createFakeActivityContext({ omitWorkflowExecution: true, activityId: "" });
    const interceptor = new CredifyActivityContextInterceptor(ctx);

    vi.spyOn(Logger.prototype, "error").mockImplementation(() => {});
    const sentrySpy = vi.spyOn(serverPkg, "captureSentryException").mockReturnValue(null);

    const rangeErr = new RangeError("row index out of bounds");
    await expect(
      interceptor.execute({ args: [], headers: {} }, async () => {
        throw rangeErr;
      }),
    ).rejects.toBe(rangeErr);

    expect(sentrySpy).toHaveBeenCalledWith(rangeErr, {
      activityType: "signSingleBatchItemV1",
      taskQueue: "main",
      attempt: 2,
      errorCode: "RangeError",
    });

    await expect(
      interceptor.execute({ args: [], headers: {} }, async () => {
        throw "raw-failure";
      }),
    ).rejects.toBe("raw-failure");

    expect(sentrySpy).toHaveBeenCalledWith("raw-failure", {
      activityType: "signSingleBatchItemV1",
      taskQueue: "main",
      attempt: 2,
      errorCode: "UNKNOWN_ERROR",
    });
  });
});
