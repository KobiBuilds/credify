import { Catch, HttpException, Logger, Optional, type ArgumentsHost } from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import type { Response } from "express";
import {
  MetricsService,
  SafetyLimitExceededException,
  captureSentryException,
  isQuotaRejectionRecorded,
  markQuotaRejectionRecorded,
} from "@credify/server";

const QUOTA_REJECTION_CODES = new Set([
  "PLAN_LIMIT_EXCEEDED",
  "SAFETY_LIMIT_EXCEEDED",
  "RATE_LIMIT_EXCEEDED",
  "EMAIL_VELOCITY_RAMP_EXCEEDED",
  "PLAYGROUND_GLOBAL_RATE_LIMIT",
]);

/**
 * Global exception filter (F021 §4.5, F035 §4.3) extending NestJS BaseExceptionFilter:
 * - Captures ONLY unhandled errors and HTTP 5xx exceptions to Sentry & error logs
 * - Sets RFC/CORS rate-limit headers (`Retry-After`, `X-RateLimit-*`) on `SafetyLimitExceededException`
 * - Emits exact-1x `credify_quota_rejections_total` + structured `WARN` log on quota/rate rejections
 * - Delegates response serialization untouched to super.catch() so NestJS and
 *   controller-scoped filters (e.g. OAuthProtocolExceptionFilter) remain unchanged.
 */
@Catch()
export class ObservabilityExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(ObservabilityExceptionFilter.name);

  constructor(@Optional() private readonly metricsService?: MetricsService) {
    super();
  }

  private extractErrorCode(exception: unknown, isHttp: boolean): string | undefined {
    if (isHttp && exception instanceof HttpException) {
      const response = exception.getResponse();
      if (response && typeof response === "object" && !Array.isArray(response)) {
        const rawCode = (response as Record<string, unknown>).code;
        if (typeof rawCode === "string" && rawCode.trim().length > 0) {
          return rawCode.trim();
        }
      }
      const trimmedName = exception.name.trim();
      return trimmedName.length > 0 ? trimmedName : undefined;
    }

    if (exception instanceof Error) {
      const trimmedName = exception.name.trim();
      return trimmedName.length > 0 ? trimmedName : undefined;
    }

    return undefined;
  }

  private extractQuotaMetric(exception: HttpException): string {
    const response = exception.getResponse();
    if (response && typeof response === "object" && !Array.isArray(response)) {
      const rawMetric = (response as Record<string, unknown>).metric;
      if (typeof rawMetric === "string" && rawMetric.trim().length > 0) {
        return rawMetric.trim();
      }
    }
    return "unknown";
  }

  override catch(exception: unknown, host: ArgumentsHost): void {
    const isHttp = exception instanceof HttpException;
    const status = isHttp ? exception.getStatus() : 500;
    const httpCtx = host.switchToHttp();

    if (exception instanceof SafetyLimitExceededException) {
      const res = httpCtx.getResponse<Response | undefined>();
      if (res && typeof res.setHeader === "function" && !res.headersSent) {
        const retryAfterSeconds = exception.details.retryAfterSeconds;
        const resetAtUnix =
          exception.details.resetAtUnix ?? Math.ceil(Date.now() / 1000) + retryAfterSeconds;
        if (!res.getHeader?.("Retry-After")) {
          res.setHeader("Retry-After", String(retryAfterSeconds));
        }
        if (!res.getHeader?.("X-RateLimit-Limit")) {
          res.setHeader("X-RateLimit-Limit", String(exception.details.effectiveLimit));
        }
        if (!res.getHeader?.("X-RateLimit-Remaining")) {
          res.setHeader("X-RateLimit-Remaining", "0");
        }
        if (!res.getHeader?.("X-RateLimit-Reset")) {
          res.setHeader("X-RateLimit-Reset", String(resetAtUnix));
        }
      }
    } else if (isHttp && status === 503) {
      const response = exception.getResponse();
      const rawRetryAfter =
        response && typeof response === "object" && !Array.isArray(response)
          ? (response as Record<string, unknown>).retryAfterSeconds
          : undefined;
      if (
        typeof rawRetryAfter === "number" &&
        Number.isFinite(rawRetryAfter) &&
        rawRetryAfter > 0
      ) {
        const res = httpCtx.getResponse<Response | undefined>();
        if (
          res &&
          typeof res.setHeader === "function" &&
          !res.headersSent &&
          !res.getHeader?.("Retry-After")
        ) {
          res.setHeader("Retry-After", String(Math.ceil(rawRetryAfter)));
        }
      }
    } else if (
      isHttp &&
      status === 403 &&
      this.extractErrorCode(exception, true) === "CREDENTIAL_OWNER_ACCESS_REQUIRED"
    ) {
      const res = httpCtx.getResponse<Response | undefined>();
      if (res && typeof res.setHeader === "function" && !res.headersSent) {
        res.setHeader("Cache-Control", "private, no-store");
        res.setHeader("X-Robots-Tag", "noindex, nofollow");
      }
    }

    if (isHttp && (status === 402 || status === 429)) {
      const errorCode = this.extractErrorCode(exception, true);
      if (
        errorCode &&
        QUOTA_REJECTION_CODES.has(errorCode) &&
        !isQuotaRejectionRecorded(exception)
      ) {
        const metric = this.extractQuotaMetric(exception);
        const req = httpCtx.getRequest<{
          orgContext?: { organization?: { id?: string } };
          mcpPrincipal?: { orgContext?: { organization?: { id?: string } } };
        }>();
        const organizationId =
          req?.orgContext?.organization?.id ??
          req?.mcpPrincipal?.orgContext?.organization?.id ??
          null;

        this.metricsService?.recordQuotaRejection(errorCode, metric);
        this.logger.warn("Quota or safety limit rejected request.", {
          event: "quota.rejected",
          errorCode,
          metric,
          httpStatus: status,
          organizationId,
        });
        markQuotaRejectionRecorded(exception);
      }
    }

    if (!isHttp || status >= 500) {
      const req = httpCtx.getRequest<{ method?: string; originalUrl?: string; url?: string }>();
      const method = req?.method ?? "UNKNOWN";
      const rawPath = (req?.originalUrl || req?.url || "").split("?")[0] ?? "";
      const errorCode = this.extractErrorCode(exception, isHttp);
      const metadata: Record<string, unknown> = {
        httpMethod: method,
        httpPath: rawPath,
        httpStatus: status,
        ...(errorCode ? { errorCode } : {}),
      };

      this.logger.error(
        `Unhandled server exception on ${method} ${rawPath}: ${
          exception instanceof Error ? exception.message : String(exception)
        }`,
        exception instanceof Error ? exception.stack : undefined,
        metadata,
      );

      captureSentryException(exception, metadata);
    }

    super.catch(exception, host);
  }
}
