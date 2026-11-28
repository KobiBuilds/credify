import { type INestApplication, ValidationPipe } from "@nestjs/common";
import cookieParser from "cookie-parser";
import { buildV1OpenApiDocument } from "./openapi/v1-openapi.builder.js";

export const BACKEND_GLOBAL_PREFIX_EXCLUDES: string[] = [
  "/.well-known/{*path}",
  "/orgs/:slug/did.json",
  "/orgs/:slug/status-lists/:listId",
];

export function configureBackendApp(app: INestApplication): void {
  app.use(cookieParser());

  const frontendUrl = process.env.FRONTEND_URL?.trim() || "http://localhost:3000";
  app.enableCors({
    origin: [frontendUrl],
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
