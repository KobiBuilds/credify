#!/usr/bin/env node
/**
 * Watch-and-run development launcher for NestJS ESM services (apps/backend, apps/orchestrator).
 *
 * Usage:
 *   node ../../scripts/dev-watch.mjs dist/main.js [--clean-file dist/workflows-bundle.js] [--default-env KEY=VALUE]
 *
 * 1. Optionally removes stale build artifacts (such as dist/workflows-bundle.js) so dev mode
 *    always executes freshly compiled modules.
 * 2. Performs an initial TypeScript build so `dist/main.js` exists immediately.
 * 3. Runs `tsc -p tsconfig.build.json --watch` and `node --watch dist/main.js` side-by-side.
 * 4. Forwards SIGINT/SIGTERM cleanly to both child processes and surfaces spawn errors.
 */

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";

const args = process.argv.slice(2);
const entry = args[0] && !args[0].startsWith("--") ? args[0] : "dist/main.js";
const cleanFiles = [];
const defaultEnv = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--clean-file" && args[i + 1]) {
    cleanFiles.push(args[i + 1]);
    i++;
  } else if (args[i] === "--default-env" && args[i + 1]) {
    const pair = args[i + 1];
    const eqIdx = pair.indexOf("=");
    if (eqIdx > 0) {
      defaultEnv[pair.slice(0, eqIdx)] = pair.slice(eqIdx + 1);
    }
    i++;
  }
}

const cwd = process.cwd();
for (const relPath of cleanFiles) {
  const fullPath = path.resolve(cwd, relPath);
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { force: true });
  }
}

const tscBin = path.join(cwd, "node_modules", ".bin", "tsc");
const initialBuild = spawnSync(tscBin, ["-p", "tsconfig.build.json"], {
  cwd,
  stdio: "inherit",
});

if (initialBuild.error) {
  console.error(`[dev-watch] Failed to spawn tsc: ${initialBuild.error.message}`);
  process.exit(1);
}
if (initialBuild.status !== 0) {
  process.exit(initialBuild.status ?? 1);
}

const children = [];
let shuttingDown = false;

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const child of children) {
    if (!child.killed) {
      child.kill(signal);
    }
  }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

const watcher = spawn(tscBin, ["-p", "tsconfig.build.json", "--watch", "--preserveWatchOutput"], {
  cwd,
  stdio: "inherit",
});
children.push(watcher);

const runnerEnv = { ...defaultEnv, ...process.env };
const runner = spawn(process.execPath, ["--watch", entry], {
  cwd,
  env: runnerEnv,
  stdio: "inherit",
});
children.push(runner);

function handleError(name) {
  return (err) => {
    if (shuttingDown) return;
    console.error(`[dev-watch] Failed to run ${name}: ${err.message}`);
    shutdown("SIGTERM");
    process.exit(1);
  };
}

function handleExit(name) {
  return (code, signal) => {
    if (shuttingDown) return;
    shutdown("SIGTERM");
    if (signal) {
      process.exit(1);
    }
    if (code !== 0) {
      console.error(`[dev-watch] ${name} exited with code ${code ?? 1}`);
      process.exit(code ?? 1);
    }
    process.exit(0);
  };
}

watcher.on("error", handleError("tsc --watch"));
runner.on("error", handleError(`node --watch ${entry}`));
watcher.on("exit", handleExit("tsc --watch"));
runner.on("exit", handleExit(`node --watch ${entry}`));
