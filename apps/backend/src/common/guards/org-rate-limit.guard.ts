import { CanActivate, ExecutionContext, Injectable, SetMetadata } from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import {
  BillingService,
  SafetyLimitExceededException,
  markQuotaRejectionRecorded,
} from "@credify/server";
import type { AuthenticatedRequest } from "../types/request-context.js";

export const ORG_RATE_LIMIT_METRIC_KEY = "credify:org_rate_limit_metric";
export type OrgRateLimitMetric = "apiRateLimitPerMin" | "mcpRateLimitPerMin";

export const OrgRateLimit = (metric: OrgRateLimitMetric) =>
  SetMetadata(ORG_RATE_LIMIT_METRIC_KEY, metric);

/**
 * Per-organization Redis-backed rate limit guard (F035 §4.1 #23 & #24).
 * Enforces `apiRateLimitPerMin` on `/api/v1/*` and `mcpRateLimitPerMin` on `/api/mcp`
 * after organization authentication, emitting `X-RateLimit-{Limit,Remaining,Reset}` headers
 * and `429 RATE_LIMIT_EXCEEDED` + `Retry-After` on exhaustion.
 */
@Injectable()
export class OrgRateLimitGuard implements CanActivate {
  constructor(
    private readonly billingService: BillingService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const metric =
      this.reflector.getAllAndOverride<OrgRateLimitMetric | undefined>(ORG_RATE_LIMIT_METRIC_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? "apiRateLimitPerMin";

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();

    const organizationId =
      req.orgContext?.organization.id ?? req.mcpPrincipal?.orgContext.organization.id;
    if (!organizationId || typeof this.billingService.consumeOrgRateLimit !== "function") {
      return true;
    }

    const result = await this.billingService.consumeOrgRateLimit(organizationId, metric, 1);
    if (result.limit !== null) {
      res.setHeader("X-RateLimit-Limit", String(result.limit));
      res.setHeader("X-RateLimit-Remaining", String(result.remaining));
      res.setHeader("X-RateLimit-Reset", String(result.resetAtUnix));
    }

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      const err = new SafetyLimitExceededException({
        code: "RATE_LIMIT_EXCEEDED",
        metric,
        message: `Organization rate limit exceeded for ${metric} (${result.limit}/min). Please retry after ${result.retryAfterSeconds}s.`,
        currentUsage: result.currentCount,
        effectiveLimit: result.limit ?? 0,
        retryAfterSeconds: result.retryAfterSeconds,
        resetAtUnix: result.resetAtUnix,
      });
      throw markQuotaRejectionRecorded(err);
    }

    return true;
  }
}
