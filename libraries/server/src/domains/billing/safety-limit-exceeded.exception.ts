import { HttpException, HttpStatus } from "@nestjs/common";
import type { PlanQuotaKey } from "@credify/helpers";

export type SafetyLimitErrorCode =
  | "RATE_LIMIT_EXCEEDED"
  | "SAFETY_LIMIT_EXCEEDED"
  | "EMAIL_VELOCITY_RAMP_EXCEEDED"
  | "PLAYGROUND_GLOBAL_RATE_LIMIT";

export interface SafetyLimitExceededDetails {
  code: SafetyLimitErrorCode;
  metric: PlanQuotaKey | string;
  currentUsage: number;
  effectiveLimit: number;
  retryAfterSeconds: number;
  resetAtUnix?: number;
  message?: string;
}

export const QUOTA_REJECTION_RECORDED_SYMBOL = Symbol.for("credify.quota_rejection_recorded");

export function markQuotaRejectionRecorded<T extends object>(err: T): T {
  Object.defineProperty(err, QUOTA_REJECTION_RECORDED_SYMBOL, {
    value: true,
    enumerable: false,
    configurable: true,
  });
  return err;
}

export function isQuotaRejectionRecorded(err: unknown): boolean {
  return Boolean(
    err &&
    typeof err === "object" &&
    (err as Record<symbol, unknown>)[QUOTA_REJECTION_RECORDED_SYMBOL] === true,
  );
}

export class SafetyLimitExceededException extends HttpException {
  readonly details: SafetyLimitExceededDetails;

  constructor(details: SafetyLimitExceededDetails) {
    const retryAfterSeconds = Math.max(1, Math.ceil(details.retryAfterSeconds));
    const message =
      details.message ??
      (details.code === "RATE_LIMIT_EXCEEDED"
        ? `Rate limit exceeded for ${details.metric}. Please retry later.`
        : `Safety ceiling exceeded for ${details.metric}. Please retry later.`);

    super(
      {
        statusCode: HttpStatus.TOO_MANY_REQUESTS,
        code: details.code,
        message,
        metric: details.metric,
        currentUsage: details.currentUsage,
        effectiveLimit: details.effectiveLimit,
        retryAfterSeconds,
      },
      HttpStatus.TOO_MANY_REQUESTS,
    );
    this.details = {
      ...details,
      retryAfterSeconds,
      message,
    };
  }
}
