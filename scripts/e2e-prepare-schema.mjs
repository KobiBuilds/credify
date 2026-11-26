#!/usr/bin/env node
/**
 * Workspace-isolated E2E runner (ADR-007 & ADR-008).
 *
 * Usage:
 *   node ../../scripts/e2e-prepare-schema.mjs <pgSchema> <redisDbIndex> -- <command...>
 *
 * Ensures:
 * 1. DATABASE_URL targets a `*_test` database (or CREDIFY_E2E_ALLOW_RESET="true").
 * 2. Rewrites `DATABASE_URL` `?schema=<pgSchema>` and `REDIS_URL` `/<redisDbIndex>`.
 * 3. Defaults `FORCE_REDIS_IN_TESTS="true"` so live Redis rate-limiting is tested in E2E.
 * 4. Runs `prisma migrate deploy` + `prisma db seed` against the isolated schema before
 *    spawning the workspace's E2E command.
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const SERVER_DIR = path.join(REPO_ROOT, "libraries", "server");

const SCHEMA_NAME_REGEX = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;

function fail(message) {
  console.error(`[e2e-prepare-schema] ${message}`);
  process.exit(1);
}

const sepIndex = process.argv.indexOf("--");
if (sepIndex < 4 || sepIndex === process.argv.length - 1) {
  fail("Usage: node scripts/e2e-prepare-schema.mjs <pgSchema> <redisDbIndex> -- <cmd...>");
}

const pgSchema = process.argv[2];
const redisDbRaw = process.argv[3];
const targetCmd = process.argv.slice(sepIndex + 1);

if (!SCHEMA_NAME_REGEX.test(pgSchema)) {
  fail(`Invalid PostgreSQL schema name "${pgSchema}".`);
}

const redisDbIndex = Number(redisDbRaw);
if (!Number.isInteger(redisDbIndex) || redisDbIndex < 0 || redisDbIndex > 15) {
  fail(`Invalid Redis DB index "${redisDbRaw}" (expected integer 0-15).`);
}

const rawDbUrl = process.env.DATABASE_URL?.trim();
if (!rawDbUrl) {
  fail("DATABASE_URL must be set to a *_test PostgreSQL database before running E2E tests.");
}

let parsedDbUrl;
try {
  parsedDbUrl = new URL(rawDbUrl);
} catch {
  fail("DATABASE_URL is not a valid URL.");
}

const dbName = parsedDbUrl.pathname.replace(/^\/+/, "");
const allowReset = process.env.CREDIFY_E2E_ALLOW_RESET === "true";
if (!dbName.endsWith("_test") && !allowReset) {
  fail(
    `Refusing to prepare E2E schema against database "${dbName || "(empty)"}". ` +
      `Point DATABASE_URL at a *_test database (e.g. credify_test) or set CREDIFY_E2E_ALLOW_RESET="true".`,
  );
}

parsedDbUrl.searchParams.set("schema", pgSchema);
const isolatedDbUrl = parsedDbUrl.toString();

let isolatedRedisUrl = process.env.REDIS_URL?.trim();
if (isolatedRedisUrl) {
  let parsedRedisUrl;
  try {
    parsedRedisUrl = new URL(isolatedRedisUrl);
  } catch {
    fail("REDIS_URL is not a valid URL.");
  }
  parsedRedisUrl.pathname = `/${redisDbIndex}`;
  isolatedRedisUrl = parsedRedisUrl.toString();
}

const env = {
  ...process.env,
  DATABASE_URL: isolatedDbUrl,
  ...(isolatedRedisUrl ? { REDIS_URL: isolatedRedisUrl } : {}),
  FORCE_REDIS_IN_TESTS: process.env.FORCE_REDIS_IN_TESTS ?? "true",
};

// Create the isolated schema idempotently before Prisma Migrate runs.
const serverRequire = createRequire(path.join(SERVER_DIR, "package.json"));
const pg = serverRequire("pg");
const client = new pg.Client({ connectionString: isolatedDbUrl });
await client.connect();
try {
  await client.query(`CREATE SCHEMA IF NOT EXISTS "${pgSchema}"`);
} finally {
  await client.end();
}

const prismaBin = path.join(SERVER_DIR, "node_modules", ".bin", "prisma");
const tsxBin = path.join(SERVER_DIR, "node_modules", ".bin", "tsx");

const migrate = spawnSync(prismaBin, ["migrate", "deploy"], {
  cwd: SERVER_DIR,
  env,
  stdio: "inherit",
});
if (migrate.error) {
  fail(`Failed to spawn prisma migrate deploy: ${migrate.error.message}`);
}
if (migrate.status !== 0) {
  process.exit(migrate.status ?? 1);
}

const seed = spawnSync(tsxBin, ["src/database/prisma/seed.ts"], {
  cwd: SERVER_DIR,
  env,
  stdio: "inherit",
});
if (seed.error) {
  fail(`Failed to spawn prisma seed: ${seed.error.message}`);
}
if (seed.status !== 0) {
  process.exit(seed.status ?? 1);
}

const [cmd, ...cmdArgs] = targetCmd;
const run = spawnSync(cmd, cmdArgs, {
  cwd: process.cwd(),
  env,
  stdio: "inherit",
});
if (run.error) {
  fail(`Failed to spawn "${cmd}": ${run.error.message}`);
}

process.exit(run.status ?? 1);
