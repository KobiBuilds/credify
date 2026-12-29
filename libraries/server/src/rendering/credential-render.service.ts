import { BadRequestException, Injectable, Optional } from "@nestjs/common";
import { Resvg } from "@resvg/resvg-js";
import { PDFDocument } from "pdf-lib";
import QRCode from "qrcode";
import satori from "satori";
import {
  BRAND_HEX_COLOR_REGEX,
  DESIGN_PRESET_DIMENSIONS,
  type DesignKindValue,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignStarterKey,
  type DesignTextElement,
  type DesignTintModeValue,
  type RenderWarningDto,
} from "@credify/helpers";
import { MetricsService } from "../observability/metrics.service.js";
import { StorageService } from "../providers/storage/storage.service.js";
import {
  assertSafeSvgPayload,
  canonicalizeStorageKey,
} from "../providers/storage/storage-validation.util.js";
import { SsrfSafeHttpClient } from "../domains/verifier/ssrf-safe-http.client.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import { FontRegistryService } from "./font-registry.service.js";
import { StarterAssetService } from "./starter-asset.service.js";

const ALLOWED_OVERLAY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const RIFF_MAGIC = Buffer.from("RIFF", "ascii");
const WEBP_MAGIC = Buffer.from("WEBP", "ascii");

const MAX_EXTERNAL_LOGO_BYTES = 2 * 1024 * 1024;
const EXTERNAL_LOGO_TIMEOUT_MS = 3_000;

export interface RenderOrgBranding {
  brandPrimaryColor?: string | null;
  logoStorageKey?: string | null;
  logoUrl?: string | null;
}

export interface CredentialRenderData {
  credentialId: string;
  publicCode?: string | null;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  issuerName: string;
  issuedAt: Date;
  validFrom?: Date | string | null;
  expiresAt?: Date | string | null;
  verificationUrl: string;
  customFields?: Record<string, string | number | boolean> | null;
}

export interface RenderDesignConfig {
  kind: DesignKindValue;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey?: DesignStarterKey | null;
  tintMode?: DesignTintModeValue;
  accentColorHex?: string | null;
  backgroundStorageKey?: string | null;
  backgroundContentType?: string | null;
  elements: DesignOverlayElement[];
}

export interface RenderedCertificateArtifacts {
  svg: string;
  png: Buffer;
  pdf: Buffer;
  warnings: RenderWarningDto[];
}

export interface RenderedBadgeArtifacts {
  svg: string;
  png: Buffer;
  warnings: RenderWarningDto[];
}

export interface RenderedCredentialArtifacts {
  svg: string;
  png: Buffer;
  pdf: Buffer;
  ogPng: Buffer;
  warnings: RenderWarningDto[];
}

interface SatoriNode {
  type: string;
  props: Record<string, unknown>;
}

const OG_WIDTH = 1200;
const OG_HEIGHT = 630;

function detectValidatedImageMime(buf: Buffer, headerMime?: string): string | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC)) {
    return "image/png";
  }
  if (buf.length >= 3 && buf.subarray(0, 3).equals(JPEG_MAGIC)) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).equals(RIFF_MAGIC) &&
    buf.subarray(8, 12).equals(WEBP_MAGIC)
  ) {
    return "image/webp";
  }
  const normalizedHeader = (headerMime ?? "").split(";")[0].trim().toLowerCase();
  const sampleText = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (
    normalizedHeader === "image/svg+xml" ||
    sampleText.startsWith("<svg") ||
    sampleText.startsWith("<?xml")
  ) {
    try {
      assertSafeSvgPayload("external-org-logo.svg", "image/svg+xml", buf, {
        blockExternalUris: true,
      });
      return "image/svg+xml";
    } catch {
      return null;
    }
  }
  return null;
}

export function buildDefaultDesignConfig(
  kind: DesignKindValue = "CERTIFICATE",
  preset?: DesignPresetValue,
): RenderDesignConfig {
  const effectivePreset: DesignPresetValue =
    preset ?? (kind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE");

  if (kind === "BADGE" || effectivePreset === "BADGE_SQUARE") {
    return {
      kind: "BADGE",
      preset: effectivePreset === "CUSTOM" ? "CUSTOM" : "BADGE_SQUARE",
      widthPx: 1024,
      heightPx: 1024,
      transparentBg: true,
      tintMode: "ORG_BRAND",
      accentColorHex: null,
      elements: [
        {
          id: "badge-logo",
          type: "logo",
          x: 412,
          y: 240,
          width: 200,
          height: 150,
          objectFit: "contain",
        },
        {
          id: "badge-achievement",
          type: "text",
          binding: "{{achievement_name}}",
          x: 180,
          y: 430,
          width: 664,
          height: 210,
          fontFamily: "NotoSans",
          minFontSize: 24,
          maxFontSize: 52,
          fontWeight: 700,
          color: "#ffffff",
          align: "center",
          direction: "auto",
          maxLines: 3,
        },
        {
          id: "badge-issuer",
          type: "text",
          binding: "{{issuer_name}}",
          x: 220,
          y: 660,
          width: 584,
          height: 60,
          fontFamily: "NotoSans",
          minFontSize: 16,
          maxFontSize: 28,
          fontWeight: 600,
          color: "#e2e8f0",
          align: "center",
          direction: "auto",
          maxLines: 1,
        },
      ],
    };
  }

  const dims =
    effectivePreset !== "CUSTOM"
      ? DESIGN_PRESET_DIMENSIONS[effectivePreset]
      : DESIGN_PRESET_DIMENSIONS.A4_LANDSCAPE;
  const widthPx = dims.widthPx;
  const heightPx = dims.heightPx;
  const isPortrait = heightPx > widthPx;

  if (isPortrait) {
    return {
      kind: "CERTIFICATE",
      preset: effectivePreset,
      widthPx,
      heightPx,
      transparentBg: false,
      tintMode: "ORG_BRAND",
      accentColorHex: null,
      elements: [
        {
          id: "cert-logo",
          type: "logo",
          x: Math.round(widthPx / 2 - 90),
          y: 120,
          width: 180,
          height: 100,
          objectFit: "contain",
        },
        {
          id: "cert-issuer",
          type: "text",
          binding: "{{issuer_name}}",
          x: 120,
          y: 250,
          width: widthPx - 240,
          height: 56,
          fontFamily: "NotoSans",
          minFontSize: 18,
          maxFontSize: 30,
          fontWeight: 600,
          color: "#4338ca",
          align: "center",
          direction: "auto",
          maxLines: 1,
        },
        {
          id: "cert-achievement",
          type: "text",
          binding: "{{achievement_name}}",
          x: 110,
          y: 380,
          width: widthPx - 220,
          height: 170,
          fontFamily: "NotoSans",
          minFontSize: 24,
          maxFontSize: 60,
          fontWeight: 700,
          color: "#0f172a",
          align: "center",
          direction: "auto",
          maxLines: 3,
        },
        {
          id: "cert-recipient",
          type: "text",
          binding: "{{recipient_name}}",
          x: 110,
          y: 660,
          width: widthPx - 220,
          height: 140,
          fontFamily: "NotoSans",
          minFontSize: 24,
          maxFontSize: 56,
          fontWeight: 700,
          color: "#1e293b",
          align: "center",
          direction: "auto",
          maxLines: 2,
        },
        {
          id: "cert-description",
          type: "text",
          binding: "{{achievement_description}}",
          x: 140,
          y: 840,
          width: widthPx - 280,
          height: 220,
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
          id: "cert-issued-at",
          type: "text",
          binding: "{{issued_at}}",
          x: 120,
          y: heightPx - 230,
          width: 440,
          height: 52,
          fontFamily: "NotoSans",
          minFontSize: 14,
          maxFontSize: 24,
          fontWeight: 500,
          color: "#334155",
          align: "left",
          direction: "auto",
          maxLines: 1,
        },
        {
          id: "cert-qr",
          type: "qr",
          x: widthPx - 270,
          y: heightPx - 290,
          size: 160,
          foregroundColor: "#0f172a",
          backgroundColor: "#ffffff",
        },
      ],
    };
  }

  return {
    kind: "CERTIFICATE",
    preset: effectivePreset,
    widthPx,
    heightPx,
    transparentBg: false,
    tintMode: "ORG_BRAND",
    accentColorHex: null,
    elements: [
      {
        id: "cert-logo",
        type: "logo",
        x: Math.round(widthPx / 2 - 90),
        y: 85,
        width: 180,
        height: 80,
        objectFit: "contain",
      },
      {
        id: "cert-issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 160,
        y: 185,
        width: widthPx - 320,
        height: 56,
        fontFamily: "NotoSans",
        minFontSize: 18,
        maxFontSize: 30,
        fontWeight: 600,
        color: "#4338ca",
        align: "center",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "cert-achievement",
        type: "text",
        binding: "{{achievement_name}}",
        x: 140,
        y: 280,
        width: widthPx - 280,
        height: 140,
        fontFamily: "NotoSans",
        minFontSize: 24,
        maxFontSize: 64,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "cert-recipient",
        type: "text",
        binding: "{{recipient_name}}",
        x: 140,
        y: 470,
        width: widthPx - 280,
        height: 130,
        fontFamily: "NotoSans",
        minFontSize: 22,
        maxFontSize: 58,
        fontWeight: 700,
        color: "#1e293b",
        align: "center",
        direction: "auto",
        maxLines: 2,
      },
      {
        id: "cert-description",
        type: "text",
        binding: "{{achievement_description}}",
        x: 220,
        y: 635,
        width: widthPx - 440,
        height: 140,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 28,
        fontWeight: 400,
        color: "#475569",
        align: "center",
        direction: "auto",
        maxLines: 3,
      },
      {
        id: "cert-issued-at",
        type: "text",
        binding: "{{issued_at}}",
        x: 140,
        y: heightPx - 210,
        width: 520,
        height: 52,
        fontFamily: "NotoSans",
        minFontSize: 14,
        maxFontSize: 24,
        fontWeight: 500,
        color: "#334155",
        align: "left",
        direction: "auto",
        maxLines: 1,
      },
      {
        id: "cert-qr",
        type: "qr",
        x: widthPx - 280,
        y: heightPx - 280,
        size: 168,
        foregroundColor: "#0f172a",
        backgroundColor: "#ffffff",
      },
    ],
  };
}

function formatRenderDateYmd(value: Date | string | null | undefined): string {
  if (value === null || value === undefined) {
    return "";
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return date.toISOString().slice(0, 10);
}

export function resolveTemplateBinding(binding: string, data: CredentialRenderData): string {
  const trimmed = binding.trim();
  if (!trimmed.includes("{{")) {
    return trimmed;
  }

  return trimmed.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    switch (key) {
      case "recipient_name":
        return data.recipientName;
      case "achievement_name":
        return data.achievementName;
      case "achievement_description":
        return data.achievementDescription;
      case "issuer_name":
        return data.issuerName;
      case "credential_id":
        return data.credentialId;
      case "public_code":
        return data.publicCode ?? "";
      case "issued_at":
        return formatRenderDateYmd(data.issuedAt);
      case "valid_from":
        return formatRenderDateYmd(data.validFrom ?? data.issuedAt);
      case "expires_at":
        return formatRenderDateYmd(data.expiresAt);
      default: {
        if (key.startsWith("custom.") && data.customFields) {
          const customKey = key.slice("custom.".length);
          const val = data.customFields[customKey];
          return val !== undefined ? String(val) : "";
        }
        return "";
      }
    }
  });
}

/**
 * Deterministic <AutoShrinkText> binary-search bounding-box fitter (F007 §4.3).
 */
export function fitTextToBox(
  text: string,
  element: DesignTextElement,
  isWideScript: boolean,
): { fittedFontSize: number; warning?: RenderWarningDto } {
  const minSize = Math.max(8, Math.round(element.minFontSize));
  const maxSize = Math.max(minSize, Math.round(element.maxFontSize));
  const maxLines = Math.max(1, element.maxLines ?? 2);
  const lineHeightFactor = 1.25;
  const charWidthFactor = isWideScript ? 1.02 : 0.6;

  const fits = (fontSize: number): boolean => {
    const lineHeight = fontSize * lineHeightFactor;
    const maxLinesByHeight = Math.max(1, Math.floor(element.height / lineHeight));
    const allowedLines = Math.min(maxLines, maxLinesByHeight);
    const avgCharWidth = Math.max(1, fontSize * charWidthFactor);
    const charsPerLine = Math.max(1, Math.floor(element.width / avgCharWidth));

    const words = text.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) return true;

    let linesUsed = 1;
    let currentLineLen = 0;

    for (const word of words) {
      if (word.length > charsPerLine) {
        if (currentLineLen > 0) {
          linesUsed += 1;
        }
        const needed = Math.ceil(word.length / charsPerLine);
        linesUsed += needed - 1;
        currentLineLen = word.length % charsPerLine || charsPerLine;
      } else if (currentLineLen === 0) {
        currentLineLen = word.length;
      } else if (currentLineLen + 1 + word.length <= charsPerLine) {
        currentLineLen += 1 + word.length;
      } else {
        linesUsed += 1;
        currentLineLen = word.length;
      }
    }

    return linesUsed <= allowedLines && linesUsed * lineHeight <= element.height + 2;
  };

  if (fits(maxSize)) {
    return { fittedFontSize: maxSize };
  }

  let lo = minSize;
  let hi = maxSize;
  let best = minSize;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (!fits(minSize)) {
    return {
      fittedFontSize: minSize,
      warning: {
        elementId: element.id,
        binding: element.binding,
        reason: "TEXT_OVERFLOW",
        fittedFontSize: minSize,
      },
    };
  }

  if (best === minSize && minSize < maxSize) {
    return {
      fittedFontSize: minSize,
      warning: {
        elementId: element.id,
        binding: element.binding,
        reason: "MIN_FONT_REACHED",
        fittedFontSize: minSize,
      },
    };
  }

  return { fittedFontSize: best };
}

function alignToJustify(align: DesignTextElement["align"]): string {
  if (align === "center") return "center";
  if (align === "right") return "flex-end";
  return "flex-start";
}

function resolveEffectiveAccentHex(
  design: RenderDesignConfig,
  orgBranding?: RenderOrgBranding | null,
): string {
  const mode = design.tintMode ?? "ORG_BRAND";
  if (
    mode === "CUSTOM" &&
    design.accentColorHex &&
    BRAND_HEX_COLOR_REGEX.test(design.accentColorHex)
  ) {
    return design.accentColorHex;
  }
  if (
    mode === "ORG_BRAND" &&
    orgBranding?.brandPrimaryColor &&
    BRAND_HEX_COLOR_REGEX.test(orgBranding.brandPrimaryColor)
  ) {
    return orgBranding.brandPrimaryColor;
  }
  return "#312e81";
}

@Injectable()
export class CredentialRenderService {
  constructor(
    private readonly fontRegistry: FontRegistryService,
    private readonly storageService: StorageService,
    private readonly bakingService: CredentialBakingService,
    @Optional() private readonly starterAssetService?: StarterAssetService,
    @Optional() private readonly ssrfSafeHttpClient?: SsrfSafeHttpClient,
    @Optional() private readonly metricsService?: MetricsService,
  ) {}

  evaluateLayoutWarnings(
    design: RenderDesignConfig,
    data: CredentialRenderData,
  ): RenderWarningDto[] {
    const warnings: RenderWarningDto[] = [];
    for (const element of design.elements) {
      if (element.type !== "text") continue;
      const text = resolveTemplateBinding(element.binding, data);
      if (!text) continue;
      const { isWideScript } = this.fontRegistry.detectTypographyForText(
        text,
        element.fontFamily,
        element.direction ?? "auto",
      );
      const fit = fitTextToBox(text, element, isWideScript);
      if (fit.warning) {
        warnings.push(fit.warning);
      }
    }
    return warnings;
  }

  private async resolveOrgLogoDataUri(
    organizationId: string | undefined,
    orgBranding?: RenderOrgBranding | null,
  ): Promise<string | null> {
    if (!orgBranding) {
      return null;
    }

    // 1. Direct provider-agnostic read from StorageService (zero HTTP hop, works on local/S3/GCS)
    if (orgBranding.logoStorageKey) {
      try {
        const normalized = canonicalizeStorageKey(orgBranding.logoStorageKey);
        const expectedPrefix = organizationId ? `public/orgs/${organizationId}/` : "public/orgs/";
        if (normalized.startsWith(expectedPrefix)) {
          const obj = await this.storageService.get(normalized);
          const mime = detectValidatedImageMime(obj.body, obj.contentType);
          if (mime && ALLOWED_OVERLAY_IMAGE_MIMES.has(mime)) {
            return `data:${mime};base64,${obj.body.toString("base64")}`;
          }
        }
      } catch {
        // Fall through gracefully
      }
    }

    const rawUrl = orgBranding.logoUrl?.trim();
    if (!rawUrl) {
      return null;
    }

    // 2. Internal storage path fallback (/api/storage/public/...)
    if (rawUrl.startsWith("/api/storage/public/")) {
      try {
        const key = canonicalizeStorageKey(rawUrl.slice("/api/storage/".length));
        const allowedOrgPrefixes = organizationId
          ? [`public/orgs/${organizationId}/`, `public/designs/${organizationId}/`]
          : ["public/orgs/", "public/designs/"];
        if (allowedOrgPrefixes.some((p) => key.startsWith(p))) {
          const obj = await this.storageService.get(key);
          const mime = detectValidatedImageMime(obj.body, obj.contentType);
          if (mime && ALLOWED_OVERLAY_IMAGE_MIMES.has(mime)) {
            return `data:${mime};base64,${obj.body.toString("base64")}`;
          }
        }
      } catch {
        return null;
      }
      return null;
    }

    // Skip relative /api/public/orgs/:id/logo if logoStorageKey was missing or deleted
    if (rawUrl.startsWith("/")) {
      return null;
    }

    // 3. External HTTPS logo fetched strictly via SSRF-safe binary client (DNS pinned, 3xx blocked)
    if (!this.ssrfSafeHttpClient) {
      return null;
    }

    try {
      const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
      const res = await this.ssrfSafeHttpClient.requestBuffer(rawUrl, {
        allowHttp,
        timeoutMs: EXTERNAL_LOGO_TIMEOUT_MS,
        maxBytes: MAX_EXTERNAL_LOGO_BYTES,
      });
      if (res.status < 200 || res.status >= 300 || res.body.length === 0) {
        return null;
      }
      const headerCt = Array.isArray(res.headers["content-type"])
        ? res.headers["content-type"][0]
        : res.headers["content-type"];
      const mime = detectValidatedImageMime(res.body, headerCt);
      if (!mime || !ALLOWED_OVERLAY_IMAGE_MIMES.has(mime)) {
        return null;
      }
      return `data:${mime};base64,${res.body.toString("base64")}`;
    } catch {
      return null;
    }
  }

  private async renderBaseSvg(input: {
    organizationId?: string;
    design: RenderDesignConfig;
    orgBranding?: RenderOrgBranding | null;
    data: CredentialRenderData;
    isTest: boolean;
    skipQr?: boolean;
    watermarkText?: string;
    usePlaygroundCache?: boolean;
  }): Promise<{ rawSvg: string; warnings: RenderWarningDto[] }> {
    const design = input.design;
    const fonts = this.fontRegistry.getFonts();
    const warnings: RenderWarningDto[] = [];
    const requiredDesignPrefix = input.organizationId
      ? `public/designs/${input.organizationId}/`
      : "public/designs/";
    const effectiveAccentHex = resolveEffectiveAccentHex(design, input.orgBranding);

    let backgroundDataUri: string | null = null;
    if (design.starterKey && this.starterAssetService) {
      const starterPng = this.starterAssetService.getStarterPngBuffer(design.starterKey, {
        tintMode: design.tintMode ?? "ORG_BRAND",
        accentColorHex: design.accentColorHex,
        orgBrandPrimaryColor: input.orgBranding?.brandPrimaryColor,
        usePlaygroundCache: input.usePlaygroundCache === true,
      });
      backgroundDataUri = `data:image/png;base64,${starterPng.toString("base64")}`;
    } else if (design.backgroundStorageKey) {
      const normalizedBgKey = canonicalizeStorageKey(design.backgroundStorageKey);
      if (normalizedBgKey.startsWith(requiredDesignPrefix)) {
        const obj = await this.storageService.get(normalizedBgKey);
        const mime = (design.backgroundContentType || obj.contentType || "image/png")
          .split(";")[0]
          .trim()
          .toLowerCase();
        if (ALLOWED_OVERLAY_IMAGE_MIMES.has(mime)) {
          backgroundDataUri = `data:${mime};base64,${obj.body.toString("base64")}`;
        }
      }
    }

    const children: SatoriNode[] = [];

    if (backgroundDataUri) {
      children.push({
        type: "img",
        props: {
          src: backgroundDataUri,
          width: design.widthPx,
          height: design.heightPx,
          style: {
            position: "absolute",
            top: 0,
            left: 0,
            width: `${design.widthPx}px`,
            height: `${design.heightPx}px`,
            objectFit: design.kind === "BADGE" ? "contain" : "cover",
          },
        },
      });
    } else if (design.kind === "BADGE") {
      // Crisp built-in badge emblem medallion on transparent canvas
      const inset = Math.round(Math.min(design.widthPx, design.heightPx) * 0.06);
      const outerW = design.widthPx - inset * 2;
      const outerH = design.heightPx - inset * 2;
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: `${inset}px`,
            left: `${inset}px`,
            width: `${outerW}px`,
            height: `${outerH}px`,
            borderRadius: "9999px",
            backgroundColor: effectiveAccentHex,
            border: "14px solid #e2e8f0",
            display: "flex",
          },
        },
      });
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: `${inset + 28}px`,
            left: `${inset + 28}px`,
            width: `${outerW - 56}px`,
            height: `${outerH - 56}px`,
            borderRadius: "9999px",
            border: "3px solid rgba(255, 255, 255, 0.4)",
            display: "flex",
          },
        },
      });
    } else {
      // Clean built-in certificate frame
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: "36px",
            left: "36px",
            width: `${design.widthPx - 72}px`,
            height: `${design.heightPx - 72}px`,
            border: `4px solid ${effectiveAccentHex}`,
            borderRadius: "20px",
            backgroundColor: "#ffffff",
            display: "flex",
          },
        },
      });
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: "52px",
            left: "52px",
            width: `${design.widthPx - 104}px`,
            height: `${design.heightPx - 104}px`,
            border: "1px solid #c7d2fe",
            borderRadius: "14px",
            display: "flex",
          },
        },
      });
    }

    let cachedOrgLogoDataUri: string | null | undefined = undefined;

    for (const element of design.elements) {
      if (element.type === "text") {
        const text = resolveTemplateBinding(element.binding, input.data);
        if (!text) continue;
        const { fontFamily, direction, isWideScript } = this.fontRegistry.detectTypographyForText(
          text,
          element.fontFamily,
          element.direction ?? "auto",
        );
        const { fittedFontSize, warning } = fitTextToBox(text, element, isWideScript);
        if (warning) {
          warnings.push(warning);
        }

        const resolvedWeight =
          fontFamily === "NotoSansCJK" ? 400 : element.fontWeight >= 600 ? 700 : 400;

        children.push({
          type: "div",
          props: {
            style: {
              position: "absolute",
              left: `${element.x}px`,
              top: `${element.y}px`,
              width: `${element.width}px`,
              height: `${element.height}px`,
              display: "flex",
              alignItems: "center",
              justifyContent: alignToJustify(element.align),
              textAlign: element.align,
              fontFamily,
              fontSize: `${fittedFontSize}px`,
              fontWeight: resolvedWeight,
              color: element.color,
              lineHeight: 1.25,
              overflow: "hidden",
              direction,
            },
            children: text,
          },
        });
      } else if (element.type === "qr") {
        if (input.skipQr) continue;
        const qrSvg = await QRCode.toString(input.data.verificationUrl, {
          type: "svg",
          margin: 1,
          width: element.size,
          color: {
            dark: element.foregroundColor ?? "#0f172a",
            light: element.backgroundColor ?? "#ffffff",
          },
        });
        const qrDataUri = `data:image/svg+xml;base64,${Buffer.from(qrSvg, "utf8").toString("base64")}`;
        children.push({
          type: "img",
          props: {
            src: qrDataUri,
            width: element.size,
            height: element.size,
            style: {
              position: "absolute",
              left: `${element.x}px`,
              top: `${element.y}px`,
              width: `${element.size}px`,
              height: `${element.size}px`,
            },
          },
        });
      } else if (element.type === "logo") {
        if (cachedOrgLogoDataUri === undefined) {
          cachedOrgLogoDataUri = await this.resolveOrgLogoDataUri(
            input.organizationId,
            input.orgBranding,
          );
        }
        if (cachedOrgLogoDataUri) {
          children.push({
            type: "img",
            props: {
              src: cachedOrgLogoDataUri,
              width: element.width,
              height: element.height,
              style: {
                position: "absolute",
                left: `${element.x}px`,
                top: `${element.y}px`,
                width: `${element.width}px`,
                height: `${element.height}px`,
                objectFit: element.objectFit ?? "contain",
              },
            },
          });
        }
      } else if (element.type === "image") {
        if (element.source === "binding" || !element.storageKey) {
          continue;
        }
        try {
          const normalizedKey = canonicalizeStorageKey(element.storageKey);
          if (!normalizedKey.startsWith(requiredDesignPrefix)) {
            continue;
          }
          const imgObj = await this.storageService.get(normalizedKey);
          const mime = (imgObj.contentType || "").split(";")[0].trim().toLowerCase();
          if (!ALLOWED_OVERLAY_IMAGE_MIMES.has(mime)) {
            continue;
          }
          const imgDataUri = `data:${mime};base64,${imgObj.body.toString("base64")}`;
          children.push({
            type: "img",
            props: {
              src: imgDataUri,
              width: element.width,
              height: element.height,
              style: {
                position: "absolute",
                left: `${element.x}px`,
                top: `${element.y}px`,
                width: `${element.width}px`,
                height: `${element.height}px`,
                objectFit: element.objectFit ?? "contain",
                ...(typeof element.borderRadius === "number" && element.borderRadius > 0
                  ? { borderRadius: `${element.borderRadius}px` }
                  : {}),
              },
            },
          });
        } catch {
          // Ignore missing optional overlay images gracefully
        }
      }
    }

    if (input.isTest) {
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: 0,
            left: 0,
            width: `${design.widthPx}px`,
            height: `${design.heightPx}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: "rotate(-28deg)",
            fontFamily: "NotoSans",
            fontSize: `${Math.round(Math.min(design.widthPx, design.heightPx) * 0.065)}px`,
            fontWeight: 700,
            color: "rgba(220, 38, 38, 0.24)",
            letterSpacing: "0.08em",
          },
          children: "TEST MODE — DO NOT DISTRIBUTE",
        },
      });
    } else if (input.watermarkText && input.watermarkText.trim().length > 0) {
      const normalizedWatermark = input.watermarkText.trim().slice(0, 64);
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: 0,
            left: 0,
            width: `${design.widthPx}px`,
            height: `${design.heightPx}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: "rotate(-24deg)",
            fontFamily: "NotoSans",
            fontSize: `${Math.round(Math.min(design.widthPx, design.heightPx) * 0.06)}px`,
            fontWeight: 700,
            color: "rgba(100, 116, 139, 0.28)",
            letterSpacing: "0.12em",
          },
          children: normalizedWatermark,
        },
      });
    }

    const rootTree: SatoriNode = {
      type: "div",
      props: {
        style: {
          position: "relative",
          width: `${design.widthPx}px`,
          height: `${design.heightPx}px`,
          backgroundColor: design.transparentBg ? "transparent" : "#ffffff",
          display: "flex",
          overflow: "hidden",
        },
        children,
      },
    };

    const rawSvg = await satori(rootTree as unknown as Parameters<typeof satori>[0], {
      width: design.widthPx,
      height: design.heightPx,
      fonts: fonts.map((f) => ({
        name: f.name,
        data: f.data,
        weight: f.weight,
        style: f.style,
      })),
    });

    return { rawSvg, warnings };
  }

  private rasterizeSvgToPng(rawSvg: string, targetWidthPx: number): Buffer {
    const pngResvg = new Resvg(rawSvg, {
      fitTo: { mode: "width", value: targetWidthPx },
    });
    return Buffer.from(pngResvg.render().asPng());
  }

  private async buildPdfFromPng(
    pngBuf: Buffer,
    widthPx: number,
    heightPx: number,
  ): Promise<Buffer> {
    const pdfDoc = await PDFDocument.create();
    const pdfWidthPt = Math.round((widthPx / 144) * 72);
    const pdfHeightPt = Math.round((heightPx / 144) * 72);
    const page = pdfDoc.addPage([pdfWidthPt, pdfHeightPt]);
    const embeddedPng = await pdfDoc.embedPng(pngBuf);
    page.drawImage(embeddedPng, {
      x: 0,
      y: 0,
      width: pdfWidthPt,
      height: pdfHeightPt,
    });
    return Buffer.from(await pdfDoc.save());
  }

  async renderPreview(input: {
    organizationId?: string;
    design: RenderDesignConfig | null;
    orgBranding?: RenderOrgBranding | null;
    data: CredentialRenderData;
    format?: "svg" | "png" | "pdf";
    maxWidthPx?: number;
    isTest?: boolean;
    watermarkText?: string;
    usePlaygroundCache?: boolean;
  }): Promise<{
    format: "svg" | "png" | "pdf";
    contentType: string;
    dataUrl: string;
    rawBuffer: Buffer;
    widthPx: number;
    heightPx: number;
    warnings: RenderWarningDto[];
  }> {
    const design = input.design ?? buildDefaultDesignConfig("CERTIFICATE", "A4_LANDSCAPE");
    const format = input.format ?? "svg";

    if (format === "pdf" && design.kind === "BADGE") {
      throw new BadRequestException("PDF format is not supported for BADGE designs.");
    }

    const { rawSvg, warnings } = await this.renderBaseSvg({
      organizationId: input.organizationId,
      design,
      orgBranding: input.orgBranding,
      data: input.data,
      isTest: input.isTest === true,
      watermarkText: input.watermarkText,
      usePlaygroundCache: input.usePlaygroundCache === true,
    });

    if (format === "svg") {
      const buf = Buffer.from(rawSvg, "utf8");
      return {
        format: "svg",
        contentType: "image/svg+xml",
        dataUrl: `data:image/svg+xml;base64,${buf.toString("base64")}`,
        rawBuffer: buf,
        widthPx: design.widthPx,
        heightPx: design.heightPx,
        warnings,
      };
    }

    if (format === "pdf") {
      const fullPng = this.rasterizeSvgToPng(rawSvg, design.widthPx);
      const pdfBuf = await this.buildPdfFromPng(fullPng, design.widthPx, design.heightPx);
      return {
        format: "pdf",
        contentType: "application/pdf",
        dataUrl: `data:application/pdf;base64,${pdfBuf.toString("base64")}`,
        rawBuffer: pdfBuf,
        widthPx: design.widthPx,
        heightPx: design.heightPx,
        warnings,
      };
    }

    const targetWidth = Math.min(design.widthPx, Math.max(120, input.maxWidthPx ?? 640));
    const pngBuf = this.rasterizeSvgToPng(rawSvg, targetWidth);
    return {
      format: "png",
      contentType: "image/png",
      dataUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
      rawBuffer: pngBuf,
      widthPx: design.widthPx,
      heightPx: design.heightPx,
      warnings,
    };
  }

  async renderCertificateArtifacts(input: {
    organizationId?: string;
    design?: RenderDesignConfig | null;
    orgBranding?: RenderOrgBranding | null;
    data: CredentialRenderData;
    signedPayloadJson?: Record<string, unknown>;
    isTest?: boolean;
  }): Promise<RenderedCertificateArtifacts> {
    const design = input.design ?? buildDefaultDesignConfig("CERTIFICATE", "A4_LANDSCAPE");

    const svgStart = performance.now();
    let rawSvg: string;
    let warnings: RenderWarningDto[];
    try {
      const base = await this.renderBaseSvg({
        organizationId: input.organizationId,
        design,
        orgBranding: input.orgBranding,
        data: input.data,
        isTest: input.isTest === true,
      });
      rawSvg = base.rawSvg;
      warnings = base.warnings;
      this.metricsService?.observeRenderDuration("svg", (performance.now() - svgStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("svg");
      throw err;
    }

    const pngStart = performance.now();
    let rawPng: Buffer;
    try {
      rawPng = this.rasterizeSvgToPng(rawSvg, design.widthPx);
      this.metricsService?.observeRenderDuration("png", (performance.now() - pngStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("png");
      throw err;
    }

    const pdfStart = performance.now();
    let rawPdf: Buffer;
    try {
      rawPdf = await this.buildPdfFromPng(rawPng, design.widthPx, design.heightPx);
      this.metricsService?.observeRenderDuration("pdf", (performance.now() - pdfStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("pdf");
      throw err;
    }

    if (input.signedPayloadJson) {
      const bakedSvg = this.bakingService.bakeSvg(rawSvg, input.signedPayloadJson);
      const bakedPng = this.bakingService.bakePng(rawPng, input.signedPayloadJson);
      const bakedPdf = await this.bakingService.bakePdf(rawPdf, input.signedPayloadJson);
      return {
        svg: bakedSvg,
        png: bakedPng,
        pdf: bakedPdf,
        warnings,
      };
    }

    return { svg: rawSvg, png: rawPng, pdf: rawPdf, warnings };
  }

  async renderBadgeArtifacts(input: {
    organizationId?: string;
    design?: RenderDesignConfig | null;
    orgBranding?: RenderOrgBranding | null;
    data: CredentialRenderData;
    signedPayloadJson?: Record<string, unknown>;
    isTest?: boolean;
  }): Promise<RenderedBadgeArtifacts> {
    const design = input.design ?? buildDefaultDesignConfig("BADGE", "BADGE_SQUARE");

    const svgStart = performance.now();
    let rawSvg: string;
    let warnings: RenderWarningDto[];
    try {
      const base = await this.renderBaseSvg({
        organizationId: input.organizationId,
        design,
        orgBranding: input.orgBranding,
        data: input.data,
        isTest: input.isTest === true,
      });
      rawSvg = base.rawSvg;
      warnings = base.warnings;
      this.metricsService?.observeRenderDuration("svg", (performance.now() - svgStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("svg");
      throw err;
    }

    const pngStart = performance.now();
    let rawPng: Buffer;
    try {
      rawPng = this.rasterizeSvgToPng(rawSvg, design.widthPx);
      this.metricsService?.observeRenderDuration("png", (performance.now() - pngStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("png");
      throw err;
    }

    if (input.signedPayloadJson) {
      const bakedSvg = this.bakingService.bakeSvg(rawSvg, input.signedPayloadJson);
      const bakedPng = this.bakingService.bakePng(rawPng, input.signedPayloadJson);
      return { svg: bakedSvg, png: bakedPng, warnings };
    }

    return { svg: rawSvg, png: rawPng, warnings };
  }

  /**
   * Renders a PII-free transparent PNG emblem for OB 3.0 achievement.image and public design emblem endpoints.
   */
  async renderStaticBadgeEmblemPng(input: {
    organizationId?: string;
    design: RenderDesignConfig;
    orgBranding?: RenderOrgBranding | null;
    achievementName: string;
    issuerName: string;
    targetWidthPx?: number;
  }): Promise<Buffer> {
    const { rawSvg } = await this.renderBaseSvg({
      organizationId: input.organizationId,
      design: input.design,
      orgBranding: input.orgBranding,
      data: {
        credentialId: "",
        recipientName: "",
        achievementName: input.achievementName,
        achievementDescription: "",
        issuerName: input.issuerName,
        issuedAt: new Date(0),
        verificationUrl: "",
        customFields: null,
      },
      isTest: false,
      skipQr: true,
    });
    const width = Math.min(input.design.widthPx, Math.max(256, input.targetWidthPx ?? 512));
    return this.rasterizeSvgToPng(rawSvg, width);
  }

  /**
   * Convenience wrapper combining renderCertificateArtifacts + renderOpenGraphPng.
   */
  async renderArtifacts(input: {
    organizationId?: string;
    design?: RenderDesignConfig | null;
    orgBranding?: RenderOrgBranding | null;
    data: CredentialRenderData;
    signedPayloadJson?: Record<string, unknown>;
    isTest?: boolean;
  }): Promise<RenderedCredentialArtifacts> {
    const cert = await this.renderCertificateArtifacts(input);
    const ogPng = await this.renderOpenGraphPng(input.data, {
      isTest: input.isTest === true,
      brandPrimaryColor: input.orgBranding?.brandPrimaryColor,
      certificatePng: cert.png,
    });
    return {
      ...cert,
      ogPng,
    };
  }

  async renderOpenGraphPng(
    data: CredentialRenderData,
    options: {
      isTest?: boolean;
      brandPrimaryColor?: string | null;
      badgePng?: Buffer | null;
      certificatePng?: Buffer | null;
    } = {},
  ): Promise<Buffer> {
    const ogStart = performance.now();
    try {
      const fonts = this.fontRegistry.getFonts();
      const recipientTypo = this.fontRegistry.detectTypographyForText(data.recipientName);
      const achievementTypo = this.fontRegistry.detectTypographyForText(data.achievementName);
      const accentHex =
        options.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(options.brandPrimaryColor)
          ? options.brandPrimaryColor
          : "#6366f1";

      const rightVisualNode: SatoriNode | null = options.badgePng
        ? {
            type: "div",
            props: {
              style: {
                width: "340px",
                height: "340px",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                flexShrink: 0,
              },
              children: [
                {
                  type: "img",
                  props: {
                    src: `data:image/png;base64,${options.badgePng.toString("base64")}`,
                    width: 320,
                    height: 320,
                    style: {
                      width: "320px",
                      height: "320px",
                      objectFit: "contain",
                    },
                  },
                },
              ],
            },
          }
        : options.certificatePng
          ? {
              type: "div",
              props: {
                style: {
                  width: "380px",
                  height: "280px",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: "14px",
                  overflow: "hidden",
                  border: "2px solid rgba(255, 255, 255, 0.16)",
                  backgroundColor: "#1e293b",
                  flexShrink: 0,
                },
                children: [
                  {
                    type: "img",
                    props: {
                      src: `data:image/png;base64,${options.certificatePng.toString("base64")}`,
                      width: 380,
                      height: 280,
                      style: {
                        width: "380px",
                        height: "280px",
                        objectFit: "contain",
                      },
                    },
                  },
                ],
              },
            }
          : null;

      const ogTree: SatoriNode = {
        type: "div",
        props: {
          style: {
            width: `${OG_WIDTH}px`,
            height: `${OG_HEIGHT}px`,
            backgroundColor: "#0f172a",
            color: "#f8fafc",
            padding: "52px 60px",
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            fontFamily: "NotoSans",
            borderTop: `8px solid ${accentHex}`,
          },
          children: [
            {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  fontSize: "24px",
                  color: "#a5b4fc",
                  fontWeight: 700,
                },
                children: [
                  data.issuerName,
                  options.isTest ? "TEST MODE" : "VERIFIED OPEN BADGE 3.0",
                ],
              },
            },
            {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: "40px",
                },
                children: [
                  {
                    type: "div",
                    props: {
                      style: {
                        display: "flex",
                        flexDirection: "column",
                        gap: "18px",
                        flex: 1,
                      },
                      children: [
                        {
                          type: "div",
                          props: {
                            style: {
                              fontSize: rightVisualNode ? "46px" : "52px",
                              fontWeight: achievementTypo.fontFamily === "NotoSansCJK" ? 400 : 700,
                              fontFamily: achievementTypo.fontFamily,
                              direction: achievementTypo.direction,
                              color: "#ffffff",
                              lineHeight: 1.15,
                            },
                            children: data.achievementName,
                          },
                        },
                        {
                          type: "div",
                          props: {
                            style: {
                              fontSize: "30px",
                              fontWeight: 400,
                              fontFamily: recipientTypo.fontFamily,
                              direction: recipientTypo.direction,
                              color: "#cbd5e1",
                            },
                            children: `Awarded to ${data.recipientName}`,
                          },
                        },
                      ],
                    },
                  },
                  ...(rightVisualNode ? [rightVisualNode] : []),
                ],
              },
            },
            {
              type: "div",
              props: {
                style: {
                  display: "flex",
                  justifyContent: "space-between",
                  fontSize: "20px",
                  color: "#94a3b8",
                },
                children: [
                  `Issued ${data.issuedAt.toISOString().slice(0, 10)}`,
                  "Cryptographically Verifiable",
                ],
              },
            },
          ],
        },
      };

      const ogSvg = await satori(ogTree as unknown as Parameters<typeof satori>[0], {
        width: OG_WIDTH,
        height: OG_HEIGHT,
        fonts: fonts.map((f) => ({
          name: f.name,
          data: f.data,
          weight: f.weight,
          style: f.style,
        })),
      });

      const ogResvg = new Resvg(ogSvg, {
        fitTo: { mode: "width", value: OG_WIDTH },
      });
      const buf = Buffer.from(ogResvg.render().asPng());
      this.metricsService?.observeRenderDuration("og", (performance.now() - ogStart) / 1000);
      return buf;
    } catch (err) {
      this.metricsService?.recordRenderError("og");
      throw err;
    }
  }
}
