import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runMigrateCommand } from "./migrate-command.js";
import { runDesignPreview, runDesignPush } from "./template-loader.js";
import type { MigrationSource } from "./types.js";

const requireJson = createRequire(import.meta.url);
const cliPkg = requireJson("../package.json") as { version?: string };
export const CLI_VERSION: string =
  typeof cliPkg.version === "string" && cliPkg.version.trim().length > 0
    ? cliPkg.version.trim()
    : "0.1.0";

export { parseBadgrExport } from "./importers/badgr.js";
export { fetchCertifierFromApi, parseCertifierCsv } from "./importers/certifier.js";
export { parseCredlyCsv } from "./importers/credly.js";
export {
  runMigrateCommand,
  type MigrateCommandOptions,
  type MigrateCommandResult,
} from "./migrate-command.js";
export {
  buildRedirectFiles,
  escapeVercelSourcePath,
  normalizeLegacyRedirectPath,
  writeRedirectFiles,
  type GeneratedRedirectFiles,
} from "./redirects.js";
export {
  loadCompiledDesignFile,
  runDesignPreview,
  runDesignPush,
  type DesignPreviewOptions,
  type DesignPushOptions,
} from "./template-loader.js";
export type {
  MigrationInvalidRow,
  MigrationParseResult,
  MigrationSource,
  MigrationStateFile,
  NormalizedMigrationAssertion,
  RedirectEntry,
} from "./types.js";

interface ParsedFlags {
  positional: string[];
  values: Record<string, string>;
  booleans: Set<string>;
}

const BOOLEAN_FLAGS = new Set([
  "version",
  "v",
  "help",
  "h",
  "json",
  "push-temp",
  "dry-run",
  "offline-only",
  "send-emails",
  "from-api",
  "api-key-stdin",
  "certifier-api-key-stdin",
]);

export interface RunCliOptions {
  readStdin?: () => Promise<string>;
}

async function readSecretFromStdin(readStdin?: () => Promise<string>): Promise<string> {
  if (readStdin) {
    return (await readStdin()).trim();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

function parseArgs(argv: string[]): ParsedFlags {
  const positional: string[] = [];
  const values: Record<string, string> = {};
  const booleans = new Set<string>();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg.startsWith("--")) {
      const stripped = arg.slice(2);
      const eqIdx = stripped.indexOf("=");
      if (eqIdx !== -1) {
        values[stripped.slice(0, eqIdx)] = stripped.slice(eqIdx + 1);
      } else if (BOOLEAN_FLAGS.has(stripped)) {
        booleans.add(stripped);
      } else {
        const next = argv[i + 1];
        if (next !== undefined && !next.startsWith("--")) {
          values[stripped] = next;
          i += 1;
        } else {
          booleans.add(stripped);
        }
      }
    } else if (arg.startsWith("-") && arg.length === 2) {
      booleans.add(arg.slice(1));
    } else {
      positional.push(arg);
    }
  }

  return { positional, values, booleans };
}

function printUsage(): void {
  console.log(
    [
      `Credify CLI v${CLI_VERSION} — Design DX & Badgr/Certifier/Credly migrations`,
      "",
      "Environment Variables (recommended over argv flags):",
      "  CREDIFY_BASE_URL   API v1 base URL (for example, https://your-credify.example.com/api/v1)",
      "  CREDIFY_API_KEY    Scoped Credify API key (cred_live_* or cred_test_*)",
      "  CERTIFIER_API_KEY  Certifier API key when running `migrate --source certifier --from-api`",
      "",
      "Commands:",
      "  credify design preview <file> [--base-url <url>] [--api-key-stdin] [--design-id <id>] [--push-temp] [--format svg|png] [--out <path>]",
      "  credify design push <file> [--base-url <url>] [--api-key-stdin] [--design-id <id>] [--json]",
      "  credify migrate --source <badgr|certifier|credly> [--base-url <url>] [--input <path>] [--achievement-id <id>] [--from-api] [--certifier-api-key-stdin] [--dry-run] [--send-emails] [--redirects-out <dir>]",
      "",
      "Security Notes:",
      "  - Prefer CREDIFY_API_KEY / CERTIFIER_API_KEY env vars or --api-key-stdin / --certifier-api-key-stdin over --api-key (which is visible in process listings).",
      "  - `design preview` and `design push` execute .ts/.tsx/.jsx/.js/.mjs design modules locally; only run trusted design files (or use .json designs).",
    ].join("\n"),
  );
}

function warnIfExecutableDesign(inputPath: string): void {
  const ext = path.extname(inputPath).toLowerCase();
  if (ext !== ".json") {
    console.error(
      `Notice: Loading local code design "${inputPath}" (${ext || "module"}) executes JavaScript/TypeScript locally. Only run design files from trusted sources.`,
    );
  }
}

export async function runCli(
  argv: string[] = process.argv.slice(2),
  options?: RunCliOptions,
): Promise<number> {
  const parsed = parseArgs(argv);

  if (parsed.booleans.has("version") || parsed.booleans.has("v")) {
    console.log(`@credify/cli v${CLI_VERSION}`);
    return 0;
  }

  if (parsed.positional.length === 0 || parsed.booleans.has("help") || parsed.booleans.has("h")) {
    printUsage();
    return 0;
  }

  const [cmd, subcmd, ...rest] = parsed.positional;
  const readApiKeyFromStdin = parsed.booleans.has("api-key-stdin");
  const readCertifierKeyFromStdin = parsed.booleans.has("certifier-api-key-stdin");
  if (readApiKeyFromStdin && readCertifierKeyFromStdin) {
    console.error(
      "Cannot use --api-key-stdin and --certifier-api-key-stdin together; pass one via environment variable (CREDIFY_API_KEY or CERTIFIER_API_KEY).",
    );
    return 1;
  }

  if (parsed.values["api-key"]) {
    console.error(
      "Warning: Passing --api-key on the command line may expose your key in process lists and shell history. Prefer CREDIFY_API_KEY or --api-key-stdin.",
    );
  }
  if (parsed.values["certifier-api-key"]) {
    console.error(
      "Warning: Passing --certifier-api-key on the command line may expose your key in process lists and shell history. Prefer CERTIFIER_API_KEY or --certifier-api-key-stdin.",
    );
  }

  let apiKey = parsed.values["api-key"] ?? process.env.CREDIFY_API_KEY;
  if (readApiKeyFromStdin) {
    const stdinSecret = await readSecretFromStdin(options?.readStdin);
    if (!stdinSecret) {
      console.error("--api-key-stdin was set, but stdin was empty.");
      return 1;
    }
    apiKey = stdinSecret;
  }

  let certifierApiKey = parsed.values["certifier-api-key"] ?? process.env.CERTIFIER_API_KEY;
  if (readCertifierKeyFromStdin) {
    const stdinSecret = await readSecretFromStdin(options?.readStdin);
    if (!stdinSecret) {
      console.error("--certifier-api-key-stdin was set, but stdin was empty.");
      return 1;
    }
    certifierApiKey = stdinSecret;
  }

  const baseUrl = parsed.values["base-url"] ?? process.env.CREDIFY_BASE_URL;

  try {
    if (cmd === "design" && subcmd === "preview") {
      const inputPath = rest[0] ?? parsed.values["input"];
      if (!inputPath) {
        console.error("Missing design file path. Usage: credify design preview <file>");
        return 1;
      }
      warnIfExecutableDesign(inputPath);
      const res = await runDesignPreview({
        inputPath,
        apiKey,
        baseUrl,
        designId: parsed.values["design-id"],
        pushTemp: parsed.booleans.has("push-temp"),
        format: parsed.values["format"] === "png" ? "png" : "svg",
        outPath: parsed.values["out"],
      });
      console.log(
        JSON.stringify(
          {
            name: res.compiled.name,
            kind: res.compiled.kind,
            preset: res.compiled.preset,
            widthPx: res.compiled.widthPx,
            heightPx: res.compiled.heightPx,
            elementsCount: res.compiled.elements.length,
            ...(res.outPath ? { outPath: res.outPath } : {}),
            ...(res.preview ? { contentType: res.preview.contentType } : {}),
          },
          null,
          2,
        ),
      );
      return 0;
    }

    if (cmd === "design" && subcmd === "push") {
      const inputPath = rest[0] ?? parsed.values["input"];
      if (!inputPath) {
        console.error("Missing design file path. Usage: credify design push <file>");
        return 1;
      }
      if (!apiKey) {
        console.error("Missing CREDIFY_API_KEY (or --api-key-stdin / --api-key).");
        return 1;
      }
      if (!baseUrl) {
        console.error(
          "Missing --base-url (or CREDIFY_BASE_URL), e.g. https://your-credify.example.com/api/v1.",
        );
        return 1;
      }
      warnIfExecutableDesign(inputPath);
      const res = await runDesignPush({
        inputPath,
        apiKey,
        baseUrl,
        designId: parsed.values["design-id"],
      });
      if (parsed.booleans.has("json")) {
        console.log(JSON.stringify(res.design, null, 2));
      } else {
        console.log(`Design ${res.action}: ${res.design.id} (${res.design.name})`);
      }
      return 0;
    }

    if (cmd === "migrate") {
      const source = parsed.values["source"] as MigrationSource | undefined;
      if (!source || !["badgr", "certifier", "credly"].includes(source)) {
        console.error("Missing or invalid --source <badgr|certifier|credly>.");
        return 1;
      }
      const res = await runMigrateCommand({
        source,
        inputPath: parsed.values["input"],
        badgeClassesPath: parsed.values["badge-classes"],
        rosterPath: parsed.values["roster"],
        templatesPath: parsed.values["templates"],
        fromApi: parsed.booleans.has("from-api"),
        certifierApiKey,
        certifierBaseUrl: parsed.values["certifier-base-url"],
        apiKey,
        baseUrl,
        achievementId: parsed.values["achievement-id"],
        dryRun: parsed.booleans.has("dry-run"),
        offlineOnly: parsed.booleans.has("offline-only"),
        sendEmails: parsed.booleans.has("send-emails"),
        batchSize: parsed.values["batch-size"] ? Number(parsed.values["batch-size"]) : undefined,
        stateFile: parsed.values["state-file"],
        redirectsOutDir: parsed.values["redirects-out"],
        legacyBaseUrl: parsed.values["legacy-base-url"],
      });
      console.log(JSON.stringify(res, null, 2));
      return 0;
    }

    console.error(`Unknown command "${cmd}".`);
    printUsage();
    return 1;
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    return 1;
  }
}

export function isDirectCliExecution(
  argv1: string | undefined = process.argv[1],
  moduleUrl: string = import.meta.url,
): boolean {
  if (typeof argv1 !== "string" || argv1.length === 0) {
    return false;
  }
  const modulePath = fileURLToPath(moduleUrl);
  const entryArg = path.resolve(argv1);
  try {
    return realpathSync(entryArg) === realpathSync(modulePath);
  } catch {
    return entryArg === path.resolve(modulePath);
  }
}

if (isDirectCliExecution()) {
  void runCli().then((code) => {
    process.exit(code);
  });
}
