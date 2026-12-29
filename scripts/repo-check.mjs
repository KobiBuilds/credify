#!/usr/bin/env node
/**
 * Credify Mechanical Repository Hygiene & Constitutional Checker (ADR-008).
 *
 * Enforces:
 * 1. Explicit `select:` projections on returning Prisma queries for secret-bearing models (Law #4).
 * 2. Strict dual-license metadata (`MIT` + LICENSE file in sdks/*; `AGPL-3.0` in apps/* & libraries/*) (Law #2).
 * 3. Exact status parity between `specs/ROADMAP.md` and `specs/features/F*.md` YAML frontmatter (Law #1).
 * 4. Node.js major version alignment across `.nvmrc`, root `package.json`, and Dockerfiles (ADR-002).
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, "..");

const SENSITIVE_PRISMA_MODELS = new Set([
  "user",
  "refreshToken",
  "passwordResetToken",
  "emailVerificationToken",
  "emailSuppression",
  "organization",
  "orgInvite",
  "organizationKey",
  "issuedCredential",
  "apiKey",
  "webhookEndpoint",
  "smtpConfig",
  "learnerProfile",
  "learnerMagicLinkToken",
  "learnerCredentialVisibility",
  "mcpOAuthClient",
  "mcpOAuthAuthorizationCode",
  "mcpOAuthToken",
  "lmsRegistration",
  "lmsCourseRule",
  "lmsIssuanceEvent",
  "appleWalletDeviceRegistration",
  "asyncJob",
  "asyncJobEvent",
  "auditLog",
  "dataSubjectRequest",
  "issuedEndorsement",
  "learnerExternalCredential",
  "obv3OAuthClient",
  "obv3OAuthAuthorizationCode",
  "obv3OAuthToken",
  "emailDelivery",
  "issuedCredentialArtifact",
]);

const RETURNING_PRISMA_METHODS = new Set([
  "findUnique",
  "findUniqueOrThrow",
  "findFirst",
  "findFirstOrThrow",
  "findMany",
  "create",
  "createManyAndReturn",
  "update",
  "updateManyAndReturn",
  "upsert",
  "delete",
]);

const violations = [];

function addViolation(category, filePath, message) {
  const rel = filePath ? path.relative(REPO_ROOT, filePath) : "";
  violations.push({ category, filePath: rel, message });
}

function collectTsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === "dist" ||
      entry.name === ".next" ||
      entry.name === "generated" ||
      entry.name === "coverage"
    ) {
      continue;
    }
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      collectTsFiles(fullPath, out);
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".ts") &&
      !entry.name.endsWith(".d.ts") &&
      !entry.name.endsWith(".spec.ts") &&
      !entry.name.endsWith(".test.ts")
    ) {
      out.push(fullPath);
    }
  }
  return out;
}

function hasExplicitSelectProperty(objLiteral) {
  return objLiteral.properties.some((prop) => {
    if (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) {
      const name = prop.name;
      if (ts.isIdentifier(name) || ts.isStringLiteral(name)) {
        return name.text === "select";
      }
    }
    return false;
  });
}

function checkSensitivePrismaSelects() {
  const roots = [path.join(REPO_ROOT, "libraries", "server", "src")];
  const appsDir = path.join(REPO_ROOT, "apps");
  if (fs.existsSync(appsDir)) {
    for (const appEntry of fs.readdirSync(appsDir, { withFileTypes: true })) {
      if (appEntry.isDirectory()) {
        roots.push(path.join(appsDir, appEntry.name, "src"));
      }
    }
  }

  const files = roots.flatMap((root) => collectTsFiles(root));

  for (const filePath of files) {
    const sourceText = fs.readFileSync(filePath, "utf8");
    const lines = sourceText.split(/\r?\n/);
    const sourceFile = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);

    function visit(node) {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        RETURNING_PRISMA_METHODS.has(node.expression.name.text) &&
        ts.isPropertyAccessExpression(node.expression.expression) &&
        SENSITIVE_PRISMA_MODELS.has(node.expression.expression.name.text)
      ) {
        const modelName = node.expression.expression.name.text;
        const methodName = node.expression.name.text;
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
        const currentLine = lines[line] ?? "";
        const prevLine = lines[line - 1] ?? "";
        const allowedByComment =
          currentLine.includes("repo-check-allow:") || prevLine.includes("repo-check-allow:");

        if (!allowedByComment) {
          const arg0 = node.arguments[0];
          const hasSelect =
            arg0 && ts.isObjectLiteralExpression(arg0) && hasExplicitSelectProperty(arg0);

          if (!hasSelect) {
            addViolation(
              "Law #4 (Prisma Select)",
              filePath,
              `Line ${line + 1}: "${modelName}.${methodName}(...)" must specify an explicit \`select\` projection on secret-bearing models.`,
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    }

    visit(sourceFile);
  }
}

function checkDualLicenseMetadata() {
  const zones = [
    { dir: "sdks", expectedLicense: "MIT", requireLicenseFile: true },
    { dir: "apps", expectedLicense: "AGPL-3.0", requireLicenseFile: false },
    { dir: "libraries", expectedLicense: "AGPL-3.0", requireLicenseFile: false },
  ];

  for (const zone of zones) {
    const zonePath = path.join(REPO_ROOT, zone.dir);
    if (!fs.existsSync(zonePath)) continue;

    for (const entry of fs.readdirSync(zonePath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const pkgDir = path.join(zonePath, entry.name);
      const pkgJsonPath = path.join(pkgDir, "package.json");
      if (!fs.existsSync(pkgJsonPath)) continue;

      const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8"));
      if (pkg.license !== zone.expectedLicense) {
        addViolation(
          "Law #2 (License Metadata)",
          pkgJsonPath,
          `Expected "license": "${zone.expectedLicense}", found "${pkg.license ?? "(missing)"}".`,
        );
      }

      if (zone.requireLicenseFile) {
        const licensePath = path.join(pkgDir, "LICENSE");
        if (!fs.existsSync(licensePath)) {
          addViolation(
            "Law #2 (MIT LICENSE File)",
            pkgDir,
            `MIT package "${pkg.name ?? entry.name}" is missing a local LICENSE file.`,
          );
        } else {
          const content = fs.readFileSync(licensePath, "utf8");
          if (!content.includes("MIT License")) {
            addViolation(
              "Law #2 (MIT LICENSE File)",
              licensePath,
              `LICENSE file in "${pkg.name ?? entry.name}" does not contain "MIT License".`,
            );
          }
        }
      }
    }
  }
}

function parseFrontmatter(content) {
  const match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!match) return {};
  const data = {};
  for (const rawLine of match[1].split(/\r?\n/)) {
    const colonIdx = rawLine.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = rawLine.slice(0, colonIdx).trim();
    const value = rawLine
      .slice(colonIdx + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    data[key] = value;
  }
  return data;
}

function checkRoadmapSpecSync() {
  const roadmapPath = path.join(REPO_ROOT, "specs", "ROADMAP.md");
  const featuresDir = path.join(REPO_ROOT, "specs", "features");

  if (!fs.existsSync(roadmapPath)) {
    addViolation("Law #1 (Roadmap Sync)", roadmapPath, "specs/ROADMAP.md is missing.");
    return;
  }

  const roadmapText = fs.readFileSync(roadmapPath, "utf8");
  const roadmapStatuses = new Map();
  const roadmapLinks = new Map();

  for (const line of roadmapText.split(/\r?\n/)) {
    if (!line.trim().startsWith("|")) continue;
    const idMatch = line.match(/\|\s*(?:\[(F\d{3})\]\(([^)]+)\)|`(F\d{3})`)\s*\|/);
    if (!idMatch) continue;
    const id = idMatch[1] ?? idMatch[3];
    const linkTarget = idMatch[2] ?? null;
    const backticks = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    const status = backticks[backticks.length - 1];

    if (id && status) {
      roadmapStatuses.set(id, status);
      if (linkTarget) {
        roadmapLinks.set(id, linkTarget);
      }
    }
  }

  const existingSpecIds = new Set();
  if (fs.existsSync(featuresDir)) {
    for (const file of fs.readdirSync(featuresDir).sort()) {
      if (!file.endsWith(".md")) continue;
      const specPath = path.join(featuresDir, file);
      const fm = parseFrontmatter(fs.readFileSync(specPath, "utf8"));
      if (!fm.id || !fm.status) {
        addViolation(
          "Law #1 (Spec Frontmatter)",
          specPath,
          "Feature spec must include YAML frontmatter with both `id` and `status`.",
        );
        continue;
      }

      existingSpecIds.add(fm.id);
      const roadmapStatus = roadmapStatuses.get(fm.id);
      if (!roadmapStatus) {
        addViolation(
          "Law #1 (Roadmap Sync)",
          specPath,
          `Spec ${fm.id} is not registered in specs/ROADMAP.md.`,
        );
      } else if (roadmapStatus !== fm.status) {
        addViolation(
          "Law #1 (Roadmap Sync)",
          specPath,
          `Status mismatch for ${fm.id}: spec frontmatter is "${fm.status}", but specs/ROADMAP.md says "${roadmapStatus}".`,
        );
      }
    }
  }

  for (const [id, status] of roadmapStatuses.entries()) {
    if (status !== "planned" && !existingSpecIds.has(id)) {
      addViolation(
        "Law #1 (Roadmap Sync)",
        roadmapPath,
        `Roadmap entry ${id} has status "${status}" but has no corresponding spec file under specs/features/.`,
      );
    }
  }

  for (const [id, relTarget] of roadmapLinks.entries()) {
    const resolved = path.resolve(path.dirname(roadmapPath), relTarget);
    if (!fs.existsSync(resolved)) {
      addViolation(
        "Law #1 (Roadmap Link)",
        roadmapPath,
        `Roadmap link for ${id} points to missing file "${relTarget}".`,
      );
    }
  }
}

function checkNodeVersionAlignment() {
  const nvmrcPath = path.join(REPO_ROOT, ".nvmrc");
  const rootPkgPath = path.join(REPO_ROOT, "package.json");
  if (!fs.existsSync(nvmrcPath) || !fs.existsSync(rootPkgPath)) return;

  const targetMajor = fs.readFileSync(nvmrcPath, "utf8").trim().replace(/^v/, "").split(".")[0];
  if (!/^\d+$/.test(targetMajor)) {
    addViolation("ADR-002 (Node Version)", nvmrcPath, `Invalid .nvmrc value "${targetMajor}".`);
    return;
  }

  const rootPkg = JSON.parse(fs.readFileSync(rootPkgPath, "utf8"));
  const engineNode = String(rootPkg.engines?.node ?? "");
  if (!engineNode.includes(targetMajor)) {
    addViolation(
      "ADR-002 (Node Version)",
      rootPkgPath,
      `root package.json engines.node ("${engineNode}") does not align with .nvmrc ("${targetMajor}").`,
    );
  }

  const dockerfiles = [
    path.join(REPO_ROOT, "apps", "backend", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "orchestrator", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "frontend", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "commands", "Dockerfile"),
    path.join(REPO_ROOT, "var", "docker", "Dockerfile.allinone"),
  ];

  for (const dfPath of dockerfiles) {
    if (!fs.existsSync(dfPath)) continue;
    const content = fs.readFileSync(dfPath, "utf8");
    const nodeFromMatches = [...content.matchAll(/^FROM\s+node:(\d+)-/gm)];
    if (nodeFromMatches.length === 0) {
      addViolation(
        "ADR-002 (Node Version)",
        dfPath,
        `Dockerfile does not contain a "FROM node:${targetMajor}-*" base image matching .nvmrc (${targetMajor}).`,
      );
      continue;
    }
    for (const match of nodeFromMatches) {
      if (match[1] !== targetMajor) {
        addViolation(
          "ADR-002 (Node Version)",
          dfPath,
          `Dockerfile stage uses "node:${match[1]}-*" instead of "node:${targetMajor}-*" matching .nvmrc.`,
        );
      }
    }
  }
}

function checkAppDockerfilesNonRoot() {
  const appDockerfiles = [
    path.join(REPO_ROOT, "apps", "backend", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "orchestrator", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "frontend", "Dockerfile"),
    path.join(REPO_ROOT, "apps", "commands", "Dockerfile"),
    path.join(REPO_ROOT, "var", "docker", "Dockerfile.allinone"),
  ];

  for (const dfPath of appDockerfiles) {
    if (!fs.existsSync(dfPath)) {
      addViolation("F019 (Non-Root Container)", dfPath, "Expected app Dockerfile is missing.");
      continue;
    }
    const content = fs.readFileSync(dfPath, "utf8");
    const userMatches = [...content.matchAll(/^USER\s+([^\s#]+)/gm)];
    if (userMatches.length === 0) {
      addViolation(
        "F019 (Non-Root Container)",
        dfPath,
        'App Dockerfile must declare a non-root "USER <name>" directive (e.g., USER node).',
      );
      continue;
    }
    const finalUser = (userMatches[userMatches.length - 1]?.[1] ?? "").trim().toLowerCase();
    const finalUserPart = finalUser.split(":")[0] ?? "";
    if (!finalUserPart || finalUserPart === "root" || finalUserPart === "0") {
      addViolation(
        "F019 (Non-Root Container)",
        dfPath,
        `Final Dockerfile USER ("${finalUser}") must not be root or UID 0.`,
      );
    }
  }
}

checkSensitivePrismaSelects();
checkDualLicenseMetadata();
checkRoadmapSpecSync();
checkNodeVersionAlignment();
checkAppDockerfilesNonRoot();

if (violations.length > 0) {
  console.error(`\n[repo:check] FAILED with ${violations.length} violation(s):\n`);
  for (const v of violations) {
    console.error(`  - [${v.category}] ${v.filePath}: ${v.message}`);
  }
  console.error("");
  process.exit(1);
}

console.log("[repo:check] Passed all constitutional, license, roadmap, and toolchain checks.");
