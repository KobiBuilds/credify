#!/usr/bin/env node
/**
 * Credify Weekly Upstream OB 3.0 Spec, Context & Schema Drift Checker (F025 §4.6).
 *
 * Reads libraries/server/src/providers/credentials/obv3-schemas/obv3-spec-manifest.json
 * and verifies canonical key-order-independent JSON equality against all upstream W3C / 1EdTech
 * contexts and schemas plus upstream OB 3.0 Document Version and context URL alignment.
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");
const MANIFEST_PATH = path.join(
  REPO_ROOT,
  "libraries",
  "server",
  "src",
  "providers",
  "credentials",
  "obv3-schemas",
  "obv3-spec-manifest.json",
);
const MANIFEST_DIR = path.dirname(MANIFEST_PATH);
const FETCH_TIMEOUT_MS = 20_000;

function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalize(item));
  }
  if (value !== null && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalize(value[key]);
    }
    return out;
  }
  return value;
}

function deepJsonEqual(a, b) {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

async function fetchTextWithTimeout(url, accept) {
  const res = await fetch(url, {
    headers: {
      Accept: accept,
      "User-Agent": "credify-obv3-drift-canary/1.0",
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`);
  }
  return res.text();
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  const failures = [];

  console.log(
    `Checking OB 3.0 manifest (v${manifest.documentVersion}, ${manifest.contexts.length} contexts, ${manifest.schemas.length} schemas)...`,
  );

  // 1. Verify all vendored contexts match upstream JSON canonically
  for (const entry of manifest.contexts) {
    const absPath = path.resolve(MANIFEST_DIR, entry.localPath);
    try {
      const localJson = JSON.parse(fs.readFileSync(absPath, "utf8"));
      const remoteText = await fetchTextWithTimeout(
        entry.url,
        "application/ld+json, application/json;q=0.9, */*;q=0.8",
      );
      const remoteJson = JSON.parse(remoteText);
      if (!deepJsonEqual(localJson, remoteJson)) {
        failures.push(`Context drift detected for ${entry.url} (${entry.localPath})`);
      } else {
        console.log(`  [OK] context ${entry.url}`);
      }
    } catch (err) {
      failures.push(
        `Context check failed for ${entry.url}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2. Verify all vendored schemas match upstream JSON canonically
  for (const entry of manifest.schemas) {
    const absPath = path.resolve(MANIFEST_DIR, entry.localPath);
    try {
      const localJson = JSON.parse(fs.readFileSync(absPath, "utf8"));
      const remoteText = await fetchTextWithTimeout(
        entry.url,
        "application/schema+json, application/json;q=0.9, */*;q=0.8",
      );
      const remoteJson = JSON.parse(remoteText);
      if (!deepJsonEqual(localJson, remoteJson)) {
        failures.push(`Schema drift detected for ${entry.url} (${entry.localPath})`);
      } else {
        console.log(`  [OK] schema  ${entry.url}`);
      }
    } catch (err) {
      failures.push(
        `Schema check failed for ${entry.url}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 3. Verify upstream OB 3.0 spec Document Version & referenced context-*.json URL
  try {
    const html = await fetchTextWithTimeout(manifest.specUrl, "text/html, */*;q=0.8");
    const extractPlainText = (rawHtml) => {
      const lower = rawHtml.toLowerCase();
      let out = "";
      let pos = 0;
      let inTag = false;
      while (pos < rawHtml.length) {
        if (!inTag && lower.startsWith("<script", pos)) {
          const closeStart = lower.indexOf("</script", pos + 7);
          const closeEnd = closeStart === -1 ? -1 : rawHtml.indexOf(">", closeStart + 8);
          pos = closeEnd === -1 ? rawHtml.length : closeEnd + 1;
          out += " ";
          continue;
        }
        if (!inTag && lower.startsWith("<style", pos)) {
          const closeStart = lower.indexOf("</style", pos + 6);
          const closeEnd = closeStart === -1 ? -1 : rawHtml.indexOf(">", closeStart + 7);
          pos = closeEnd === -1 ? rawHtml.length : closeEnd + 1;
          out += " ";
          continue;
        }
        const ch = rawHtml[pos];
        if (ch === "<") {
          inTag = true;
          out += " ";
        } else if (ch === ">") {
          inTag = false;
          out += " ";
        } else if (!inTag) {
          out += ch;
        }
        pos += 1;
      }
      return out.replace(/\s+/g, " ");
    };
    const collapsedText = extractPlainText(html);

    const versionMatch = collapsedText.match(/Document\s+Version\s*:?\s*([0-9]+(?:\.[0-9]+)+)/i);
    const detectedVersion = versionMatch ? versionMatch[1] : null;
    if (detectedVersion !== manifest.documentVersion) {
      failures.push(
        `Spec Document Version drift on ${manifest.specUrl}: expected "${manifest.documentVersion}", found "${detectedVersion ?? "none"}"`,
      );
    } else {
      console.log(`  [OK] spec Document Version = ${detectedVersion}`);
    }

    const contextMatches = Array.from(
      new Set(
        html.match(/https:\/\/purl\.imsglobal\.org\/spec\/ob\/v3p0\/context-[0-9.]+\.json/g) ?? [],
      ),
    );
    if (!contextMatches.includes(manifest.obContextUrl)) {
      failures.push(
        `Spec obContextUrl drift on ${manifest.specUrl}: expected "${manifest.obContextUrl}", found [${contextMatches.join(", ")}]`,
      );
    } else {
      console.log(`  [OK] spec obContextUrl = ${manifest.obContextUrl}`);
    }
  } catch (err) {
    failures.push(
      `Spec page check failed for ${manifest.specUrl}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  if (failures.length > 0) {
    console.error("\nOB 3.0 upstream drift check FAILED:");
    for (const msg of failures) {
      console.error(`  - ${msg}`);
    }
    process.exit(1);
  }

  console.log("\nOB 3.0 upstream drift check PASSED (0 discrepancies).");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
