import { randomUUID } from "node:crypto";
import { SpanKind, SpanStatusCode, trace } from "@opentelemetry/api";
import { type INestApplication, Logger, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import {
  resolveMaxUploadDesignBytes,
  resolveMaxUploadLogoBytes,
  resolveMaxUploadRosterBytes,
} from "@credify/helpers";
import {
  DOMAIN_RESOLVER_PORT,
  MetricsService,
  RequestContextStore,
  normalizeExpressRoute,
  type DomainResolverPort,
} from "@credify/server";
import { buildV1OpenApiDocument } from "./openapi/v1-openapi.builder.js";

const SAFE_REQUEST_ID_REGEX = /^[a-zA-Z0-9._-]{1,64}$/;

export const BACKEND_GLOBAL_PREFIX_EXCLUDES: string[] = [
  "/",
  "/.well-known/{*path}",
  "/orgs/:orgId/did.json",
  "/orgs/:orgId/status-lists/:listId",
  "/ims/ob/v3p0/{*path}",
];

export const COOKIE_FREE_CORS_ALLOWED_HEADERS =
  "Authorization, Content-Type, Accept, Credify-Version, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID, X-Request-Id, If-None-Match";
export const COOKIE_FREE_CORS_EXPOSED_HEADERS =
  "Mcp-Session-Id, WWW-Authenticate, X-Total-Count, Link, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, Retry-After, X-Request-Id, ETag";

const CREDENTIALED_CORS_ALLOWED_HEADERS = [
  "Authorization",
  "Content-Type",
  "x-credify-org",
  "x-credify-workspace",
  "Credify-Version",
  "Idempotency-Key",
  "Last-Event-ID",
  "X-Request-Id",
].join(", ");
export const CREDENTIALED_CORS_EXPOSED_HEADERS = [
  "Credify-Version",
  "Link",
  "Idempotency-Replayed",
  "Content-Disposition",
  "X-Credify-External-Deduplicated",
  "X-RateLimit-Limit",
  "X-RateLimit-Remaining",
  "X-RateLimit-Reset",
  "Retry-After",
  "X-Request-Id",
].join(", ");

function normalizeRequestPath(rawUrl: string): string {
  return (rawUrl.split("?")[0] ?? "")
    .trim()
    .toLowerCase()
    .replace(/\/{2,}/g, "/");
}

function isLtiIframeExemptPath(rawUrl: string): boolean {
  const path = normalizeRequestPath(rawUrl);
  return path === "/api/lti" || path.startsWith("/api/lti/");
}

function shouldEmitHsts(req: Request): boolean {
  if (req.secure) {
    return true;
  }
  const forwardedProto = req.headers["x-forwarded-proto"];
  const protoValue = Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto;
  if (
    typeof protoValue === "string" &&
    protoValue.split(",")[0]?.trim().toLowerCase() === "https"
  ) {
    return true;
  }
  if (
    process.env.NODE_ENV === "production" &&
    (process.env.API_BASE_URL?.trim().toLowerCase().startsWith("https://") ?? false)
  ) {
    return true;
  }
  return false;
}

export function isCookieFreePublicCorsPath(rawPath: string): boolean {
  const path = normalizeRequestPath(rawPath);
  if (path.startsWith("/.well-known/oauth-")) return true;
  if (path.startsWith("/ims/ob/v3p0/")) return true;
  if (
    path === "/api/oauth/register" ||
    path === "/api/oauth/token" ||
    path === "/api/oauth/revoke"
  ) {
    return true;
  }
  if (path === "/api/mcp" || path.startsWith("/api/mcp/")) {
    // Keep issuer dashboard grant management (/api/mcp/grants) on credentialed CORS!
    if (path === "/api/mcp/grants" || path.startsWith("/api/mcp/grants/")) {
      return false;
    }
    return true;
  }
  if (path === "/api/verify" || path === "/api/verify/file") return true;
  if (path === "/api/public/analytics/events") return true;
  if (path.startsWith("/api/public/portal/credentials/")) return true;
  if (/^\/api\/public\/credentials\/[^/]+$/.test(path)) return true;
  if (/^\/api\/public\/credentials\/[^/]+\/achievement$/.test(path)) return true;
  if (/^\/api\/public\/achievements\/[^/]+$/.test(path)) return true;
  if (/^\/api\/public\/achievements\/[^/]+\/image$/.test(path)) return true;
  if (/^\/api\/public\/designs\/[^/]+\/emblem\.png$/.test(path)) return true;
  if (path.startsWith("/api/public/designs/assets/")) return true;
  if (/^\/api\/public\/orgs\/[^/]+\/logo$/.test(path)) return true;
  if (/^\/api\/public\/endorsements\/[^/]+$/.test(path)) return true;
  return false;
}

export function isSafeCustomDomainPublicCorsPath(rawPath: string): boolean {
  const path = normalizeRequestPath(rawPath);
  if (path === "/api/public/playground" || path.startsWith("/api/public/playground/")) {
    return false;
  }
  return (
    path === "/api/health" || path.startsWith("/api/health/") || path.startsWith("/api/public/")
  );
}

function collectStaticAllowedOrigins(): Set<string> {
  const origins = new Set<string>();
  const rawUrls = [
    process.env.FRONTEND_URL?.trim() || "http://localhost:3000",
    process.env.MAIN_URL?.trim(),
  ];
  for (const raw of rawUrls) {
    if (!raw) continue;
    try {
      origins.add(new URL(raw).origin.toLowerCase());
    } catch {
      origins.add(raw.replace(/\/+$/, "").toLowerCase());
    }
  }
  return origins;
}

function resolveStaticAllowedOrigin(requestOrigin: string): string | null {
  const staticOrigins = collectStaticAllowedOrigins();
  let parsed: URL;
  try {
    parsed = new URL(requestOrigin);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  return staticOrigins.has(parsed.origin.toLowerCase()) ? parsed.origin : null;
}

function captureRawBody(req: Request, _res: Response, buf: Buffer): void {
  if (buf && buf.length > 0) {
    (req as Request & { rawBody?: Buffer }).rawBody = buf;
  }
}

export function parseTrustProxySetting(
  raw: string | undefined,
  nodeEnv = process.env.NODE_ENV,
): boolean | number | string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "true") {
    const message =
      'TRUST_PROXY="true" is disallowed because it permits X-Forwarded-For spoofing. Set an explicit hop count (e.g. "1") or trusted subnet list (e.g. "loopback").';
    if (nodeEnv === "production") {
      throw new Error(message);
    }
    Logger.error(message, undefined, "AppBootstrap");
    return false;
  }
  if (lower === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

async function resolveVerifiedCustomDomainOrigin(
  requestOrigin: string,
  domainResolver: DomainResolverPort | null,
): Promise<string | null> {
  let parsed: URL;
  try {
    parsed = new URL(requestOrigin);
  } catch {
    return null;
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }

  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  const protocolAllowed =
    parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
  if (!protocolAllowed || (!allowHttp && parsed.port !== "") || !domainResolver) {
    return null;
  }

  // Reject trailing-dot hostnames and block exact/subdomain matches of first-party platform hostnames
  const candidateHost = parsed.hostname.toLowerCase();
  if (!candidateHost || candidateHost.endsWith(".")) {
    return null;
  }
  const platformOrigins = [...collectStaticAllowedOrigins()];
  const apiBaseRaw = process.env.API_BASE_URL?.trim();
  if (apiBaseRaw) {
    platformOrigins.push(apiBaseRaw);
  }
  for (const platformOrigin of platformOrigins) {
    try {
      const platformHost = new URL(platformOrigin).hostname.toLowerCase().replace(/\.+$/, "");
      if (
        platformHost &&
        (candidateHost === platformHost || candidateHost.endsWith(`.${platformHost}`))
      ) {
        return null;
      }
    } catch {
      continue;
    }
  }

  try {
    const matched = await domainResolver.resolveOrganizationByHost(candidateHost);
    return matched ? parsed.origin : null;
  } catch {
    return null;
  }
}

const CSRF_MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

function hasSessionAuthCookie(req: Request): boolean {
  const cookies = (req as Request & { cookies?: Record<string, unknown> }).cookies;
  if (!cookies || typeof cookies !== "object") {
    return false;
  }
  return Boolean(
    (typeof cookies.access_token === "string" && cookies.access_token.length > 0) ||
    (typeof cookies.refresh_token === "string" && cookies.refresh_token.length > 0) ||
    (typeof cookies.credify_learner_session === "string" &&
      cookies.credify_learner_session.length > 0),
  );
}

export function configureBackendApp(app: INestApplication): void {
  const expressInstance = app.getHttpAdapter().getInstance() as express.Express;
  if (typeof expressInstance?.disable === "function") {
    expressInstance.disable("x-powered-by");
    expressInstance.disable("etag");
  }

  const trustProxy = parseTrustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== null && typeof expressInstance?.set === "function") {
    expressInstance.set("trust proxy", trustProxy);
  }

  let metricsService: MetricsService | null = null;
  try {
    metricsService = app.get<MetricsService>(MetricsService, { strict: false });
  } catch {
    metricsService = null;
  }

  const httpTracer = trace.getTracer("credify-backend");

  // Request-ID, AsyncLocalStorage RequestContextStore, Pure-ESM-safe explicit HTTP OTel span,
  // and Express 5 cardinality-safe res.on("finish") RED metrics (F021 §4.2-4.4)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const rawHeader = req.headers["x-request-id"];
    const candidate = Array.isArray(rawHeader) ? rawHeader[0]?.trim() : rawHeader?.trim();
    const requestId = candidate && SAFE_REQUEST_ID_REGEX.test(candidate) ? candidate : randomUUID();
    res.setHeader("X-Request-Id", requestId);

    const orgHeader = req.headers["x-credify-org"];
    const wsHeader = req.headers["x-credify-workspace"];
    const orgId = typeof orgHeader === "string" && orgHeader.trim() ? orgHeader.trim() : undefined;
    const workspaceId =
      typeof wsHeader === "string" && wsHeader.trim() ? wsHeader.trim() : undefined;
    const userAgentHeader = req.headers["user-agent"];
    const userAgent =
      typeof userAgentHeader === "string" && userAgentHeader.trim()
        ? userAgentHeader.trim().slice(0, 256)
        : undefined;

    const startTime = process.hrtime.bigint();
    const rawPath = (req.originalUrl || req.url || "/").split("?")[0] || "/";

    httpTracer.startActiveSpan(
      `HTTP ${req.method}`,
      {
        kind: SpanKind.SERVER,
        attributes: {
          "http.request.method": req.method,
          "url.path": rawPath,
          "credify.request_id": requestId,
        },
      },
      (span) => {
        const spanCtx = span.spanContext();
        let finalized = false;

        const finalize = () => {
          if (finalized) return;
          finalized = true;

          const routePath = (req.route as { path?: string | string[] | RegExp } | undefined)?.path;
          const normalizedRoute = normalizeExpressRoute({
            baseUrl: req.baseUrl,
            routePath,
          });
          const durationSeconds = Number(process.hrtime.bigint() - startTime) / 1e9;
          metricsService?.recordHttpRequest(
            req.method,
            normalizedRoute,
            res.statusCode,
            durationSeconds,
          );

          span.updateName(`${req.method} ${normalizedRoute}`);
          span.setAttribute("http.route", normalizedRoute);
          span.setAttribute("http.response.status_code", res.statusCode);
          if (res.statusCode >= 500) {
            span.setStatus({ code: SpanStatusCode.ERROR });
          }
          span.end();
        };

        res.once("finish", finalize);
        res.once("close", finalize);

        RequestContextStore.run(
          {
            requestId,
            traceId: spanCtx.traceId,
            spanId: spanCtx.spanId,
            ...(orgId ? { orgId } : {}),
            ...(workspaceId ? { workspaceId } : {}),
            ...(req.ip ? { ipAddress: req.ip } : {}),
            ...(userAgent ? { userAgent } : {}),
          },
          () => {
            next();
          },
        );
      },
    );
  });

  // Defense-in-depth HTTP security headers (F019 §4.3), preserving LTI 1.3 iframe launch routes
  app.use((req: Request, res: Response, next: NextFunction) => {
    res.removeHeader("X-Powered-By");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (!isLtiIframeExemptPath(req.originalUrl || req.url || "")) {
      res.setHeader("X-Frame-Options", "DENY");
    }
    if (shouldEmitHsts(req)) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  // Route-scoped elevated JSON & custom Content-Type limits ahead of the default 100 KB JSON parser,
  // preserving req.rawBody for HMAC webhook signature verification (F010/F013/F014/F027/F028/F035).
  const designJsonLimitBytes = Math.min(
    16 * 1024 * 1024,
    Math.ceil(resolveMaxUploadDesignBytes() * 1.5),
  );
  const logoJsonLimitBytes = Math.min(
    8 * 1024 * 1024,
    Math.ceil(resolveMaxUploadLogoBytes() * 1.5),
  );
  const rosterJsonLimitBytes = Math.min(
    32 * 1024 * 1024,
    Math.ceil(resolveMaxUploadRosterBytes() * 1.5),
  );
  const json10mb = express.json({ limit: "10mb", verify: captureRawBody });
  const jsonRoster = express.json({ limit: rosterJsonLimitBytes, verify: captureRawBody });
  const jsonDesign = express.json({ limit: designJsonLimitBytes, verify: captureRawBody });
  const jsonLogo = express.json({ limit: logoJsonLimitBytes, verify: captureRawBody });
  app.use("/api/v1/credentials/batch", express.json({ limit: "5mb", verify: captureRawBody }));
  app.use("/api/v1/rosters/preflight", jsonRoster);
  app.use("/api/mcp/messages", json10mb);
  app.use("/api/mcp", json10mb);
  app.use("/api/v1/designs", jsonDesign);
  app.use("/api/designs", jsonDesign);
  app.use("/api/orgs/current/branding/logo", jsonLogo);
  app.use("/api/auth/me/avatar", express.json({ limit: "4mb", verify: captureRawBody }));
  app.use("/api/verify", express.json({ limit: "512kb", verify: captureRawBody }));
  app.use(
    "/ims/ob/v3p0/credentials",
    express.json({
      type: ["application/json", "application/vc+ld+json", "application/ld+json"],
      limit: "512kb",
      verify: captureRawBody,
    }),
  );
  app.use(
    "/ims/ob/v3p0/credentials",
    express.text({
      type: ["text/plain", "application/vc+jwt", "application/jwt"],
      limit: "256kb",
    }),
  );
  app.use(
    "/ims/ob/v3p0/profile",
    express.json({
      type: ["application/json", "application/ld+json"],
      limit: "100kb",
      verify: captureRawBody,
    }),
  );

  app.use(
    "/api/webhooks/mail/ses",
    express.json({
      type: ["application/json", "text/plain"],
      limit: "256kb",
      verify: captureRawBody,
    }),
  );

  app.use(express.json({ limit: "100kb", verify: captureRawBody }));

  // Route-scoped URL-encoded form parsing strictly on LTI 1.3 & OAuth 2.0/2.1 token/revoke endpoints (SEC-M1)
  const urlencoded100kb = express.urlencoded({
    extended: true,
    limit: "100kb",
    verify: captureRawBody,
  });
  app.use("/api/lti", urlencoded100kb);
  app.use("/api/oauth/token", urlencoded100kb);
  app.use("/api/oauth/revoke", urlencoded100kb);
  app.use("/ims/ob/v3p0/oauth/token", urlencoded100kb);
  app.use("/ims/ob/v3p0/oauth/revoke", urlencoded100kb);

  app.use(cookieParser());

  let domainResolver: DomainResolverPort | null = null;
  try {
    domainResolver = app.get<DomainResolverPort>(DOMAIN_RESOLVER_PORT, { strict: false });
  } catch {
    domainResolver = null;
  }

  // Path-dispatched CORS wrapper (F013 §5, F014 §4.1, F028 §4.3 & SEC-M1):
  // - Cookie-free wildcard CORS on OAuth 2.1, MCP, OB 3.0 Host API, and public embed/verify/analytics endpoints.
  // - Credentialed CORS STRICTLY for configured first-party platform origins (FRONTEND_URL, MAIN_URL).
  // - Cookie-free CORS for verified custom CNAME domains strictly on public portal/health routes.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestPath = req.originalUrl || req.url || "";
    if (isCookieFreePublicCorsPath(requestPath)) {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", COOKIE_FREE_CORS_ALLOWED_HEADERS);
      res.setHeader("Access-Control-Expose-Headers", COOKIE_FREE_CORS_EXPOSED_HEADERS);
      res.removeHeader("Access-Control-Allow-Credentials");
      if (req.method.toUpperCase() === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    const requestOrigin = req.headers.origin;
    if (!requestOrigin) {
      next();
      return;
    }

    res.vary("Origin");
    const staticOrigin = resolveStaticAllowedOrigin(requestOrigin);
    if (staticOrigin) {
      res.setHeader("Access-Control-Allow-Origin", staticOrigin);
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Expose-Headers", CREDENTIALED_CORS_EXPOSED_HEADERS);
      if (req.method.toUpperCase() === "OPTIONS") {
        res.setHeader(
          "Access-Control-Allow-Methods",
          "GET, HEAD, PUT, PATCH, POST, DELETE, OPTIONS",
        );
        res.setHeader("Access-Control-Allow-Headers", CREDENTIALED_CORS_ALLOWED_HEADERS);
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    if (!isSafeCustomDomainPublicCorsPath(requestPath)) {
      if (req.method.toUpperCase() === "OPTIONS") {
        res.status(204).end();
        return;
      }
      next();
      return;
    }

    resolveVerifiedCustomDomainOrigin(requestOrigin, domainResolver)
      .then((customOrigin) => {
        if (customOrigin) {
          res.setHeader("Access-Control-Allow-Origin", customOrigin);
          res.removeHeader("Access-Control-Allow-Credentials");
          res.setHeader("Access-Control-Expose-Headers", COOKIE_FREE_CORS_EXPOSED_HEADERS);
          if (req.method.toUpperCase() === "OPTIONS") {
            res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS");
            res.setHeader("Access-Control-Allow-Headers", COOKIE_FREE_CORS_ALLOWED_HEADERS);
            res.status(204).end();
            return;
          }
        } else if (req.method.toUpperCase() === "OPTIONS") {
          res.status(204).end();
          return;
        }
        next();
      })
      .catch(next);
  });

  // Defense-in-depth cookie-mutation CSRF guard (SEC-M1):
  // Rejects cross-site browser mutations carrying session cookies (regardless of any Authorization header).
  app.use((req: Request, res: Response, next: NextFunction) => {
    const method = req.method.toUpperCase();
    if (!CSRF_MUTATING_METHODS.has(method)) {
      next();
      return;
    }

    const rawUrl = req.originalUrl || req.url || "";
    const normalizedPath = normalizeRequestPath(rawUrl);
    if (
      isLtiIframeExemptPath(rawUrl) ||
      isCookieFreePublicCorsPath(rawUrl) ||
      normalizedPath === "/api/webhooks/stripe" ||
      normalizedPath.startsWith("/api/webhooks/mail/") ||
      normalizedPath.startsWith("/api/lms/webhooks/")
    ) {
      next();
      return;
    }

    if (!hasSessionAuthCookie(req)) {
      next();
      return;
    }

    const originHeader = req.headers.origin;
    if (typeof originHeader === "string" && originHeader.trim().length > 0) {
      if (!resolveStaticAllowedOrigin(originHeader)) {
        res.status(403).json({
          statusCode: 403,
          error: "Forbidden",
          message: "Cross-site cookie mutation rejected.",
        });
        return;
      }
    } else {
      const secFetchSiteHeader = req.headers["sec-fetch-site"];
      const secFetchSite = Array.isArray(secFetchSiteHeader)
        ? secFetchSiteHeader[0]
        : secFetchSiteHeader;
      if (typeof secFetchSite === "string" && secFetchSite.trim().toLowerCase() === "cross-site") {
        res.status(403).json({
          statusCode: 403,
          error: "Forbidden",
          message: "Cross-site cookie mutation rejected.",
        });
        return;
      }
    }

    next();
  });

  app.setGlobalPrefix("api", {
    exclude: BACKEND_GLOBAL_PREFIX_EXCLUDES,
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  buildV1OpenApiDocument(app);
}
