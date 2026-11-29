import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from "@nestjs/common";
import { isPlatformHost, normalizePortalHost } from "@credify/helpers";
import type { Request } from "express";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

@Injectable()
export class McpOriginGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const req = context.switchToHttp().getRequest<Request>();

    // Validate Origin header ONLY when present (headless CLI/IDE MCP clients omit Origin)
    const rawOrigin = req.headers.origin;
    if (typeof rawOrigin === "string" && rawOrigin.length > 0) {
      let parsed: URL;
      try {
        parsed = new URL(rawOrigin);
      } catch {
        throw new ForbiddenException("Invalid Origin header.");
      }

      const protocol = parsed.protocol.toLowerCase();
      const host = parsed.hostname.toLowerCase();
      const allowLocalHttp =
        LOOPBACK_HOSTS.has(host) ||
        process.env.ALLOW_HTTP_DID_WEB?.trim() === "true" ||
        process.env.NODE_ENV !== "production";

      if (protocol !== "https:" && !(protocol === "http:" && allowLocalHttp)) {
        throw new ForbiddenException(`Origin scheme "${protocol}" is not permitted for MCP.`);
      }
    }

    // DNS-rebinding defense on Host header in production
    if (process.env.NODE_ENV === "production") {
      const normalizedHost = normalizePortalHost(req.headers.host);
      const ok =
        normalizedHost !== null &&
        isPlatformHost(normalizedHost, {
          mainUrl: process.env.MAIN_URL,
          frontendUrl: process.env.FRONTEND_URL,
          apiBaseUrl: process.env.API_BASE_URL,
          internalApiUrl: process.env.INTERNAL_API_URL,
          allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
          nodeEnv: process.env.NODE_ENV,
        });
      if (!ok) {
        throw new ForbiddenException("Unrecognized Host header for MCP endpoint.");
      }
    }

    return true;
  }
}
