import { Injectable, Optional } from "@nestjs/common";
import { Resvg } from "@resvg/resvg-js";
import { PDFDocument } from "pdf-lib";
import QRCode from "qrcode";
import satori from "satori";
import type {
  RenderWarningDto,
  TemplateFormatValue,
  TemplateOverlayElement,
  TemplateTextElement,
} from "@credify/helpers";
import { MetricsService } from "../observability/metrics.service.js";
import { StorageService } from "../providers/storage/storage.service.js";
import { canonicalizeStorageKey } from "../providers/storage/storage-validation.util.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import { FontRegistryService } from "./font-registry.service.js";

const ALLOWED_OVERLAY_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
]);

export interface CredentialRenderData {
  credentialId: string;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  issuerName: string;
  issuedAt: Date;
  verificationUrl: string;
  customFields?: Record<string, string | number | boolean> | null;
}

export interface RenderTemplateConfig {
  widthPx: number;
  heightPx: number;
  format: TemplateFormatValue;
  backgroundStorageKey?: string | null;
  backgroundContentType?: string | null;
  elements: TemplateOverlayElement[];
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

export function buildDefaultTemplateConfig(
  format: TemplateFormatValue = "CERTIFICATE_A4_LANDSCAPE",
): RenderTemplateConfig {
  if (format === "BADGE_SQUARE") {
    return {
      widthPx: 1024,
      heightPx: 1024,
      format,
      elements: [
        {
          id: "badge-issuer",
          type: "text",
          binding: "{{issuer_name}}",
          x: 112,
          y: 160,
          width: 800,
          height: 64,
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
          id: "badge-achievement",
          type: "text",
          binding: "{{achievement_name}}",
          x: 96,
          y: 280,
          width: 832,
          height: 180,
          fontFamily: "NotoSans",
          minFontSize: 22,
          maxFontSize: 54,
          fontWeight: 700,
          color: "#0f172a",
          align: "center",
          direction: "auto",
          maxLines: 2,
        },
        {
          id: "badge-recipient",
          type: "text",
          binding: "{{recipient_name}}",
          x: 96,
          y: 520,
          width: 832,
          height: 120,
          fontFamily: "NotoSans",
          minFontSize: 20,
          maxFontSize: 44,
          fontWeight: 700,
          color: "#1e293b",
          align: "center",
          direction: "auto",
          maxLines: 2,
        },
        {
          id: "badge-issued-at",
          type: "text",
          binding: "{{issued_at}}",
          x: 160,
          y: 680,
          width: 704,
          height: 48,
          fontFamily: "NotoSans",
          minFontSize: 16,
          maxFontSize: 24,
          fontWeight: 400,
          color: "#475569",
          align: "center",
          direction: "auto",
          maxLines: 1,
        },
        {
          id: "badge-qr",
          type: "qr",
          x: 432,
          y: 770,
          size: 160,
          foregroundColor: "#0f172a",
          backgroundColor: "#ffffff",
        },
      ],
    };
  }

  const widthPx = format === "CERTIFICATE_LETTER_LANDSCAPE" ? 1584 : 1684;
  const heightPx = format === "CERTIFICATE_LETTER_LANDSCAPE" ? 1224 : 1191;

  return {
    widthPx,
    heightPx,
    format,
    elements: [
      {
        id: "cert-issuer",
        type: "text",
        binding: "{{issuer_name}}",
        x: 160,
        y: 150,
        width: widthPx - 320,
        height: 60,
        fontFamily: "NotoSans",
        minFontSize: 18,
        maxFontSize: 32,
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
        y: 260,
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
      case "issued_at":
        return data.issuedAt.toISOString().slice(0, 10);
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
 * Selects the largest integer font size in [minFontSize, maxFontSize] that fits inside
 * (width, height, maxLines), emitting RenderWarningDto if minFontSize is reached or overflows.
 */
export function fitTextToBox(
  text: string,
  element: TemplateTextElement,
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

    // Word-wrap estimation (falls back to char wrap for long tokens / CJK)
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

function alignToJustify(align: TemplateTextElement["align"]): string {
  if (align === "center") return "center";
  if (align === "right") return "flex-end";
  return "flex-start";
}

@Injectable()
export class CredentialRenderService {
  constructor(
    private readonly fontRegistry: FontRegistryService,
    private readonly storageService: StorageService,
    private readonly bakingService: CredentialBakingService,
    @Optional() private readonly metricsService?: MetricsService,
  ) {}

  evaluateLayoutWarnings(
    template: RenderTemplateConfig,
    data: CredentialRenderData,
  ): RenderWarningDto[] {
    const warnings: RenderWarningDto[] = [];
    for (const element of template.elements) {
      if (element.type !== "text") continue;
      const text = resolveTemplateBinding(element.binding, data);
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

  async renderPreview(input: {
    organizationId?: string;
    template: RenderTemplateConfig | null;
    data: CredentialRenderData;
    format?: "svg" | "png";
    maxWidthPx?: number;
    isTest?: boolean;
  }): Promise<{
    format: "svg" | "png";
    contentType: string;
    dataUrl: string;
    widthPx: number;
    heightPx: number;
    warnings: RenderWarningDto[];
  }> {
    const template = input.template ?? buildDefaultTemplateConfig("CERTIFICATE_A4_LANDSCAPE");
    const { rawSvg, warnings } = await this.renderBaseSvg({
      organizationId: input.organizationId,
      template,
      data: input.data,
      isTest: input.isTest === true,
    });

    const format = input.format ?? "svg";
    if (format === "svg") {
      return {
        format: "svg",
        contentType: "image/svg+xml",
        dataUrl: `data:image/svg+xml;base64,${Buffer.from(rawSvg, "utf8").toString("base64")}`,
        widthPx: template.widthPx,
        heightPx: template.heightPx,
        warnings,
      };
    }

    const targetWidth = Math.min(template.widthPx, Math.max(120, input.maxWidthPx ?? 640));
    const pngResvg = new Resvg(rawSvg, {
      fitTo: { mode: "width", value: targetWidth },
    });
    const pngBuf = Buffer.from(pngResvg.render().asPng());
    return {
      format: "png",
      contentType: "image/png",
      dataUrl: `data:image/png;base64,${pngBuf.toString("base64")}`,
      widthPx: template.widthPx,
      heightPx: template.heightPx,
      warnings,
    };
  }

  private async renderBaseSvg(input: {
    organizationId?: string;
    template: RenderTemplateConfig;
    data: CredentialRenderData;
    isTest: boolean;
  }): Promise<{ rawSvg: string; warnings: RenderWarningDto[] }> {
    const template = input.template;
    const fonts = this.fontRegistry.getFonts();
    const warnings: RenderWarningDto[] = [];
    const requiredTemplatePrefix = input.organizationId
      ? `public/templates/${input.organizationId}/`
      : "public/templates/";

    let backgroundDataUri: string | null = null;
    if (template.backgroundStorageKey) {
      const normalizedBgKey = canonicalizeStorageKey(template.backgroundStorageKey);
      if (normalizedBgKey.startsWith(requiredTemplatePrefix)) {
        const obj = await this.storageService.get(normalizedBgKey);
        const mime = (template.backgroundContentType || obj.contentType || "image/png")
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
          width: template.widthPx,
          height: template.heightPx,
          style: {
            position: "absolute",
            top: 0,
            left: 0,
            width: `${template.widthPx}px`,
            height: `${template.heightPx}px`,
            objectFit: "cover",
          },
        },
      });
    } else {
      // Clean built-in certificate/badge frame
      children.push({
        type: "div",
        props: {
          style: {
            position: "absolute",
            top: "36px",
            left: "36px",
            width: `${template.widthPx - 72}px`,
            height: `${template.heightPx - 72}px`,
            border: "4px solid #312e81",
            borderRadius: template.format === "BADGE_SQUARE" ? "48px" : "20px",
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
            width: `${template.widthPx - 104}px`,
            height: `${template.heightPx - 104}px`,
            border: "1px solid #c7d2fe",
            borderRadius: template.format === "BADGE_SQUARE" ? "40px" : "14px",
            display: "flex",
          },
        },
      });
    }

    for (const element of template.elements) {
      if (element.type === "text") {
        const text = resolveTemplateBinding(element.binding, input.data);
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
      } else if (element.type === "image" && element.storageKey) {
        try {
          const normalizedKey = canonicalizeStorageKey(element.storageKey);
          if (!normalizedKey.startsWith(requiredTemplatePrefix)) {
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
            width: `${template.widthPx}px`,
            height: `${template.heightPx}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            transform: "rotate(-28deg)",
            fontFamily: "NotoSans",
            fontSize: `${Math.round(Math.min(template.widthPx, template.heightPx) * 0.065)}px`,
            fontWeight: 700,
            color: "rgba(220, 38, 38, 0.24)",
            letterSpacing: "0.08em",
          },
          children: "TEST MODE — DO NOT DISTRIBUTE",
        },
      });
    }

    const rootTree: SatoriNode = {
      type: "div",
      props: {
        style: {
          position: "relative",
          width: `${template.widthPx}px`,
          height: `${template.heightPx}px`,
          backgroundColor: "#f8fafc",
          display: "flex",
          overflow: "hidden",
        },
        children,
      },
    };

    const rawSvg = await satori(rootTree as unknown as Parameters<typeof satori>[0], {
      width: template.widthPx,
      height: template.heightPx,
      fonts: fonts.map((f) => ({
        name: f.name,
        data: f.data,
        weight: f.weight,
        style: f.style,
      })),
    });

    return { rawSvg, warnings };
  }

  async renderArtifacts(input: {
    organizationId?: string;
    template?: RenderTemplateConfig | null;
    data: CredentialRenderData;
    signedPayloadJson?: Record<string, unknown>;
    isTest?: boolean;
  }): Promise<RenderedCredentialArtifacts> {
    const template = input.template ?? buildDefaultTemplateConfig("CERTIFICATE_A4_LANDSCAPE");

    const svgStart = performance.now();
    let rawSvg: string;
    let warnings: RenderWarningDto[];
    try {
      const base = await this.renderBaseSvg({
        organizationId: input.organizationId,
        template,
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
      const pngResvg = new Resvg(rawSvg, {
        fitTo: { mode: "width", value: template.widthPx },
      });
      rawPng = Buffer.from(pngResvg.render().asPng());
      this.metricsService?.observeRenderDuration("png", (performance.now() - pngStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("png");
      throw err;
    }

    // Build exact-dimension PDF via pdf-lib
    const pdfStart = performance.now();
    let rawPdf: Buffer;
    try {
      const pdfDoc = await PDFDocument.create();
      const pdfWidthPt = Math.round((template.widthPx / 144) * 72);
      const pdfHeightPt = Math.round((template.heightPx / 144) * 72);
      const page = pdfDoc.addPage([pdfWidthPt, pdfHeightPt]);
      const embeddedPng = await pdfDoc.embedPng(rawPng);
      page.drawImage(embeddedPng, {
        x: 0,
        y: 0,
        width: pdfWidthPt,
        height: pdfHeightPt,
      });
      rawPdf = Buffer.from(await pdfDoc.save());
      this.metricsService?.observeRenderDuration("pdf", (performance.now() - pdfStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("pdf");
      throw err;
    }

    // Render 1200x630 OpenGraph card PNG (without private email)
    const ogStart = performance.now();
    let ogPng: Buffer;
    try {
      ogPng = await this.renderOpenGraphPng(input.data, input.isTest === true);
      this.metricsService?.observeRenderDuration("og", (performance.now() - ogStart) / 1000);
    } catch (err) {
      this.metricsService?.recordRenderError("og");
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
        ogPng,
        warnings,
      };
    }

    return {
      svg: rawSvg,
      png: rawPng,
      pdf: rawPdf,
      ogPng,
      warnings,
    };
  }

  private async renderOpenGraphPng(data: CredentialRenderData, isTest: boolean): Promise<Buffer> {
    const fonts = this.fontRegistry.getFonts();
    const recipientTypo = this.fontRegistry.detectTypographyForText(data.recipientName);
    const achievementTypo = this.fontRegistry.detectTypographyForText(data.achievementName);

    const ogTree: SatoriNode = {
      type: "div",
      props: {
        style: {
          width: `${OG_WIDTH}px`,
          height: `${OG_HEIGHT}px`,
          backgroundColor: "#0f172a",
          color: "#f8fafc",
          padding: "56px 64px",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          fontFamily: "NotoSans",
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
              children: [data.issuerName, isTest ? "TEST MODE" : "VERIFIED OPEN BADGE 3.0"],
            },
          },
          {
            type: "div",
            props: {
              style: {
                display: "flex",
                flexDirection: "column",
                gap: "18px",
              },
              children: [
                {
                  type: "div",
                  props: {
                    style: {
                      fontSize: "52px",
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
                      fontSize: "34px",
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
    return Buffer.from(ogResvg.render().asPng());
  }
}
