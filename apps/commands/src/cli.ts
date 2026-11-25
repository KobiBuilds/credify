import "reflect-metadata";
import "dotenv/config";
import { NestFactory } from "@nestjs/core";
import { ConfigurationChecker } from "@credify/helpers";
import { SERVER_VERSION, TemporalClientModule, TemporalClientService } from "@credify/server";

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

export async function runCli(argv: string[] = process.argv): Promise<number> {
  const [, , command = "config:check", arg] = argv;

  switch (command) {
    case "config:check":
      return runConfigCheck();
    case "temporal:ping":
      return runTemporalPing(arg);
    default:
      console.error(
        `Unknown command "${command}". Available commands: config:check, temporal:ping`,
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
