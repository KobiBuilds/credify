import {
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Response } from "express";
import { RateLimiterService } from "@credify/server";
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

@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(
    private readonly rateLimiter: RateLimiterService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options =
      this.reflector.getAllAndOverride<AuthRateLimitOptions | undefined>(AUTH_RATE_LIMIT_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? DEFAULT_RATE_LIMIT;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedRequest>();
    const res = http.getResponse<Response>();

    const multiplier = resolveRateLimitMultiplier();
    const effectiveLimit = Math.max(1, Math.floor(options.limit * multiplier));
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${options.bucket}:${ip}`;
    const result = await this.rateLimiter.consume(key, effectiveLimit, options.windowSeconds);

    res.setHeader("X-RateLimit-Limit", String(effectiveLimit));
    res.setHeader("X-RateLimit-Remaining", String(result.remaining));

    if (!result.allowed) {
      res.setHeader("Retry-After", String(result.retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: "Too many requests. Please try again later.",
          retryAfterSeconds: result.retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    return true;
  }
}
