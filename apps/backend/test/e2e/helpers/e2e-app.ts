import "reflect-metadata";
import { randomBytes } from "node:crypto";
import type { AddressInfo } from "node:net";
import { type INestApplication, ValidationPipe } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { AppModule } from "../../../src/app.module.js";

export interface LiveBackendApp {
  app: INestApplication;
  baseUrl: string;
  close: () => Promise<void>;
}

export function assertSafeE2eDatabaseUrl(databaseUrl = process.env.DATABASE_URL): string {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error(
      "DATABASE_URL must be set to a *_test PostgreSQL database before running @credify/backend E2E tests.",
    );
  }

  const parsed = new URL(databaseUrl);
  const dbName = parsed.pathname.replace(/^\/+/, "");
  const allowReset = process.env.CREDIFY_E2E_ALLOW_RESET === "true";

  if (!dbName.endsWith("_test") && !allowReset) {
    throw new Error(
      `Refusing to run backend E2E suite against database "${dbName || "(empty)"}". ` +
        `Use a database ending in "_test" (e.g. credify_test) or set CREDIFY_E2E_ALLOW_RESET="true".`,
    );
  }

  return databaseUrl;
}

async function tryImport(specifier: string): Promise<unknown | null> {
  try {
    return await import(specifier);
  } catch {
    return null;
  }
}

export async function createLiveBackendApp(): Promise<LiveBackendApp> {
  assertSafeE2eDatabaseUrl();

  if (!process.env.ENCRYPTION_LOCAL_KEY || process.env.ENCRYPTION_LOCAL_KEY.trim().length !== 64) {
    process.env.ENCRYPTION_LOCAL_KEY = randomBytes(32).toString("hex");
  }

  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  }).compile();

  const app = moduleRef.createNestApplication({ rawBody: true });

  const cookieParserModule = (await tryImport("cookie-parser")) as {
    default?: () => unknown;
  } | null;
  if (typeof cookieParserModule?.default === "function") {
    app.use(cookieParserModule.default());
  }

  app.setGlobalPrefix("api");

  const [classValidator, classTransformer] = await Promise.all([
    tryImport("class-validator"),
    tryImport("class-transformer"),
  ]);
  if (classValidator && classTransformer) {
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    );
  }

  await app.listen(0, "127.0.0.1");
  const address = app.getHttpServer().address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    app,
    baseUrl,
    close: async () => {
      await app.close();
    },
  };
}
