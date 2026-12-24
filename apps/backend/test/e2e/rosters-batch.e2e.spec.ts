import { crc32, deflateRawSync } from "node:zlib";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaService } from "@credify/server";
import {
  createLiveBackendApp,
  flushE2eRedis,
  resolveE2eDatabaseSchema,
  type LiveBackendApp,
  verifyE2eUserEmail,
} from "./helpers/e2e-app.js";

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function buildSingleSheetXlsxBuffer(sheetName: string, rows: string[][]): Buffer {
  const rowsXml = rows
    .map((row, rowIdx) => {
      const cellsXml = row
        .map((val, colIdx) => {
          const colLetter = String.fromCharCode(65 + colIdx);
          return `<c r="${colLetter}${rowIdx + 1}" t="inlineStr"><is><t>${escapeXml(val)}</t></is></c>`;
        })
        .join("");
      return `<row r="${rowIdx + 1}">${cellsXml}</row>`;
    })
    .join("");

  const entries: Array<{ name: string; content: string }> = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    },
  ];

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const rawBuf = Buffer.from(entry.content, "utf8");
    const compressedBuf = deflateRawSync(rawBuf);
    const checksum = crc32(rawBuf) >>> 0;

    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressedBuf.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressedBuf.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);

    localParts.push(localHeader, compressedBuf);
    centralParts.push(centralHeader);
    offset += localHeader.length + compressedBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe("F010 Live E2E: Fuzzy Roster Preflight, Inline Fixes, Errors CSV & Batch V2 Dispatch", () => {
  let live: LiveBackendApp;
  let prisma: PrismaService;
  const originalEnv = { ...process.env };

  async function resetDbAndRedis(): Promise<void> {
    const schema = resolveE2eDatabaseSchema();
    const tables = await prisma.$queryRawUnsafe<Array<{ tablename: string }>>(
      `SELECT tablename FROM pg_tables WHERE schemaname = '${schema}' AND tablename NOT IN ('_prisma_migrations', 'roles')`,
    );
    if (tables.length > 0) {
      const quoted = tables.map((t) => `"${schema}"."${t.tablename}"`).join(", ");
      await prisma.$executeRawUnsafe(`TRUNCATE TABLE ${quoted} RESTART IDENTITY CASCADE`);
    }
    await flushE2eRedis();
  }

  async function bootstrapWorkspace(): Promise<{
    token: string;
    orgId: string;
    workspaceId: string;
  }> {
    const reg = await fetch(`${live.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Roster Admin",
        email: "roster-admin@acme.edu",
        password: "SuperSecretPassword123!",
      }),
    });
    expect(reg.status).toBe(201);
    await verifyE2eUserEmail(live.app, "roster-admin@acme.edu");
    const { accessToken } = (await reg.json()) as { accessToken: string };

    const orgRes = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ name: "Acme Academy", slug: "acme-academy" }),
    });
    expect(orgRes.status).toBe(201);
    const orgBody = (await orgRes.json()) as {
      organization: { id: string };
      defaultWorkspace: { id: string };
    };
    return {
      token: accessToken,
      orgId: orgBody.organization.id,
      workspaceId: orgBody.defaultWorkspace.id,
    };
  }

  beforeAll(async () => {
    live = await createLiveBackendApp();
    prisma = live.app.get(PrismaService);
  });

  afterAll(async () => {
    await live.close();
    process.env = { ...originalEnv };
  });

  beforeEach(async () => {
    process.env.BILLING_ENABLED = "false";
    await resetDbAndRedis();
  });

  it("AC-1..AC-7: supports multipart CSV & XLSX preflight, overflow previews, inline fixes, formula-safe errors.csv, quota guard, idempotent dispatch & GET /api/v1/batches", async () => {
    const { token, orgId, workspaceId } = await bootstrapWorkspace();
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
      "Credify-Version": "2027-01-01",
    };

    // 1. Multipart CSV with messy headers, 29/11/2026, 05/06/2026, duplicate email, invalid email, formula injection, and 95-char name
    const longName =
      "Bartholomew Maximillian Alexander-Constantinople Fitzgerald von Humboldt-Schwarzenberg III";
    const csvContent = [
      "Studnt Nam,E-Mail Address,Course Title,Description,Valid Until",
      `${longName},long@acme.edu,Distributed Systems,Completed distributed systems course,29/11/2026`,
      "Ada Lovelace,ada@acme.edu,Distributed Systems,Completed distributed systems course,05/06/2026",
      "Ada Duplicate,ada@acme.edu,Distributed Systems,Completed distributed systems course,2027-01-01",
      "=SUM(A1),not-an-email, =SUM(A1),Bad row description,TBD 2026",
    ].join("\n");

    const form = new FormData();
    form.append("file", new Blob([csvContent], { type: "text/csv" }), "cohort.csv");
    form.append("isTest", "false");

    const preflightRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: authHeaders,
      body: form,
    });
    expect(preflightRes.status).toBe(201);
    const preflight = (await preflightRes.json()) as {
      id: string;
      status: string;
      mappings: Array<{ sourceHeader: string; targetField: string | null; matchSource: string }>;
      summary: {
        totalRows: number;
        validCount: number;
        warningCount: number;
        errorCount: number;
        duplicateEmailCount: number;
      };
      overflowPreviews: Array<{ rowIndex: number; previewDataUrl: string }>;
    };
    expect(preflight.status).toBe("STAGED");
    expect(preflight.summary.totalRows).toBe(4);
    expect(preflight.summary.errorCount).toBe(1);
    expect(preflight.summary.duplicateEmailCount).toBe(1);
    expect(preflight.overflowPreviews.length).toBeGreaterThan(0);
    expect(preflight.overflowPreviews[0].previewDataUrl).toContain("data:image/svg+xml;base64,");

    // 2. Cached GET /api/v1/rosters/:id returns same overflow previews
    const getRes = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}`, {
      headers: authHeaders,
    });
    expect(getRes.status).toBe(200);
    const fetched = (await getRes.json()) as typeof preflight;
    expect(fetched.overflowPreviews).toHaveLength(preflight.overflowPreviews.length);

    // 3. Export errors.csv neutralizes formula injection cells (including leading whitespace)
    const csvErrRes = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/errors.csv`, {
      headers: authHeaders,
    });
    expect(csvErrRes.status).toBe(200);
    expect(csvErrRes.headers.get("content-disposition")).toContain(
      `roster-issues-${preflight.id}.csv`,
    );
    const errCsvText = await csvErrRes.text();
    expect(errCsvText).toContain("'=SUM(A1),not-an-email,'=SUM(A1)");

    // 4. Dispatch without skipInvalidRows returns 422 ROSTER_HAS_ERRORS
    const blockedDispatch = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/dispatch`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ skipInvalidRows: false }),
    });
    expect(blockedDispatch.status).toBe(422);

    // 5. Fix row 3 inline (clearing invalid expiresAt with null!) -> errorCount becomes 0
    const patchRowRes = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/rows/3`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        recipientName: "Grace Hopper",
        recipientEmail: "grace@acme.edu",
        achievementName: "Distributed Systems",
        expiresAt: null,
      }),
    });
    expect(patchRowRes.status).toBe(200);
    const patched = (await patchRowRes.json()) as {
      row: { severity: string; recipientEmail: string; expiresAt?: string };
      summary: { errorCount: number };
    };
    expect(patched.row.severity).not.toBe("error");
    expect(patched.row.expiresAt).toBeUndefined();
    expect(patched.summary.errorCount).toBe(0);

    // 6. On-demand row preview (PNG)
    const rowPrevRes = await fetch(
      `${live.baseUrl}/api/v1/rosters/${preflight.id}/rows/0/preview?format=png`,
      { headers: authHeaders },
    );
    expect(rowPrevRes.status).toBe(200);
    const rowPrev = (await rowPrevRes.json()) as { contentType: string; dataUrlOrSvg: string };
    expect(rowPrev.contentType).toBe("image/png");
    expect(rowPrev.dataUrlOrSvg).toContain("data:image/png;base64,");

    // 7. Dispatch with deduplicateEmails: true and Idempotency-Key -> 202 Accepted (3 unique rows)
    const dispatchRes = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/dispatch`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "Idempotency-Key": "roster-dispatch-key-1",
      },
      body: JSON.stringify({ deduplicateEmails: true }),
    });
    expect(dispatchRes.status).toBe(202);
    const dispatched = (await dispatchRes.json()) as {
      batchId: string;
      totalCount: number;
      skippedDuplicateCount: number;
    };
    expect(dispatched.totalCount).toBe(3);
    expect(dispatched.skippedDuplicateCount).toBe(1);

    // Replay same Idempotency-Key returns same batchId
    const replayRes = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/dispatch`, {
      method: "POST",
      headers: {
        ...authHeaders,
        "Content-Type": "application/json",
        "Idempotency-Key": "roster-dispatch-key-1",
      },
      body: JSON.stringify({ deduplicateEmails: true }),
    });
    expect(replayRes.status).toBe(202);
    expect(replayRes.headers.get("idempotency-replayed")).toBe("true");
    const replayed = (await replayRes.json()) as { batchId: string };
    expect(replayed.batchId).toBe(dispatched.batchId);

    // Second dispatch without idempotency key returns 409 PREFLIGHT_ALREADY_DISPATCHED
    const dupDispatch = await fetch(`${live.baseUrl}/api/v1/rosters/${preflight.id}/dispatch`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ deduplicateEmails: true }),
    });
    expect(dupDispatch.status).toBe(409);

    // 8. GET /api/v1/batches lists the dispatched batch with sourceFileName (cursor-paginated)
    const batchesRes = await fetch(`${live.baseUrl}/api/v1/batches?limit=10`, {
      headers: authHeaders,
    });
    expect(batchesRes.status).toBe(200);
    const batchesBody = (await batchesRes.json()) as {
      data: Array<{ id: string; sourceFileName: string | null; totalCount: number }>;
      nextCursor: string | null;
      hasMore: boolean;
    };
    expect(batchesBody.data).toHaveLength(1);
    expect(batchesBody.hasMore).toBe(false);
    expect(batchesBody.data[0].id).toBe(dispatched.batchId);
    expect(batchesBody.data[0].sourceFileName).toBe("cohort.csv");

    // 9. Multipart XLSX upload also works end-to-end
    const xlsxBuf = buildSingleSheetXlsxBuffer("Cohort", [
      ["Student Name", "Email", "Course", "Description"],
      ["Linus Torvalds", "linus@kernel.org", "Linux Kernel", "Completed kernel track"],
    ]);

    const xlsxForm = new FormData();
    xlsxForm.append(
      "file",
      new Blob([xlsxBuf], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
      "cohort.xlsx",
    );
    xlsxForm.append("isTest", "true");
    const xlsxRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: authHeaders,
      body: xlsxForm,
    });
    expect(xlsxRes.status).toBe(201);
    const xlsxBody = (await xlsxRes.json()) as {
      fileFormat: string;
      isTest: boolean;
      summary: { validCount: number };
    };
    expect(xlsxBody.fileFormat).toBe("xlsx");
    expect(xlsxBody.isTest).toBe(true);
    expect(xlsxBody.summary.validCount).toBe(1);
  });

  it("AC-4, AC-5, AC-6: enforces 410 PREFLIGHT_EXPIRED, 402 Cloud quota (and self-host bypass), and keeps 100kb JSON limit on non-roster routes", async () => {
    const { token, orgId, workspaceId } = await bootstrapWorkspace();
    const authHeaders = {
      Authorization: `Bearer ${token}`,
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
      "Credify-Version": "2027-01-01",
    };

    // 1. Standard non-roster JSON route keeps default 100kb body limit -> 413
    const hugeDescription = "A".repeat(150 * 1024);
    const oversizedNonRoster = await fetch(`${live.baseUrl}/api/orgs`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: hugeDescription, slug: "too-big" }),
    });
    expect(oversizedNonRoster.status).toBe(413);

    // 2. Expired preflight returns 410 PREFLIGHT_EXPIRED
    const csv = "name,email,course,description\nJane Doe,jane@acme.edu,Security 101,Passed exam";
    const stageRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "expiring.csv",
        csvText: csv,
      }),
    });
    expect(stageRes.status).toBe(201);
    const staged = (await stageRes.json()) as { id: string };

    await prisma.rosterPreflight.update({
      where: { id: staged.id },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });

    const expiredGet = await fetch(`${live.baseUrl}/api/v1/rosters/${staged.id}`, {
      headers: authHeaders,
    });
    expect(expiredGet.status).toBe(410);

    // 3. Cloud billing quota guard returns 402 when BILLING_ENABLED=true and projected batch exceeds FREE cap (250)
    process.env.BILLING_ENABLED = "true";

    const overFreeQuotaCsv = [
      "name,email,course,description",
      ...Array.from(
        { length: 251 },
        (_, idx) => `Learner ${idx + 1},l${idx + 1}@acme.edu,Course A,Desc A`,
      ),
    ].join("\n");
    const quotaStageRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: "quota.csv", csvText: overFreeQuotaCsv, isTest: false }),
    });
    expect(quotaStageRes.status).toBe(201);
    const quotaStaged = (await quotaStageRes.json()) as { id: string };

    const quotaBlocked = await fetch(`${live.baseUrl}/api/v1/rosters/${quotaStaged.id}/dispatch`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(quotaBlocked.status).toBe(402);

    // Self-host parity: BILLING_ENABLED=false allows dispatching the exact same staged roster
    process.env.BILLING_ENABLED = "false";
    const selfHostAllowed = await fetch(
      `${live.baseUrl}/api/v1/rosters/${quotaStaged.id}/dispatch`,
      {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({}),
      },
    );
    expect(selfHostAllowed.status).toBe(202);

    // 4. Null required field in PATCH /rows/:idx -> 400 (never 500), malformed mappingJson -> 400, >10MB -> 413
    const validStage = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "null-check.csv",
        csvText: "name,email,course,description\nAda,ada@acme.edu,CS,Desc\n",
      }),
    });
    expect(validStage.status).toBe(201);
    const validStageJson = (await validStage.json()) as { id: string };

    const nullPatchRes = await fetch(`${live.baseUrl}/api/v1/rosters/${validStageJson.id}/rows/0`, {
      method: "PATCH",
      headers: { ...authHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ recipientName: null }),
    });
    expect(nullPatchRes.status).toBe(400);

    const badMappingForm = new FormData();
    badMappingForm.append(
      "file",
      new Blob(["name,email\nAda,ada@acme.edu\n"], { type: "text/csv" }),
      "bad-map.csv",
    );
    badMappingForm.append("mappingJson", "[null]");
    const badMappingRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: authHeaders,
      body: badMappingForm,
    });
    expect(badMappingRes.status).toBe(400);

    const hugeForm = new FormData();
    hugeForm.append(
      "file",
      new Blob([Buffer.alloc(10 * 1024 * 1024 + 512, 0x61)], { type: "text/csv" }),
      "too-big.csv",
    );
    const hugeRes = await fetch(`${live.baseUrl}/api/v1/rosters/preflight`, {
      method: "POST",
      headers: authHeaders,
      body: hugeForm,
    });
    expect(hugeRes.status).toBe(413);
  });
});
