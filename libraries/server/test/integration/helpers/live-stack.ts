import net from "node:net";
import pg from "pg";

export function assertSafeTestDatabaseUrl(databaseUrl: string | undefined): string {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error(
      "DATABASE_URL must be set to a *_test PostgreSQL database before running live integration/E2E tests.",
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("DATABASE_URL is not a valid PostgreSQL connection URI.");
  }

  const dbName = parsed.pathname.replace(/^\/+/, "");
  const allowReset = process.env.CREDIFY_E2E_ALLOW_RESET === "true";

  if (!dbName.endsWith("_test") && !allowReset) {
    throw new Error(
      `Refusing destructive test reset against database "${dbName || "(empty)"}". ` +
        `Point DATABASE_URL at a database ending in "_test" (e.g. credify_test) ` +
        `or explicitly set CREDIFY_E2E_ALLOW_RESET="true".`,
    );
  }

  return databaseUrl;
}

export function resolveTestDatabaseSchema(databaseUrl = process.env.DATABASE_URL): string {
  const safeUrl = assertSafeTestDatabaseUrl(databaseUrl);
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema)) {
    throw new Error(`Invalid PostgreSQL schema name "${rawSchema}" in DATABASE_URL.`);
  }
  return rawSchema;
}

export async function resetTestDatabase(databaseUrl = process.env.DATABASE_URL): Promise<number> {
  const safeUrl = assertSafeTestDatabaseUrl(databaseUrl);
  const schema = resolveTestDatabaseSchema(safeUrl);
  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();

  try {
    const result = await client.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = $1
          AND tablename <> '_prisma_migrations'`,
      [schema],
    );

    if (result.rows.length === 0) {
      return 0;
    }

    const quotedSchema = `"${schema.replace(/"/g, '""')}"`;
    const quotedTables = result.rows
      .map((row) => `${quotedSchema}."${row.tablename.replace(/"/g, '""')}"`)
      .join(", ");

    await client.query(`TRUNCATE TABLE ${quotedTables} RESTART IDENTITY CASCADE`);
    return result.rows.length;
  } finally {
    await client.end();
  }
}

function encodeRespCommand(args: string[]): string {
  const parts = [`*${args.length}\r\n`];
  for (const arg of args) {
    parts.push(`$${Buffer.byteLength(arg)}\r\n${arg}\r\n`);
  }
  return parts.join("");
}

export async function runRedisCommand(
  args: string[],
  redisUrl = process.env.REDIS_URL,
): Promise<string> {
  if (!redisUrl || redisUrl.trim().length === 0) {
    throw new Error("REDIS_URL must be set before running live Redis integration/E2E tests.");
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
  commands.push(args);

  return new Promise<string>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let buffer = "";
    const responses: string[] = [];
    let settled = false;

    const finish = (err?: Error, value?: string) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) {
        reject(err);
      } else {
        resolve(value ?? "");
      }
    };

    socket.setTimeout(5_000, () => {
      finish(new Error(`Redis command "${args[0]}" timed out connecting to ${host}:${port}`));
    });

    socket.on("error", (err) => {
      finish(err);
    });

    socket.on("connect", () => {
      for (const command of commands) {
        socket.write(encodeRespCommand(command));
      }
    });

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");

      while (true) {
        const lineEnd = buffer.indexOf("\r\n");
        if (lineEnd === -1) break;

        const prefix = buffer[0];
        const line = buffer.slice(1, lineEnd);

        if (prefix === "-") {
          finish(new Error(`Redis error: ${line}`));
          return;
        }

        if (prefix === "+" || prefix === ":") {
          buffer = buffer.slice(lineEnd + 2);
          responses.push(line);
        } else if (prefix === "$") {
          const byteLen = Number(line);
          if (byteLen === -1) {
            buffer = buffer.slice(lineEnd + 2);
            responses.push("");
          } else {
            const totalLen = lineEnd + 2 + byteLen + 2;
            if (buffer.length < totalLen) break;
            responses.push(buffer.slice(lineEnd + 2, lineEnd + 2 + byteLen));
            buffer = buffer.slice(totalLen);
          }
        } else {
          finish(new Error(`Unsupported Redis RESP reply prefix "${prefix}"`));
          return;
        }

        if (responses.length === commands.length) {
          finish(undefined, responses[responses.length - 1]);
          return;
        }
      }
    });
  });
}

export async function pingRedis(redisUrl = process.env.REDIS_URL): Promise<string> {
  return runRedisCommand(["PING"], redisUrl);
}

export async function flushTestRedis(
  redisUrl = process.env.REDIS_URL,
  databaseUrl = process.env.DATABASE_URL,
): Promise<string> {
  // Enforce the same test-environment guard before issuing FLUSHDB.
  assertSafeTestDatabaseUrl(databaseUrl);
  return runRedisCommand(["FLUSHDB"], redisUrl);
}
