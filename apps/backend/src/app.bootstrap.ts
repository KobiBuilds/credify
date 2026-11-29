import { type INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import express, { type Request, type Response } from "express";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "@credify/server";
import { buildV1OpenApiDocument } from "./openapi/v1-openapi.builder.js";

export const BACKEND_GLOBAL_PREFIX_EXCLUDES: string[] = [
  "/.well-known/{*path}",
  "/orgs/:slug/did.json",
  "/orgs/:slug/status-lists/:listId",
];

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

function captureRawBody(req: Request, _res: Response, buf: Buffer): void {
  if (buf && buf.length > 0) {
    (req as Request & { rawBody?: Buffer }).rawBody = buf;
  }
}

function parseTrustProxySetting(raw: string | undefined): boolean | number | string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export function configureBackendApp(app: INestApplication): void {
  const trustProxy = parseTrustProxySetting(process.env.TRUST_PROXY);
  if (trustProxy !== null) {
    const expressInstance = app.getHttpAdapter().getInstance() as express.Express;
    if (typeof expressInstance?.set === "function") {
      expressInstance.set("trust proxy", trustProxy);
    }
  }

  // Route-scoped 10 MB JSON parser for roster preflight ahead of default 100 KB JSON parser,
  // preserving req.rawBody for Stripe webhook signature verification (F010 §4.4).
  app.use("/api/v1/rosters/preflight", express.json({ limit: "10mb", verify: captureRawBody }));
  app.use(express.json({ limit: "100kb", verify: captureRawBody }));
  app.use(express.urlencoded({ extended: true, limit: "100kb", verify: captureRawBody }));

  app.use(cookieParser());

  let domainResolver: DomainResolverPort | null = null;
  try {
    domainResolver = app.get<DomainResolverPort>(DOMAIN_RESOLVER_PORT, { strict: false });
  } catch {
    domainResolver = null;
  }

  app.enableCors({
    origin: (
      requestOrigin: string | undefined,
      callback: (err: Error | null, allow?: boolean) => void,
    ) => {
      if (!requestOrigin) {
        callback(null, true);
        return;
      }

      const staticOrigins = collectStaticAllowedOrigins();
      let parsed: URL;
      try {
        parsed = new URL(requestOrigin);
      } catch {
        callback(null, false);
        return;
      }

      if (staticOrigins.has(parsed.origin.toLowerCase())) {
        callback(null, true);
        return;
      }

      const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
      const protocolAllowed =
        parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
      if (!protocolAllowed || !domainResolver) {
        callback(null, false);
        return;
      }

      void (async () => {
        try {
          const matched = await domainResolver.resolveOrganizationByHost(parsed.hostname);
          callback(null, Boolean(matched));
        } catch {
          callback(null, false);
        }
      })();
    },
    credentials: true,
    allowedHeaders: [
      "Authorization",
      "Content-Type",
      "x-credify-org",
      "x-credify-workspace",
      "Credify-Version",
      "Idempotency-Key",
    ],
    exposedHeaders: ["Credify-Version", "Idempotency-Replayed", "Content-Disposition"],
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
