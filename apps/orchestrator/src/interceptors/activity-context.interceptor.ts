import { Logger } from "@nestjs/common";
import type { Context as ActivityContext } from "@temporalio/activity";
import type {
  ActivityExecuteInput,
  ActivityInboundCallsInterceptor,
  Next,
} from "@temporalio/worker";
import { hasAsciiControlChars } from "@credify/helpers";
import {
  RequestContextStore,
  captureSentryException,
  type RequestContextData,
} from "@credify/server";

const MAX_CORRELATION_ID_LENGTH = 128;

export function sanitizeCorrelationId(val: unknown): string | undefined {
  if (typeof val !== "string" || hasAsciiControlChars(val)) {
    return undefined;
  }
  const trimmed = val.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CORRELATION_ID_LENGTH || trimmed.includes("@")) {
    return undefined;
  }
  return trimmed;
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== "object" || Array.isArray(val)) {
    return false;
  }
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

/**
 * Deterministic Temporal activity inbound interceptor (F029 §4.3, Law #7):
 * - Binds strictly allowlisted non-PII correlation IDs into RequestContextStore
 *   for the duration of every activity execution across all 4 worker queues.
 * - Executes try/catch inside RequestContextStore.run() so structured error logs
 *   and Sentry exceptions inherit workflowId/orgId/workspaceId/batchId/asyncJobId/credentialId.
 * - Never inspects or logs PII fields, nested objects, or payloads, and rethrows untouched.
 */
export class CredifyActivityContextInterceptor implements ActivityInboundCallsInterceptor {
  private readonly logger = new Logger("TemporalActivity");

  constructor(private readonly ctx: ActivityContext) {}

  async execute(
    input: ActivityExecuteInput,
    next: Next<ActivityInboundCallsInterceptor, "execute">,
  ): Promise<unknown> {
    const workflowId = sanitizeCorrelationId(this.ctx.info.workflowExecution?.workflowId);
    const requestId =
      workflowId ?? sanitizeCorrelationId(this.ctx.info.activityId) ?? "temporal-activity";

    const firstArg = input.args.length > 0 ? input.args[0] : undefined;
    const arg0 = isPlainObject(firstArg) ? firstArg : undefined;

    const orgId = arg0 ? sanitizeCorrelationId(arg0.organizationId ?? arg0.orgId) : undefined;
    const workspaceId = arg0 ? sanitizeCorrelationId(arg0.workspaceId) : undefined;
    const batchId = arg0 ? sanitizeCorrelationId(arg0.batchId) : undefined;
    const asyncJobId = arg0 ? sanitizeCorrelationId(arg0.asyncJobId ?? arg0.jobId) : undefined;
    const credentialId = arg0 ? sanitizeCorrelationId(arg0.credentialId) : undefined;

    const context: RequestContextData = {
      requestId,
      ...(orgId ? { orgId } : {}),
      ...(workspaceId ? { workspaceId } : {}),
      ...(batchId ? { batchId } : {}),
      ...(asyncJobId ? { asyncJobId } : {}),
      ...(workflowId ? { workflowId } : {}),
      ...(credentialId ? { credentialId } : {}),
    };

    return RequestContextStore.run(context, async () => {
      try {
        return await next(input);
      } catch (err) {
        const errorCode =
          sanitizeCorrelationId((err as { code?: unknown } | null)?.code) ??
          (err instanceof Error ? sanitizeCorrelationId(err.name) : undefined) ??
          "UNKNOWN_ERROR";
        const activityType = this.ctx.info.activityType;
        const taskQueue = this.ctx.info.taskQueue;
        const attempt = this.ctx.info.attempt;
        const metadata: Record<string, unknown> = {
          activityType,
          taskQueue,
          attempt,
          ...(workflowId ? { workflowId } : {}),
          errorCode,
        };
        const errorMessage = err instanceof Error ? err.message : String(err);

        this.logger.error(
          `Temporal activity "${activityType}" failed on queue "${taskQueue}" (attempt ${attempt}): ${errorMessage}`,
          err instanceof Error ? err.stack : undefined,
          metadata,
        );

        captureSentryException(err, metadata);
        throw err;
      }
    });
  }
}
