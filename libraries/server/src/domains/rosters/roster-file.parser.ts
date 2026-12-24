import { crc32, inflateRawSync } from "node:zlib";
import { BadRequestException, PayloadTooLargeException } from "@nestjs/common";
import { parse as parseCsvSync } from "csv-parse/sync";
import { readSheet } from "read-excel-file/node";
import {
  ROSTER_MAX_CELL_CHARS,
  ROSTER_MAX_COLUMNS,
  ROSTER_MAX_ROWS,
  ROSTER_MAX_UNCOMPRESSED_BYTES,
  resolveMaxUploadRosterBytes,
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
const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const DATA_DESCRIPTOR_SIG = 0x08074b50;
const MAX_ZIP_ENTRIES = 512;
const MAX_XLSX_SHEETS = 50;
const MAX_SHARED_STRINGS = 250_000;
const MAX_PRESCAN_ROWS = ROSTER_MAX_ROWS + 500;

interface ZipCentralDirectoryEntry {
  name: string;
  flags: number;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

interface WorkbookSheetMeta {
  index: number;
  rawName: string;
  displayName: string;
  relationId: string;
}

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

function hasZip64ExtraField(buffer: Buffer, start: number, length: number): boolean {
  let cursor = start;
  const end = start + length;
  while (cursor + 4 <= end) {
    const headerId = buffer.readUInt16LE(cursor);
    const dataSize = buffer.readUInt16LE(cursor + 2);
    if (headerId === 0x0001) {
      return true;
    }
    cursor += 4 + dataSize;
  }
  return false;
}

function decodeXmlBuffer(buf: Buffer): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.subarray(2).toString("utf16le");
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const swapped = Buffer.alloc(Math.max(0, buf.length - 2));
    for (let i = 2; i + 1 < buf.length; i += 2) {
      swapped[i - 2] = buf[i + 1];
      swapped[i - 1] = buf[i];
    }
    return swapped.toString("utf16le");
  }
  return buf.toString("utf8");
}

function normalizeZipEntryPath(rawPath: string): string {
  return rawPath.replace(/\\/g, "/").replace(/^\/+/, "").toLowerCase();
}

function resolveWorkbookRelativePath(baseDir: string, rawTarget: string): string | null {
  const cleaned = rawTarget.replace(/\\/g, "/").trim();
  if (!cleaned || cleaned.includes("\0")) {
    return null;
  }
  const combined = cleaned.startsWith("/")
    ? cleaned.slice(1)
    : `${baseDir ? `${baseDir}/` : ""}${cleaned}`;
  const segments: string[] = [];
  for (const part of combined.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length === 0) return null;
      segments.pop();
    } else {
      segments.push(part);
    }
  }
  return segments.join("/").toLowerCase();
}

function decodeBasicXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default: {
        if (entity.startsWith("#x") || entity.startsWith("#X")) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : full;
        }
        if (entity.startsWith("#")) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) && code > 0 && code <= 0x10ffff
            ? String.fromCodePoint(code)
            : full;
        }
        return full;
      }
    }
  });
}

function extractXmlTagAttributes(tagBody: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const len = tagBody.length;
  let i = 0;

  while (i < len) {
    while (i < len && /\s/.test(tagBody[i])) i += 1;
    if (i >= len || tagBody[i] === "/" || tagBody[i] === ">") break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(tagBody[i])) i += 1;
    const rawAttrName = tagBody.slice(nameStart, i);
    while (i < len && /\s/.test(tagBody[i])) i += 1;
    if (i >= len || tagBody[i] !== "=") {
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(tagBody[i])) i += 1;
    if (i >= len) break;

    const quote = tagBody[i];
    if (quote !== '"' && quote !== "'") {
      while (i < len && !/[\s/>]/.test(tagBody[i])) i += 1;
      continue;
    }
    i += 1;
    const valStart = i;
    while (i < len && tagBody[i] !== quote) i += 1;
    const rawVal = tagBody.slice(valStart, i);
    if (i < len) i += 1;

    // Match read-excel-file/saxen attribute namespace-prefix trimming (excluding xmlns declarations)
    // and reject colliding attributes (e.g. `r="A1" x:r="XFD1048576"`).
    const isXmlns = rawAttrName === "xmlns" || rawAttrName.startsWith("xmlns:");
    const colonIdx = rawAttrName.indexOf(":");
    const attrKey = !isXmlns && colonIdx >= 0 ? rawAttrName.slice(colonIdx + 1) : rawAttrName;
    if (Object.prototype.hasOwnProperty.call(attrs, attrKey)) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "XLSX XML contains duplicate or namespace-colliding attributes.",
      });
    }
    attrs[attrKey] = decodeBasicXmlEntities(rawVal);
  }
  return attrs;
}

function visitXmlOpenTags(
  xml: string,
  visitor: (localName: string, attrBody: string) => void,
): void {
  const len = xml.length;
  let i = 0;

  while (i < len) {
    const lt = xml.indexOf("<", i);
    if (lt < 0) break;

    if (xml.startsWith("<!--", lt)) {
      const end = xml.indexOf("-->", lt + 4);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<![CDATA[", lt)) {
      const end = xml.indexOf("]]>", lt + 9);
      i = end < 0 ? len : end + 3;
      continue;
    }
    if (xml.startsWith("<?", lt)) {
      const end = xml.indexOf("?>", lt + 2);
      i = end < 0 ? len : end + 2;
      continue;
    }
    if (lt + 1 < len && (xml[lt + 1] === "/" || xml[lt + 1] === "!")) {
      const end = xml.indexOf(">", lt + 2);
      i = end < 0 ? len : end + 1;
      continue;
    }

    let nameEnd = lt + 1;
    while (nameEnd < len && !/[\s/>]/.test(xml[nameEnd])) nameEnd += 1;
    const rawTagName = xml.slice(lt + 1, nameEnd);
    const colonIdx = rawTagName.lastIndexOf(":");
    const localName = colonIdx >= 0 ? rawTagName.slice(colonIdx + 1) : rawTagName;

    // Scan to closing '>' while respecting quoted attribute strings
    let cursor = nameEnd;
    let quote: string | null = null;
    while (cursor < len) {
      const ch = xml[cursor];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === ">") {
        break;
      }
      cursor += 1;
    }
    if (cursor >= len) break;

    const attrEnd = xml[cursor - 1] === "/" ? cursor - 1 : cursor;
    visitor(localName, xml.slice(nameEnd, attrEnd));
    i = cursor + 1;
  }
}

function parseColumnLettersToIndex(letters: string): number {
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    const upper = code >= 97 && code <= 122 ? code - 32 : code;
    if (upper < 65 || upper > 90) return -1;
    col = col * 26 + (upper - 64);
    if (col > 1_000_000) return col;
  }
  return col;
}

function parseCellReference(ref: string): { col: number; row: number } | null {
  const trimmed = ref.trim();
  let splitIdx = 0;
  while (splitIdx < trimmed.length) {
    const code = trimmed.charCodeAt(splitIdx);
    const isLetter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    if (!isLetter) break;
    splitIdx += 1;
  }
  if (splitIdx === 0 || splitIdx >= trimmed.length) return null;
  const col = parseColumnLettersToIndex(trimmed.slice(0, splitIdx));
  const rowStr = trimmed.slice(splitIdx);
  if (!/^\d+$/.test(rowStr)) return null;
  const row = Number.parseInt(rowStr, 10);
  if (col < 1 || !Number.isSafeInteger(row) || row < 1) return null;
  return { col, row };
}

function unescapeOoxmlString(value: string): string {
  return value.replace(/_x([0-9a-fA-F]{4})_/g, (_, hex: string) =>
    String.fromCharCode(Number.parseInt(hex, 16)),
  );
}

function parseWorkbookSheetsMeta(workbookXml: string): WorkbookSheetMeta[] {
  const sheets: WorkbookSheetMeta[] = [];
  const seenNames = new Set<string>();
  visitXmlOpenTags(workbookXml, (localName, attrBody) => {
    if (localName !== "sheet") return;
    const attrs = extractXmlTagAttributes(attrBody);
    const rawName = unescapeOoxmlString(attrs.name ?? "");
    const relationId = attrs.id ?? "";
    if (!rawName || !relationId) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "XLSX workbook contains a worksheet without a valid name or relationship id.",
      });
    }
    const normalizedName = rawName.trim().toLowerCase();
    if (!normalizedName || seenNames.has(normalizedName)) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "XLSX workbook contains blank or duplicate worksheet names.",
      });
    }
    seenNames.add(normalizedName);
    const index = sheets.length + 1;
    if (index > MAX_XLSX_SHEETS) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: `XLSX workbook exceeds the maximum of ${MAX_XLSX_SHEETS} worksheets.`,
      });
    }
    sheets.push({
      index,
      rawName,
      displayName: rawName.trim(),
      relationId,
    });
  });
  return sheets;
}

function parseWorkbookRelationships(relsXml: string): {
  relTargets: Map<string, string>;
  sharedStringsPath: string;
} {
  const relTargets = new Map<string, string>();
  const seenIds = new Set<string>();
  let sharedStringsPath = "xl/sharedstrings.xml";

  visitXmlOpenTags(relsXml, (localName, attrBody) => {
    if (localName !== "Relationship") return;
    const attrs = extractXmlTagAttributes(attrBody);
    const id = attrs.Id;
    const target = attrs.Target;
    const type = attrs.Type ?? "";
    if (!id || !target) return;
    if (seenIds.has(id)) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "XLSX workbook relationships contain duplicate Relationship Ids.",
      });
    }
    seenIds.add(id);
    const resolved = resolveWorkbookRelativePath("xl", target);
    if (!resolved) return;
    if (type.endsWith("/worksheet")) {
      relTargets.set(id, resolved);
    }
    if (type.endsWith("/sharedStrings") || resolved.endsWith("/sharedstrings.xml")) {
      sharedStringsPath = resolved;
    }
  });

  return { relTargets, sharedStringsPath };
}

function assertSharedStringsWithinBounds(sharedStringsXml: string): void {
  let count = 0;
  visitXmlOpenTags(sharedStringsXml, (localName) => {
    if (localName === "si") {
      count += 1;
      if (count > MAX_SHARED_STRINGS) {
        throw new BadRequestException({
          code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
          message: "XLSX workbook exceeds the shared strings safety cap.",
        });
      }
    }
  });
}

function assertWorksheetWithinBounds(worksheetXml: string, sheetDisplayName: string): void {
  let rowCount = 0;
  let cellsInCurrentRow = 0;

  visitXmlOpenTags(worksheetXml, (localName, attrBody) => {
    if (localName === "row") {
      rowCount += 1;
      cellsInCurrentRow = 0;
      if (rowCount > MAX_PRESCAN_ROWS) {
        throw new BadRequestException({
          code: "ROSTER_ROW_LIMIT_EXCEEDED",
          message: `Roster exceeds the maximum limit of ${ROSTER_MAX_ROWS} rows.`,
        });
      }
      const attrs = extractXmlTagAttributes(attrBody);
      if (attrs.r !== undefined) {
        const trimmedRow = attrs.r.trim();
        if (!/^\d+$/.test(trimmedRow)) {
          throw new BadRequestException({
            code: "INVALID_XLSX_FILE",
            message: `Worksheet "${sheetDisplayName}" contains an invalid row index.`,
          });
        }
        const rowNum = Number.parseInt(trimmedRow, 10);
        if (!Number.isSafeInteger(rowNum) || rowNum < 1 || rowNum > MAX_PRESCAN_ROWS) {
          throw new BadRequestException({
            code: "ROSTER_ROW_LIMIT_EXCEEDED",
            message: `Roster exceeds the maximum limit of ${ROSTER_MAX_ROWS} rows.`,
          });
        }
      }
      return;
    }

    if (localName === "c") {
      cellsInCurrentRow += 1;
      if (cellsInCurrentRow > ROSTER_MAX_COLUMNS) {
        throw new BadRequestException({
          code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
          message: `Worksheet "${sheetDisplayName}" exceeds the maximum of ${ROSTER_MAX_COLUMNS} columns.`,
        });
      }
      const attrs = extractXmlTagAttributes(attrBody);
      if (attrs.r) {
        const parsed = parseCellReference(attrs.r);
        if (!parsed) {
          throw new BadRequestException({
            code: "INVALID_XLSX_FILE",
            message: `Worksheet "${sheetDisplayName}" contains an invalid cell reference.`,
          });
        }
        if (parsed.col > ROSTER_MAX_COLUMNS) {
          throw new BadRequestException({
            code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
            message: `Worksheet "${sheetDisplayName}" exceeds the maximum of ${ROSTER_MAX_COLUMNS} columns.`,
          });
        }
        if (parsed.row > MAX_PRESCAN_ROWS) {
          throw new BadRequestException({
            code: "ROSTER_ROW_LIMIT_EXCEEDED",
            message: `Roster exceeds the maximum limit of ${ROSTER_MAX_ROWS} rows.`,
          });
        }
      }
    }
  });
}

function unpackAndVerifyXlsxEntries(
  buffer: Buffer,
  maxUncompressedBytes: number,
): Map<string, string> {
  if (buffer.length < 22) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: "Uploaded .xlsx file is missing a valid ZIP central directory.",
    });
  }

  const minStart = Math.max(0, buffer.length - 65_557);
  let eocdOffset = -1;
  for (let offset = buffer.length - 22; offset >= minStart; offset -= 1) {
    if (
      buffer.readUInt32LE(offset) === EOCD_SIG &&
      offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length
    ) {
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

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const entriesOnDisk = buffer.readUInt16LE(eocdOffset + 8);
  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    totalEntries === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff ||
    cdOffset + cdSize > eocdOffset
  ) {
    throw new BadRequestException({
      code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
      message: "XLSX workbook exceeds the 50 MB uncompressed safety cap or uses unsupported ZIP64.",
    });
  }

  if (
    diskNumber !== 0 ||
    cdStartDisk !== 0 ||
    entriesOnDisk !== totalEntries ||
    totalEntries === 0
  ) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: "Uploaded .xlsx file has an unsupported multi-disk or empty ZIP archive.",
    });
  }

  if (totalEntries > MAX_ZIP_ENTRIES) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: `XLSX archive exceeds the maximum of ${MAX_ZIP_ENTRIES} ZIP entries.`,
    });
  }

  // Pass 1: Validate Central Directory headers & declared total uncompressed cap first
  const cdByOffset = new Map<number, ZipCentralDirectoryEntry>();
  const seenNormalizedNames = new Set<string>();
  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let totalDeclaredUncompressed = 0;

  for (let i = 0; i < totalEntries; i += 1) {
    if (cursor + 46 > cdEnd || buffer.readUInt32LE(cursor) !== CD_SIG) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a malformed ZIP central directory entry.",
      });
    }

    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const entryCrc32 = buffer.readUInt32LE(cursor + 16);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > cdEnd) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a truncated ZIP central directory entry.",
      });
    }

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff ||
      hasZip64ExtraField(buffer, cursor + 46 + nameLen, extraLen)
    ) {
      throw new BadRequestException({
        code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
        message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
      });
    }

    totalDeclaredUncompressed += uncompressedSize;
    if (totalDeclaredUncompressed > maxUncompressedBytes) {
      throw new BadRequestException({
        code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
        message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
      });
    }

    if ((flags & 0x01) !== 0) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Encrypted XLSX workbooks are not supported.",
      });
    }

    if (method !== 0 && method !== 8) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file uses an unsupported ZIP compression method.",
      });
    }

    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString("utf8");
    const normalizedName = normalizeZipEntryPath(name);
    if (
      name.includes("\0") ||
      cdByOffset.has(localHeaderOffset) ||
      seenNormalizedNames.has(normalizedName)
    ) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file contains invalid, duplicate, or overlapping ZIP entries.",
      });
    }
    seenNormalizedNames.add(normalizedName);

    cdByOffset.set(localHeaderOffset, {
      name,
      flags,
      method,
      crc32: entryCrc32,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    cursor = nextCursor;
  }

  if (cursor !== cdEnd) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: "Uploaded .xlsx file has unexpected trailing bytes in the ZIP central directory.",
    });
  }

  // Pass 2: Walk Local File Headers sequentially from offset 0 to cdOffset,
  // enforcing 1:1 parity with CD and bounded actual inflation via zlib maxOutputLength.
  const visitedOffsets = new Set<number>();
  const xmlEntries = new Map<string, string>();
  let remainingBudget = maxUncompressedBytes;
  let offset = 0;

  while (offset < cdOffset) {
    const cdEntry = cdByOffset.get(offset);
    if (!cdEntry || visitedOffsets.has(offset)) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has mismatched local and central ZIP headers.",
      });
    }

    if (offset + 30 > cdOffset || buffer.readUInt32LE(offset) !== LFH_SIG) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a malformed ZIP local file header.",
      });
    }

    const lfhFlags = buffer.readUInt16LE(offset + 6);
    const lfhMethod = buffer.readUInt16LE(offset + 8);
    const lfhCrc32 = buffer.readUInt32LE(offset + 14);
    const lfhCompressedSize = buffer.readUInt32LE(offset + 18);
    const lfhUncompressedSize = buffer.readUInt32LE(offset + 22);
    const lfhNameLen = buffer.readUInt16LE(offset + 26);
    const lfhExtraLen = buffer.readUInt16LE(offset + 28);

    const dataStart = offset + 30 + lfhNameLen + lfhExtraLen;
    if (dataStart > cdOffset) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a truncated ZIP local file header.",
      });
    }

    if (
      (lfhFlags & 0x01) !== 0 ||
      lfhMethod !== cdEntry.method ||
      hasZip64ExtraField(buffer, offset + 30 + lfhNameLen, lfhExtraLen)
    ) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has incompatible ZIP local header flags or compression.",
      });
    }

    const lfhName = buffer.subarray(offset + 30, offset + 30 + lfhNameLen).toString("utf8");
    if (lfhName !== cdEntry.name) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has mismatched ZIP entry filenames.",
      });
    }

    const hasDataDescriptor = (lfhFlags & 0x08) !== 0;
    const dataEnd = dataStart + cdEntry.compressedSize;
    if (dataEnd > cdOffset) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file has a truncated ZIP entry payload.",
      });
    }

    let nextOffset = dataEnd;
    if (!hasDataDescriptor) {
      if (
        lfhCompressedSize !== cdEntry.compressedSize ||
        lfhUncompressedSize !== cdEntry.uncompressedSize ||
        lfhCrc32 !== cdEntry.crc32
      ) {
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: "Uploaded .xlsx file has forged or mismatched ZIP size metadata.",
        });
      }
    } else {
      // Prevent forged LFH uncompressedSize (e.g. 1 GB with compressedSize > 0) from triggering
      // oversized Buffer.alloc in streaming unzippers when bit 3 (data descriptor) is set.
      const lfhZeroed = lfhCrc32 === 0 && lfhCompressedSize === 0 && lfhUncompressedSize === 0;
      const lfhMatchesCd =
        lfhCrc32 === cdEntry.crc32 &&
        lfhCompressedSize === cdEntry.compressedSize &&
        lfhUncompressedSize === cdEntry.uncompressedSize;
      if (!lfhZeroed && !lfhMatchesCd) {
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: "Uploaded .xlsx file has forged streaming ZIP local header size metadata.",
        });
      }

      const hasSigDescriptor =
        dataEnd + 16 <= cdOffset &&
        buffer.readUInt32LE(dataEnd) === DATA_DESCRIPTOR_SIG &&
        buffer.readUInt32LE(dataEnd + 4) === cdEntry.crc32 &&
        buffer.readUInt32LE(dataEnd + 8) === cdEntry.compressedSize &&
        buffer.readUInt32LE(dataEnd + 12) === cdEntry.uncompressedSize;
      const hasRawDescriptor =
        !hasSigDescriptor &&
        dataEnd + 12 <= cdOffset &&
        buffer.readUInt32LE(dataEnd) === cdEntry.crc32 &&
        buffer.readUInt32LE(dataEnd + 4) === cdEntry.compressedSize &&
        buffer.readUInt32LE(dataEnd + 8) === cdEntry.uncompressedSize;

      if (hasSigDescriptor) {
        nextOffset = dataEnd + 16;
      } else if (hasRawDescriptor) {
        nextOffset = dataEnd + 12;
      } else {
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: "Uploaded .xlsx file has an invalid streaming ZIP data descriptor.",
        });
      }
    }

    const compressedSlice = buffer.subarray(dataStart, dataEnd);
    let actual: Buffer;
    if (lfhMethod === 0) {
      if (compressedSlice.byteLength > remainingBudget) {
        throw new BadRequestException({
          code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
          message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
        });
      }
      actual = compressedSlice;
    } else {
      try {
        actual = inflateRawSync(compressedSlice, {
          maxOutputLength: Math.max(remainingBudget, 1),
        });
      } catch (err) {
        const errCode = (err as NodeJS.ErrnoException | null)?.code;
        if (
          errCode === "ERR_BUFFER_TOO_LARGE" ||
          (err instanceof RangeError && /maxOutputLength|larger than/i.test(err.message))
        ) {
          throw new BadRequestException({
            code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
            message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
          });
        }
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: "Uploaded .xlsx file contains a corrupt or oversized deflate stream.",
        });
      }
      if (actual.byteLength > remainingBudget) {
        throw new BadRequestException({
          code: "ROSTER_FILE_TOO_LARGE_UNCOMPRESSED",
          message: "XLSX workbook exceeds the 50 MB uncompressed safety cap.",
        });
      }
    }

    if (actual.byteLength !== cdEntry.uncompressedSize) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file entry size does not match ZIP metadata.",
      });
    }

    if (crc32(actual) >>> 0 !== cdEntry.crc32) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file entry failed CRC-32 integrity verification.",
      });
    }

    remainingBudget -= actual.byteLength;

    const normalizedPath = normalizeZipEntryPath(cdEntry.name);
    if (normalizedPath.endsWith(".xml") || normalizedPath.endsWith(".rels")) {
      const xmlText = decodeXmlBuffer(actual);
      if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xmlText)) {
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: "XLSX workbook contains disallowed XML DTD or entity declarations.",
        });
      }
      xmlEntries.set(normalizedPath, xmlText);
    }

    visitedOffsets.add(offset);
    offset = nextOffset;
  }

  if (offset !== cdOffset || visitedOffsets.size !== cdByOffset.size) {
    throw new BadRequestException({
      code: "INVALID_XLSX_FILE",
      message: "Uploaded .xlsx file has unindexed or incomplete ZIP entries.",
    });
  }

  return xmlEntries;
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
 * Verifies ZIP Central Directory headers, sequential Local File Headers, CRC-32 checksums,
 * and actual bounded decompression (via zlib maxOutputLength) before any workbook XML is parsed,
 * blocking forged-header zip bombs, streaming data-descriptor bombs, and XML DTD/entity payloads.
 */
export function assertZipUncompressedWithinCap(buffer: Buffer, maxUncompressedBytes: number): void {
  unpackAndVerifyXlsxEntries(buffer, maxUncompressedBytes);
}

export class RosterFileParser {
  async parseBuffer(input: {
    buffer: Buffer;
    fileName: string;
    mimeType?: string;
    sheetName?: string;
  }): Promise<ParsedRosterTable> {
    const maxRosterBytes = resolveMaxUploadRosterBytes();
    if (input.buffer.byteLength > maxRosterBytes) {
      throw new PayloadTooLargeException(
        `Roster file exceeds maximum size of ${maxRosterBytes} bytes.`,
      );
    }

    const format = detectRosterFormat(input.fileName, input.mimeType);
    if (format === "csv") {
      return this.parseCsvText(assertValidUtf8Text(input.buffer), input.fileName);
    }
    return this.parseXlsxBuffer(input.buffer, input.fileName, input.sheetName);
  }

  parseCsvText(csvText: string, fileName = "roster.csv"): ParsedRosterTable {
    const maxRosterBytes = resolveMaxUploadRosterBytes();
    const byteLen = Buffer.byteLength(csvText, "utf8");
    if (byteLen > maxRosterBytes) {
      throw new PayloadTooLargeException(
        `Roster CSV exceeds maximum size of ${maxRosterBytes} bytes.`,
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

    const xmlEntries = unpackAndVerifyXlsxEntries(buffer, ROSTER_MAX_UNCOMPRESSED_BYTES);

    const workbookXml = xmlEntries.get("xl/workbook.xml");
    if (!workbookXml) {
      throw new BadRequestException({
        code: "INVALID_XLSX_FILE",
        message: "Uploaded .xlsx file is missing xl/workbook.xml.",
      });
    }

    const sheetsMeta = parseWorkbookSheetsMeta(workbookXml);
    if (sheetsMeta.length === 0) {
      throw new BadRequestException({
        code: "ROSTER_EMPTY",
        message: "Workbook contains no worksheets.",
      });
    }

    const relsXml = xmlEntries.get("xl/_rels/workbook.xml.rels") ?? "";
    const { relTargets, sharedStringsPath } = parseWorkbookRelationships(relsXml);

    const sharedStringsXml = xmlEntries.get(sharedStringsPath);
    if (sharedStringsXml) {
      assertSharedStringsWithinBounds(sharedStringsXml);
    }

    const availableSheets = sheetsMeta.map((sheet) => sheet.displayName);
    let candidateSheets: WorkbookSheetMeta[];

    if (requestedSheetName) {
      const normalizedRequested = requestedSheetName.trim().toLowerCase();
      const matched = sheetsMeta.find(
        (sheet) => sheet.displayName.toLowerCase() === normalizedRequested,
      );
      if (!matched) {
        throw new BadRequestException({
          code: "INVALID_SHEET_NAME",
          message: `Worksheet "${requestedSheetName}" was not found. Available sheets: ${availableSheets.join(", ")}.`,
        });
      }
      candidateSheets = [matched];
    } else {
      candidateSheets = sheetsMeta;
    }

    let selectedSheetName: string | null = null;
    let headers: string[] | null = null;
    const rows: string[][] = [];
    let estimatedUncompressedBytes = 0;

    for (const candidate of candidateSheets) {
      const targetPath =
        relTargets.get(candidate.relationId) ?? `xl/worksheets/sheet${candidate.index}.xml`;
      const worksheetXml = xmlEntries.get(targetPath);
      if (!worksheetXml) {
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: `Worksheet "${candidate.displayName}" XML entry was not found in the workbook.`,
        });
      }

      assertWorksheetWithinBounds(worksheetXml, candidate.displayName);

      let rawSheetData: unknown[][];
      try {
        rawSheetData = await readSheet(buffer, candidate.index, { trim: false });
      } catch (err) {
        if (err instanceof BadRequestException || err instanceof PayloadTooLargeException) {
          throw err;
        }
        throw new BadRequestException({
          code: "INVALID_XLSX_FILE",
          message: `Failed to parse XLSX workbook: ${err instanceof Error ? err.message : String(err)}`,
        });
      }

      let sheetHeaders: string[] | null = null;
      const sheetRows: string[][] = [];

      for (const rawRow of rawSheetData) {
        const valuesArray: unknown[] = Array.isArray(rawRow) ? rawRow : [];
        if (valuesArray.length > ROSTER_MAX_COLUMNS) {
          throw new BadRequestException({
            code: "ROSTER_COLUMN_LIMIT_EXCEEDED",
            message: `Worksheet "${candidate.displayName}" exceeds the maximum of ${ROSTER_MAX_COLUMNS} columns.`,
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
        selectedSheetName = candidate.displayName;
        headers = sheetHeaders;
        rows.push(...sheetRows);
        break;
      }

      if (requestedSheetName) {
        selectedSheetName = candidate.displayName;
        headers = sheetHeaders;
        break;
      }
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
