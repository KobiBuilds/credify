import "reflect-metadata";
import { randomBytes } from "node:crypto";
import net, { type AddressInfo } from "node:net";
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

export function resolveE2eDatabaseSchema(databaseUrl = process.env.DATABASE_URL): string {
  const safeUrl = assertSafeE2eDatabaseUrl(databaseUrl);
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema)) {
    throw new Error(`Invalid PostgreSQL schema name "${rawSchema}" in DATABASE_URL.`);
  }
  return rawSchema;
}

export async function flushE2eRedis(
  redisUrl = process.env.REDIS_URL,
  databaseUrl = process.env.DATABASE_URL,
): Promise<void> {
  assertSafeE2eDatabaseUrl(databaseUrl);
  if (!redisUrl || redisUrl.trim().length === 0) {
    return;
  }

  const parsed = new URL(redisUrl);
  const host = parsed.hostname || "127.0.0.1";
  const port = parsed.port ? Number(parsed.port) : 6379;
  const password = parsed.password ? decodeURIComponent(parsed.password) : "";
  const dbPath = parsed.pathname.replace(/^\/+/, "");
  const dbIndex = dbPath.length > 0 ? Number(dbPath) : 0;

  const commands: string[][] = [];
  if (password) {
    commands.push(
      parsed.username
        ? ["AUTH", decodeURIComponent(parsed.username), password]
        : ["AUTH", password],
    );
  }
  if (Number.isInteger(dbIndex) && dbIndex > 0) {
    commands.push(["SELECT", String(dbIndex)]);
  }
  commands.push(["FLUSHDB"]);

  const encodeResp = (args: string[]): string =>
    [`*${args.length}\r\n`, ...args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`)].join("");

  await new Promise<void>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let responses = 0;
    let buffer = "";

    socket.setTimeout(5_000, () => {
      socket.destroy();
      reject(new Error(`Timed out flushing Redis at ${host}:${port}`));
    });

    socket.on("error", (err) => {
      socket.destroy();
      reject(err);
    });

    socket.on("connect", () => {
      for (const cmd of commands) {
        socket.write(encodeResp(cmd));
      }
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      while (buffer.includes("\r\n")) {
        const idx = buffer.indexOf("\r\n");
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (line.startsWith("-")) {
          socket.destroy();
          reject(new Error(`Redis error during FLUSHDB: ${line}`));
          return;
        }
        responses += 1;
        if (responses >= commands.length) {
          socket.destroy();
          resolve();
          return;
        }
      }
    });
  });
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
