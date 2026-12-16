import { crc32, deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { escapeCsvCell, serializeCsvRows } from "./csv-escape.util.js";
import { RosterDateNormalizer } from "./roster-date.normalizer.js";
import { RosterFileParser, detectRosterFormat } from "./roster-file.parser.js";
import { RosterHeaderMapper, levenshteinDistance } from "./roster-header.mapper.js";

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function columnIndexToLetters(index: number): string {
  let letters = "";
  let n = index + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function buildZipBuffer(entries: Array<{ name: string; content: string }>): Buffer {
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

function createTestXlsxBuffer(
  sheets: Array<{ name: string; rows: Array<Array<string | number | boolean | Date | null>> }>,
): Buffer {
  const sheetOverrides = sheets
    .map(
      (_, idx) =>
        `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join("");
  const workbookSheetsXml = sheets
    .map(
      (sheet, idx) =>
        `<sheet name="${escapeXml(sheet.name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`,
    )
    .join("");
  const workbookRelsXml = sheets
    .map(
      (_, idx) =>
        `<Relationship Id="rId${idx + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${idx + 1}.xml"/>`,
    )
    .join("");

  const entries: Array<{ name: string; content: string }> = [
    {
      name: "[Content_Types].xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheetOverrides}</Types>`,
    },
    {
      name: "_rels/.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: "xl/workbook.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${workbookSheetsXml}</sheets></workbook>`,
    },
    {
      name: "xl/_rels/workbook.xml.rels",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${workbookRelsXml}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    },
    {
      name: "xl/styles.xml",
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    },
  ];

  sheets.forEach((sheet, sheetIdx) => {
    const rowsXml = sheet.rows
      .map((row, rowIdx) => {
        const cellsXml = row
          .map((cell, colIdx) => {
            if (cell === null || cell === undefined) return "";
            const ref = `${columnIndexToLetters(colIdx)}${rowIdx + 1}`;
            if (cell instanceof Date) {
              const excelSerial = (cell.getTime() - Date.UTC(1899, 11, 30)) / 86_400_000;
              return `<c r="${ref}" s="1"><v>${excelSerial}</v></c>`;
            }
            if (typeof cell === "number") {
              return `<c r="${ref}"><v>${cell}</v></c>`;
            }
            if (typeof cell === "boolean") {
              return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
            }
            return `<c r="${ref}" t="inlineStr"><is><t>${escapeXml(cell)}</t></is></c>`;
          })
          .join("");
        return `<row r="${rowIdx + 1}">${cellsXml}</row>`;
      })
      .join("");
    entries.push({
      name: `xl/worksheets/sheet${sheetIdx + 1}.xml`,
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowsXml}</sheetData></worksheet>`,
    });
  });

  return buildZipBuffer(entries);
}

describe("F010 Roster Parser, Fuzzy Header Mapper, Date Normalizer & CSV Neutralizer", () => {
  it("parses CSV with UTF-8 BOM, semicolons, duplicate headers, and rejects >5,000 rows", async () => {
    const parser = new RosterFileParser();
    const bomCsv =
      "\uFEFFFull Name;Email;Name;Name\r\nAlice Smith;alice@acme.edu;Extra1;Extra2\r\n";
    const parsed = await parser.parseBuffer({
      buffer: Buffer.from(bomCsv, "utf8"),
      fileName: "cohort.csv",
      mimeType: "application/vnd.ms-excel",
    });

    expect(parsed.fileFormat).toBe("csv");
    expect(parsed.headers).toEqual(["Full Name", "Email", "Name", "Name (2)"]);
    expect(parsed.rows).toEqual([["Alice Smith", "alice@acme.edu", "Extra1", "Extra2"]]);

    // Reject > 5,000 rows
    const manyRows = [
      "name,email",
      ...Array.from({ length: 5001 }, (_, i) => `User ${i},u${i}@a.io`),
    ].join("\n");
    expect(() => parser.parseCsvText(manyRows, "too-big.csv")).toThrow(/maximum limit of 5000/i);
  });

  it("parses XLSX workbooks, converts Date cells to ISO, and supports explicit sheet selection", async () => {
    const buf = createTestXlsxBuffer([
      {
        name: "Graduates",
        rows: [
          ["Studnt Nam", "E-Mail Address", "Course Title", "Description", "Valid Until"],
          [
            "Ada Lovelace",
            "ada@acme.edu",
            "Analytical Engines",
            "Completed advanced computing track",
            new Date(Date.UTC(2028, 10, 29, 0, 0, 0)),
          ],
        ],
      },
      {
        name: "Instructors",
        rows: [
          ["Full Name", "Email"],
          ["Grace Hopper", "grace@navy.mil"],
        ],
      },
    ]);

    const parser = new RosterFileParser();
    const parsed = await parser.parseBuffer({
      buffer: buf,
      fileName: "graduates.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    expect(parsed.fileFormat).toBe("xlsx");
    expect(parsed.sheetName).toBe("Graduates");
    expect(parsed.availableSheets).toEqual(["Graduates", "Instructors"]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0][0]).toBe("Ada Lovelace");
    expect(parsed.rows[0][4]).toContain("2028-11-29");

    const secondSheet = await parser.parseBuffer({
      buffer: buf,
      fileName: "graduates.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      sheetName: "instructors",
    });
    expect(secondSheet.sheetName).toBe("Instructors");
    expect(secondSheet.rows).toEqual([["Grace Hopper", "grace@navy.mil"]]);

    await expect(
      parser.parseBuffer({
        buffer: buf,
        fileName: "graduates.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        sheetName: "MissingSheet",
      }),
    ).rejects.toThrow(/was not found/i);
  });

  it("auto-maps exact, synonym, misspelled Levenshtein, and template {{custom.<key>}} headers", () => {
    expect(levenshteinDistance("studnt nam", "student name")).toBe(2);

    const mapper = new RosterHeaderMapper();
    const mappings = mapper.suggestMappings({
      headers: [
        "Studnt Nam",
        "E-Mail Address",
        "Course Title",
        "Valid Until",
        "Cohort Code",
        "Random Notes",
      ],
      rows: [["Ada", "ada@acme.edu", "Rust 101", "29/11/2026", "FALL-26", "n/a"]],
      templateElements: [
        {
          id: "el-custom",
          type: "text",
          binding: "Cohort: {{custom.cohort_code}}",
          x: 100,
          y: 100,
          width: 400,
          height: 40,
          fontFamily: "NotoSans",
          fontWeight: 400,
          maxFontSize: 20,
          minFontSize: 12,
          color: "#000000",
          align: "left",
        },
      ],
    });

    expect(mappings[0]).toMatchObject({ targetField: "recipientName", matchSource: "fuzzy" });
    expect(mappings[1]).toMatchObject({ targetField: "recipientEmail", matchSource: "synonym" });
    expect(mappings[2]).toMatchObject({ targetField: "achievementName", matchSource: "synonym" });
    expect(mappings[3]).toMatchObject({ targetField: "expiresAt", matchSource: "synonym" });
    expect(mappings[4]).toMatchObject({
      targetField: "customFields.cohort_code",
      matchSource: "exact",
    });
    expect(mappings[5]).toMatchObject({ targetField: null, matchSource: "unmapped" });
  });

  it("normalizes ISO, natural-language, GB regional, Excel serial dates, flags ambiguous dates, and rejects partial garbage", () => {
    const normalizer = new RosterDateNormalizer();

    expect(normalizer.normalize("2026-12-31")).toEqual({
      iso: "2026-12-31T23:59:59.000Z",
      ambiguous: false,
      error: null,
    });

    expect(normalizer.normalize("Nov 29, 2026")).toEqual({
      iso: "2026-11-29T23:59:59.000Z",
      ambiguous: false,
      error: null,
    });

    // Unambiguous DD/MM/YYYY
    expect(normalizer.normalize("29/11/2026")).toEqual({
      iso: "2026-11-29T23:59:59.000Z",
      ambiguous: false,
      error: null,
    });

    // Ambiguous MM/DD vs DD/MM
    expect(normalizer.normalize("05/06/2026")).toEqual({
      iso: "2026-05-06T23:59:59.000Z",
      ambiguous: true,
      error: null,
    });

    // Partial substring garbage rejected as INVALID_DATE
    const garbage = normalizer.normalize("TBD 2026");
    expect(garbage.iso).toBeNull();
    expect(garbage.error).toBeTruthy();

    // Excel serial date (46355 = 2026-11-29)
    const excelSerial = normalizer.normalize("46355");
    expect(excelSerial.iso).toBe("2026-11-29T23:59:59.000Z");
    expect(excelSerial.ambiguous).toBe(false);
  });

  it("neutralizes CSV formula injection cells including leading whitespace", () => {
    expect(escapeCsvCell("=SUM(A1)")).toBe("'=SUM(A1)");
    expect(escapeCsvCell(" =SUM(A1)")).toBe("' =SUM(A1)");
    expect(escapeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(escapeCsvCell("@evil")).toBe("'@evil");
    expect(escapeCsvCell("Normal, Text")).toBe('"Normal, Text"');

    const csv = serializeCsvRows(["name"], [["=1+1"], [" =2+2"]]);
    expect(csv).toContain("'=1+1");
    expect(csv).toContain("' =2+2");
  });

  it("enforces strict octet-stream .csv check, >10 MB payload limit, and 50 MB ZIP Central Directory uncompressed cap", async () => {
    const parser = new RosterFileParser();

    // application/octet-stream is allowed for .csv but rejected for non-.csv extensions
    expect(detectRosterFormat("roster.csv", "application/octet-stream")).toBe("csv");
    expect(() => detectRosterFormat("evil.html", "application/octet-stream")).toThrow(
      /Only \.csv and \.xlsx/i,
    );

    // > 10 MB file rejected with 413 PayloadTooLargeException
    const oversized = Buffer.alloc(10 * 1024 * 1024 + 1, 0x61);
    await expect(
      parser.parseBuffer({
        buffer: oversized,
        fileName: "huge.csv",
        mimeType: "text/csv",
      }),
    ).rejects.toThrow(/exceeds maximum size/i);

    // Crafted minimal ZIP with Central Directory declaring 60 MB uncompressed size is rejected before decompression
    const entryName = Buffer.from("xl/sharedStrings.xml", "utf8");
    const localHeader = Buffer.alloc(30 + entryName.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(entryName.length, 26);
    entryName.copy(localHeader, 30);

    const cdOffset = localHeader.length;
    const cdEntry = Buffer.alloc(46 + entryName.length);
    cdEntry.writeUInt32LE(0x02014b50, 0);
    cdEntry.writeUInt32LE(60 * 1024 * 1024, 24); // 60 MB uncompressed (> 50 MB cap)
    cdEntry.writeUInt16LE(entryName.length, 28);
    entryName.copy(cdEntry, 46);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(1, 8);
    eocd.writeUInt16LE(1, 10);
    eocd.writeUInt32LE(cdEntry.length, 12);
    eocd.writeUInt32LE(cdOffset, 16);

    const zipBomb = Buffer.concat([localHeader, cdEntry, eocd]);
    await expect(
      parser.parseBuffer({
        buffer: zipBomb,
        fileName: "bomb.xlsx",
        mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      }),
    ).rejects.toThrow(/50 MB uncompressed safety cap/i);
  });

  it("blocks forged-CD zip bombs, streaming data-descriptor bombs, XML DTD/ENTITY payloads, sparse XFD1048576 OOM, and parses only the selected sheet (SEC-M3)", async () => {
    const parser = new RosterFileParser();
    const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    // 1. Forged CD claiming 10 bytes uncompressed while actual deflate stream expands to 51 MB (> 50 MB cap)
    const bombName = Buffer.from("xl/sharedStrings.xml", "utf8");
    const realBombPayload = Buffer.alloc(51 * 1024 * 1024, 0x41);
    const bombCompressed = deflateRawSync(realBombPayload);
    const bombCrc = crc32(realBombPayload) >>> 0;

    const forgedLfh = Buffer.alloc(30 + bombName.length);
    forgedLfh.writeUInt32LE(0x04034b50, 0);
    forgedLfh.writeUInt16LE(20, 4);
    forgedLfh.writeUInt16LE(8, 8);
    forgedLfh.writeUInt32LE(bombCrc, 14);
    forgedLfh.writeUInt32LE(bombCompressed.length, 18);
    forgedLfh.writeUInt32LE(10, 22); // forged tiny uncompressed size!
    forgedLfh.writeUInt16LE(bombName.length, 26);
    bombName.copy(forgedLfh, 30);

    const forgedCdOffset = forgedLfh.length + bombCompressed.length;
    const forgedCd = Buffer.alloc(46 + bombName.length);
    forgedCd.writeUInt32LE(0x02014b50, 0);
    forgedCd.writeUInt16LE(20, 4);
    forgedCd.writeUInt16LE(20, 6);
    forgedCd.writeUInt16LE(8, 10);
    forgedCd.writeUInt32LE(bombCrc, 16);
    forgedCd.writeUInt32LE(bombCompressed.length, 20);
    forgedCd.writeUInt32LE(10, 24); // forged tiny uncompressed size in CD too!
    forgedCd.writeUInt16LE(bombName.length, 28);
    forgedCd.writeUInt32LE(0, 42);
    bombName.copy(forgedCd, 46);

    const forgedEocd = Buffer.alloc(22);
    forgedEocd.writeUInt32LE(0x06054b50, 0);
    forgedEocd.writeUInt16LE(1, 8);
    forgedEocd.writeUInt16LE(1, 10);
    forgedEocd.writeUInt32LE(forgedCd.length, 12);
    forgedEocd.writeUInt32LE(forgedCdOffset, 16);

    const forgedZipBomb = Buffer.concat([forgedLfh, bombCompressed, forgedCd, forgedEocd]);
    expect(forgedZipBomb.byteLength).toBeLessThan(200_000);
    await expect(
      parser.parseBuffer({
        buffer: forgedZipBomb,
        fileName: "forged-bomb.xlsx",
        mimeType: xlsxMime,
      }),
    ).rejects.toThrow(/50 MB uncompressed safety cap/i);

    // 2. Streaming data-descriptor (flags & 0x08) forged bomb is also blocked cleanly
    const ddLfh = Buffer.alloc(30 + bombName.length);
    ddLfh.writeUInt32LE(0x04034b50, 0);
    ddLfh.writeUInt16LE(20, 4);
    ddLfh.writeUInt16LE(0x0008, 6); // streaming data descriptor flag
    ddLfh.writeUInt16LE(8, 8);
    ddLfh.writeUInt16LE(bombName.length, 26);
    bombName.copy(ddLfh, 30);

    const ddTrailer = Buffer.alloc(16);
    ddTrailer.writeUInt32LE(0x08074b50, 0);
    ddTrailer.writeUInt32LE(bombCrc, 4);
    ddTrailer.writeUInt32LE(bombCompressed.length, 8);
    ddTrailer.writeUInt32LE(10, 12); // forged uncompressed size

    const ddCdOffset = ddLfh.length + bombCompressed.length + ddTrailer.length;
    const ddCd = Buffer.from(forgedCd);
    ddCd.writeUInt16LE(0x0008, 8);
    const ddEocd = Buffer.alloc(22);
    ddEocd.writeUInt32LE(0x06054b50, 0);
    ddEocd.writeUInt16LE(1, 8);
    ddEocd.writeUInt16LE(1, 10);
    ddEocd.writeUInt32LE(ddCd.length, 12);
    ddEocd.writeUInt32LE(ddCdOffset, 16);

    await expect(
      parser.parseBuffer({
        buffer: Buffer.concat([ddLfh, bombCompressed, ddTrailer, ddCd, ddEocd]),
        fileName: "streaming-bomb.xlsx",
        mimeType: xlsxMime,
      }),
    ).rejects.toThrow(/50 MB uncompressed safety cap/i);

    // 3. Valid streaming data-descriptor XLSX (Excel/Java ZipOutputStream style) still parses cleanly
    const buildStreamingZip = (entries: Array<{ name: string; content: string }>): Buffer => {
      const localParts: Buffer[] = [];
      const centralParts: Buffer[] = [];
      let offset = 0;
      for (const entry of entries) {
        const nameBuf = Buffer.from(entry.name, "utf8");
        const rawBuf = Buffer.from(entry.content, "utf8");
        const compressed = deflateRawSync(rawBuf);
        const sum = crc32(rawBuf) >>> 0;

        const lfh = Buffer.alloc(30 + nameBuf.length);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0x0008, 6);
        lfh.writeUInt16LE(8, 8);
        lfh.writeUInt16LE(nameBuf.length, 26);
        nameBuf.copy(lfh, 30);

        const dd = Buffer.alloc(16);
        dd.writeUInt32LE(0x08074b50, 0);
        dd.writeUInt32LE(sum, 4);
        dd.writeUInt32LE(compressed.length, 8);
        dd.writeUInt32LE(rawBuf.length, 12);

        const cd = Buffer.alloc(46 + nameBuf.length);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0008, 8);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt32LE(sum, 16);
        cd.writeUInt32LE(compressed.length, 20);
        cd.writeUInt32LE(rawBuf.length, 24);
        cd.writeUInt16LE(nameBuf.length, 28);
        cd.writeUInt32LE(offset, 42);
        nameBuf.copy(cd, 46);

        localParts.push(lfh, compressed, dd);
        centralParts.push(cd);
        offset += lfh.length + compressed.length + dd.length;
      }
      const cdAll = Buffer.concat(centralParts);
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(entries.length, 8);
      eocd.writeUInt16LE(entries.length, 10);
      eocd.writeUInt32LE(cdAll.length, 12);
      eocd.writeUInt32LE(offset, 16);
      return Buffer.concat([...localParts, cdAll, eocd]);
    };

    const streamingValid = buildStreamingZip([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Streamed" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c><c r="B1" t="inlineStr"><is><t>Email</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Ada</t></is></c><c r="B2" t="inlineStr"><is><t>ada@acme.edu</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const streamedParsed = await parser.parseBuffer({
      buffer: streamingValid,
      fileName: "streamed.xlsx",
      mimeType: xlsxMime,
    });
    expect(streamedParsed.sheetName).toBe("Streamed");
    expect(streamedParsed.rows).toEqual([["Ada", "ada@acme.edu"]]);

    // 4. XML DTD / ENTITY payload rejected before XML parsing
    const dtdXlsx = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><!DOCTYPE workbook [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
    ]);
    await expect(
      parser.parseBuffer({ buffer: dtdXlsx, fileName: "xxe.xlsx", mimeType: xlsxMime }),
    ).rejects.toThrow(/DTD or entity/i);

    // 5. Sparse-matrix OOM bomb (A1 + XFD1048576) rejected immediately (< 200ms)
    const sparseBomb = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sparse" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="1048576"><c r="XFD1048576" t="inlineStr"><is><t>boom</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const t0 = performance.now();
    await expect(
      parser.parseBuffer({ buffer: sparseBomb, fileName: "sparse-oom.xlsx", mimeType: xlsxMime }),
    ).rejects.toThrow(/maximum/i);
    expect(performance.now() - t0).toBeLessThan(200);

    // 6. Single-sheet isolation: selecting SafeSheet succeeds without touching poisoned Sheet2
    const multiSheetWithPoisonedSecond = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="SafeSheet" sheetId="1" r:id="rId1"/><sheet name="PoisonSheet" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Grace</t></is></c></row></sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="XFD1" t="inlineStr"><is><t>huge</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const safeResult = await parser.parseBuffer({
      buffer: multiSheetWithPoisonedSecond,
      fileName: "multi.xlsx",
      mimeType: xlsxMime,
      sheetName: "SafeSheet",
    });
    expect(safeResult.availableSheets).toEqual(["SafeSheet", "PoisonSheet"]);
    expect(safeResult.sheetName).toBe("SafeSheet");
    expect(safeResult.rows).toEqual([["Grace"]]);

    // 7. Forged streaming LFH uncompressedSize (1 GB with bit 3 set + compressedSize > 0) rejected
    const tinyXml = Buffer.from(`<worksheet/>`, "utf8");
    const tinyComp = deflateRawSync(tinyXml);
    const tinyCrc = crc32(tinyXml) >>> 0;
    const tinyName = Buffer.from("xl/worksheets/sheet1.xml", "utf8");
    const forgedStreamLfh = Buffer.alloc(30 + tinyName.length);
    forgedStreamLfh.writeUInt32LE(0x04034b50, 0);
    forgedStreamLfh.writeUInt16LE(20, 4);
    forgedStreamLfh.writeUInt16LE(0x0008, 6);
    forgedStreamLfh.writeUInt16LE(8, 8);
    forgedStreamLfh.writeUInt32LE(tinyCrc, 14);
    forgedStreamLfh.writeUInt32LE(tinyComp.length, 18); // non-zero compressedSize
    forgedStreamLfh.writeUInt32LE(0x4000_0000, 22); // forged 1 GB LFH uncompressedSize!
    forgedStreamLfh.writeUInt16LE(tinyName.length, 26);
    tinyName.copy(forgedStreamLfh, 30);
    const forgedStreamDd = Buffer.alloc(16);
    forgedStreamDd.writeUInt32LE(0x08074b50, 0);
    forgedStreamDd.writeUInt32LE(tinyCrc, 4);
    forgedStreamDd.writeUInt32LE(tinyComp.length, 8);
    forgedStreamDd.writeUInt32LE(tinyXml.length, 12);
    const forgedStreamCd = Buffer.alloc(46 + tinyName.length);
    forgedStreamCd.writeUInt32LE(0x02014b50, 0);
    forgedStreamCd.writeUInt16LE(20, 4);
    forgedStreamCd.writeUInt16LE(20, 6);
    forgedStreamCd.writeUInt16LE(0x0008, 8);
    forgedStreamCd.writeUInt16LE(8, 10);
    forgedStreamCd.writeUInt32LE(tinyCrc, 16);
    forgedStreamCd.writeUInt32LE(tinyComp.length, 20);
    forgedStreamCd.writeUInt32LE(tinyXml.length, 24);
    forgedStreamCd.writeUInt16LE(tinyName.length, 28);
    forgedStreamCd.writeUInt32LE(0, 42);
    tinyName.copy(forgedStreamCd, 46);
    const forgedStreamEocd = Buffer.alloc(22);
    forgedStreamEocd.writeUInt32LE(0x06054b50, 0);
    forgedStreamEocd.writeUInt16LE(1, 8);
    forgedStreamEocd.writeUInt16LE(1, 10);
    forgedStreamEocd.writeUInt32LE(forgedStreamCd.length, 12);
    forgedStreamEocd.writeUInt32LE(
      forgedStreamLfh.length + tinyComp.length + forgedStreamDd.length,
      16,
    );
    await expect(
      parser.parseBuffer({
        buffer: Buffer.concat([
          forgedStreamLfh,
          tinyComp,
          forgedStreamDd,
          forgedStreamCd,
          forgedStreamEocd,
        ]),
        fileName: "forged-stream-lfh.xlsx",
        mimeType: xlsxMime,
      }),
    ).rejects.toThrow(/forged streaming ZIP/i);

    // 8. Case-colliding duplicate ZIP entry names rejected before XML lookup
    const dupCaseZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "XL/WORKSHEETS/SHEET1.XML",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({ buffer: dupCaseZip, fileName: "dup-case.xlsx", mimeType: xlsxMime }),
    ).rejects.toThrow(/duplicate/i);

    // 9. Namespace-prefixed x:r="XFD1048576" and scientific notation <row r="1e9"> rejected
    const nsPrefixedAttrZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet xmlns:x="http://example.com"><sheetData><row x:r="1"><c x:r="XFD1048576" t="inlineStr"><is><t>boom</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({
        buffer: nsPrefixedAttrZip,
        fileName: "ns-attr.xlsx",
        mimeType: xlsxMime,
      }),
    ).rejects.toThrow(/maximum/i);

    const sciRowZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1e9"><c t="inlineStr"><is><t>boom</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({ buffer: sciRowZip, fileName: "sci-row.xlsx", mimeType: xlsxMime }),
    ).rejects.toThrow(/invalid row index/i);

    // 10. Nameless <sheet> entry cannot shift sheet indices to an unvalidated poisoned sheet
    const namelessSheetZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet sheetId="1" r:id="rId1"/><sheet name="Safe" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData/></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ok</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({
        buffer: namelessSheetZip,
        fileName: "nameless.xlsx",
        mimeType: xlsxMime,
        sheetName: "Safe",
      }),
    ).rejects.toThrow(/without a valid name/i);

    // 11. OOXML _x0020_ escaped sheet name colliding with plain sheet name is rejected
    const ooxmlCollisionZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Foo_x0020_Bar" sheetId="1" r:id="rId1"/><sheet name="Foo Bar" sheetId="2" r:id="rId2"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ok</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({
        buffer: ooxmlCollisionZip,
        fileName: "ooxml-collision.xlsx",
        mimeType: xlsxMime,
        sheetName: "Foo Bar",
      }),
    ).rejects.toThrow(/duplicate worksheet names/i);

    // 12. Duplicate Relationship/@Id in workbook.xml.rels is rejected
    const dupRelIdZip = buildZipBuffer([
      {
        name: "xl/workbook.xml",
        content: `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S1" sheetId="1" r:id="rId1"/></sheets></workbook>`,
      },
      {
        name: "xl/_rels/workbook.xml.rels",
        content: `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId1" Type="http://example.com/dummy" Target="worksheets/sheet2.xml"/></Relationships>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1048576"><c r="XFD1048576"><v>1</v></c></row></sheetData></worksheet>`,
      },
      {
        name: "xl/worksheets/sheet2.xml",
        content: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Ok</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    await expect(
      parser.parseBuffer({ buffer: dupRelIdZip, fileName: "dup-rel.xlsx", mimeType: xlsxMime }),
    ).rejects.toThrow(/duplicate Relationship Ids/i);
  });
});
