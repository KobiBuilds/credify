import { randomUUID } from "node:crypto";
import { BadRequestException, Injectable } from "@nestjs/common";
import type {
  DesignElementAlign,
  DesignLogoElement,
  DesignOverlayElement,
  DesignQrElement,
  DesignTextElement,
} from "@credify/helpers";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";

export interface ImportedSvgTemplateResult {
  cleanedSvg: string;
  widthPx: number;
  heightPx: number;
  extractedElements: DesignOverlayElement[];
}

const MIN_DIMENSION = 256;
const MAX_DIMENSION = 4096;

function parseNumericAttr(attrs: string, name: string): number | null {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`, "i");
  const match = attrs.match(regex);
  if (!match) return null;
  const raw = (match[1] ?? match[2] ?? "").replace(/px$/i, "").trim();
  const num = Number.parseFloat(raw);
  return Number.isFinite(num) ? num : null;
}

function parseStringAttr(attrs: string, name: string): string | null {
  const regex = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)')`, "i");
  const match = attrs.match(regex);
  if (!match) return null;
  return (match[1] ?? match[2] ?? "").trim() || null;
}

function mapTextAnchor(anchor: string | null): DesignElementAlign {
  if (anchor === "middle") return "center";
  if (anchor === "end") return "right";
  return "left";
}

function stripTags(value: string): string {
  let out = "";
  let inTag = false;
  for (const ch of value) {
    if (ch === "<") {
      inTag = true;
      continue;
    }
    if (ch === ">") {
      inTag = false;
      continue;
    }
    if (!inTag) {
      out += ch;
    }
  }
  return out.trim();
}

@Injectable()
export class SvgTemplateImporter {
  importSvg(svgBuffer: Buffer): ImportedSvgTemplateResult {
    // 1. Strict zero-mutation XSS & external-URI guard before any parsing (F007 §5)
    assertSafeSvgPayload("imported-design.svg", "image/svg+xml", svgBuffer, {
      blockExternalUris: true,
    });

    const svgText = svgBuffer.toString("utf8");
    const svgTagMatch = svgText.match(/<svg\b([^>]*)>/i);
    if (!svgTagMatch) {
      throw new BadRequestException("Uploaded file is not a valid SVG document.");
    }

    const svgAttrs = svgTagMatch[1] ?? "";
    let widthPx = parseNumericAttr(svgAttrs, "width");
    let heightPx = parseNumericAttr(svgAttrs, "height");

    const viewBoxRaw = parseStringAttr(svgAttrs, "viewBox");
    if (viewBoxRaw) {
      const parts = viewBoxRaw
        .split(/[\s,]+/)
        .map((v) => Number.parseFloat(v))
        .filter((v) => Number.isFinite(v));
      if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
        widthPx = widthPx ?? parts[2];
        heightPx = heightPx ?? parts[3];
      }
    }

    const normalizedWidth = Math.round(widthPx ?? 1684);
    const normalizedHeight = Math.round(heightPx ?? 1191);

    if (
      normalizedWidth < MIN_DIMENSION ||
      normalizedWidth > MAX_DIMENSION ||
      normalizedHeight < MIN_DIMENSION ||
      normalizedHeight > MAX_DIMENSION
    ) {
      throw new BadRequestException(
        `SVG canvas dimensions (${normalizedWidth}x${normalizedHeight}) must be between ${MIN_DIMENSION} and ${MAX_DIMENSION} pixels.`,
      );
    }

    const extractedElements: DesignOverlayElement[] = [];
    const seenBindings = new Set<string>();

    // 2. Extract placeholder <text> nodes containing {{merge_tag}} and strip them from background
    let cleanedSvg = svgText.replace(
      /<text\b([^>]*)>([\s\S]*?)<\/text>/gi,
      (fullMatch, rawAttrs: string, innerHtml: string) => {
        const plainText = stripTags(innerHtml);
        const tokenMatch = plainText.match(/\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/);
        const idAttr = parseStringAttr(rawAttrs, "id");
        const isFieldId = Boolean(idAttr && idAttr.startsWith("field:"));

        if (!tokenMatch && !isFieldId) {
          return fullMatch;
        }

        const binding = tokenMatch
          ? tokenMatch[0].replace(/\s+/g, "")
          : `{{${idAttr!.slice("field:".length)}}}`;

        const fontSize = Math.max(
          12,
          Math.min(120, Math.round(parseNumericAttr(rawAttrs, "font-size") ?? 42)),
        );
        const rawX = parseNumericAttr(rawAttrs, "x") ?? Math.round(normalizedWidth * 0.1);
        const rawY = parseNumericAttr(rawAttrs, "y") ?? Math.round(normalizedHeight * 0.5);
        const align = mapTextAnchor(parseStringAttr(rawAttrs, "text-anchor"));
        const fill = parseStringAttr(rawAttrs, "fill") ?? "#111827";
        const boxWidth = Math.round(
          Math.min(normalizedWidth - 40, Math.max(240, normalizedWidth * 0.7)),
        );
        const boxHeight = Math.round(Math.max(fontSize * 1.6, 56));
        const boxX =
          align === "center"
            ? Math.max(20, Math.round(rawX - boxWidth / 2))
            : align === "right"
              ? Math.max(20, Math.round(rawX - boxWidth))
              : Math.max(20, Math.round(rawX));
        const boxY = Math.max(20, Math.round(rawY - fontSize));

        const textEl: DesignTextElement = {
          id: `txt-${randomUUID().slice(0, 8)}`,
          type: "text",
          binding,
          x: Math.min(boxX, normalizedWidth - boxWidth),
          y: Math.min(boxY, normalizedHeight - boxHeight),
          width: boxWidth,
          height: boxHeight,
          fontFamily: "NotoSans",
          minFontSize: Math.max(12, Math.round(fontSize * 0.45)),
          maxFontSize: fontSize,
          fontWeight: 700,
          color: fill,
          align,
          direction: "auto",
          maxLines: 2,
        };
        extractedElements.push(textEl);
        seenBindings.add(binding);

        // Strip placeholder <text> from static background SVG so rendered text does not overlap
        return "";
      },
    );

    // 3. Extract and strip <rect id="field:<name>">, <rect id="qr">, or <rect id="logo">
    // placeholders (both self-closing <rect .../> and paired <rect ...>...</rect>; F041 §4.2).
    cleanedSvg = cleanedSvg.replace(
      /<rect\b([^>]*?)(?:\/>|>[\s\S]*?<\/rect>)/gi,
      (fullMatch, rawAttrs: string) => {
        const attrs = rawAttrs ?? "";
        const idAttr = parseStringAttr(attrs, "id");
        if (!idAttr) {
          return fullMatch;
        }

        if (idAttr === "qr" || idAttr === "field:qr") {
          const x = Math.max(0, Math.round(parseNumericAttr(attrs, "x") ?? normalizedWidth - 220));
          const y = Math.max(0, Math.round(parseNumericAttr(attrs, "y") ?? normalizedHeight - 220));
          const size = Math.max(
            80,
            Math.min(512, Math.round(parseNumericAttr(attrs, "width") ?? 160)),
          );
          const qrEl: DesignQrElement = {
            id: `qr-${randomUUID().slice(0, 8)}`,
            type: "qr",
            x,
            y,
            size,
            foregroundColor: "#111827",
            backgroundColor: "#ffffff",
          };
          extractedElements.push(qrEl);
          return "";
        }

        if (idAttr === "logo" || idAttr === "field:issuer_logo") {
          const x = Math.max(0, Math.round(parseNumericAttr(attrs, "x") ?? 100));
          const y = Math.max(0, Math.round(parseNumericAttr(attrs, "y") ?? 100));
          const width = Math.max(
            32,
            Math.min(1024, Math.round(parseNumericAttr(attrs, "width") ?? 160)),
          );
          const height = Math.max(
            32,
            Math.min(1024, Math.round(parseNumericAttr(attrs, "height") ?? 100)),
          );
          const logoEl: DesignLogoElement = {
            id: `logo-${randomUUID().slice(0, 8)}`,
            type: "logo",
            x,
            y,
            width,
            height,
            objectFit: "contain",
          };
          extractedElements.push(logoEl);
          return "";
        }

        if (idAttr.startsWith("field:")) {
          const fieldName = idAttr.slice("field:".length).trim();
          const binding = `{{${fieldName}}}`;
          if (!fieldName) {
            return fullMatch;
          }
          if (!seenBindings.has(binding)) {
            const x = Math.max(0, Math.round(parseNumericAttr(attrs, "x") ?? 100));
            const y = Math.max(0, Math.round(parseNumericAttr(attrs, "y") ?? 100));
            const width = Math.max(120, Math.round(parseNumericAttr(attrs, "width") ?? 600));
            const height = Math.max(40, Math.round(parseNumericAttr(attrs, "height") ?? 80));
            extractedElements.push({
              id: `txt-${randomUUID().slice(0, 8)}`,
              type: "text",
              binding,
              x,
              y,
              width,
              height,
              fontFamily: "NotoSans",
              minFontSize: 16,
              maxFontSize: Math.max(20, Math.min(72, Math.round(height * 0.65))),
              fontWeight: 700,
              color: "#111827",
              align: "center",
              direction: "auto",
              maxLines: 2,
            });
            seenBindings.add(binding);
          }
          return "";
        }

        return fullMatch;
      },
    );

    // Re-validate cleaned SVG to ensure zero unsafe artifacts introduced
    assertSafeSvgPayload("cleaned-design.svg", "image/svg+xml", Buffer.from(cleanedSvg, "utf8"));

    return {
      cleanedSvg,
      widthPx: normalizedWidth,
      heightPx: normalizedHeight,
      extractedElements,
    };
  }
}
