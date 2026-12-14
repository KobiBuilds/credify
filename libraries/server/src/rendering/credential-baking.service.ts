import { BadRequestException, Injectable } from "@nestjs/common";
import {
  PDFDict,
  PDFDocument,
  PDFName,
  PDFRawStream,
  PDFStream,
  decodePDFRawStream,
} from "pdf-lib";
import type { BakedCredentialExtractorPort } from "../providers/credentials/baked-credential-extractor.port.js";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
export const OPENBADGES_PNG_KEYWORD = "openbadgecredential";
export const LEGACY_OPENBADGES_PNG_KEYWORD = "openbadges";
const OPENBADGES_PDF_ATTACHMENT_NAME = "openbadges-credential.json";
export const OPENBADGES_XML_NS = "https://purl.imsglobal.org/ob/v3p0";

// Precompute IEEE 802.3 CRC32 table for PNG chunk integrity
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buffer: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

export function serializeJsonForSafeSvgCdata(signedPayloadJson: Record<string, unknown>): string {
  // Valid RFC 8259 JSON string Unicode escapes prevent CDATA breakout (`]]>`) and
  // neutralize SVG XSS / StorageService assertSafeSvgPayload triggers (`<`, `>`, `&`, `=`, `(`).
  return JSON.stringify(signedPayloadJson)
    .replace(/\]\]>/g, "]\\u005d>")
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/=/g, "\\u003d")
    .replace(/\(/g, "\\u0028");
}

function unescapeXml(text: string): string {
  return text
    .replace(/&#61;/g, "=")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, ">")
    .replace(/&lt;/g, "<")
    .replace(/&amp;/g, "&");
}

function parseJsonObject(raw: string, format: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BadRequestException(`Baked ${format} credential payload is not valid JSON.`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new BadRequestException(`Baked ${format} credential payload must be a JSON object.`);
  }
  return parsed as Record<string, unknown>;
}

@Injectable()
export class CredentialBakingService implements BakedCredentialExtractorPort {
  /**
   * Bakes signed OBv3 JSON-LD into a PNG buffer using a single uncompressed iTXt chunk
   * with the normative OB 3.0 §5.3.1.1 keyword ("openbadgecredential").
   */
  bakePng(pngBuffer: Buffer, signedPayloadJson: Record<string, unknown>): Buffer {
    if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new BadRequestException("Invalid PNG buffer provided for baking.");
    }

    const payloadJson = JSON.stringify(signedPayloadJson);
    const keywordBytes = Buffer.from(OPENBADGES_PNG_KEYWORD, "latin1");
    const textBytes = Buffer.from(payloadJson, "utf8");

    // iTXt data: keyword \0 compressionFlag(0) compressionMethod(0) languageTag("") \0 translatedKeyword("") \0 text
    const chunkData = Buffer.concat([
      keywordBytes,
      Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]),
      textBytes,
    ]);
    const chunkType = Buffer.from("iTXt", "ascii");
    const lengthBuf = Buffer.alloc(4);
    lengthBuf.writeUInt32BE(chunkData.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([chunkType, chunkData])), 0);
    const itxtChunk = Buffer.concat([lengthBuf, chunkType, chunkData, crcBuf]);

    // Walk PNG chunks, stripping any existing "openbadgecredential" or legacy "openbadges" iTXt chunks
    const outChunks: Buffer[] = [pngBuffer.subarray(0, 8)];
    let offset = 8;
    let inserted = false;

    while (offset + 12 <= pngBuffer.length) {
      const length = pngBuffer.readUInt32BE(offset);
      const totalChunkSize = 12 + length;
      if (offset + totalChunkSize > pngBuffer.length) {
        throw new BadRequestException("Corrupted PNG chunk boundaries.");
      }

      const type = pngBuffer.subarray(offset + 4, offset + 8).toString("ascii");
      const data = pngBuffer.subarray(offset + 8, offset + 8 + length);

      if (type === "iTXt") {
        const nullIdx = data.indexOf(0x00);
        const existingKeyword = nullIdx > 0 ? data.subarray(0, nullIdx).toString("latin1") : "";
        if (
          existingKeyword === OPENBADGES_PNG_KEYWORD ||
          existingKeyword === LEGACY_OPENBADGES_PNG_KEYWORD
        ) {
          offset += totalChunkSize;
          continue;
        }
      }

      if (type === "IEND" && !inserted) {
        outChunks.push(itxtChunk);
        inserted = true;
      }

      outChunks.push(pngBuffer.subarray(offset, offset + totalChunkSize));
      offset += totalChunkSize;
    }

    if (!inserted) {
      throw new BadRequestException("PNG buffer is missing IEND terminator chunk.");
    }

    return Buffer.concat(outChunks);
  }

  extractFromPng(pngBuffer: Buffer): Record<string, unknown> | string {
    if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new BadRequestException("Invalid PNG file.");
    }

    let preferredText: string | null = null;
    let legacyText: string | null = null;

    let offset = 8;
    while (offset + 12 <= pngBuffer.length) {
      const length = pngBuffer.readUInt32BE(offset);
      const totalChunkSize = 12 + length;
      if (offset + totalChunkSize > pngBuffer.length) {
        throw new BadRequestException("Corrupted PNG chunk structure.");
      }

      const type = pngBuffer.subarray(offset + 4, offset + 8).toString("ascii");
      if (type === "iTXt") {
        const data = pngBuffer.subarray(offset + 8, offset + 8 + length);
        const kwEnd = data.indexOf(0x00);
        if (kwEnd > 0) {
          const keyword = data.subarray(0, kwEnd).toString("latin1");
          if (keyword === OPENBADGES_PNG_KEYWORD || keyword === LEGACY_OPENBADGES_PNG_KEYWORD) {
            if (data.length < kwEnd + 5) {
              throw new BadRequestException("Malformed PNG iTXt chunk.");
            }
            const compressionFlag = data[kwEnd + 1];
            if (compressionFlag !== 0) {
              throw new BadRequestException(
                `Compressed PNG iTXt "${keyword}" chunks are not supported.`,
              );
            }
            // Skip compressionFlag (1), compressionMethod (1), languageTag + \0, translatedKeyword + \0
            const langEnd = data.indexOf(0x00, kwEnd + 3);
            if (langEnd === -1) {
              throw new BadRequestException("Malformed PNG iTXt chunk.");
            }
            const transEnd = data.indexOf(0x00, langEnd + 1);
            if (transEnd === -1) {
              throw new BadRequestException("Malformed PNG iTXt chunk.");
            }
            const text = data.subarray(transEnd + 1).toString("utf8");
            if (keyword === OPENBADGES_PNG_KEYWORD && preferredText === null) {
              preferredText = text;
            } else if (keyword === LEGACY_OPENBADGES_PNG_KEYWORD && legacyText === null) {
              legacyText = text;
            }
          }
        }
      }

      offset += totalChunkSize;
    }

    const selected = preferredText ?? legacyText;
    if (selected === null) {
      throw new BadRequestException(
        'No baked Open Badges 3.0 "openbadgecredential" iTXt chunk found in PNG file.',
      );
    }

    const trimmed = selected.trim();
    if (
      !trimmed.startsWith("{") &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(trimmed)
    ) {
      return trimmed;
    }

    return parseJsonObject(selected, "PNG");
  }

  /**
   * Bakes signed OBv3 JSON-LD directly under <svg xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0">
   * using <openbadges:credential><![CDATA[...]]></openbadges:credential> (OB-30 §5.3.2.1).
   */
  bakeSvg(svgText: string, signedPayloadJson: Record<string, unknown>): string {
    const safeJson = serializeJsonForSafeSvgCdata(signedPayloadJson);
    const credentialBlock = `<openbadges:credential><![CDATA[${safeJson}]]></openbadges:credential>`;

    // Strip all existing baked credential blocks (legacy <metadata>-wrapped, paired, and self-closing)
    const withoutOld = svgText
      .replace(
        /<metadata>\s*<openbadges:credential\b(?:[^>]*\/>|[\s\S]*?<\/openbadges:credential>)\s*<\/metadata>/gi,
        "",
      )
      .replace(/<openbadges:credential\b[^>]*\/>/gi, "")
      .replace(/<openbadges:credential\b[\s\S]*?<\/openbadges:credential>/gi, "");

    const tagMatch = withoutOld.match(/<svg\b[^>]*>/i);
    if (!tagMatch || tagMatch.index === undefined) {
      throw new BadRequestException("Invalid SVG document provided for baking.");
    }
    const openSvgTag = tagMatch[0];
    if (/\/\s*>$/.test(openSvgTag)) {
      throw new BadRequestException("Self-closing <svg/> documents cannot be baked.");
    }

    const cleanedSvgTag = openSvgTag.replace(/\s+xmlns:openbadges\s*=\s*(?:"[^"]*"|'[^']*')/gi, "");
    const normalizedSvgTag = `${cleanedSvgTag.slice(0, -1)} xmlns:openbadges="${OPENBADGES_XML_NS}">`;

    const tagStart = tagMatch.index;
    const tagEnd = tagStart + openSvgTag.length;
    const baked = `${withoutOld.slice(0, tagStart)}${normalizedSvgTag}${credentialBlock}${withoutOld.slice(tagEnd)}`;

    // Enforce StorageService zero-mutation SVG XSS invariant on baked output
    assertSafeSvgPayload("baked-badge.svg", "image/svg+xml", Buffer.from(baked, "utf8"));
    return baked;
  }

  extractFromSvg(svgBuffer: Buffer): Record<string, unknown> | string {
    const svgText = svgBuffer.toString("utf8");
    const selfClosingMatch = svgText.match(/<openbadges:credential\b([^>]*?)\/>/i);
    const pairedMatch = svgText.match(
      /<openbadges:credential\b([^>]*)>([\s\S]*?)<\/openbadges:credential>/i,
    );

    const attrs = selfClosingMatch?.[1] ?? pairedMatch?.[1] ?? null;
    const inner = pairedMatch?.[2] ?? null;

    if (attrs === null && inner === null) {
      throw new BadRequestException("No baked <openbadges:credential> metadata found in SVG file.");
    }

    // Check OB-30 §5.3.2.1 `verify="..."` attribute for Compact JWS first
    if (attrs) {
      const verifyAttrMatch = attrs.match(/\bverify\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
      const rawVerify = (verifyAttrMatch?.[1] ?? verifyAttrMatch?.[2] ?? "").trim();
      if (rawVerify.length > 0) {
        const unescapedVerify = unescapeXml(rawVerify).trim();
        if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(unescapedVerify)) {
          return unescapedVerify;
        }
        throw new BadRequestException(
          'Baked SVG <openbadges:credential verify="..."> attribute is not a valid Compact JWS.',
        );
      }
    }

    if (inner === null || inner.trim().length === 0) {
      throw new BadRequestException("No baked <openbadges:credential> payload found in SVG file.");
    }

    const trimmedInner = inner.trim();
    const cdataMatch = trimmedInner.match(/^<!\[CDATA\[([\s\S]*?)\]\]>$/);
    const rawPayload = cdataMatch ? cdataMatch[1].trim() : unescapeXml(trimmedInner).trim();
    if (
      !rawPayload.startsWith("{") &&
      /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(rawPayload)
    ) {
      return rawPayload;
    }
    return parseJsonObject(rawPayload, "SVG");
  }

  /**
   * Bakes signed OBv3 JSON-LD into a PDF buffer as an embedded file attachment ("openbadges-credential.json")
   * and document subject metadata.
   */
  async bakePdf(pdfBuffer: Buffer, signedPayloadJson: Record<string, unknown>): Promise<Buffer> {
    const pdfDoc = await PDFDocument.load(pdfBuffer);
    const jsonBytes = Buffer.from(JSON.stringify(signedPayloadJson), "utf8");
    await pdfDoc.attach(jsonBytes, OPENBADGES_PDF_ATTACHMENT_NAME, {
      mimeType: "application/vc+ld+json",
      description: "Open Badges 3.0 Verifiable Credential",
      creationDate: new Date(),
      modificationDate: new Date(),
    });
    pdfDoc.setProducer("Credify Zero-Chromium Renderer");
    const outBytes = await pdfDoc.save();
    return Buffer.from(outBytes);
  }

  async extractFromPdf(pdfBuffer: Buffer): Promise<Record<string, unknown>> {
    let pdfDoc: PDFDocument;
    try {
      pdfDoc = await PDFDocument.load(pdfBuffer, { ignoreEncryption: false });
    } catch {
      throw new BadRequestException("Malformed or encrypted PDF file.");
    }

    const catalog = pdfDoc.catalog;
    const namesDict = catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
    const embeddedFiles = namesDict?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
    const namesArray = embeddedFiles?.lookup(PDFName.of("Names"));

    if (namesArray && "size" in namesArray && typeof namesArray.size === "function") {
      const arr = namesArray as unknown as {
        size(): number;
        lookup(i: number): unknown;
        get(i: number): unknown;
      };
      for (let i = 0; i + 1 < arr.size(); i += 2) {
        const keyObj = arr.get(i);
        const keyStr =
          keyObj && typeof (keyObj as { decodeText?: () => string }).decodeText === "function"
            ? (keyObj as { decodeText: () => string }).decodeText()
            : String(keyObj ?? "");

        if (keyStr !== OPENBADGES_PDF_ATTACHMENT_NAME) {
          continue;
        }

        const fileSpec = arr.lookup(i + 1);
        if (fileSpec instanceof PDFDict) {
          const efDict = fileSpec.lookupMaybe(PDFName.of("EF"), PDFDict);
          const streamObj = efDict?.lookup(PDFName.of("F"));
          if (streamObj instanceof PDFRawStream) {
            const decoded = decodePDFRawStream(streamObj).decode();
            return parseJsonObject(Buffer.from(decoded).toString("utf8"), "PDF");
          }
          if (streamObj instanceof PDFStream) {
            const decoded = streamObj.getContents();
            return parseJsonObject(Buffer.from(decoded).toString("utf8"), "PDF");
          }
        }
      }
    }

    throw new BadRequestException(
      `No baked "${OPENBADGES_PDF_ATTACHMENT_NAME}" attachment found in PDF file.`,
    );
  }

  async extractFromBuffer(
    buffer: Buffer,
    contentType?: string,
  ): Promise<{ format: "png" | "svg" | "pdf"; payload: Record<string, unknown> | string }> {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
      throw new BadRequestException("Uploaded credential file is empty.");
    }

    // 1. Sniff PNG magic bytes
    if (buffer.length >= 8 && buffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
      return { format: "png", payload: this.extractFromPng(buffer) };
    }

    // 2. Sniff PDF magic header
    if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") {
      return { format: "pdf", payload: await this.extractFromPdf(buffer) };
    }

    // 3. Sniff SVG XML/markup
    const head = buffer.subarray(0, 512).toString("utf8").trimStart();
    if (
      contentType?.toLowerCase().includes("image/svg+xml") ||
      head.startsWith("<svg") ||
      (head.startsWith("<?xml") && buffer.toString("utf8").includes("<svg"))
    ) {
      return { format: "svg", payload: this.extractFromSvg(buffer) };
    }

    throw new BadRequestException(
      "Unsupported file format. Upload a baked PNG, SVG, or PDF credential.",
    );
  }
}
