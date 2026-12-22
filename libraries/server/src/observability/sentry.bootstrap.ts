import { trace } from "@opentelemetry/api";
import * as Sentry from "@sentry/node";
import { resolveAppVersion } from "@credify/helpers";
import { redactSensitiveData } from "./redact.util.js";
import { RequestContextStore } from "./request-context.store.js";

export interface InitSentryOptions {
  serviceName: string;
  release?: string;
}

let sentryInitialized = false;

export function scrubSentryEvent<T extends Record<string, unknown>>(event: T): T {
  const cloned = redactSensitiveData(event) as Record<string, unknown>;
  const reqCtx = RequestContextStore.get();
  const activeSpanCtx = trace.getActiveSpan()?.spanContext();
  const traceId = activeSpanCtx?.traceId || reqCtx?.traceId;
  const spanId = activeSpanCtx?.spanId || reqCtx?.spanId;

  const existingTags =
    cloned.tags && typeof cloned.tags === "object" && !Array.isArray(cloned.tags)
      ? (cloned.tags as Record<string, unknown>)
      : {};

  cloned.tags = {
    ...existingTags,
    ...(reqCtx?.requestId ? { requestId: reqCtx.requestId } : {}),
    ...(traceId ? { traceId } : {}),
    ...(spanId ? { spanId } : {}),
    ...(reqCtx?.orgId ? { orgId: reqCtx.orgId } : {}),
    ...(reqCtx?.workspaceId ? { workspaceId: reqCtx.workspaceId } : {}),
    ...(reqCtx?.batchId ? { batchId: reqCtx.batchId } : {}),
    ...(reqCtx?.asyncJobId ? { asyncJobId: reqCtx.asyncJobId } : {}),
    ...(reqCtx?.workflowId ? { workflowId: reqCtx.workflowId } : {}),
    ...(reqCtx?.credentialId ? { credentialId: reqCtx.credentialId } : {}),
  };

  return cloned as T;
}

export function initSentry(options: InitSentryOptions): boolean {
  const dsn = process.env.SENTRY_DSN?.trim();
  if (!dsn) {
    sentryInitialized = false;
    return false;
  }

  const rawRate = process.env.SENTRY_TRACES_SAMPLE_RATE?.trim();
  const parsedRate = rawRate ? Number(rawRate) : 0;
  const tracesSampleRate =
    Number.isFinite(parsedRate) && parsedRate >= 0 && parsedRate <= 1 ? parsedRate : 0;

  const otelActive = process.env.OTEL_ENABLED?.trim() === "true";

  Sentry.init({
    dsn,
    environment: process.env.SENTRY_ENVIRONMENT?.trim() || process.env.NODE_ENV || "development",
    release: options.release || resolveAppVersion(),
    tracesSampleRate,
    enableOpenTelemetrySetup: !otelActive,
    beforeSend(event) {
      return scrubSentryEvent(
        event as unknown as Record<string, unknown>,
      ) as unknown as typeof event;
    },
  });

  Sentry.setTag("service", options.serviceName);
  sentryInitialized = true;
  return true;
}

export function isSentryInitialized(): boolean {
  return sentryInitialized;
}

export function captureSentryException(
  error: unknown,
  extra?: Record<string, unknown>,
): string | null {
  if (!sentryInitialized) {
    return null;
  }
  return Sentry.withScope((scope) => {
    const reqCtx = RequestContextStore.get();
    const activeSpanCtx = trace.getActiveSpan()?.spanContext();
    const traceId = activeSpanCtx?.traceId || reqCtx?.traceId;
    const spanId = activeSpanCtx?.spanId || reqCtx?.spanId;

    if (reqCtx?.requestId) scope.setTag("requestId", reqCtx.requestId);
    if (traceId) scope.setTag("traceId", traceId);
    if (spanId) scope.setTag("spanId", spanId);
    if (reqCtx?.orgId) scope.setTag("orgId", reqCtx.orgId);
    if (reqCtx?.workspaceId) scope.setTag("workspaceId", reqCtx.workspaceId);
    if (reqCtx?.batchId) scope.setTag("batchId", reqCtx.batchId);
    if (reqCtx?.asyncJobId) scope.setTag("asyncJobId", reqCtx.asyncJobId);
    if (reqCtx?.workflowId) scope.setTag("workflowId", reqCtx.workflowId);
    if (reqCtx?.credentialId) scope.setTag("credentialId", reqCtx.credentialId);

    if (extra) {
      scope.setExtras(redactSensitiveData(extra));
    }
    return Sentry.captureException(error);
  });
}

export async function shutdownSentry(timeoutMs = 2_000): Promise<void> {
  if (!sentryInitialized) {
    return;
  }
  try {
    await Sentry.close(timeoutMs);
  } catch {
    // Non-fatal shutdown safeguard
  } finally {
    sentryInitialized = false;
  }
}
