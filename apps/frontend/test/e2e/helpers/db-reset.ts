import net from "node:net";
import pg from "pg";

export function assertSafeE2eDatabaseUrl(databaseUrl = process.env.DATABASE_URL): string {
  if (!databaseUrl || databaseUrl.trim().length === 0) {
    throw new Error(
      "DATABASE_URL must be set to a *_test PostgreSQL database before running @credify/frontend Playwright E2E tests.",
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
      `Refusing destructive browser E2E reset against database "${dbName || "(empty)"}". ` +
        `Use a *_test database (e.g. credify_test) or set CREDIFY_E2E_ALLOW_RESET="true".`,
    );
  }

  return databaseUrl;
}

function encodeResp(args: string[]): string {
  return [`*${args.length}\r\n`, ...args.map((a) => `$${Buffer.byteLength(a)}\r\n${a}\r\n`)].join(
    "",
  );
}

async function flushRedisIfConfigured(redisUrl = process.env.REDIS_URL): Promise<void> {
  if (!redisUrl) {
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

export async function resetFrontendE2eState(
  databaseUrl = process.env.DATABASE_URL,
  redisUrl = process.env.REDIS_URL,
): Promise<void> {
  const safeUrl = assertSafeE2eDatabaseUrl(databaseUrl);
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(rawSchema)) {
    throw new Error(`Invalid PostgreSQL schema name "${rawSchema}" in DATABASE_URL.`);
  }
  const quotedSchema = `"${rawSchema.replace(/"/g, '""')}"`;

  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();

  try {
    // Preserve _prisma_migrations and seeded system roles so the running backend keeps OWNER/ADMIN/MEMBER/VIEWER.
    const result = await client.query<{ tablename: string }>(
      `SELECT tablename
         FROM pg_tables
        WHERE schemaname = $1
          AND tablename NOT IN ('_prisma_migrations', 'roles')`,
      [rawSchema],
    );

    if (result.rows.length > 0) {
      const quoted = result.rows
        .map((row) => `${quotedSchema}."${row.tablename.replace(/"/g, '""')}"`)
        .join(", ");
      const maxAttempts = 5;
      for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        try {
          await client.query(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
          break;
        } catch (err) {
          const pgCode =
            err && typeof err === "object" && "code" in err
              ? String((err as { code?: unknown }).code)
              : "";
          if ((pgCode === "40P01" || pgCode === "55P03") && attempt < maxAttempts) {
            await new Promise((resolve) => setTimeout(resolve, attempt * 150));
            continue;
          }
          throw err;
        }
      }
    }

    await client.query(`DELETE FROM ${quotedSchema}."roles" WHERE "is_system" = false`);
  } finally {
    await client.end();
  }

  await flushRedisIfConfigured(redisUrl);
}

/**
 * Marks a test user's email_verified_at directly in the isolated *_test database
 * for Playwright suites testing post-verification live workflows (F036 §4.3).
 */
export async function verifyFrontendE2eUserEmail(
  email: string,
  databaseUrl = process.env.DATABASE_URL,
): Promise<void> {
  const safeUrl = assertSafeE2eDatabaseUrl(databaseUrl);
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  const quotedSchema = `"${rawSchema.replace(/"/g, '""')}"`;
  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();
  try {
    await client.query(
      `UPDATE ${quotedSchema}."users" SET "email_verified_at" = NOW() WHERE LOWER("email") = LOWER($1)`,
      [email],
    );
  } finally {
    await client.end();
  }
}

/**
 * Inserts a fresh 24h EmailVerificationToken row in *_test and returns the raw opaque token
 * so Playwright E2E tests can exercise the real /verify-email?token=... flow end-to-end.
 */
export async function seedFrontendE2eVerificationToken(
  email: string,
  databaseUrl = process.env.DATABASE_URL,
): Promise<string> {
  const { createHash, randomBytes } = await import("node:crypto");
  const safeUrl = assertSafeE2eDatabaseUrl(databaseUrl);
  const rawSchema = new URL(safeUrl).searchParams.get("schema")?.trim() || "public";
  const quotedSchema = `"${rawSchema.replace(/"/g, '""')}"`;

  const rawToken = randomBytes(32).toString("base64url");
  const tokenHash = createHash("sha256").update(rawToken, "utf8").digest("hex");
  const id = `evt_${randomBytes(12).toString("hex")}`;

  const client = new pg.Client({ connectionString: safeUrl });
  await client.connect();
  try {
    const userRes = await client.query<{ id: string; email: string }>(
      `SELECT "id", "email" FROM ${quotedSchema}."users" WHERE LOWER("email") = LOWER($1) LIMIT 1`,
      [email],
    );
    const user = userRes.rows[0];
    if (!user) {
      throw new Error(`Cannot seed verification token: user "${email}" not found.`);
    }
    await client.query(
      `INSERT INTO ${quotedSchema}."email_verification_tokens" ("id", "user_id", "email", "token_hash", "expires_at", "created_at")
       VALUES ($1, $2, $3, $4, NOW() + INTERVAL '24 hours', NOW())`,
      [id, user.id, user.email.toLowerCase(), tokenHash],
    );
  } finally {
    await client.end();
  }
  return rawToken;
}
