import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync, inflateSync } from "node:zlib";
import { Injectable, NotFoundException } from "@nestjs/common";
import {
  BRAND_HEX_COLOR_REGEX,
  type DesignStarterCatalogItemDto,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/helpers";

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_TINT_CACHE_ENTRIES = 64;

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

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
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
    const dstRowStart = y * stride;
    const prevRowStart = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const val = raw[srcRowStart + 1 + x]!;
      const left = x >= channels ? pixels[dstRowStart + x - channels]! : 0;
      const up = y > 0 ? pixels[prevRowStart + x]! : 0;
      const upLeft = y > 0 && x >= channels ? pixels[prevRowStart + x - channels]! : 0;

      let recon: number;
      switch (filter) {
        case 0:
          recon = val;
          break;
        case 1:
          recon = (val + left) & 0xff;
          break;
        case 2:
          recon = (val + up) & 0xff;
          break;
        case 3:
          recon = (val + ((left + up) >>> 1)) & 0xff;
          break;
        case 4:
          recon = (val + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter type ${filter}.`);
      }
      pixels[dstRowStart + x] = recon;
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
    for (let x = 0; x < stride; x += 1) {
      const cur = pixels[srcStart + x]!;
      const left = x >= channels ? pixels[srcStart + x - channels]! : 0;
      raw[dstStart + 1 + x] = (cur - left) & 0xff;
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

function hslToRgb(hDeg: number, s: number, l: number): [number, number, number] {
  const h = (((hDeg % 360) + 360) % 360) / 360;
  if (s === 0) {
    const v = Math.round(l * 255);
    return [v, v, v];
  }
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return [
    Math.round(hueToRgb(p, q, h + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, h) * 255),
    Math.round(hueToRgb(p, q, h - 1 / 3) * 255),
  ];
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

interface StarterDefinition extends DesignStarterCatalogItemDto {
  fileName: string;
  tintRule: StarterTintRule;
}

const STARTER_DEFINITIONS: readonly StarterDefinition[] = [
  {
    key: "cert_classic_academic",
    name: "Classic Academic",
    description:
      "Warm ivory guilloché double border with subtle center rosette and institutional typography.",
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
    key: "cert_modern_minimal",
    name: "Modern Minimal",
    description:
      "Crisp Swiss-inspired white canvas with a brand-tinted architectural geometric left ribbon.",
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
    key: "cert_executive_dark",
    name: "Executive Dark",
    description:
      "Deep obsidian matte finish framed with brushed satin champagne-gold art-deco hairlines.",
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
    key: "cert_portrait_diploma",
    name: "Portrait Diploma",
    description:
      "Formal vertical A4 archival diploma with geometric crest ornament and refined border.",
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
    key: "badge_tech_hex",
    name: "Tech Hexagon",
    description:
      "Transparent metallic platinum hexagon with a brand-tinted inner chamfered emblem face.",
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
    key: "badge_academic_seal",
    name: "Academic Seal",
    description:
      "Transparent rosette certification seal with champagne-gold laurels and brand-tinted rim.",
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
    key: "badge_crest_shield",
    name: "Crest Shield",
    description: "Transparent beveled platinum heraldic shield with a brand-tinted matte face.",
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
    key: "badge_ribbon_medallion",
    name: "Ribbon Medallion",
    description:
      "Transparent award medallion with satin gold bezel and brand-tinted ring and forked ribbons.",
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
  private static readonly MAX_PLAYGROUND_TINT_CACHE_ENTRIES = 32;

  getTintCacheSizes(): { tenant: number; playground: number } {
    return {
      tenant: this.tintedCache.size,
      playground: this.playgroundTintedCache.size,
    };
  }

  listCatalog(): DesignStarterCatalogItemDto[] {
    return STARTER_DEFINITIONS.map(({ fileName: _fileName, tintRule: _tintRule, ...item }) =>
      structuredClone(item),
    );
  }

  getStarterDefinition(key: string): DesignStarterCatalogItemDto | null {
    const def = STARTER_MAP.get(key as DesignStarterKey);
    if (!def) {
      return null;
    }
    const { fileName: _fileName, tintRule: _tintRule, ...item } = def;
    return structuredClone(item);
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
    const fullPath = path.join(this.startersDir, def.fileName);
    const buf = readFileSync(fullPath);
    this.rawCache.set(key, buf);
    return buf;
  }

  /**
   * Loads a starter PNG and applies deterministic selective hue-targeted HSL tinting
   * when an effective target hex color is resolved. Cached up to 64 entries for tenants
   * and isolated up to 32 entries for unauthenticated playground previews (F037 §4.2).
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

    const rawBuf = this.loadRawStarterPng(key);
    const tinted = this.applySelectiveTint(rawBuf, effectiveHex, def.tintRule);

    if (targetCache.size >= maxEntries) {
      const oldestKey = targetCache.keys().next().value;
      if (oldestKey !== undefined) {
        targetCache.delete(oldestKey);
      }
    }
    targetCache.set(cacheKey, tinted);
    return tinted;
  }

  private applySelectiveTint(pngBuffer: Buffer, targetHex: string, rule: StarterTintRule): Buffer {
    const decoded = decodePngRgbOrRgba(pngBuffer);
    const [tr, tg, tb] = parseHexToRgb(targetHex);
    const [targetH, targetS] = rgbToHsl(tr, tg, tb);

    const outPixels = new Uint8Array(decoded.pixels.length);
    outPixels.set(decoded.pixels);

    const step = decoded.channels;
    for (let i = 0; i < outPixels.length; i += step) {
      if (step === 4 && outPixels[i + 3] === 0) {
        continue;
      }
      const r = outPixels[i]!;
      const g = outPixels[i + 1]!;
      const b = outPixels[i + 2]!;
      const [h, s, l] = rgbToHsl(r, g, b);

      if (
        h >= rule.minHueDeg &&
        h <= rule.maxHueDeg &&
        s >= rule.minSaturation &&
        l >= rule.minLightness &&
        l <= rule.maxLightness
      ) {
        const nextS = Math.min(1, s * (1 - rule.saturationBlend) + targetS * rule.saturationBlend);
        const [nr, ng, nb] = hslToRgb(targetH, nextS, l);
        outPixels[i] = nr;
        outPixels[i + 1] = ng;
        outPixels[i + 2] = nb;
      }
    }

    return encodePngRgbOrRgba({
      ...decoded,
      pixels: outPixels,
    });
  }
}
