import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import { MetricsService, RateLimiterService, markQuotaRejectionRecorded } from "@credify/server";
import { AUTH_RATE_LIMIT_KEY, type AuthRateLimitOptions } from "../decorators/auth.decorators.js";
import type { AuthenticatedRequest } from "../types/request-context.js";

const DEFAULT_RATE_LIMIT: AuthRateLimitOptions = {
  bucket: "auth",
  limit: 30,
  windowSeconds: 60,
};

export function resolveRateLimitMultiplier(): number {
  const raw = process.env.RATE_LIMIT_MULTIPLIER?.trim();
  if (!raw) {
    return 1;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return 1;
  }
  return parsed;
}

function resolveEnvRateLimit(envVar: string | undefined, fallback: number): number {
  if (!envVar) {
    return fallback;
  }
  const raw = process.env[envVar]?.trim();
  if (!raw) {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return fallback;
  }
  return parsed;
}

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  private readonly logger = new Logger(AuthRateLimitGuard.name);

  constructor(
    private readonly rateLimiter: RateLimiterService,
    private readonly reflector: Reflector,
    @Optional() private readonly metricsService?: MetricsService,
  ) {}

  private async evaluateRule(
    rule: {
      bucket: string;
      limit: number;
      windowSeconds: number;
      limitEnvVar?: string;
      limitResolver?: () => number;
      applyMultiplier?: boolean;
    },
    ip: string,
    res: Response,
    organizationId: string | null,
  ): Promise<void> {
    const baseLimit = rule.limitResolver
      ? rule.limitResolver()
      : resolveEnvRateLimit(rule.limitEnvVar, rule.limit);
    const multiplier = rule.applyMultiplier === false ? 1 : resolveRateLimitMultiplier();
    const effectiveLimit = Math.max(1, Math.floor(baseLimit * multiplier));
    const key = `${rule.bucket}:${ip}`;
    const result = await this.rateLimiter.consume(key, effectiveLimit, rule.windowSeconds);

    res.setHeader("X-RateLimit-Limit", String(effectiveLimit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));
    if (typeof result.resetAtUnix === "number") {
      res.setHeader("X-RateLimit-Reset", String(result.resetAtUnix));
    }

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      this.metricsService?.recordQuotaRejection("RATE_LIMIT_EXCEEDED", rule.bucket);
      this.logger.warn(
        JSON.stringify({
          event: "quota.rejected",
          errorCode: "RATE_LIMIT_EXCEEDED",
          metric: rule.bucket,
          httpStatus: HttpStatus.TOO_MANY_REQUESTS,
          organizationId,
        }),
      );
      const err = new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          code: "RATE_LIMIT_EXCEEDED",
          metric: rule.bucket,
          message: "Too many requests. Please try again later.",
          currentUsage: result.currentCount ?? effectiveLimit,
          effectiveLimit,
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
      throw markQuotaRejectionRecorded(err);
    }
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options =
      this.reflector.getAllAndOverride<AuthRateLimitOptions | undefined>(AUTH_RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULT_RATE_LIMIT;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();

    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const organizationId =
      req.orgContext?.organization.id ?? req.mcpPrincipal?.orgContext.organization.id ?? null;

    if (options.secondaryRules) {
      for (const secondary of options.secondaryRules) {
        await this.evaluateRule(secondary, ip, res, organizationId);
      }
    }

    await this.evaluateRule(options, ip, res, organizationId);
    return true;
  }
}
