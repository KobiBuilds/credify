import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Injectable,
  ServiceUnavailableException,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { RuntimeFlagsService } from "@credify/server";

const SAFE_READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAINTENANCE_RETRY_AFTER_SECONDS = 60;

function normalizeRequestPath(rawUrl: string): string {
  const pathOnly = (rawUrl.split("?")[0] ?? "").trim();
  if (pathOnly.length > 1 && pathOnly.endsWith("/")) {
    return pathOnly.slice(0, -1);
  }
  return pathOnly;
}

function isAlwaysExemptPath(path: string): boolean {
  if (path === "/api/verify" || path === "/api/verify/file") {
    return true;
  }
  if (path === "/api/health" || path.startsWith("/api/health/")) {
    return true;
  }
  if (path === "/api/system/flags") {
    return true;
  }
  return false;
}

function isNoThrowWebhookPath(path: string): boolean {
  return (
    path === "/api/webhooks/stripe" ||
    path.startsWith("/api/webhooks/mail/") ||
    path.startsWith("/api/lms/webhooks/")
  );
}

@Injectable()
export class MaintenanceModeGuard implements CanActivate {
  constructor(private readonly runtimeFlagsService: RuntimeFlagsService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const res = http.getResponse<Response>();

    const method = (req.method || "GET").toUpperCase();
    if (SAFE_READ_METHODS.has(method)) {
      return true;
    }

    const path = normalizeRequestPath(req.originalUrl || req.url || "");
    if (isAlwaysExemptPath(path)) {
      return true;
    }

    const maintenanceMode = await this.runtimeFlagsService.isEnabled("maintenance_mode");
    if (!maintenanceMode) {
      return true;
    }

    res.setHeader("Retry-After", String(MAINTENANCE_RETRY_AFTER_SECONDS));

    // Law #8 Webhook No-Throw Alignment: return structured 503 JSON without throwing unhandled exceptions
    if (isNoThrowWebhookPath(path)) {
      res.status(HttpStatus.SERVICE_UNAVAILABLE).json({
        received: false,
        status: "maintenance_mode",
        retryable: true,
      });
      return false;
    }

    throw new ServiceUnavailableException({
      statusCode: HttpStatus.SERVICE_UNAVAILABLE,
      code: "MAINTENANCE_MODE",
      message:
        "Credify is temporarily in maintenance mode. Public credential verification remains available.",
      retryAfterSeconds: MAINTENANCE_RETRY_AFTER_SECONDS,
    });
  }
}
