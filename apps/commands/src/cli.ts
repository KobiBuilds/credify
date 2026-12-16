import "reflect-metadata";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { NestFactory } from "@nestjs/core";
import {
  ConfigurationChecker,
  RUNTIME_FLAG_KEYS,
  isRuntimeFlagKey,
  resolveAppVersion,
} from "@credify/helpers";
import {
  MaintenanceCleanupService,
  QaSeedService,
  RuntimeFlagsService,
  ServerModule,
  TemporalClientModule,
  TemporalClientService,
  assertQaSeedAllowed,
} from "@credify/server";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
for (const envPath of new Set([
  path.resolve(process.cwd(), ".env"),
  path.resolve(__dirname, "../../../.env"),
])) {
  if (existsSync(envPath)) {
    dotenv.config({ path: envPath, quiet: true });
  }
}

export function runConfigCheck(env: Record<string, string | undefined> = process.env): number {
  const checker = new ConfigurationChecker(env, {
    readFileSync: (filePath) => readFileSync(filePath, "utf8"),
  });
  const issues = checker.check();

  if (issues.length === 0) {
    console.log(
      `[credify-commands v${resolveAppVersion(env)}] Configuration check passed (0 issues).`,
    );
    return 0;
  }

  for (const issue of issues) {
    const prefix = issue.severity === "error" ? "ERROR" : "WARN";
    console.log(`[${prefix}] ${issue.key}: ${issue.message}`);
  }

  return checker.hasErrors() ? 1 : 0;
}

export async function runTemporalPing(correlationId?: string): Promise<number> {
  const appCtx = await NestFactory.createApplicationContext(TemporalClientModule, {
    logger: ["error", "warn"],
  });

  try {
    const temporalClient = appCtx.get(TemporalClientService);
    const result = await temporalClient.executeSystemPing(
      correlationId ? { correlationId } : undefined,
    );
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] temporal:ping failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runBillingSyncMeters(
  env: Record<string, string | undefined> = process.env,
  snapshotBucketKey?: string,
): Promise<number> {
  if (env.BILLING_ENABLED?.trim() !== "true") {
    console.log("Billing is disabled (self-hosted mode); 0 meter events reported.");
    return 0;
  }

  const appCtx = await NestFactory.createApplicationContext(TemporalClientModule, {
    logger: ["error", "warn"],
  });

  try {
    const temporalClient = appCtx.get(TemporalClientService);
    const result = await temporalClient.executeFlushBillingMeters({
      includeActiveHostedSnapshot: true,
      ...(snapshotBucketKey ? { snapshotBucketKey } : {}),
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] billing:sync-meters failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runFlagsList(): Promise<number> {
  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const flagsService = appCtx.get(RuntimeFlagsService);
    const snapshot = await flagsService.getSnapshot();
    console.log(JSON.stringify(snapshot, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] flags:list failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runFlagsSet(flagKey?: string, rawValue?: string): Promise<number> {
  if (!flagKey || !isRuntimeFlagKey(flagKey)) {
    console.error(
      `Invalid runtime flag key "${flagKey ?? ""}". Allowed keys: ${RUNTIME_FLAG_KEYS.join(", ")}`,
    );
    return 1;
  }

  const normalizedVal = rawValue?.trim().toLowerCase();
  if (normalizedVal !== "true" && normalizedVal !== "false") {
    console.error(`Invalid boolean value "${rawValue ?? ""}". Expected "true" or "false".`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const flagsService = appCtx.get(RuntimeFlagsService);
    const updated = await flagsService.setFlag(flagKey, normalizedVal === "true");
    console.log(JSON.stringify(updated, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] flags:set failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseMaintenanceCleanupArgs(args: string[]): {
  dryRun: boolean;
  batchSize?: number;
  error?: string;
} {
  let dryRun = false;
  let batchSize: number | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--batch-size") {
      const next = args[i + 1];
      const parsed = Number(next);
      if (!next || !Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
        return {
          dryRun,
          error: `Invalid --batch-size "${next ?? ""}". Expected integer between 1 and 10000.`,
        };
      }
      batchSize = parsed;
      i += 1;
      continue;
    }
    if (token.startsWith("--batch-size=")) {
      const raw = token.slice("--batch-size=".length);
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 10_000) {
        return {
          dryRun,
          error: `Invalid --batch-size "${raw}". Expected integer between 1 and 10000.`,
        };
      }
      batchSize = parsed;
      continue;
    }
    return {
      dryRun,
      error: `Unknown argument "${token}" for maintenance:cleanup. Supported flags: --dry-run, --batch-size <n>`,
    };
  }

  return { dryRun, batchSize };
}

export async function runMaintenanceCleanup(args: string[] = []): Promise<number> {
  const parsed = parseMaintenanceCleanupArgs(args);
  if (parsed.error) {
    console.error(`[credify-commands v${resolveAppVersion()}] ${parsed.error}`);
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const cleanupService = appCtx.get(MaintenanceCleanupService);
    const result = await cleanupService.runCleanup({
      dryRun: parsed.dryRun,
      batchSize: parsed.batchSize,
    });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion()}] maintenance:cleanup failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export function parseQaSeedArgs(args: string[]): {
  orgSlug?: string;
  error?: string;
} {
  let orgSlug: string | undefined;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === "--") continue;
    if (token === "--org-slug") {
      const next = args[i + 1]?.trim();
      if (!next || next.startsWith("--")) {
        return { error: "Missing value for --org-slug." };
      }
      orgSlug = next;
      i += 1;
      continue;
    }
    if (token.startsWith("--org-slug=")) {
      const raw = token.slice("--org-slug=".length).trim();
      if (!raw) {
        return { error: "Missing value for --org-slug." };
      }
      orgSlug = raw;
      continue;
    }
    return {
      error: `Unknown argument "${token}" for qa:seed. Supported flags: --org-slug <slug>`,
    };
  }

  return { orgSlug };
}

export async function runQaSeed(
  args: string[] = [],
  env: Record<string, string | undefined> = process.env,
): Promise<number> {
  const parsed = parseQaSeedArgs(args);
  if (parsed.error) {
    console.error(`[credify-commands v${resolveAppVersion(env)}] ${parsed.error}`);
    return 1;
  }

  try {
    assertQaSeedAllowed(env);
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] qa:seed blocked: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  }

  const appCtx = await NestFactory.createApplicationContext(ServerModule, {
    logger: ["error", "warn"],
  });

  try {
    const seedService = appCtx.get(QaSeedService);
    const result = await seedService.runSeed({ orgSlug: parsed.orgSlug, env });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (err) {
    console.error(
      `[credify-commands v${resolveAppVersion(env)}] qa:seed failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runCli(argv: string[] = process.argv): Promise<number> {
  const [, , command = "config:check", ...restArgs] = argv;
  const [arg1, arg2] = restArgs;

  switch (command) {
    case "config:check":
      return runConfigCheck();
    case "temporal:ping":
      return runTemporalPing(arg1);
    case "billing:sync-meters":
      return runBillingSyncMeters(process.env, arg1);
    case "flags:list":
      return runFlagsList();
    case "flags:set":
      return runFlagsSet(arg1, arg2);
    case "maintenance:cleanup":
      return runMaintenanceCleanup(restArgs);
    case "qa:seed":
      return runQaSeed(restArgs);
    default:
      console.error(
        `Unknown command "${command}". Available commands: config:check, temporal:ping, billing:sync-meters, flags:list, flags:set, maintenance:cleanup, qa:seed`,
      );
      return 1;
  }
}

const isEntrypoint =
  typeof process.argv[1] === "string" &&
  (process.argv[1].endsWith("/cli.js") || process.argv[1].endsWith("\\cli.js"));

if (isEntrypoint) {
  void runCli().then((exitCode) => {
    process.exit(exitCode);
  });
}
