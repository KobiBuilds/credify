import { trace } from "@opentelemetry/api";
import type { LoggerService } from "@nestjs/common";
import { redactSensitiveData, redactString } from "./redact.util.js";
import { RequestContextStore } from "./request-context.store.js";

export type CredifyLogLevel = "debug" | "info" | "warn" | "error";
export type CredifyLogFormat = "json" | "pretty";

const LOG_LEVEL_WEIGHT: Record<CredifyLogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const GCP_SEVERITY: Record<CredifyLogLevel, string> = {
  debug: "DEBUG",
  info: "INFO",
  warn: "WARNING",
  error: "ERROR",
};

export interface CredifyLoggerOptions {
  service?: string;
  level?: CredifyLogLevel;
  format?: CredifyLogFormat;
  gcpProjectId?: string;
  stdout?: { write(chunk: string): unknown };
  stderr?: { write(chunk: string): unknown };
}

function resolveLogLevel(explicit?: CredifyLogLevel): CredifyLogLevel {
  if (explicit) return explicit;
  const raw = process.env.LOG_LEVEL?.trim().toLowerCase();
  if (raw === "debug" || raw === "info" || raw === "warn" || raw === "error") {
    return raw;
  }
  return "info";
}

function resolveLogFormat(explicit?: CredifyLogFormat): CredifyLogFormat {
  if (explicit) return explicit;
  const raw = process.env.LOG_FORMAT?.trim().toLowerCase();
  if (raw === "json" || raw === "pretty") {
    return raw;
  }
  return process.env.NODE_ENV === "production" ? "json" : "pretty";
}

function formatMessageValue(message: unknown): string {
  if (typeof message === "string") {
    return redactString(message);
  }
  if (message instanceof Error) {
    return redactString(message.message);
  }
  try {
    return JSON.stringify(redactSensitiveData(message));
  } catch {
    return redactString(String(message));
  }
}

export class CredifyLoggerService implements LoggerService {
  private readonly service: string;
  private readonly explicitLevel?: CredifyLogLevel;
  private readonly explicitFormat?: CredifyLogFormat;
  private readonly explicitGcpProjectId?: string;
  private readonly stdout: { write(chunk: string): unknown };
  private readonly stderr: { write(chunk: string): unknown };

  constructor(options: CredifyLoggerOptions = {}) {
    this.service = options.service || process.env.OTEL_SERVICE_NAME?.trim() || "credify";
    this.explicitLevel = options.level;
    this.explicitFormat = options.format;
    this.explicitGcpProjectId = options.gcpProjectId;
    this.stdout = options.stdout ?? process.stdout;
    this.stderr = options.stderr ?? process.stderr;
  }

  log(message: unknown, ...optionalParams: unknown[]): void {
    this.emit("info", message, optionalParams);
  }

  error(message: unknown, ...optionalParams: unknown[]): void {
    this.emit("error", message, optionalParams);
  }

  warn(message: unknown, ...optionalParams: unknown[]): void {
    this.emit("warn", message, optionalParams);
  }

  debug(message: unknown, ...optionalParams: unknown[]): void {
    this.emit("debug", message, optionalParams);
  }

  verbose(message: unknown, ...optionalParams: unknown[]): void {
    this.emit("debug", message, optionalParams);
  }

  private emit(level: CredifyLogLevel, rawMessage: unknown, optionalParams: unknown[]): void {
    const minLevel = resolveLogLevel(this.explicitLevel);
    if (LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT[minLevel]) {
      return;
    }

    let context: string | undefined;
    let stack: string | undefined;
    const metadataItems: unknown[] = [];

    const params = [...optionalParams];
    if (params.length > 0 && typeof params[params.length - 1] === "string") {
      context = params.pop() as string;
    }
    if (level === "error" && params.length > 0 && typeof params[0] === "string") {
      stack = redactString(params.shift() as string);
    }
    for (const item of params) {
      if (item !== undefined) {
        metadataItems.push(redactSensitiveData(item));
      }
    }

    const message = formatMessageValue(rawMessage);
    const reqCtx = RequestContextStore.get();
    const activeSpanCtx = trace.getActiveSpan()?.spanContext();
    const traceId = activeSpanCtx?.traceId || reqCtx?.traceId;
    const spanId = activeSpanCtx?.spanId || reqCtx?.spanId;
    const gcpProjectId = this.explicitGcpProjectId ?? process.env.GCP_PROJECT_ID?.trim();
    const timestamp = new Date().toISOString();
    const format = resolveLogFormat(this.explicitFormat);
    const stream = level === "error" ? this.stderr : this.stdout;

    if (format === "json") {
      let promotedErrorCode: string | undefined;
      let promotedHttpStatus: number | undefined;
      for (const item of metadataItems) {
        if (item !== null && typeof item === "object" && !Array.isArray(item)) {
          const record = item as Record<string, unknown>;
          if (promotedErrorCode === undefined && typeof record.errorCode === "string") {
            const trimmedCode = record.errorCode.trim();
            if (trimmedCode.length > 0 && trimmedCode.length <= 128) {
              promotedErrorCode = trimmedCode;
            }
          }
          if (
            promotedHttpStatus === undefined &&
            typeof record.httpStatus === "number" &&
            Number.isInteger(record.httpStatus) &&
            record.httpStatus >= 100 &&
            record.httpStatus <= 599
          ) {
            promotedHttpStatus = record.httpStatus;
          }
        }
      }

      const payload: Record<string, unknown> = {
        severity: GCP_SEVERITY[level],
        timestamp,
        service: this.service,
        ...(context ? { context } : {}),
        message,
        ...(reqCtx?.requestId ? { requestId: reqCtx.requestId } : {}),
        ...(traceId ? { traceId } : {}),
        ...(spanId ? { spanId } : {}),
        ...(reqCtx?.orgId ? { orgId: reqCtx.orgId } : {}),
        ...(reqCtx?.workspaceId ? { workspaceId: reqCtx.workspaceId } : {}),
        ...(reqCtx?.batchId ? { batchId: reqCtx.batchId } : {}),
        ...(reqCtx?.asyncJobId ? { asyncJobId: reqCtx.asyncJobId } : {}),
        ...(reqCtx?.workflowId ? { workflowId: reqCtx.workflowId } : {}),
        ...(reqCtx?.credentialId ? { credentialId: reqCtx.credentialId } : {}),
        ...(promotedErrorCode ? { errorCode: promotedErrorCode } : {}),
        ...(promotedHttpStatus !== undefined ? { httpStatus: promotedHttpStatus } : {}),
        ...(gcpProjectId && traceId
          ? { "logging.googleapis.com/trace": `projects/${gcpProjectId}/traces/${traceId}` }
          : {}),
        ...(spanId ? { "logging.googleapis.com/spanId": spanId } : {}),
        ...(stack ? { stack } : {}),
        ...(metadataItems.length === 1
          ? { meta: metadataItems[0] }
          : metadataItems.length > 1
            ? { meta: metadataItems }
            : {}),
      };
      stream.write(`${JSON.stringify(payload)}\n`);
      return;
    }

    const ctxLabel = context ? `[${context}] ` : "";
    const reqLabel = reqCtx?.requestId ? ` req=${reqCtx.requestId}` : "";
    const traceLabel = traceId ? ` trace=${traceId.slice(0, 12)}` : "";
    const metaSuffix = metadataItems.length > 0 ? ` ${JSON.stringify(metadataItems)}` : "";
    const stackSuffix = stack ? `\n${stack}` : "";
    stream.write(
      `${timestamp} ${GCP_SEVERITY[level].padEnd(7)} [${this.service}] ${ctxLabel}${message}${reqLabel}${traceLabel}${metaSuffix}${stackSuffix}\n`,
    );
  }
}

export function createCredifyLogger(
  serviceName: string,
  options: Omit<CredifyLoggerOptions, "service"> = {},
): CredifyLoggerService {
  return new CredifyLoggerService({ ...options, service: serviceName });
}
