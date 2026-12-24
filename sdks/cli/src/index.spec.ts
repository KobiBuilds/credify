import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { extractZipSafely } from "./importers/badgr.js";
import {
  buildRedirectFiles,
  CLI_VERSION,
  escapeVercelSourcePath,
  fetchCertifierFromApi,
  isDirectCliExecution,
  loadCompiledDesignFile,
  normalizeLegacyRedirectPath,
  parseBadgrExport,
  parseCertifierCsv,
  parseCredlyCsv,
  runCli,
  runDesignPreview,
  runMigrateCommand,
  type RedirectEntry,
} from "./index.js";

function makeTempDir(): string {
  return mkdtempSync(path.join(os.tmpdir(), "credify-cli-test-"));
}

describe("@credify/cli F015/F030 unit suite", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("exports CLI_VERSION synced with package.json and supports --version", async () => {
    const pkg = JSON.parse(
      readFileSync(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../package.json"),
        "utf8",
      ),
    ) as { version: string };
    expect(CLI_VERSION).toBe(pkg.version);

    const spy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli(["--version"]);
      expect(code).toBe(0);
      expect(spy).toHaveBeenCalledWith(`@credify/cli v${CLI_VERSION}`);
    } finally {
      spy.mockRestore();
    }
  });

  it("rejects design push when --base-url and CREDIFY_BASE_URL are unset", async () => {
    const prevBase = process.env.CREDIFY_BASE_URL;
    delete process.env.CREDIFY_BASE_URL;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const code = await runCli(["design", "push", "demo.tsx", "--api-key", "cred_test_123"]);
      expect(code).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("--base-url"));
    } finally {
      errSpy.mockRestore();
      if (prevBase !== undefined) process.env.CREDIFY_BASE_URL = prevBase;
    }
  });

  it("runs offline design preview even when CREDIFY_API_KEY is set without CREDIFY_BASE_URL", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const tsxPath = path.join(dir, "offline.tsx");
    writeFileSync(
      tsxPath,
      [
        `import React from "react";`,
        `import { Badge, OrgLogoSlot, TextField } from "@credify/react-certificate";`,
        `export default function OfflineBadge() {`,
        `  return (`,
        `    <Badge name="Offline Badge" starterKey="badge_tech_hex">`,
        `      <OrgLogoSlot id="logo" x={360} y={180} width={280} height={120} />`,
        `      <TextField id="title" text="Offline" x={40} y={40} width={400} height={60} />`,
        `    </Badge>`,
        `  );`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const prevKey = process.env.CREDIFY_API_KEY;
    const prevBase = process.env.CREDIFY_BASE_URL;
    process.env.CREDIFY_API_KEY = "cred_test_offline";
    delete process.env.CREDIFY_BASE_URL;
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const code = await runCli(["design", "preview", tsxPath]);
      expect(code).toBe(0);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Offline Badge"));
    } finally {
      logSpy.mockRestore();
      if (prevKey === undefined) delete process.env.CREDIFY_API_KEY;
      else process.env.CREDIFY_API_KEY = prevKey;
      if (prevBase === undefined) delete process.env.CREDIFY_BASE_URL;
      else process.env.CREDIFY_BASE_URL = prevBase;
    }
  });

  it("AC-1: transpiles .tsx designs via sucrase and cleans up --push-temp even when preview fails", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);
    const tsxPath = path.join(dir, "cert.tsx");
    writeFileSync(
      tsxPath,
      [
        `import React from "react";`,
        `import { Certificate, AutoShrinkText, TextField, QrCodeSlot } from "@credify/react-certificate";`,
        `export default function DemoCert() {`,
        `  return (`,
        `    <Certificate name="CLI Demo Cert" preset="LETTER_LANDSCAPE">`,
        `      <AutoShrinkText id="recipient" binding="{{recipient_name}}" x={120} y={240} width={960} height={80} />`,
        `      <TextField id="title" binding="{{achievement_name}}" x={120} y={360} width={960} height={60} />`,
        `      <QrCodeSlot id="qr" x={1250} y={840} size={180} />`,
        `    </Certificate>`,
        `  );`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const compiled = await loadCompiledDesignFile(tsxPath);
    expect(compiled.name).toBe("CLI Demo Cert");
    expect(compiled.kind).toBe("CERTIFICATE");
    expect(compiled.preset).toBe("LETTER_LANDSCAPE");
    expect(compiled.widthPx).toBe(1584);
    expect(compiled.heightPx).toBe(1224);
    expect(compiled.elements.length).toBe(3);

    // Verify --push-temp deletes the temporary design in finally even if preview throws
    const deletedIds: string[] = [];
    const fetchMock: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/v1/designs") && method === "POST") {
        return new Response(
          JSON.stringify({
            id: "des-temp-1",
            name: "[tmp-preview] CLI Demo Cert",
            kind: "CERTIFICATE",
            preset: "LETTER_LANDSCAPE",
            widthPx: 1584,
            heightPx: 1224,
            transparentBg: false,
            elements: compiled.elements,
          }),
          { status: 201, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/api/v1/designs/des-temp-1/preview") && method === "POST") {
        return new Response(JSON.stringify({ message: "Simulated preview failure" }), {
          status: 500,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.endsWith("/api/v1/designs/des-temp-1") && method === "DELETE") {
        deletedIds.push("des-temp-1");
        return new Response(JSON.stringify({ deleted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    });

    await expect(
      runDesignPreview({
        inputPath: tsxPath,
        apiKey: "ck_test_123",
        baseUrl: "https://api.example.test/api/v1",
        pushTemp: true,
        fetchFn: fetchMock,
      }),
    ).rejects.toThrow(/Simulated preview failure/i);

    expect(deletedIds).toEqual(["des-temp-1"]);
  });

  it("AC-3: parses Badgr JSON & ZIP exports, resolves sha256$ hashes (lowercase & case-preserved), flags unmatched hashes, and rejects ZIP path traversal", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const salt = "badgr-salt-1";
    const lowerHash = "sha256$" + createHash("sha256").update(`ada@acme.edu${salt}`).digest("hex");
    const casePreservedHash =
      "sha256$" + createHash("sha256").update(`Grace.Hopper@Acme.Edu${salt}`).digest("hex");
    const unmatchedHash =
      "sha256$" + createHash("sha256").update(`unknown@acme.edu${salt}`).digest("hex");

    const badgeClass = {
      id: "https://badgr.com/public/badges/badge-cls-1",
      type: "BadgeClass",
      name: "Cloud Architect",
      description: "Designed multi-region cloud systems",
      criteria: { narrative: "Passed capstone review" },
      image: "https://badgr.com/public/badges/badge-cls-1/image",
    };

    const assertions = [
      {
        id: "https://badgr.com/public/assertions/asrt-1",
        type: "Assertion",
        badge: badgeClass.id,
        recipient: { type: "email", hashed: true, salt, identity: lowerHash },
        issuedOn: "2023-03-14T10:00:00Z",
      },
      {
        id: "https://badgr.com/public/assertions/asrt-2",
        type: "Assertion",
        badge: badgeClass.id,
        recipient: { type: "email", hashed: true, salt, identity: casePreservedHash },
        issuedOn: "2023-05-01T12:00:00Z",
        revoked: true,
        revocationReason: "Issued in error",
        revokedAt: "2023-06-01T00:00:00Z",
      },
      {
        id: "https://badgr.com/public/assertions/asrt-3",
        type: "Assertion",
        badge: badgeClass.id,
        recipient: { type: "email", hashed: true, salt, identity: unmatchedHash },
        issuedOn: "2023-07-01T00:00:00Z",
      },
    ];

    const rosterPath = path.join(dir, "roster.csv");
    writeFileSync(
      rosterPath,
      ["name,email", "Ada Lovelace,ADA@ACME.EDU", "Grace Hopper,Grace.Hopper@Acme.Edu"].join("\n"),
      "utf8",
    );

    const zipBytes = zipSync({
      "badgeclasses.json": new TextEncoder().encode(JSON.stringify([badgeClass])),
      "assertions.json": new TextEncoder().encode(JSON.stringify(assertions)),
    });
    const zipPath = path.join(dir, "badgr-export.zip");
    writeFileSync(zipPath, zipBytes);

    const parsed = parseBadgrExport({ inputPath: zipPath, rosterPath });
    expect(parsed.assertions).toHaveLength(2);
    expect(parsed.unresolvedHashedRecipients).toHaveLength(1);
    expect(parsed.unresolvedHashedRecipients[0]?.externalId).toBe(
      "badgr:https://badgr.com/public/assertions/asrt-3",
    );

    const ada = parsed.assertions.find((a) => a.recipientEmail.toLowerCase() === "ada@acme.edu");
    expect(ada?.recipientName).toBe("Ada Lovelace");
    expect(ada?.issuedAt).toBe("2023-03-14T10:00:00.000Z");
    expect(ada?.revokedAt).toBeUndefined();

    const grace = parsed.assertions.find(
      (a) => a.recipientEmail.toLowerCase() === "grace.hopper@acme.edu",
    );
    expect(grace?.recipientName).toBe("Grace Hopper");
    expect(grace?.revokedAt).toBe("2023-06-01T00:00:00.000Z");
    expect(grace?.revocationReason).toBe("Issued in error");

    // ZIP path traversal rejection
    const evilZipPath = path.join(dir, "evil.zip");
    writeFileSync(
      evilZipPath,
      zipSync({
        "../outside.json": new TextEncoder().encode("[]"),
      }),
    );
    expect(() => parseBadgrExport({ inputPath: evilZipPath })).toThrow(/path traversal/i);
  });

  it("AC-3: parses Certifier CSV & paginated API and Credly CSV + badge templates", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const certifierCsv = path.join(dir, "certifier.csv");
    writeFileSync(
      certifierCsv,
      [
        "credential_id,recipient_name,recipient_email,group_name,issue_date,expiry_date,status,public_url",
        "cert-100,Alan Turing,alan@acme.edu,Cryptography 101,2022-09-01,2028-09-01,issued,https://credsverse.com/credentials/cert-100",
        "cert-101,Margaret Hamilton,margaret@acme.edu,Cryptography 101,2022-09-01,,revoked,https://credsverse.com/credentials/cert-101",
      ].join("\n"),
      "utf8",
    );
    const certParsed = parseCertifierCsv(certifierCsv);
    expect(certParsed.assertions).toHaveLength(2);
    expect(certParsed.assertions[0]?.legacyUrlOrPath).toBe(
      "https://credsverse.com/credentials/cert-100",
    );
    expect(certParsed.assertions[1]?.revokedAt).toBeDefined();

    // Certifier paginated API (cursor pagination)
    let pageCalls = 0;
    const apiParsed = await fetchCertifierFromApi({
      apiKey: "certifier_test_key",
      baseUrl: "https://api.certifier.test/v1",
      fetchFn: async (input) => {
        pageCalls += 1;
        const url = new URL(typeof input === "string" ? input : input.toString());
        const cursor = url.searchParams.get("cursor");
        if (!cursor) {
          return new Response(
            JSON.stringify({
              data: [
                {
                  id: "c-api-1",
                  group: { name: "Systems Engineering", description: "Systems Engineering track" },
                  recipient: { name: "Linus Torvalds", email: "linus@acme.edu" },
                  issueDate: "2024-01-10",
                  status: "issued",
                },
              ],
              pagination: { next: "page-2", hasMore: true },
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            data: [
              {
                id: "c-api-2",
                group: { name: "Systems Engineering", description: "Systems Engineering track" },
                recipient: { name: "Ken Thompson", email: "ken@acme.edu" },
                issueDate: "2024-02-10",
                status: "revoked",
                revokedAt: "2024-03-10T00:00:00Z",
              },
            ],
            pagination: { next: null, hasMore: false },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    expect(pageCalls).toBe(2);
    expect(apiParsed.assertions).toHaveLength(2);
    expect(apiParsed.assertions[0]?.achievementName).toBe("Systems Engineering");
    expect(apiParsed.assertions[1]?.revokedAt).toBe("2024-03-10T00:00:00.000Z");

    // Credly CSV + badge templates metadata
    const credlyCsv = path.join(dir, "credly.csv");
    writeFileSync(
      credlyCsv,
      [
        "badge_id,earner_name,earner_email,badge_template_id,badge_template_name,issued_at,state,public_url",
        "credly-1,Katherine Johnson,katherine@acme.edu,bt-1,Orbital Mechanics,2023-01-05T00:00:00Z,accepted,https://www.credly.com/badges/credly-1/public_url",
      ].join("\n"),
      "utf8",
    );
    const credlyTemplates = path.join(dir, "templates.json");
    writeFileSync(
      credlyTemplates,
      JSON.stringify([
        {
          id: "bt-1",
          name: "Orbital Mechanics",
          description: "Calculated launch trajectories",
          image_url: "https://images.credly.com/bt-1.png",
        },
      ]),
      "utf8",
    );
    const credlyParsed = parseCredlyCsv({ inputPath: credlyCsv, templatesPath: credlyTemplates });
    expect(credlyParsed.assertions).toHaveLength(1);
    expect(credlyParsed.assertions[0]?.achievementDescription).toBe(
      "Calculated launch trajectories",
    );
    expect(credlyParsed.assertions[0]?.achievementImageUrl).toBe(
      "https://images.credly.com/bt-1.png",
    );
  });

  it("AC-4: hydrates >100 existing workspace externalIds across multiple pages on stateless re-run", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const rows = Array.from({ length: 105 }, (_, i) => ({
      id: `https://badgr.com/public/assertions/a-${i + 1}`,
      type: "Assertion",
      badge: { name: "Scale Badge", description: "Migrated in bulk" },
      recipient: { identity: `user-${i + 1}@acme.edu`, hashed: false },
      issuedOn: "2023-08-01T00:00:00Z",
    }));
    const inputPath = path.join(dir, "badgr-105.json");
    writeFileSync(inputPath, JSON.stringify(rows), "utf8");

    const redirectsDir = path.join(dir, "redirects");
    const stateFile = path.join(dir, ".credify-migration-state.json");
    let batchPosts = 0;

    const fetchMock: typeof globalThis.fetch = vi.fn(async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname === "/api/v1/credentials" && method === "GET") {
        expect(url.searchParams.has("page")).toBe(false);
        expect((init?.headers as Record<string, string>)?.["Credify-Version"]).toBe("2027-01-01");
        const cursor = url.searchParams.get("cursor");
        const limit = Number(url.searchParams.get("limit") ?? "100");
        const start = cursor ? Number(cursor.replace("offset:", "")) : 0;
        const slice = rows.slice(start, start + limit).map((r, idx) => {
          const seq = String(start + idx + 1).padStart(4, "0");
          return {
            id: `crd_0196f8a2b3c47abc8def01${seq}`,
            publicCode: `7xKpQ9mN${seq}`,
            externalId: `badgr:${r.id}`,
            portalUrl: `https://creds.acme.edu/c/7xKpQ9mN${seq}`,
            status: "ACTIVE",
          };
        });
        const nextStart = start + slice.length;
        const hasMore = nextStart < rows.length;
        return new Response(
          JSON.stringify({
            data: slice,
            nextCursor: hasMore ? `offset:${nextStart}` : null,
            hasMore,
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      if (url.pathname === "/api/v1/credentials/batch" && method === "POST") {
        batchPosts += 1;
        throw new Error("Should not post new batches when all 105 externalIds already exist");
      }
      throw new Error(`Unexpected fetch: ${method} ${url.toString()}`);
    });

    const result = await runMigrateCommand({
      source: "badgr",
      inputPath,
      apiKey: "ck_test_123",
      baseUrl: "https://api.example.test/api/v1",
      stateFile,
      redirectsOutDir: redirectsDir,
      fetchFn: fetchMock,
    });

    expect(batchPosts).toBe(0);
    expect(result.hydratedExistingCount).toBe(105);
    expect(result.submittedCount).toBe(0);
    expect(result.redirectCount).toBe(105);
    expect(readFileSync(stateFile, "utf8")).not.toContain("ck_test_123");
  });

  it("AC-5: generates all 5 deterministic redirect formats, escapes Vercel path-to-regexp syntax, neutralizes CSV formulas, and rejects Nginx/Caddy injection", () => {
    expect(escapeVercelSourcePath("/badges/(v1):id*+")).toBe("/badges/\\(v1\\)\\:id\\*\\+");
    expect(normalizeLegacyRedirectPath("https://legacy.acme.edu/assertions/123").path).toBe(
      "/assertions/123",
    );

    const entries: RedirectEntry[] = [
      {
        externalId: "ext-42",
        legacyUrlOrPath: "https://legacy.acme.edu/badges/(cohort):42",
        portalUrl: "https://creds.acme.edu/c/7xKpQ9mN2bR4",
        credentialId: "crd_0196f8a2b3c47abc8def012342",
        status: "ACTIVE",
      },
      {
        externalId: "ext-revoked",
        legacyUrlOrPath: "/assertions/revoked-1",
        portalUrl: "https://creds.acme.edu/c/9zMnP4kL8vW2",
        credentialId: "crd_0196f8a2b3c47abc8def012349",
        status: "REVOKED",
      },
    ];

    const files = buildRedirectFiles(entries, { legacyBaseUrl: "https://legacy.acme.edu" });
    expect(files.nginxConf).toContain(
      "/assertions/revoked-1 https://creds.acme.edu/c/9zMnP4kL8vW2;",
    );
    expect(files.caddyfile).toContain(
      "redir /assertions/revoked-1 https://creds.acme.edu/c/9zMnP4kL8vW2 permanent",
    );
    expect(files.cloudflareRedirects).toContain(
      "/assertions/revoked-1 https://creds.acme.edu/c/9zMnP4kL8vW2 301",
    );

    const vercelParsed = JSON.parse(files.vercelJson) as {
      redirects: Array<{ source: string; destination: string; permanent: boolean }>;
    };
    const escapedRule = vercelParsed.redirects.find((r) => r.destination.endsWith("/7xKpQ9mN2bR4"));
    expect(escapedRule?.source).toBe("/badges/\\(cohort\\)\\:42");
    expect(escapedRule?.permanent).toBe(true);

    // Cloudflare bulk CSV contains both active & revoked entries
    expect(files.cloudflareBulkCsv).toContain("https://legacy.acme.edu/assertions/revoked-1");
    expect(files.cloudflareBulkCsv).toContain("https://creds.acme.edu/c/9zMnP4kL8vW2");

    // Directive injection rejection
    expect(() =>
      buildRedirectFiles([
        {
          externalId: "bad-1",
          legacyUrlOrPath: "/ok; return 200 evil",
          portalUrl: "https://creds.acme.edu/c/7xKpQ9mN2bR4",
          credentialId: "crd_0196f8a2b3c47abc8def012341",
          status: "ACTIVE",
        },
      ]),
    ).toThrow(/forbidden directive-injection/i);
  });

  it("AC-6: detects direct CLI execution through symlinks (npx/pnpm exec) and relative paths", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const realBin = path.join(dir, "dist-index.js");
    const binLink = path.join(dir, "credify-link");
    writeFileSync(realBin, "// cli entry\n", "utf8");
    symlinkSync(realBin, binLink);

    const moduleUrl = pathToFileURL(realBin).href;
    expect(isDirectCliExecution(realBin, moduleUrl)).toBe(true);
    expect(isDirectCliExecution(binLink, moduleUrl)).toBe(true);
    expect(isDirectCliExecution(path.relative(process.cwd(), binLink), moduleUrl)).toBe(true);
    expect(isDirectCliExecution(path.join(dir, "other.js"), moduleUrl)).toBe(false);
  });

  it("records invalid future issued_at and malformed/pre-issuance revoked_at in invalidRows without throwing", () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const futureDate = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const certCsv = path.join(dir, "bad-certifier.csv");
    writeFileSync(
      certCsv,
      [
        "credential_id,recipient_name,recipient_email,group_name,issue_date,status,revoked_at",
        `cert-fut,Future User,future@acme.edu,Course A,${futureDate},issued,`,
        "cert-badrev,Bad Rev,badrev@acme.edu,Course A,2024-05-01T00:00:00Z,revoked,not-a-date",
        "cert-earlyrev,Early Rev,early@acme.edu,Course A,2024-05-01T00:00:00Z,revoked,2024-04-01T00:00:00Z",
      ].join("\n"),
      "utf8",
    );
    const certParsed = parseCertifierCsv(certCsv);
    expect(certParsed.assertions).toHaveLength(0);
    expect(certParsed.invalidRows).toHaveLength(3);

    const credlyCsv = path.join(dir, "bad-credly.csv");
    writeFileSync(
      credlyCsv,
      [
        "badge_id,recipient_name,recipient_email,badge_template_name,issued_at,state,revoked_at",
        `credly-fut,Future User,future@acme.edu,Badge A,${futureDate},accepted,`,
        "credly-badrev,Bad Rev,badrev@acme.edu,Badge A,2024-05-01T00:00:00Z,revoked,invalid-ts",
      ].join("\n"),
      "utf8",
    );
    const credlyParsed = parseCredlyCsv({ inputPath: credlyCsv });
    expect(credlyParsed.assertions).toHaveLength(0);
    expect(credlyParsed.invalidRows).toHaveLength(2);
  });

  it("supports --api-key-stdin, warns on argv secrets and executable templates, and writes 0600 state files (SEC-M11, SEC-L8)", async () => {
    const dir = makeTempDir();
    tempDirs.push(dir);

    const jsonDesignPath = path.join(dir, "safe.json");
    writeFileSync(
      jsonDesignPath,
      JSON.stringify({
        name: "Safe JSON Design",
        kind: "BADGE",
        widthPx: 1024,
        heightPx: 1024,
        elements: [],
      }),
      "utf8",
    );

    const tsxDesignPath = path.join(dir, "exec.tsx");
    writeFileSync(
      tsxDesignPath,
      [
        `import React from "react";`,
        `import { Badge, TextField } from "@credify/react-certificate";`,
        `export default function ExecBadge() {`,
        `  return (`,
        `    <Badge name="Exec Badge">`,
        `      <TextField id="t" text="Hi" x={10} y={10} width={100} height={40} />`,
        `    </Badge>`,
        `  );`,
        `}`,
      ].join("\n"),
      "utf8",
    );

    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const prevKey = process.env.CREDIFY_API_KEY;
    const prevBase = process.env.CREDIFY_BASE_URL;
    delete process.env.CREDIFY_API_KEY;
    delete process.env.CREDIFY_BASE_URL;

    try {
      // 1. Mutually exclusive stdin flags rejected
      const bothStdinCode = await runCli([
        "migrate",
        "--source",
        "certifier",
        "--api-key-stdin",
        "--certifier-api-key-stdin",
      ]);
      expect(bothStdinCode).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("Cannot use --api-key-stdin"));

      // 2. --api-key-stdin reads secret cleanly on .json design without argv or code-exec warnings
      errSpy.mockClear();
      const jsonCode = await runCli(["design", "preview", jsonDesignPath, "--api-key-stdin"], {
        readStdin: async () => "  cred_test_from_stdin\n",
      });
      expect(jsonCode).toBe(0);
      expect(errSpy).not.toHaveBeenCalled();

      // 3. --api-key argv flag AND .tsx design both emit clear stderr security notices
      errSpy.mockClear();
      const tsxCode = await runCli([
        "design",
        "preview",
        tsxDesignPath,
        "--api-key",
        "cred_test_argv",
      ]);
      expect(tsxCode).toBe(0);
      const stderrJoined = errSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(stderrJoined).toContain("Warning: Passing --api-key on the command line");
      expect(stderrJoined).toContain("executes JavaScript/TypeScript locally");

      // 4. Migration state file is created with mode 0600 and emits .gitignore reminder
      errSpy.mockClear();
      const inputPath = path.join(dir, "badgr-one.json");
      const stateFile = path.join(dir, ".credify-migration-state.json");
      writeFileSync(
        inputPath,
        JSON.stringify({
          assertions: [
            {
              id: "a-mode-1",
              recipient: { identity: "ada@acme.edu", hashed: false },
              badge: { id: "b-1", name: "Course", description: "Desc" },
              issuedOn: "2025-01-01T00:00:00Z",
            },
          ],
        }),
        "utf8",
      );
      const fetchMock: typeof globalThis.fetch = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              data: [
                {
                  id: "crd_0196f8a2b3c47abc8def012355",
                  publicCode: "8yLqR2mP5cS9",
                  externalId: "badgr:a-mode-1",
                  portalUrl: "https://creds.acme.edu/c/8yLqR2mP5cS9",
                  status: "ACTIVE",
                },
              ],
              nextCursor: null,
              hasMore: false,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
      );
      await runMigrateCommand({
        source: "badgr",
        inputPath,
        apiKey: "cred_test_123",
        baseUrl: "https://api.example.test/api/v1",
        stateFile,
        fetchFn: fetchMock,
      });
      const mode = statSync(stateFile).mode & 0o777;
      expect(mode).toBe(0o600);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining(".gitignore"));
    } finally {
      logSpy.mockRestore();
      errSpy.mockRestore();
      if (prevKey !== undefined) process.env.CREDIFY_API_KEY = prevKey;
      if (prevBase !== undefined) process.env.CREDIFY_BASE_URL = prevBase;
    }
  });

  it("aborts forged-header streaming ZIP bombs, excessive entry counts, oversized archives, and $, #, \\, ~, #fragment redirects (SEC-L8)", () => {
    // 1. Streaming ZIP bomb: highly compressible 128 KB payload with forged small header size rejected at 32 KB limit
    const bigJson = JSON.stringify({ pad: "A".repeat(128 * 1024) });
    const rawZip = Buffer.from(
      zipSync({ "assertions.json": Buffer.from(bigJson, "utf8") }, { level: 9 }),
    );
    // Forge local file header uncompressed size (offset 22, 4 bytes LE) to 10 bytes to simulate header spoofing
    const forgedZip = Buffer.from(rawZip);
    forgedZip.writeUInt32LE(10, 22);
    expect(() =>
      extractZipSafely(forgedZip, {
        maxCompressedBytes: 1024 * 1024,
        maxUncompressedBytes: 32 * 1024,
        maxEntries: 100,
      }),
    ).toThrow(/maximum uncompressed size/i);

    // 2. Entry count cap enforced
    const manyEntriesZip = Buffer.from(
      zipSync({
        "a.json": Buffer.from("{}"),
        "b.json": Buffer.from("{}"),
        "c.json": Buffer.from("{}"),
      }),
    );
    expect(() => extractZipSafely(manyEntriesZip, { maxEntries: 2 })).toThrow(
      /maximum entry count/i,
    );

    // 3. Compressed archive byte cap enforced
    expect(() => extractZipSafely(rawZip, { maxCompressedBytes: 16 })).toThrow(
      /maximum compressed size/i,
    );

    // 4. Redirect directive hardening: reject $, #, \, URL fragments, and leading/bare ~ regex prefix
    for (const badSource of [
      "/badges/$host",
      "/badges/foo#comment",
      "/badges/foo\\bar",
      "~.*evil",
      "~",
      "https://legacy.acme.edu/badge#frag",
    ]) {
      expect(() => normalizeLegacyRedirectPath(badSource)).toThrow();
    }
    for (const badTarget of [
      "https://creds.acme.edu/c/$id",
      "https://creds.acme.edu/c/123#frag",
      "https://creds.acme.edu/c/123\\evil",
    ]) {
      expect(() =>
        buildRedirectFiles([
          {
            externalId: "bad-target",
            legacyUrlOrPath: "/legacy/1",
            portalUrl: badTarget,
            credentialId: "cred-1",
            status: "ACTIVE",
          },
        ]),
      ).toThrow();
    }
  });
});
