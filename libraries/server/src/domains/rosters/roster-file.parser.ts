import { Readable, Transform } from "node:stream";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { parse as parseCsvSync } from "csv-parse/sync";
import ExcelJS from "exceljs";
import {
  ROSTER_MAX_CELL_CHARS,
  ROSTER_MAX_COLUMNS,
  ROSTER_MAX_FILE_BYTES,
  ROSTER_MAX_ROWS,
  ROSTER_MAX_UNCOMPRESSED_BYTES,
  type RosterFileFormatValue,
} from "@credify/helpers";

export interface ParsedRosterTable {
  fileFormat: RosterFileFormatValue;
  fileName: string;
  sheetName: string | null;
  availableSheets: string[] | null;
  headers: string[];
  rows: string[][];
}

const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);

function detectCsvDelimiter(firstLine: string): "," | ";" | "\t" {
  let commas = 0;
  let semis = 0;
  let tabs = 0;
  let inQuotes = false;
  for (let i = 0; i < firstLine.length; i += 1) {
    const ch = firstLine[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes) {
      if (ch === ",") commas += 1;
      else if (ch === ";") semis += 1;
      else if (ch === "\t") tabs += 1;
    }
  }
  if (tabs >= semis && tabs >= commas && tabs > 0) return "\t";
  if (semis > commas) return ";";
  return ",";
}

function disambiguateHeaders(rawHeaders: string[]): string[] {
  const seen = new Map<string, number>();
  return rawHeaders.map((raw, idx) => {
    const base = raw.trim() || `Column ${idx + 1}`;
    const key = base.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    return count === 1 ? base : `${base} (${count})`;
  });
}

function assertValidUtf8Text(buffer: Buffer): string {
  // Reject NUL bytes (binary files masquerading as CSV)
  for (let i = 0; i < Math.min(buffer.length, 8192); i += 1) {
    if (buffer[i] === 0) {
      throw new BadRequestException({
        code: "INVALID_CSV_FILE",
        message: "Uploaded CSV appears to be binary rather than valid UTF-8 text.",
      });
    }
  }
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let text = decoder.decode(buffer);
    if (text.charCodeAt(0) === 0xfeff) {
      text = text.slice(1);
    }
    return text;
  } catch {
    throw new BadRequestException({
      code: "INVALID_CSV_FILE",
      message: "Uploaded CSV must be valid UTF-8 text.",
    });
  }
}

function extractExcelCellValue(raw: unknown): string {
  if (raw === null || raw === undefined) {
    return "";
  }
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? "" : raw.toISOString();
  }
  if (typeof raw === "string") {
    return raw;
  }
  if (typeof raw === "number" || typeof raw === "boolean") {
    return String(raw);
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if ("result" in obj && obj.result !== undefined) {
      return extractExcelCellValue(obj.result);
    }
    if ("text" in obj && typeof obj.text === "string") {
      return obj.text;
    }
    if ("richText" in obj && Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) =>
          typeof part === "object" && part !== null && "text" in part
            ? String((part as { text?: unknown }).text ?? "")
            : "",
        )
        .join("");
    }
    if ("hyperlink" in obj && typeof obj.hyperlink === "string") {
      return obj.hyperlink;
    }
  }
  return String(raw);
}

function sanitizeCell(raw: string): string {
  if (raw.length > ROSTER_MAX_CELL_CHARS) {
    return raw.slice(0, ROSTER_MAX_CELL_CHARS);
  }
  return raw;
}

function isBlankRow(cells: string[]): boolean {
  return cells.every((c) => c.trim().length === 0);
}

export function detectRosterFormat(fileName: string, mimeType?: string): RosterFileFormatValue {
  const lowerName = fileName.trim().toLowerCase();
  const lowerMime = (mimeType ?? "").trim().toLowerCase();

  if (
    lowerName.endsWith(".xlsx") ||
    lowerMime === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  ) {
    return "xlsx";
  }

  const explicitCsvMimes = new Set([
    "text/csv",
    "application/csv",
    "text/plain",
    "application/vnd.ms-excel",
  ]);
  const genericBinaryMimes = new Set(["", "application/octet-stream"]);

  if (
    explicitCsvMimes.has(lowerMime) ||
    (lowerName.endsWith(".csv") && genericBinaryMimes.has(lowerMime))
  ) {
    return "csv";
  }

  throw new BadRequestException({
    code: "UNSUPPORTED_ROSTER_FORMAT",
    message: "Only .csv and .xlsx roster files are supported.",
  });
}

/**
 * Inspects the ZIP End-of-Central-Directory (EOCD) and Central Directory headers
 * before decompressing any entry into ExcelJS, blocking zip bombs hidden in
 * sharedStrings.xml, styles.xml, or worksheet XML (> 50 MB uncompressed).
 */
export function assertZipUncompressedWithinCap(buffer: Buffer, maxUncompressedBytes: number): void {
  const EOCD_SIG = 0x06054b50;
  const CD_SIG = 0x02014b50;

  const minStart = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minStart; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIG) {
      eocdOffset = offset;
      break;
    }
  }

  if (eocdOffset < 0) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: "Uploaded .xlsx file is missing a valid ZIP central directory.",
    });
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > buffer.length
  ) {
    throw new BadRequestException({
      code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
      message: "XLSX workbook exceeds the 50 MB uncompressed safety cap or uses unsupported ZIP64.",
    });
  }

  let cursor = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CD_SIG) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a malformed ZIP central directory entry.",
      });
    }

    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);

    if (uncompressedSize === 0xffffffff) {
      throw new BadRequestException({
        code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
        message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
      });
    }

    totalUncompressed += uncompressedSize;
    if (totalUncompressed > maxUncompressedBytes) {
      throw new BadRequestException({
        code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
        message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
      });
    }

    cursor += 46 + nameLen + extraLen + commentLen;
  }
}

export class RosterFileParser {
  async parseBuffer(input: {
    buffer: Buffer;
    fileName: string;
    mimeType?: string;
    sheetName?: string;
  }): Promise<ParsedRosterTable> {
    if (input.buffer.byteLength > ROSTER_MAX_FILE_BYTES) {
      throw new PayloadTooLargeException(
        `Roster file exceeds maximum size of ${ROSTER_MAX_FILE_BYTES} bytes (10 MB).`,
      );
    }

    const format = detectRosterFormat(input.fileName, input.mimeType);
    if (format === "csv") {
      return this.parseCsvText(assertValidUtf8Text(input.buffer), input.fileName);
    }
    return this.parseXlsxBuffer(input.buffer, input.fileName, input.sheetName);
  }

  parseCsvText(csvText: string, fileName = "roster.csv"): ParsedRosterTable {
    const byteLen = Buffer.byteLength(csvText, "utf8");
    if (byteLen > ROSTER_MAX_FILE_BYTES) {
      throw new PayloadTooLargeException(
        `Roster CSV exceeds maximum size of ${ROSTER_MAX_FILE_BYTES} bytes (10 MB).`,
      );
    }

    const cleaned = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;
    const firstLine = cleaned.split(/\r?\n/, 1)[0] ?? "";
    const delimiter = detectCsvDelimiter(firstLine);

    let rawRecords: string[][];
    try {
      rawRecords = parseCsvSync(cleaned, {
        delimiter,
        relax_column_count: true,
        skip_empty_lines: true,
        bom: true,
      }) as string[][];
    } catch (err) {
      throw new BadRequestException({
        code: "INVALID_CSV_FILE",
        message: `Failed to parse CSV: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    if (rawRecords.length === 0) {
      throw new BadRequestException({
        code: "ROSTER_EMPTY",
        message: "Roster file contains no rows.",
      });
    }

    const headerRow = rawRecords[0];
    if (headerRow.length === 0 || headerRow.length > ROSTER_MAX_COLUMNS) {
      throw new BadRequestException({
        code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
        message: `Roster must contain between 1 and ${ROSTER_MAX_COLUMNS} columns.`,
      });
    }

    const headers = disambiguateHeaders(headerRow.map((h) => sanitizeCell(String(h ?? ""))));
    const dataRows: string[][] = [];

    for (let i = 1; i < rawRecords.length; i += 1) {
      const rawRow = rawRecords[i];
      if (rawRow.length > ROSTER_MAX_COLUMNS) {
        throw new BadRequestException({
          code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
          message: `Row ${i} exceeds the maximum of ${ROSTER_MAX_COLUMNS} columns.`,
        });
      }
      const padded = headers.map((_, colIdx) => sanitizeCell(String(rawRow[colIdx] ?? "")));
      if (isBlankRow(padded)) {
        continue;
      }
      dataRows.push(padded);
      if (dataRows.length > ROSTER_MAX_ROWS) {
        throw new BadRequestException({
          code: "ROSTER_ROW_LIMIT_EXCEEDED",
          message: `Roster exceeds the maximum limit of ${ROSTER_MAX_ROWS} rows.`,
        });
      }
    }

    if (dataRows.length === 0) {
      throw new BadRequestException({
        code: "ROSTER_EMPTY",
        message: "Roster contains headers but zero data rows.",
      });
    }

    return {
      fileFormat: "csv",
      fileName,
      sheetName: null,
      availableSheets: null,
      headers,
      rows: dataRows,
    };
  }

  private async parseXlsxBuffer(
    buffer: Buffer,
    fileName: string,
    requestedSheetName?: string,
  ): Promise<ParsedRosterTable> {
    if (buffer.length < 4 || !buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file is not a valid ZIP-based Excel workbook.",
      });
    }

    assertZipUncompressedWithinCap(buffer, ROSTER_MAX_UNCOMPRESSED_BYTES);

    // Track cumulative uncompressed payload bytes while streaming worksheet XML
    let estimatedUncompressedBytes = 0;
    const sourceStream = Readable.from([buffer]);
    const passthrough = new Transform({
      transform(chunk, _enc, cb) {
        cb(null, chunk);
      },
    });
    sourceStream.pipe(passthrough);

    const ExcelCtor = (ExcelJS as unknown as { default?: typeof ExcelJS }).default ?? ExcelJS;
    const workbookReader = new ExcelCtor.stream.xlsx.WorkbookReader(passthrough, {
      entries: "emit",
      sharedStrings: "cache",
      hyperlinks: "ignore",
      styles: "cache",
      worksheets: "emit",
    });

    const availableSheets: string[] = [];
    let selectedSheetName: string | null = null;
    let headers: string[] | null = null;
    const rows: string[][] = [];

    try {
      for await (const worksheetReader of workbookReader) {
        const currentSheetName =
          (worksheetReader as unknown as { name?: string }).name?.trim() ||
          `Sheet${availableSheets.length + 1}`;
        availableSheets.push(currentSheetName);

        const shouldRead = requestedSheetName
          ? currentSheetName.toLowerCase() === requestedSheetName.trim().toLowerCase()
          : selectedSheetName === null;

        if (!shouldRead) {
          for await (const _row of worksheetReader) {
            // Drain skipped sheet safely while checking uncompressed size
            estimatedUncompressedBytes += 64;
            if (estimatedUncompressedBytes > ROSTER_MAX_UNCOMPRESSED_BYTES) {
              throw new BadRequestException({
                code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
                message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
              });
            }
          }
          continue;
        }

        let sheetHeaders: string[] | null = null;
        const sheetRows: string[][] = [];

        for await (const row of worksheetReader) {
          const rawValues = row.values;
          const valuesArray: unknown[] = Array.isArray(rawValues) ? rawValues.slice(1) : [];
          if (valuesArray.length > ROSTER_MAX_COLUMNS) {
            throw new BadRequestException({
              code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
              message: `Worksheet "${currentSheetName}" exceeds the maximum of ${ROSTER_MAX_COLUMNS} columns.`,
            });
          }

          const stringCells = valuesArray.map((val) => {
            const text = extractExcelCellValue(val);
            estimatedUncompressedBytes += Buffer.byteLength(text, "utf8") + 16;
            if (estimatedUncompressedBytes > ROSTER_MAX_UNCOMPRESSED_BYTES) {
              throw new BadRequestException({
                code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
                message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
              });
            }
            return sanitizeCell(text);
          });

          if (isBlankRow(stringCells)) {
            continue;
          }

          if (!sheetHeaders) {
            sheetHeaders = disambiguateHeaders(stringCells);
            continue;
          }

          const padded = sheetHeaders.map((_, colIdx) => stringCells[colIdx] ?? "");
          if (isBlankRow(padded)) {
            continue;
          }

          sheetRows.push(padded);
          if (sheetRows.length > ROSTER_MAX_ROWS) {
            throw new BadRequestException({
              code: "ROSTER_ROW_LIMIT_EXCEEDED",
              message: `Roster exceeds the maximum limit of ${ROSTER_MAX_ROWS} rows.`,
            });
          }
        }

        if (sheetHeaders && sheetRows.length > 0) {
          selectedSheetName = currentSheetName;
          headers = sheetHeaders;
          rows.push(...sheetRows);
        } else if (requestedSheetName) {
          selectedSheetName = currentSheetName;
          headers = sheetHeaders;
        }
      }
    } catch (err) {
      if (err instanceof BadRequestException || err instanceof PayloadTooLargeException) {
        throw err;
      }
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: `Failed to parse XLSX workbook: ${err instanceof Error ? err.message : String(err)}`,
      });
    }

    if (requestedSheetName && !selectedSheetName) {
      throw new BadRequestException({
        code: "INVALID_SHEET_NAME",
        message: `Worksheet "${requestedSheetName}" was not found. Available sheets: ${availableSheets.join(", ")}.`,
      });
    }

    if (!headers || rows.length === 0) {
      throw new BadRequestException({
        code: "ROSTER_EMPTY",
        message: "Workbook contains no non-empty data rows.",
      });
    }

    return {
      fileFormat: "xlsx",
      fileName,
      sheetName: selectedSheetName,
      availableSheets,
      headers,
      rows,
    };
  }
}
