import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { escapeCsvCell, serializeCsvRows } from "./csv-escape.util.js";
import { RosterDateNormalizer } from "./roster-date.normalizer.js";
import { RosterFileParser } from "./roster-file.parser.js";
import { RosterHeaderMapper, levenshteinDistance } from "./roster-header.mapper.js";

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

  it("parses streaming XLSX workbooks via ExcelJS and converts Date cells to ISO", async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet("Graduates");
    ws.addRow(["Studnt Nam", "E-Mail Address", "Course Title", "Description", "Valid Until"]);
    ws.addRow([
      "Ada Lovelace",
      "ada@acme.edu",
      "Analytical Engines",
      "Completed advanced computing track",
      new Date(Date.UTC(2028, 10, 29, 0, 0, 0)),
    ]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());

    const parser = new RosterFileParser();
    const parsed = await parser.parseBuffer({
      buffer: buf,
      fileName: "graduates.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    });

    expect(parsed.fileFormat).toBe("xlsx");
    expect(parsed.sheetName).toBe("Graduates");
    expect(parsed.availableSheets).toEqual(["Graduates"]);
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0][0]).toBe("Ada Lovelace");
    expect(parsed.rows[0][4]).toContain("2028-11-29");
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
});
