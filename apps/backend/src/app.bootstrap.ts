import { type INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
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

export function configureBackendApp(app: INestApplication): void {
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
    exposedHeaders: ["Credify-Version", "Idempotency-Replayed"],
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
