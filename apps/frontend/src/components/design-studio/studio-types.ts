import {
  formatRenderDate,
  type DesignDateFormat,
  type DesignFontFamily,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignStarterCategory,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/react-shared";
import { sanitizeExternalUrl } from "../../lib/navigation";

export type BuilderRailTab =
  "templates" | "uploads" | "signatures" | "text" | "attributes" | "qr" | "layers";

export type StudioPopoverId =
  | "tint"
  | "details"
  | "scaling"
  | "color"
  | "textedit"
  | "position"
  | "inlineAttr"
  | "moreMenu"
  | null;

export interface StudioSampleData {
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  issuerName: string;
  issuedAt: string;
  publicCode: string;
  validFrom: string;
  expiresAt: string;
  customCredits: string;
}

export const DEFAULT_STUDIO_SAMPLE_DATA: StudioSampleData = {
  recipientName: "Ada Lovelace",
  achievementName: "Distributed Systems Honors",
  achievementDescription: "Demonstrated mastery of all curriculum requirements.",
  issuerName: "Veritas Institute",
  issuedAt: "2026-12-29",
  publicCode: "CRED2027PREVIEW",
  validFrom: "2026-12-29",
  expiresAt: "2028-12-29",
  customCredits: "2.0 CEU",
};

export const QUICK_BINDINGS: ReadonlyArray<{ label: string; value: string }> = [
  { label: "Recipient", value: "{{recipient_name}}" },
  { label: "Achievement", value: "{{achievement_name}}" },
  { label: "Description", value: "{{achievement_description}}" },
  { label: "Issuer", value: "{{issuer_name}}" },
  { label: "Issued Date", value: "{{issued_at}}" },
  { label: "Valid From", value: "{{valid_from}}" },
  { label: "Expires At", value: "{{expires_at}}" },
  { label: "Public Code", value: "{{public_code}}" },
  { label: "Credential ID", value: "{{credential_id}}" },
  { label: "Custom Credits", value: "{{custom.credits}}" },
];

export const BUILTIN_FONT_SPECS: ReadonlyArray<{
  value: DesignFontFamily;
  label: string;
  specimenLabel: string;
  weightsNote: string;
  singleWeight: boolean;
}> = [
  {
    value: "NotoSans",
    label: "Noto Sans",
    specimenLabel: "Noto Sans (Latin / Cyrillic / Greek)",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "NotoSerif",
    label: "Noto Serif",
    specimenLabel: "Noto Serif (Classic Diploma)",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "Cinzel",
    label: "Cinzel",
    specimenLabel: "Cinzel (Classical Display)",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "DancingScript",
    label: "Dancing Script",
    specimenLabel: "Dancing Script (Calligraphy)",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "GreatVibes",
    label: "Great Vibes",
    specimenLabel: "Great Vibes (Signature Script)",
    weightsNote: "Regular only · Built-in",
    singleWeight: true,
  },
  {
    value: "NotoSansGeorgian",
    label: "Noto Sans Georgian",
    specimenLabel: "Noto Sans Georgian",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "NotoSansArabic",
    label: "Noto Sans Arabic (RTL)",
    specimenLabel: "Noto Sans Arabic (RTL)",
    weightsNote: "Regular & Bold · Built-in",
    singleWeight: false,
  },
  {
    value: "NotoSansCJK",
    label: "Noto Sans CJK",
    specimenLabel: "Noto Sans CJK",
    weightsNote: "Regular only · Built-in",
    singleWeight: true,
  },
];

export const CERT_STARTER_CATEGORIES: ReadonlyArray<{
  value: "all" | Exclude<DesignStarterCategory, "badge">;
  label: string;
}> = [
  { value: "all", label: "All" },
  { value: "course", label: "Course" },
  { value: "certification", label: "Certification" },
  { value: "workshop", label: "Workshop" },
  { value: "webinar", label: "Webinar" },
  { value: "award", label: "Award" },
  { value: "event", label: "Event" },
];

export const DATE_FORMAT_OPTIONS: ReadonlyArray<{ value: DesignDateFormat; label: string }> = [
  { value: "iso", label: "2026-12-29 (ISO)" },
  { value: "long", label: "December 29, 2026" },
  { value: "short", label: "Dec 29, 2026" },
  { value: "dmy", label: "29 Dec 2026" },
];

export const CHECKERBOARD_STYLE = {
  backgroundImage:
    "linear-gradient(45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(-45deg, rgba(148,163,184,0.22) 25%, transparent 25%), linear-gradient(45deg, transparent 75%, rgba(148,163,184,0.22) 75%), linear-gradient(-45deg, transparent 75%, rgba(148,163,184,0.22) 75%)",
  backgroundSize: "18px 18px",
  backgroundPosition: "0 0, 0 9px, 9px -9px, -9px 0px",
};

export const MAX_OVERLAY_ASSET_BYTES = 3 * 1024 * 1024;
export const MAX_UNDO_HISTORY = 50;

const OVERLAY_ASSET_KEY_REGEX =
  /^public\/designs\/(org_[a-zA-Z0-9_-]+)\/assets\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:png|jpg|jpeg|webp|svg))$/i;

const CJK_REGEX = /[\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/;
const ARABIC_REGEX = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/;

export function resolveCanvasCssFontFamily(fontFamily: DesignFontFamily): string {
  switch (fontFamily) {
    case "NotoSerif":
      return '"CredifyNotoSerif", Georgia, "Times New Roman", serif';
    case "Cinzel":
      return '"CredifyCinzel", Georgia, "Times New Roman", serif';
    case "DancingScript":
      return '"CredifyDancingScript", "Brush Script MT", cursive';
    case "GreatVibes":
      return '"CredifyGreatVibes", "Brush Script MT", cursive';
    case "NotoSans":
      return '"CredifyNotoSans", ui-sans-serif, system-ui, sans-serif';
    case "NotoSansGeorgian":
    case "NotoSansArabic":
    case "NotoSansCJK":
    default:
      return '"CredifyNotoSans", ui-sans-serif, system-ui, sans-serif';
  }
}

export function isWideScriptText(text: string, fontFamily: DesignFontFamily): boolean {
  return fontFamily === "NotoSansCJK" || CJK_REGEX.test(text);
}

export function detectTextDir(
  text: string,
  configured: "ltr" | "rtl" | "auto" | undefined,
): "ltr" | "rtl" {
  if (configured === "rtl") return "rtl";
  if (configured === "ltr") return "ltr";
  return ARABIC_REGEX.test(text) ? "rtl" : "ltr";
}

export function hasDateBinding(binding: string): boolean {
  return /\{\{\s*(?:issued_at|valid_from|expires_at)\s*\}\}/.test(binding);
}

export function hasDynamicBinding(binding: string): boolean {
  return /\{\{\s*[a-zA-Z0-9_.-]+\s*\}\}/.test(binding);
}

export function resolvePreviewBindingText(
  binding: string,
  dateFormat: DesignDateFormat = "iso",
  sample: StudioSampleData,
): string {
  const trimmed = binding.trim();
  if (!trimmed.includes("{{")) {
    return trimmed;
  }
  return trimmed.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (_full, key: string) => {
    switch (key) {
      case "recipient_name":
        return sample.recipientName;
      case "achievement_name":
        return sample.achievementName;
      case "achievement_description":
        return sample.achievementDescription;
      case "issuer_name":
        return sample.issuerName;
      case "credential_id":
        return "crd_preview_01";
      case "public_code":
        return sample.publicCode;
      case "issued_at":
        return formatRenderDate(sample.issuedAt, dateFormat);
      case "valid_from":
        return formatRenderDate(sample.validFrom || sample.issuedAt, dateFormat);
      case "expires_at":
        return formatRenderDate(sample.expiresAt, dateFormat);
      case "custom.credits":
        return sample.customCredits;
      default:
        return key.startsWith("custom.") ? `[${key}]` : "";
    }
  });
}

export interface StudioHistorySnapshot {
  starterKey: DesignStarterKey | null;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  elements: DesignOverlayElement[];
}

export interface NormalizedDirtyInput {
  name: string;
  description: string;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey: DesignStarterKey | null;
  tintMode: DesignTintModeValue;
  accentColorHex: string | null;
  elements: DesignOverlayElement[];
}

export function buildNormalizedDirtySnapshot(input: NormalizedDirtyInput): string {
  return JSON.stringify({
    name: input.name.trim(),
    description: input.description.trim(),
    preset: input.preset,
    widthPx: input.widthPx,
    heightPx: input.heightPx,
    transparentBg: input.transparentBg,
    starterKey: input.starterKey,
    tintMode: input.tintMode,
    accentColorHex:
      input.tintMode === "CUSTOM" && input.accentColorHex
        ? input.accentColorHex.trim().toUpperCase()
        : null,
    elements: input.elements,
  });
}

export function clampElementsToCanvas(
  elements: DesignOverlayElement[],
  widthPx: number,
  heightPx: number,
): DesignOverlayElement[] {
  return elements.map((el) => {
    if (el.type === "qr") {
      const size = Math.max(48, Math.min(el.size, Math.min(widthPx, heightPx)));
      return {
        ...el,
        size,
        x: Math.max(0, Math.min(el.x, Math.max(0, widthPx - size))),
        y: Math.max(0, Math.min(el.y, Math.max(0, heightPx - size))),
      };
    }
    const width = Math.max(40, Math.min(el.width, Math.max(40, widthPx - 20)));
    const height = Math.max(24, Math.min(el.height, Math.max(24, heightPx - 20)));
    return {
      ...el,
      width,
      height,
      x: Math.max(0, Math.min(el.x, Math.max(0, widthPx - width))),
      y: Math.max(0, Math.min(el.y, Math.max(0, heightPx - height))),
    };
  });
}

interface ElementBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function getElementBox(el: DesignOverlayElement): ElementBox {
  return el.type === "qr"
    ? { x: el.x, y: el.y, width: el.size, height: el.size }
    : { x: el.x, y: el.y, width: el.width, height: el.height };
}

function computeOverlapArea(a: ElementBox, b: ElementBox, gapPx: number): number {
  const overlapX = Math.min(a.x + a.width, b.x + b.width + gapPx) - Math.max(a.x, b.x - gapPx);
  const overlapY = Math.min(a.y + a.height, b.y + b.height + gapPx) - Math.max(a.y, b.y - gapPx);
  if (overlapX <= 0 || overlapY <= 0) return 0;
  return overlapX * overlapY;
}

/**
 * Finds a deterministic, non-overlapping canvas coordinate near `preferred` so
 * newly inserted elements do not stack invisibly over existing layers.
 */
export function findNonOverlappingPosition(
  elements: ReadonlyArray<DesignOverlayElement>,
  preferred: ElementBox,
  canvas: { widthPx: number; heightPx: number; marginPx?: number; gapPx?: number },
): { x: number; y: number } {
  const margin =
    canvas.marginPx ?? Math.min(48, Math.round(Math.min(canvas.widthPx, canvas.heightPx) * 0.04));
  const gapPx = canvas.gapPx ?? 10;

  const minX = preferred.width + margin * 2 <= canvas.widthPx ? margin : 0;
  const maxX = Math.max(minX, canvas.widthPx - preferred.width - (minX > 0 ? margin : 0));
  const minY = preferred.height + margin * 2 <= canvas.heightPx ? margin : 0;
  const maxY = Math.max(minY, canvas.heightPx - preferred.height - (minY > 0 ? margin : 0));

  const clampPoint = (x: number, y: number): { x: number; y: number } => ({
    x: Math.round(Math.max(minX, Math.min(maxX, x))),
    y: Math.round(Math.max(minY, Math.min(maxY, y))),
  });

  const existing = elements.map(getElementBox);
  const totalOverlap = (pt: { x: number; y: number }): number => {
    const box: ElementBox = {
      x: pt.x,
      y: pt.y,
      width: preferred.width,
      height: preferred.height,
    };
    let sum = 0;
    for (const other of existing) {
      sum += computeOverlapArea(box, other, gapPx);
    }
    return sum;
  };

  const base = clampPoint(preferred.x, preferred.y);
  if (existing.length === 0 || totalOverlap(base) === 0) {
    return base;
  }

  const seen = new Set<string>([`${base.x},${base.y}`]);
  const candidates: Array<{ x: number; y: number }> = [base];
  const pushCandidate = (x: number, y: number) => {
    const pt = clampPoint(x, y);
    const key = `${pt.x},${pt.y}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(pt);
    }
  };

  const stepY = Math.max(36, Math.round(preferred.height + gapPx + 8));
  const stepX = Math.max(48, Math.round(preferred.width * 0.45));

  // 1. Vertical shifts around preferred X, then horizontal shifts
  for (let ring = 1; ring <= 8; ring += 1) {
    pushCandidate(base.x, base.y + ring * stepY);
    pushCandidate(base.x, base.y - ring * stepY);
    pushCandidate(base.x + ring * stepX, base.y);
    pushCandidate(base.x - ring * stepX, base.y);
    pushCandidate(base.x + ring * stepX, base.y + ring * stepY);
    pushCandidate(base.x - ring * stepX, base.y + ring * stepY);
    pushCandidate(base.x + ring * stepX, base.y - ring * stepY);
    pushCandidate(base.x - ring * stepX, base.y - ring * stepY);
  }

  // 2. Coarse safe-canvas grid sweep for narrow open bands
  const gridCols = [minX, Math.round((minX + maxX) / 2), maxX];
  const rowStep = Math.max(32, Math.round((maxY - minY) / 10));
  for (let y = minY; y <= maxY; y += rowStep) {
    for (const x of gridCols) {
      pushCandidate(x, y);
    }
  }

  // Pick the zero-overlap candidate closest to preferred
  let bestZero: { x: number; y: number; distSq: number } | null = null;
  let bestFallback: { x: number; y: number; overlap: number; distSq: number } | null = null;

  for (const pt of candidates) {
    const overlap = totalOverlap(pt);
    const dx = pt.x - base.x;
    const dy = pt.y - base.y;
    const distSq = dx * dx + dy * dy;
    if (overlap === 0) {
      if (!bestZero || distSq < bestZero.distSq) {
        bestZero = { ...pt, distSq };
      }
    } else if (
      !bestFallback ||
      overlap < bestFallback.overlap ||
      (overlap === bestFallback.overlap && distSq < bestFallback.distSq)
    ) {
      bestFallback = { ...pt, overlap, distSq };
    }
  }

  if (bestZero) {
    return { x: bestZero.x, y: bestZero.y };
  }

  // Canvas is completely packed: cascade offset from base if better or equal to staying stacked
  const cascadeStep = ((elements.length % 5) + 1) * 28;
  const cascadeX = base.x + cascadeStep <= maxX ? base.x + cascadeStep : base.x - cascadeStep;
  const cascadeY = base.y + cascadeStep <= maxY ? base.y + cascadeStep : base.y - cascadeStep;
  const cascaded = clampPoint(cascadeX, cascadeY);
  if (bestFallback && bestFallback.overlap < totalOverlap(cascaded)) {
    return { x: bestFallback.x, y: bestFallback.y };
  }
  return cascaded;
}

/**
 * Serializes captured freehand strokes into a strict pure-<path> SVG using
 * presentation attributes ONLY (zero style="", zero <style>, zero <text>, zero external URIs)
 * for full compatibility with PublicDesignsController CSP and assertSafeSvgPayload (F044 §4.4).
 */
export function buildDrawnSignatureSvg(
  strokes: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  width: number,
  height: number,
  inkHex: string,
): string {
  const safeHex = /^#[0-9a-fA-F]{6}$/.test(inkHex.trim()) ? inkHex.trim().toLowerCase() : "#0f172a";
  const pathNodes = strokes
    .filter((pts) => pts.length > 0)
    .map((pts) => {
      const first = pts[0]!;
      const d =
        pts.length === 1
          ? `M${first.x} ${first.y} L${first.x + 0.5} ${first.y + 0.5}`
          : pts.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
      return `<path d="${d}" fill="none" stroke="${safeHex}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" />`;
    })
    .join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${pathNodes}</svg>`;
}

export function readFileAsBase64(file: File): Promise<string> {
  return file.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.length; i += 1) {
      binary += String.fromCharCode(bytes[i]!);
    }
    return btoa(binary);
  });
}

export function resolveOverlayAssetMimeType(
  file: File,
): "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml" | null {
  const mime = file.type.toLowerCase();
  const lowerName = file.name.toLowerCase();
  if (mime === "image/png" || lowerName.endsWith(".png")) return "image/png";
  if (
    mime === "image/jpeg" ||
    mime === "image/jpg" ||
    lowerName.endsWith(".jpg") ||
    lowerName.endsWith(".jpeg")
  ) {
    return "image/jpeg";
  }
  if (mime === "image/webp" || lowerName.endsWith(".webp")) return "image/webp";
  if (mime === "image/svg+xml" || lowerName.endsWith(".svg")) return "image/svg+xml";
  return null;
}

export function resolveOverlayAssetUrl(
  storageKey: string,
  apiBaseUrl: string,
  allowLoopbackHttp: boolean,
): string | null {
  const match = OVERLAY_ASSET_KEY_REGEX.exec(storageKey.trim());
  if (!match) return null;
  const base = apiBaseUrl.replace(/\/+$/, "");
  return sanitizeExternalUrl(`${base}/public/designs/assets/${match[1]}/${match[2]}`, {
    allowRelativePaths: ["/api/public/"],
    allowLoopbackHttp,
  });
}
