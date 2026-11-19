import "dotenv/config";
import { ConfigurationChecker } from "@credify/helpers";
import { SERVER_VERSION } from "@credify/server";

function runConfigCheck(): number {
  const checker = new ConfigurationChecker(process.env);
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

function main(): void {
  const [, , command = "config:check"] = process.argv;

  switch (command) {
    case "config:check": {
      const exitCode = runConfigCheck();
      process.exit(exitCode);
      break;
    }
    default: {
      console.error(`Unknown command "${command}". Available commands: config:check`);
      process.exit(1);
    }
  }
}

main();
