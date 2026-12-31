import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { Injectable, NotFoundException } from "@nestjs/common";
import { Resvg, renderAsync } from "@resvg/resvg-js";
import sharp from "sharp";
import {
  BRAND_HEX_COLOR_REGEX,
  type DesignOverlayElement,
  type DesignStarterCatalogItemDto,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/helpers";
import { PROGRAMMATIC_STARTER_SVG_GENERATORS } from "./starter-svg-generators.js";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_TINT_CACHE_ENTRIES = 192;
const MAX_THUMBNAIL_CACHE_ENTRIES = 128;
const MAX_BG_DATA_URI_CACHE_ENTRIES = 128;
const MAX_PLAYGROUND_BG_DATA_URI_CACHE_ENTRIES = 32;
const MAX_ASYNC_PREVIEW_CACHE_ENTRIES = 192;
const MAX_PLAYGROUND_ASYNC_PREVIEW_CACHE_ENTRIES = 64;
const THUMBNAIL_WIDTH_PX = 480;

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]!) & 0xff]! ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

export interface DecodedPngImage {
  width: number;
  height: number;
  colorType: 2 | 6;
  channels: 3 | 4;
  pixels: Uint8Array;
}

/**
 * Pure-Node deterministic PNG decoder for 8-bit RGB (colorType=2) and RGBA (colorType=6).
 * Handles all 5 PNG scanline filters (None, Sub, Up, Average, Paeth) with zero native deps.
 */
export function decodePngRgbOrRgba(pngBuffer: Buffer): DecodedPngImage {
  if (pngBuffer.length < 33 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error("Invalid PNG signature.");
  }

  let width = 0;
  let height = 0;
  let colorType = 0;
  const idatParts: Buffer[] = [];

  let offset = 8;
  while (offset + 12 <= pngBuffer.length) {
    const length = pngBuffer.readUInt32BE(offset);
    const type = pngBuffer.subarray(offset + 4, offset + 8).toString("ascii");
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > pngBuffer.length) {
      throw new Error("Truncated PNG chunk.");
    }
    const data = pngBuffer.subarray(dataStart, dataEnd);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      const bitDepth = data[8]!;
      colorType = data[9]!;
      const interlace = data[12]!;
      if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6) || interlace !== 0) {
        throw new Error(
          `Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}). Expected 8-bit non-interlaced RGB (2) or RGBA (6).`,
        );
      }
    } else if (type === "IDAT") {
      idatParts.push(data);
    } else if (type === "IEND") {
      break;
    }
    offset = dataEnd + 4;
  }

  if (width <= 0 || height <= 0 || idatParts.length === 0) {
    throw new Error("Malformed PNG: missing IHDR or IDAT.");
  }

  const channels: 3 | 4 = colorType === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idatParts));
  const expectedLen = (stride + 1) * height;
  if (raw.length < expectedLen) {
    throw new Error(
      `Inflated PNG scanlines shorter than expected (${raw.length} < ${expectedLen}).`,
    );
  }

  const pixels = new Uint8Array(width * height * channels);

  for (let y = 0; y < height; y += 1) {
    const srcRowStart = y * (stride + 1);
    const filter = raw[srcRowStart]!;
    const src = srcRowStart + 1;
    const dstRowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    switch (filter) {
      case 0:
        pixels.set(raw.subarray(src, src + stride), dstRowStart);
        break;
      case 1:
        for (let x = 0; x < channels; x += 1) {
          pixels[dstRowStart + x] = raw[src + x]!;
        }
        for (let x = channels; x < stride; x += 1) {
          pixels[dstRowStart + x] = (raw[src + x]! + pixels[dstRowStart + x - channels]!) & 0xff;
        }
        break;
      case 2:
        if (y === 0) {
          pixels.set(raw.subarray(src, src + stride), dstRowStart);
        } else {
          for (let x = 0; x < stride; x += 1) {
            pixels[dstRowStart + x] = (raw[src + x]! + pixels[prevRowStart + x]!) & 0xff;
          }
        }
        break;
      case 3:
        if (y === 0) {
          for (let x = 0; x < channels; x += 1) {
            pixels[dstRowStart + x] = raw[src + x]!;
          }
          for (let x = channels; x < stride; x += 1) {
            pixels[dstRowStart + x] =
              (raw[src + x]! + (pixels[dstRowStart + x - channels]! >>> 1)) & 0xff;
          }
        } else {
          for (let x = 0; x < channels; x += 1) {
            pixels[dstRowStart + x] = (raw[src + x]! + (pixels[prevRowStart + x]! >>> 1)) & 0xff;
          }
          for (let x = channels; x < stride; x += 1) {
            pixels[dstRowStart + x] =
              (raw[src + x]! +
                ((pixels[dstRowStart + x - channels]! + pixels[prevRowStart + x]!) >>> 1)) &
              0xff;
          }
        }
        break;
      case 4:
        if (y === 0) {
          for (let x = 0; x < channels; x += 1) {
            pixels[dstRowStart + x] = raw[src + x]!;
          }
          for (let x = channels; x < stride; x += 1) {
            pixels[dstRowStart + x] = (raw[src + x]! + pixels[dstRowStart + x - channels]!) & 0xff;
          }
        } else {
          for (let x = 0; x < channels; x += 1) {
            pixels[dstRowStart + x] = (raw[src + x]! + pixels[prevRowStart + x]!) & 0xff;
          }
          for (let x = channels; x < stride; x += 1) {
            const a = pixels[dstRowStart + x - channels]!;
            const b = pixels[prevRowStart + x]!;
            const c = pixels[prevRowStart + x - channels]!;
            const p = a + b - c;
            const pa = p >= a ? p - a : a - p;
            const pb = p >= b ? p - b : b - p;
            const pc = p >= c ? p - c : c - p;
            const pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            pixels[dstRowStart + x] = (raw[src + x]! + pred) & 0xff;
          }
        }
        break;
      default:
        throw new Error(`Unsupported PNG scanline filter type ${filter}.`);
    }
  }

  return { width, height, colorType: colorType as 2 | 6, channels, pixels };
}

/**
 * Pure-Node deterministic PNG encoder for 8-bit RGB (colorType=2) or RGBA (colorType=6).
 * Uses Sub scanline filter for fast, compact deterministic output.
 */
export function encodePngRgbOrRgba(img: DecodedPngImage): Buffer {
  const { width, height, colorType, channels, pixels } = img;
  const stride = width * channels;
  const raw = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const dstStart = y * (stride + 1);
    const srcStart = y * stride;
    raw[dstStart] = 1; // Sub filter
    const dst = dstStart + 1;
    for (let x = 0; x < channels; x += 1) {
      raw[dst + x] = pixels[srcStart + x]!;
    }
    for (let x = channels; x < stride; x += 1) {
      raw[dst + x] = (pixels[srcStart + x]! - pixels[srcStart + x - channels]!) & 0xff;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const compressed = deflateSync(raw, { level: 6 });

  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", compressed),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) {
    return [0, 0, l];
  }
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rn
      ? (gn - bn) / d + (gn < bn ? 6 : 0)
      : max === gn
        ? (bn - rn) / d + 2
        : (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hueToRgb(p: number, q: number, tInput: number): number {
  let t = tInput;
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function parseHexToRgb(hex: string): [number, number, number] {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

interface StarterTintRule {
  /** Hue band in degrees [0..360] representing the starter's primary brand color */
  minHueDeg: number;
  maxHueDeg: number;
  /** Minimum HSL saturation to distinguish primary accent from white/ivory/silver metallic */
  minSaturation: number;
  /** Maximum lightness threshold so near-white paper stays clean */
  maxLightness: number;
  /** Minimum lightness threshold so pure black stays crisp */
  minLightness: number;
  /** Blend factor toward target saturation (0..1) */
  saturationBlend: number;
}

type PngStarterDefinition = DesignStarterCatalogItemDto & {
  source: "png";
  fileName: string;
  tintRule: StarterTintRule;
};

type SvgStarterDefinition = DesignStarterCatalogItemDto & {
  source: "svg";
  renderSvg: (accentHex: string) => string;
};

type StarterDefinition = PngStarterDefinition | SvgStarterDefinition;

function toCatalogItem(def: StarterDefinition): DesignStarterCatalogItemDto {
  return structuredClone({
    key: def.key,
    name: def.name,
    description: def.description,
    category: def.category,
    kind: def.kind,
    preset: def.preset,
    widthPx: def.widthPx,
    heightPx: def.heightPx,
    transparentBg: def.transparentBg,
    defaultAccentColorHex: def.defaultAccentColorHex,
    supportsBrandTint: def.supportsBrandTint,
    defaultElements: def.defaultElements,
  });
}

function buildLandscapeCertElements(opts: {
  w: number;
  h: number;
  dark?: boolean;
  align?: "left" | "center";
  xOffset?: number;
  headingFont?: "Cinzel" | "NotoSerif" | "NotoSans";
  accentColor: string;
}): DesignOverlayElement[] {
  const dark = opts.dark === true;
  const align = opts.align ?? "center";
  const x = opts.xOffset ?? (align === "left" ? 180 : 180);
  const contentW = align === "left" ? opts.w - x - 180 : opts.w - 360;
  const fgPrimary = dark ? "#f8fafc" : "#0f172a";
  const fgSecondary = dark ? "#cbd5e1" : "#475569";
  const headingColor = dark ? "#facc15" : opts.accentColor;
  const headingFont = opts.headingFont ?? "Cinzel";

  return [
    {
      id: "logo",
      type: "logo",
      x: align === "left" ? x : Math.round((opts.w - 200) / 2),
      y: 112,
      width: 200,
      height: 82,
      objectFit: "contain",
    },
    {
      id: "issuer",
      type: "text",
      binding: "{{issuer_name}}",
      x,
      y: 224,
      width: contentW,
      height: 50,
      fontFamily: headingFont,
      minFontSize: 16,
      maxFontSize: 28,
      fontWeight: 700,
      color: headingColor,
      align,
      direction: "auto",
      maxLines: 1,
    },
    {
      id: "achievement",
      type: "text",
      binding: "{{achievement_name}}",
      x,
      y: 300,
      width: contentW,
      height: 148,
      fontFamily: headingFont === "NotoSans" ? "NotoSans" : "NotoSerif",
      minFontSize: 24,
      maxFontSize: 60,
      fontWeight: 700,
      color: fgPrimary,
      align,
      direction: "auto",
      maxLines: 2,
    },
    {
      id: "recipient",
      type: "text",
      binding: "{{recipient_name}}",
      x,
      y: 488,
      width: contentW,
      height: 126,
      fontFamily: "NotoSerif",
      minFontSize: 24,
      maxFontSize: 62,
      fontWeight: 700,
      color: fgPrimary,
      align,
      direction: "auto",
      maxLines: 2,
    },
    {
      id: "description",
      type: "text",
      binding: "{{achievement_description}}",
      x: align === "left" ? x : x + 60,
      y: 644,
      width: align === "left" ? contentW - 80 : contentW - 120,
      height: 128,
      fontFamily: "NotoSans",
      minFontSize: 16,
      maxFontSize: 26,
      fontWeight: 400,
      color: fgSecondary,
      align,
      direction: "auto",
      maxLines: 3,
    },
    {
      id: "issued-at",
      type: "text",
      binding: "Awarded on {{issued_at}}",
      x,
      y: opts.h - 210,
      width: 520,
      height: 48,
      fontFamily: "NotoSans",
      minFontSize: 14,
      maxFontSize: 22,
      fontWeight: 400,
      color: fgSecondary,
      align: "left",
      direction: "auto",
      maxLines: 1,
      dateFormat: "long",
    },
    {
      id: "qr",
      type: "qr",
      x: opts.w - 310,
      y: opts.h - 280,
      size: 160,
      foregroundColor: "#0f172a",
      backgroundColor: "#ffffff",
    },
  ];
}

function buildPortraitCertElements(opts: {
  accentColor: string;
  headingFont?: "Cinzel" | "NotoSerif" | "NotoSans";
  topOffset?: number;
}): DesignOverlayElement[] {
  const top = opts.topOffset ?? 440;
  const headingFont = opts.headingFont ?? "Cinzel";
  return [
    {
      id: "logo",
      type: "logo",
      x: 495,
      y: top - 110,
      width: 200,
      height: 84,
      objectFit: "contain",
    },
    {
      id: "issuer",
      type: "text",
      binding: "{{issuer_name}}",
      x: 150,
      y: top,
      width: 891,
      height: 52,
      fontFamily: headingFont,
      minFontSize: 16,
      maxFontSize: 28,
      fontWeight: 700,
      color: opts.accentColor,
      align: "center",
      direction: "auto",
      maxLines: 1,
    },
    {
      id: "achievement",
      type: "text",
      binding: "{{achievement_name}}",
      x: 130,
      y: top + 84,
      width: 931,
      height: 170,
      fontFamily: "NotoSerif",
      minFontSize: 24,
      maxFontSize: 58,
      fontWeight: 700,
      color: "#0f172a",
      align: "center",
      direction: "auto",
      maxLines: 3,
    },
    {
      id: "recipient",
      type: "text",
      binding: "{{recipient_name}}",
      x: 130,
      y: top + 300,
      width: 931,
      height: 140,
      fontFamily: "NotoSerif",
      minFontSize: 22,
      maxFontSize: 56,
      fontWeight: 700,
      color: "#1e293b",
      align: "center",
      direction: "auto",
      maxLines: 2,
    },
    {
      id: "description",
      type: "text",
      binding: "{{achievement_description}}",
      x: 165,
      y: top + 476,
      width: 861,
      height: 180,
      fontFamily: "NotoSans",
      minFontSize: 16,
      maxFontSize: 26,
      fontWeight: 400,
      color: "#475569",
      align: "center",
      direction: "auto",
      maxLines: 4,
    },
    {
      id: "issued-at",
      type: "text",
      binding: "Awarded on {{issued_at}}",
      x: 150,
      y: 1360,
      width: 480,
      height: 48,
      fontFamily: "NotoSans",
      minFontSize: 14,
      maxFontSize: 22,
      fontWeight: 400,
      color: "#334155",
      align: "left",
      direction: "auto",
      maxLines: 1,
      dateFormat: "long",
    },
    {
      id: "qr",
      type: "qr",
      x: 865,
      y: 1295,
      size: 160,
      foregroundColor: "#0f172a",
      backgroundColor: "#ffffff",
    },
  ];
}

function buildBadgeElements(fontFamily: "Cinzel" | "NotoSans" = "Cinzel"): DesignOverlayElement[] {
  return [
    { id: "logo", type: "logo", x: 372, y: 290, width: 280, height: 140, objectFit: "contain" },
    {
      id: "badge-title",
      type: "text",
      binding: "{{achievement_name}}",
      x: 242,
      y: 472,
      width: 540,
      height: 185,
      fontFamily,
      minFontSize: 22,
      maxFontSize: 44,
      fontWeight: 700,
      color: "#ffffff",
      align: "center",
      direction: "auto",
      maxLines: 3,
    },
  ];
}

const STARTER_DEFINITIONS: readonly StarterDefinition[] = [
  {
    source: "png",
    key: "cert_classic_academic",
    name: "Classic Academic",
    description:
      "Warm ivory guilloché double border with subtle center rosette and institutional typography.",
    category: "certification",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#31496b",
    supportsBrandTint: true,
    fileName: "cert_classic_academic.png",
    tintRule: {
      minHueDeg: 0,
      maxHueDeg: 360,
      minSaturation: 0.02,
      minLightness: 0.06,
      maxLightness: 0.8,
      saturationBlend: 0.55,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 742, y: 120, width: 200, height: 84, objectFit: "contain" },
      {
        id: "issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 240,
        y: 224,
        width: 1204,
        height: 52,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 28,
        fontWeight: 600,
        color: "#31496b",
        align: "center",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "achievement",
        type: "text",
        binding: "{{achievement_name}}",
        x: 190,
        y: 300,
        width: 1304,
        height: 140,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 62,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "recipient",
        type: "text",
        binding: "{{recipient_name}}",
        x: 190,
        y: 486,
        width: 1304,
        height: 130,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 56,
        fontWeight: 700,
        color: "#1e293b",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "description",
        type: "text",
        binding: "{{achievement_description}}",
        x: 260,
        y: 646,
        width: 1164,
        height: 132,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 26,
        fontWeight: 400,
        color: "#475569",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
      {
        id: "issued-at",
        type: "text",
        binding: "Issued {{issued_at}}",
        dateFormat: "long",
        x: 185,
        y: 945,
        width: 480,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 14,
        maxFontSize: 22,
        fontWeight: 500,
        color: "#334155",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "qr",
        type: "qr",
        x: 1345,
        y: 880,
        size: 162,
        foregroundColor: "#0f172a",
        backgroundColor: "#ffffff",
      },
    ],
  },
  {
    source: "png",
    key: "cert_modern_minimal",
    name: "Modern Minimal",
    description:
      "Crisp Swiss-inspired white canvas with a brand-tinted architectural geometric left ribbon.",
    category: "course",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#274472",
    supportsBrandTint: true,
    fileName: "cert_modern_minimal.png",
    tintRule: {
      minHueDeg: 190,
      maxHueDeg: 255,
      minSaturation: 0.12,
      minLightness: 0.08,
      maxLightness: 0.94,
      saturationBlend: 0.85,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 370, y: 120, width: 220, height: 84, objectFit: "contain" },
      {
        id: "issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 370,
        y: 230,
        width: 1120,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 28,
        fontWeight: 600,
        color: "#274472",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "achievement",
        type: "text",
        binding: "{{achievement_name}}",
        x: 370,
        y: 300,
        width: 1140,
        height: 150,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 60,
        fontWeight: 700,
        color: "#0f172a",
        align: "left",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "recipient",
        type: "text",
        binding: "{{recipient_name}}",
        x: 370,
        y: 500,
        width: 1140,
        height: 120,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 54,
        fontWeight: 700,
        color: "#1e293b",
        align: "left",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "description",
        type: "text",
        binding: "{{achievement_description}}",
        x: 370,
        y: 650,
        width: 1080,
        height: 140,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 26,
        fontWeight: 400,
        color: "#475569",
        align: "left",
        direction: "auto",
        maxLines: 3,
      },
      {
        id: "issued-at",
        type: "text",
        binding: "Issued {{issued_at}}",
        dateFormat: "long",
        x: 370,
        y: 960,
        width: 500,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 14,
        maxFontSize: 22,
        fontWeight: 500,
        color: "#334155",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "qr",
        type: "qr",
        x: 1380,
        y: 900,
        size: 160,
        foregroundColor: "#0f172a",
        backgroundColor: "#ffffff",
      },
    ],
  },
  {
    source: "png",
    key: "cert_executive_dark",
    name: "Executive Dark",
    description:
      "Deep obsidian matte finish framed with brushed satin champagne-gold art-deco hairlines.",
    category: "award",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#14213d",
    supportsBrandTint: true,
    fileName: "cert_executive_dark.png",
    tintRule: {
      minHueDeg: 185,
      maxHueDeg: 255,
      minSaturation: 0.1,
      minLightness: 0.03,
      maxLightness: 0.45,
      saturationBlend: 0.45,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 742, y: 120, width: 200, height: 84, objectFit: "contain" },
      {
        id: "issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 240,
        y: 230,
        width: 1204,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 28,
        fontWeight: 600,
        color: "#e2c275",
        align: "center",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "achievement",
        type: "text",
        binding: "{{achievement_name}}",
        x: 190,
        y: 305,
        width: 1304,
        height: 145,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 62,
        fontWeight: 700,
        color: "#f8fafc",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "recipient",
        type: "text",
        binding: "{{recipient_name}}",
        x: 190,
        y: 495,
        width: 1304,
        height: 125,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 56,
        fontWeight: 700,
        color: "#ffffff",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "description",
        type: "text",
        binding: "{{achievement_description}}",
        x: 260,
        y: 650,
        width: 1164,
        height: 132,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 26,
        fontWeight: 400,
        color: "#cbd5e1",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
      {
        id: "issued-at",
        type: "text",
        binding: "Issued {{issued_at}}",
        dateFormat: "long",
        x: 185,
        y: 950,
        width: 480,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 14,
        maxFontSize: 22,
        fontWeight: 500,
        color: "#cbd5e1",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "qr",
        type: "qr",
        x: 1350,
        y: 890,
        size: 160,
        foregroundColor: "#0f172a",
        backgroundColor: "#ffffff",
      },
    ],
  },
  {
    source: "png",
    key: "cert_portrait_diploma",
    name: "Portrait Diploma",
    description:
      "Formal vertical A4 archival diploma with geometric crest ornament and refined border.",
    category: "certification",
    kind: "CERTIFICATE",
    preset: "A4_PORTRAIT",
    widthPx: 1191,
    heightPx: 1684,
    transparentBg: false,
    defaultAccentColorHex: "#1e293b",
    supportsBrandTint: true,
    fileName: "cert_portrait_diploma.png",
    tintRule: {
      minHueDeg: 0,
      maxHueDeg: 360,
      minSaturation: 0.02,
      minLightness: 0.06,
      maxLightness: 0.8,
      saturationBlend: 0.55,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 495, y: 340, width: 200, height: 84, objectFit: "contain" },
      {
        id: "issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 160,
        y: 450,
        width: 871,
        height: 52,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 28,
        fontWeight: 600,
        color: "#334155",
        align: "center",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "achievement",
        type: "text",
        binding: "{{achievement_name}}",
        x: 140,
        y: 540,
        width: 911,
        height: 170,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 58,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
      {
        id: "recipient",
        type: "text",
        binding: "{{recipient_name}}",
        x: 140,
        y: 780,
        width: 911,
        height: 140,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 54,
        fontWeight: 700,
        color: "#1e293b",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "description",
        type: "text",
        binding: "{{achievement_description}}",
        x: 175,
        y: 960,
        width: 841,
        height: 180,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 26,
        fontWeight: 400,
        color: "#475569",
        align: "center",
        direction: "auto",
        maxLines: 4,
      },
      {
        id: "issued-at",
        type: "text",
        binding: "Issued {{issued_at}}",
        dateFormat: "long",
        x: 160,
        y: 1320,
        width: 440,
        height: 48,
        fontFamily: "NotoSans",
        minFontSize: 14,
        maxFontSize: 22,
        fontWeight: 500,
        color: "#334155",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "qr",
        type: "qr",
        x: 865,
        y: 1255,
        size: 160,
        foregroundColor: "#0f172a",
        backgroundColor: "#ffffff",
      },
    ],
  },
  {
    source: "png",
    key: "badge_tech_hex",
    name: "Tech Hexagon",
    description:
      "Transparent metallic platinum hexagon with a brand-tinted inner chamfered emblem face.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#1d2d4e",
    supportsBrandTint: true,
    fileName: "badge_tech_hex.png",
    tintRule: {
      minHueDeg: 195,
      maxHueDeg: 255,
      minSaturation: 0.18,
      minLightness: 0.04,
      maxLightness: 0.65,
      saturationBlend: 0.8,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 352, y: 312, width: 320, height: 180, objectFit: "contain" },
      {
        id: "badge-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: 262,
        y: 520,
        width: 500,
        height: 150,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 44,
        fontWeight: 700,
        color: "#f8fafc",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
    ],
  },
  {
    source: "png",
    key: "badge_academic_seal",
    name: "Academic Seal",
    description:
      "Transparent rosette certification seal with champagne-gold laurels and brand-tinted rim.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#1c3159",
    supportsBrandTint: true,
    fileName: "badge_academic_seal.png",
    tintRule: {
      minHueDeg: 195,
      maxHueDeg: 255,
      minSaturation: 0.22,
      minLightness: 0.05,
      maxLightness: 0.65,
      saturationBlend: 0.85,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 382, y: 318, width: 260, height: 140, objectFit: "contain" },
      {
        id: "badge-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: 292,
        y: 482,
        width: 440,
        height: 160,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 42,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
    ],
  },
  {
    source: "png",
    key: "badge_crest_shield",
    name: "Crest Shield",
    description: "Transparent beveled platinum heraldic shield with a brand-tinted matte face.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#24306e",
    supportsBrandTint: true,
    fileName: "badge_crest_shield.png",
    tintRule: {
      minHueDeg: 205,
      maxHueDeg: 265,
      minSaturation: 0.22,
      minLightness: 0.05,
      maxLightness: 0.65,
      saturationBlend: 0.85,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 372, y: 292, width: 280, height: 150, objectFit: "contain" },
      {
        id: "badge-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: 292,
        y: 470,
        width: 440,
        height: 165,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 42,
        fontWeight: 700,
        color: "#ffffff",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
    ],
  },
  {
    source: "png",
    key: "badge_ribbon_medallion",
    name: "Ribbon Medallion",
    description:
      "Transparent award medallion with satin gold bezel and brand-tinted ring and forked ribbons.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#0f5c56",
    supportsBrandTint: true,
    fileName: "badge_ribbon_medallion.png",
    tintRule: {
      minHueDeg: 145,
      maxHueDeg: 215,
      minSaturation: 0.22,
      minLightness: 0.05,
      maxLightness: 0.65,
      saturationBlend: 0.85,
    },
    defaultElements: [
      { id: "logo", type: "logo", x: 392, y: 270, width: 240, height: 120, objectFit: "contain" },
      {
        id: "badge-title",
        type: "text",
        binding: "{{achievement_name}}",
        x: 322,
        y: 410,
        width: 380,
        height: 145,
        fontFamily: "NotoSans",
        minFontSize: 20,
        maxFontSize: 38,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
    ],
  },
  // 16 Programmatic Parametric SVG Starters (F044 §4.3)
  {
    source: "svg",
    key: "cert_course_swiss_grid",
    name: "Course Swiss Grid",
    description:
      "Structured Swiss editorial grid with bold vertical brand pillar and crisp dividers.",
    category: "course",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#2563eb",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_course_swiss_grid,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      align: "left",
      xOffset: 200,
      headingFont: "NotoSans",
      accentColor: "#2563eb",
    }),
  },
  {
    source: "svg",
    key: "cert_course_ribbon_header",
    name: "Course Ribbon Header",
    description:
      "US Letter course completion certificate crowned with a full-width brand banner and star seal.",
    category: "course",
    kind: "CERTIFICATE",
    preset: "LETTER_LANDSCAPE",
    widthPx: 1584,
    heightPx: 1224,
    transparentBg: false,
    defaultAccentColorHex: "#0d9488",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_course_ribbon_header,
    defaultElements: buildLandscapeCertElements({
      w: 1584,
      h: 1224,
      headingFont: "NotoSans",
      accentColor: "#0d9488",
    }),
  },
  {
    source: "svg",
    key: "cert_certification_guilloche",
    name: "Certification Guilloché",
    description:
      "Warm ivory executive certification featuring delicate flowing guilloché waves and fine borders.",
    category: "certification",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#4338ca",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_certification_guilloche,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      headingFont: "Cinzel",
      accentColor: "#4338ca",
    }),
  },
  {
    source: "svg",
    key: "cert_certification_letter_formal",
    name: "Formal US Letter",
    description:
      "Traditional US Letter institutional certification framed with triple mitered borders.",
    category: "certification",
    kind: "CERTIFICATE",
    preset: "LETTER_LANDSCAPE",
    widthPx: 1584,
    heightPx: 1224,
    transparentBg: false,
    defaultAccentColorHex: "#1d4ed8",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_certification_letter_formal,
    defaultElements: buildLandscapeCertElements({
      w: 1584,
      h: 1224,
      headingFont: "Cinzel",
      accentColor: "#1d4ed8",
    }),
  },
  {
    source: "svg",
    key: "cert_certification_obsidian_gold",
    name: "Obsidian Gold",
    description:
      "Dark charcoal prestige certification with geometric corner accents and luminous typography.",
    category: "certification",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#ca8a04",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_certification_obsidian_gold,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      dark: true,
      headingFont: "Cinzel",
      accentColor: "#ca8a04",
    }),
  },
  {
    source: "svg",
    key: "cert_workshop_geometric_band",
    name: "Workshop Geometric",
    description:
      "Dynamic diagonal color band built for technical bootcamps, labs, and hands-on workshops.",
    category: "workshop",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#7c3aed",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_workshop_geometric_band,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      align: "left",
      xOffset: 380,
      headingFont: "NotoSans",
      accentColor: "#7c3aed",
    }),
  },
  {
    source: "svg",
    key: "cert_workshop_studio_clean",
    name: "Workshop Studio Clean",
    description:
      "Clean rounded US Letter workshop card with crisp studio framing and spacious typography.",
    category: "workshop",
    kind: "CERTIFICATE",
    preset: "LETTER_LANDSCAPE",
    widthPx: 1584,
    heightPx: 1224,
    transparentBg: false,
    defaultAccentColorHex: "#0284c7",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_workshop_studio_clean,
    defaultElements: buildLandscapeCertElements({
      w: 1584,
      h: 1224,
      headingFont: "NotoSans",
      accentColor: "#0284c7",
    }),
  },
  {
    source: "svg",
    key: "cert_webinar_gradient_frame",
    name: "Webinar Frame",
    description:
      "Modern gradient outer border tailored for live webinars, masterclasses, and online talks.",
    category: "webinar",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#4f46e5",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_webinar_gradient_frame,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      headingFont: "NotoSans",
      accentColor: "#4f46e5",
    }),
  },
  {
    source: "svg",
    key: "cert_webinar_spotlight_dark",
    name: "Webinar Spotlight Dark",
    description: "Dark stage-spotlight canvas designed for virtual summits and developer keynotes.",
    category: "webinar",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#0ea5e9",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_webinar_spotlight_dark,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      dark: true,
      headingFont: "NotoSans",
      accentColor: "#0ea5e9",
    }),
  },
  {
    source: "svg",
    key: "cert_award_laurel_crest",
    name: "Award Laurel Portrait",
    description: "Vertical A4 honors recognition award with stylized laurel medallion crest.",
    category: "award",
    kind: "CERTIFICATE",
    preset: "A4_PORTRAIT",
    widthPx: 1191,
    heightPx: 1684,
    transparentBg: false,
    defaultAccentColorHex: "#b45309",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_award_laurel_crest,
    defaultElements: buildPortraitCertElements({
      accentColor: "#b45309",
      headingFont: "Cinzel",
      topOffset: 490,
    }),
  },
  {
    source: "svg",
    key: "cert_event_summit_modern",
    name: "Event Summit Modern",
    description:
      "Contemporary faceted summit pass and participation certificate with crisp header bar.",
    category: "event",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    widthPx: 1684,
    heightPx: 1191,
    transparentBg: false,
    defaultAccentColorHex: "#059669",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_event_summit_modern,
    defaultElements: buildLandscapeCertElements({
      w: 1684,
      h: 1191,
      headingFont: "NotoSans",
      accentColor: "#059669",
    }),
  },
  {
    source: "svg",
    key: "cert_event_conference_portrait",
    name: "Conference Portrait",
    description: "Vertical A4 conference credential with bold hero banner and elevated card body.",
    category: "event",
    kind: "CERTIFICATE",
    preset: "A4_PORTRAIT",
    widthPx: 1191,
    heightPx: 1684,
    transparentBg: false,
    defaultAccentColorHex: "#3730a3",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.cert_event_conference_portrait,
    defaultElements: buildPortraitCertElements({
      accentColor: "#3730a3",
      headingFont: "NotoSans",
      topOffset: 420,
    }),
  },
  {
    source: "svg",
    key: "badge_course_laurel",
    name: "Course Laurel Badge",
    description: "Transparent circular course emblem with stitched inner track and crown star.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#2563eb",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.badge_course_laurel,
    defaultElements: buildBadgeElements("Cinzel"),
  },
  {
    source: "svg",
    key: "badge_workshop_diamond",
    name: "Workshop Diamond",
    description: "Transparent faceted diamond emblem for hands-on technical workshops and labs.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#7c3aed",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.badge_workshop_diamond,
    defaultElements: buildBadgeElements("NotoSans"),
  },
  {
    source: "svg",
    key: "badge_award_starburst",
    name: "Award Starburst",
    description:
      "Transparent 24-point fluted honors seal designed for distinction and top-performer badges.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#b45309",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.badge_award_starburst,
    defaultElements: buildBadgeElements("Cinzel"),
  },
  {
    source: "svg",
    key: "badge_event_octagon",
    name: "Event Octagon",
    description:
      "Transparent geometric octagon badge crafted for conferences, speakers, and community events.",
    category: "badge",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    widthPx: 1024,
    heightPx: 1024,
    transparentBg: true,
    defaultAccentColorHex: "#059669",
    supportsBrandTint: true,
    renderSvg: PROGRAMMATIC_STARTER_SVG_GENERATORS.badge_event_octagon,
    defaultElements: buildBadgeElements("NotoSans"),
  },
];

const STARTER_MAP = new Map<DesignStarterKey, StarterDefinition>(
  STARTER_DEFINITIONS.map((def) => [def.key, def]),
);

function resolveStartersDirectory(): string {
  const fromModule = fileURLToPath(new URL("../assets/starters", import.meta.url));
  if (existsSync(fromModule)) {
    return fromModule;
  }
  const srcFallback = fileURLToPath(new URL("../../src/assets/starters", import.meta.url));
  if (existsSync(srcFallback)) {
    return srcFallback;
  }
  return fromModule;
}

@Injectable()
export class StarterAssetService {
  private readonly startersDir = resolveStartersDirectory();
  private readonly rawCache = new Map<DesignStarterKey, Buffer>();
  private readonly tintedCache = new Map<string, Buffer>();
  private readonly playgroundTintedCache = new Map<string, Buffer>();
  private readonly thumbnailCache = new Map<string, Buffer>();
  private readonly bgDataUriCache = new Map<string, string>();
  private readonly playgroundBgDataUriCache = new Map<string, string>();
  private readonly asyncPreviewCache = new Map<
    string,
    { body: Buffer; contentType: string; etag: string }
  >();
  private readonly playgroundAsyncPreviewCache = new Map<
    string,
    { body: Buffer; contentType: string; etag: string }
  >();
  private readonly inflightPreviews = new Map<
    string,
    Promise<{ body: Buffer; contentType: string; etag: string }>
  >();
  private static readonly MAX_PLAYGROUND_TINT_CACHE_ENTRIES = 32;

  getTintCacheSizes(): { tenant: number; playground: number } {
    return {
      tenant: this.tintedCache.size,
      playground: this.playgroundTintedCache.size,
    };
  }

  listCatalog(): DesignStarterCatalogItemDto[] {
    return STARTER_DEFINITIONS.map((def) => toCatalogItem(def));
  }

  getStarterDefinition(key: string): DesignStarterCatalogItemDto | null {
    const def = STARTER_MAP.get(key as DesignStarterKey);
    if (!def) {
      return null;
    }
    return toCatalogItem(def);
  }

  assertValidStarterKey(key: string): DesignStarterKey {
    if (!STARTER_MAP.has(key as DesignStarterKey)) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }
    return key as DesignStarterKey;
  }

  resolveEffectiveTintHex(input: {
    tintMode?: DesignTintModeValue | null;
    accentColorHex?: string | null;
    orgBrandPrimaryColor?: string | null;
  }): string | null {
    const mode: DesignTintModeValue = input.tintMode ?? "ORG_BRAND";
    if (mode === "ORIGINAL") {
      return null;
    }
    if (mode === "CUSTOM") {
      const candidate = input.accentColorHex?.trim() ?? "";
      return BRAND_HEX_COLOR_REGEX.test(candidate) ? candidate.toLowerCase() : null;
    }
    const orgHex = input.orgBrandPrimaryColor?.trim() ?? "";
    return BRAND_HEX_COLOR_REGEX.test(orgHex) ? orgHex.toLowerCase() : null;
  }

  loadRawStarterPng(key: DesignStarterKey): Buffer {
    const cached = this.rawCache.get(key);
    if (cached) {
      return cached;
    }
    const def = STARTER_MAP.get(key);
    if (!def) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }
    const buf =
      def.source === "png"
        ? readFileSync(path.join(this.startersDir, def.fileName))
        : Buffer.from(
            new Resvg(def.renderSvg(def.defaultAccentColorHex), {
              fitTo: { mode: "width", value: def.widthPx },
              font: { loadSystemFonts: false },
            })
              .render()
              .asPng(),
          );
    this.rawCache.set(key, buf);
    return buf;
  }

  /**
   * Loads a starter PNG and applies deterministic brand tinting (selective HSL
   * recoloring for legacy PNG starters; direct SVG parametric re-rendering for
   * programmatic SVG starters). Cached up to 192 entries for tenants and
   * isolated up to 32 entries for unauthenticated playground previews (F037, F044).
   */
  getStarterPngBuffer(
    key: DesignStarterKey,
    options?: {
      tintMode?: DesignTintModeValue | null;
      accentColorHex?: string | null;
      orgBrandPrimaryColor?: string | null;
      usePlaygroundCache?: boolean;
    },
  ): Buffer {
    const def = STARTER_MAP.get(key);
    if (!def) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }

    const effectiveHex = this.resolveEffectiveTintHex(options ?? {});
    if (!effectiveHex || !def.supportsBrandTint) {
      return this.loadRawStarterPng(key);
    }

    const targetCache = options?.usePlaygroundCache ? this.playgroundTintedCache : this.tintedCache;
    const maxEntries = options?.usePlaygroundCache
      ? StarterAssetService.MAX_PLAYGROUND_TINT_CACHE_ENTRIES
      : MAX_TINT_CACHE_ENTRIES;

    const cacheKey = `${key}:${effectiveHex}`;
    const cached = targetCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const tinted =
      def.source === "svg"
        ? Buffer.from(
            new Resvg(def.renderSvg(effectiveHex), {
              fitTo: { mode: "width", value: def.widthPx },
              font: { loadSystemFonts: false },
            })
              .render()
              .asPng(),
          )
        : this.applySelectiveTint(this.loadRawStarterPng(key), effectiveHex, def.tintRule);

    if (targetCache.size >= maxEntries) {
      const oldestKey = targetCache.keys().next().value;
      if (oldestKey !== undefined) {
        targetCache.delete(oldestKey);
      }
    }
    targetCache.set(cacheKey, tinted);
    return tinted;
  }

  /**
   * Returns a bounded 480px PNG thumbnail for programmatic SVG starters (cached
   * up to 64 entries) and falls back to getStarterPngBuffer for legacy PNG starters
   * so gallery views never rasterize 24 full-resolution 1684px canvases concurrently (F044 §4.3).
   */
  getStarterThumbnailPngBuffer(
    key: DesignStarterKey,
    options?: {
      tintMode?: DesignTintModeValue | null;
      accentColorHex?: string | null;
      orgBrandPrimaryColor?: string | null;
      usePlaygroundCache?: boolean;
    },
  ): Buffer {
    const def = STARTER_MAP.get(key);
    if (!def) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }

    if (def.source === "png") {
      return this.getStarterPngBuffer(key, options);
    }

    const effectiveHex = this.resolveEffectiveTintHex(options ?? {});
    const targetHex =
      effectiveHex && def.supportsBrandTint ? effectiveHex : def.defaultAccentColorHex;
    const cacheKey = `${key}:${targetHex.toLowerCase()}`;
    const cached = this.thumbnailCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const rendered = Buffer.from(
      new Resvg(def.renderSvg(targetHex), {
        fitTo: { mode: "width", value: Math.min(def.widthPx, THUMBNAIL_WIDTH_PX) },
        font: { loadSystemFonts: false },
      })
        .render()
        .asPng(),
    );

    if (this.thumbnailCache.size >= MAX_THUMBNAIL_CACHE_ENTRIES) {
      const oldestKey = this.thumbnailCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.thumbnailCache.delete(oldestKey);
      }
    }
    this.thumbnailCache.set(cacheKey, rendered);
    return rendered;
  }

  private setLruCacheEntry<V>(
    cache: Map<string, V>,
    cacheKey: string,
    value: V,
    maxEntries: number,
  ): void {
    if (cache.has(cacheKey)) {
      cache.delete(cacheKey);
    } else if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(cacheKey, value);
  }

  /**
   * Returns an optimized background data URI for Satori SVG composition:
   * - Programmatic vector starters embed pure vector SVG directly (zero rasterization).
   * - Legacy raster certificate backgrounds embed high-quality mozjpeg JPEG.
   * - Legacy transparent badges embed palette-optimized PNG preserving full alpha.
   */
  async getStarterBackgroundDataUri(
    key: DesignStarterKey,
    options?: {
      tintMode?: DesignTintModeValue | null;
      accentColorHex?: string | null;
      orgBrandPrimaryColor?: string | null;
      usePlaygroundCache?: boolean;
    },
  ): Promise<string> {
    const def = STARTER_MAP.get(key);
    if (!def) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }

    const effectiveHex = this.resolveEffectiveTintHex(options ?? {});
    const svgTargetHex = (
      effectiveHex && def.supportsBrandTint ? effectiveHex : def.defaultAccentColorHex
    ).toLowerCase();
    const tintKey =
      def.source === "svg"
        ? svgTargetHex
        : effectiveHex && def.supportsBrandTint
          ? effectiveHex.toLowerCase()
          : "original";

    const targetCache = options?.usePlaygroundCache
      ? this.playgroundBgDataUriCache
      : this.bgDataUriCache;
    const maxEntries = options?.usePlaygroundCache
      ? MAX_PLAYGROUND_BG_DATA_URI_CACHE_ENTRIES
      : MAX_BG_DATA_URI_CACHE_ENTRIES;
    const cacheKey = `${key}:${tintKey}`;
    const cached = targetCache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      targetCache.delete(cacheKey);
      targetCache.set(cacheKey, cached);
      return cached;
    }

    let dataUri: string;
    if (def.source === "svg") {
      const svgMarkup = def.renderSvg(svgTargetHex);
      dataUri = `data:image/svg+xml;base64,${Buffer.from(svgMarkup, "utf8").toString("base64")}`;
    } else {
      const pngBuf = this.getStarterPngBuffer(key, options);
      if (def.kind === "CERTIFICATE" && !def.transparentBg) {
        const jpgBuf = await sharp(pngBuf)
          .flatten({ background: "#ffffff" })
          .jpeg({ quality: 88, mozjpeg: true })
          .toBuffer();
        dataUri = `data:image/jpeg;base64,${jpgBuf.toString("base64")}`;
      } else {
        const optPng = await sharp(pngBuf)
          .png({ palette: true, quality: 92, compressionLevel: 9, effort: 4 })
          .toBuffer();
        dataUri = `data:image/png;base64,${optPng.toString("base64")}`;
      }
    }

    this.setLruCacheEntry(targetCache, cacheKey, dataUri, maxEntries);
    return dataUri;
  }

  /**
   * Async, sharp-optimized, LRU-cached & inflight-deduplicated starter preview/thumbnail generator.
   * Downscales legacy PNG starters to <=480px when thumb=true and supports WebP negotiation.
   */
  async getStarterPreviewAsset(
    key: DesignStarterKey,
    options?: {
      tintMode?: DesignTintModeValue | null;
      accentColorHex?: string | null;
      orgBrandPrimaryColor?: string | null;
      thumb?: boolean;
      preferWebp?: boolean;
      usePlaygroundCache?: boolean;
    },
  ): Promise<{ body: Buffer; contentType: string; etag: string }> {
    const def = STARTER_MAP.get(key);
    if (!def) {
      throw new NotFoundException(`Unknown starter design key "${key}".`);
    }

    const thumb = options?.thumb === true;
    const preferWebp = options?.preferWebp === true;
    const effectiveHex = this.resolveEffectiveTintHex(options ?? {});
    const svgTargetHex = (
      effectiveHex && def.supportsBrandTint ? effectiveHex : def.defaultAccentColorHex
    ).toLowerCase();
    const tintKey =
      def.source === "svg"
        ? svgTargetHex
        : effectiveHex && def.supportsBrandTint
          ? effectiveHex.toLowerCase()
          : "original";

    const targetCache = options?.usePlaygroundCache
      ? this.playgroundAsyncPreviewCache
      : this.asyncPreviewCache;
    const maxEntries = options?.usePlaygroundCache
      ? MAX_PLAYGROUND_ASYNC_PREVIEW_CACHE_ENTRIES
      : MAX_ASYNC_PREVIEW_CACHE_ENTRIES;
    const cacheKey = `${key}:${tintKey}:${thumb ? "thumb" : "full"}:${preferWebp ? "webp" : "png"}`;

    const cached = targetCache.get(cacheKey);
    if (cached) {
      targetCache.delete(cacheKey);
      targetCache.set(cacheKey, cached);
      return cached;
    }

    const inflightKey = `${options?.usePlaygroundCache ? "pg" : "org"}:${cacheKey}`;
    const existingInflight = this.inflightPreviews.get(inflightKey);
    if (existingInflight) {
      return existingInflight;
    }

    const promise = (async () => {
      let sourcePng: Buffer;
      if (def.source === "svg") {
        const targetWidth = thumb ? Math.min(def.widthPx, THUMBNAIL_WIDTH_PX) : def.widthPx;
        const rendered = await renderAsync(def.renderSvg(svgTargetHex), {
          fitTo: { mode: "width", value: targetWidth },
          font: { loadSystemFonts: false },
        });
        sourcePng = Buffer.from(rendered.asPng());
      } else {
        sourcePng = this.getStarterPngBuffer(key, options);
      }

      let pipeline = sharp(sourcePng);
      if (thumb && def.source === "png") {
        pipeline = pipeline.resize({ width: THUMBNAIL_WIDTH_PX, withoutEnlargement: true });
      }
      if (!def.transparentBg && !preferWebp) {
        pipeline = pipeline.flatten({ background: "#ffffff" });
      }

      const body = preferWebp
        ? await pipeline.webp({ quality: thumb ? 80 : 84 }).toBuffer()
        : await pipeline
            .png({ palette: true, quality: thumb ? 90 : 92, compressionLevel: 9, effort: 4 })
            .toBuffer();
      const contentType = preferWebp ? "image/webp" : "image/png";
      const etag = `W/"st-${createHash("sha256").update(body).digest("hex").slice(0, 16)}"`;
      const asset = { body, contentType, etag };

      this.setLruCacheEntry(targetCache, cacheKey, asset, maxEntries);
      return asset;
    })();

    this.inflightPreviews.set(inflightKey, promise);
    try {
      return await promise;
    } finally {
      this.inflightPreviews.delete(inflightKey);
    }
  }

  private applySelectiveTint(pngBuffer: Buffer, targetHex: string, rule: StarterTintRule): Buffer {
    const decoded = decodePngRgbOrRgba(pngBuffer);
    const [tr, tg, tb] = parseHexToRgb(targetHex);
    const [targetH, targetS] = rgbToHsl(tr, tg, tb);

    const outPixels = new Uint8Array(decoded.pixels.length);
    outPixels.set(decoded.pixels);

    const minHueDeg = rule.minHueDeg;
    const maxHueDeg = rule.maxHueDeg;
    const minSaturation = rule.minSaturation;
    const minLightness = rule.minLightness;
    const maxLightness = rule.maxLightness;
    const satBlend = rule.saturationBlend;
    const keepSat = 1 - satBlend;
    const targetHNorm = (((targetH % 360) + 360) % 360) / 360;

    const step = decoded.channels;
    for (let i = 0; i < outPixels.length; i += step) {
      if (step === 4 && outPixels[i + 3] === 0) {
        continue;
      }
      const r = outPixels[i]!;
      const g = outPixels[i + 1]!;
      const b = outPixels[i + 2]!;
      if (r === g && g === b && minSaturation > 0) {
        continue;
      }
      const rn = r / 255;
      const gn = g / 255;
      const bn = b / 255;
      const max = rn > gn ? (rn > bn ? rn : bn) : gn > bn ? gn : bn;
      const min = rn < gn ? (rn < bn ? rn : bn) : gn < bn ? gn : bn;
      const l = (max + min) * 0.5;
      if (l < minLightness || l > maxLightness) {
        continue;
      }
      let h = 0;
      let s = 0;
      if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        if (s < minSaturation) {
          continue;
        }
        h =
          (max === rn
            ? (gn - bn) / d + (gn < bn ? 6 : 0)
            : max === gn
              ? (bn - rn) / d + 2
              : (rn - gn) / d + 4) * 60;
      } else if (minSaturation > 0) {
        continue;
      }

      if (h >= minHueDeg && h <= maxHueDeg && s >= minSaturation) {
        const nextS = Math.min(1, s * keepSat + targetS * satBlend);
        if (nextS === 0) {
          const v = Math.round(l * 255);
          outPixels[i] = v;
          outPixels[i + 1] = v;
          outPixels[i + 2] = v;
        } else {
          const q = l < 0.5 ? l * (1 + nextS) : l + nextS - l * nextS;
          const p = 2 * l - q;
          outPixels[i] = Math.round(hueToRgb(p, q, targetHNorm + 1 / 3) * 255);
          outPixels[i + 1] = Math.round(hueToRgb(p, q, targetHNorm) * 255);
          outPixels[i + 2] = Math.round(hueToRgb(p, q, targetHNorm - 1 / 3) * 255);
        }
      }
    }

    return encodePngRgbOrRgba({
      ...decoded,
      pixels: outPixels,
    });
  }
}
