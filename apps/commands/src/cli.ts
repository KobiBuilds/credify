import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker, RUNTIME_FLAG_KEYS, isRuntimeFlagKey } from "@credify/helpers";
import {
  RuntimeFlagsService,
  SERVER_VERSION,
  ServerModule,
  TemporalClientModule,
  TemporalClientService,
} from "@credify/server";

export function runConfigCheck(env: Record<string, string | undefined> = process.env): number {
  const checker = new ConfigurationChecker(env);
  const issues = checker.check();

  if (issues.length === 0) {
    console.log(`[credify-commands v${SERVER_VERSION}] Configuration check passed (0 issues).`);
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
      `[credify-commands v${SERVER_VERSION}] temporal:ping failed: ${err instanceof Error ? err.message : String(err)}`,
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
      `[credify-commands v${SERVER_VERSION}] billing:sync-meters failed: ${err instanceof Error ? err.message : String(err)}`,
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
      `[credify-commands v${SERVER_VERSION}] flags:list failed: ${err instanceof Error ? err.message : String(err)}`,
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
      `[credify-commands v${SERVER_VERSION}] flags:set failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return 1;
  } finally {
    await appCtx.close();
  }
}

export async function runCli(argv: string[] = process.argv): Promise<number> {
  const [, , command = "config:check", arg1, arg2] = argv;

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
    default:
      console.error(
        `Unknown command "${command}". Available commands: config:check, temporal:ping, billing:sync-meters, flags:list, flags:set`,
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
