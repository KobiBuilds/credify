export type DesignKindValue = "CERTIFICATE" | "BADGE";

export type DesignPresetValue =
  | "A4_LANDSCAPE"
  | "A4_PORTRAIT"
  | "LETTER_LANDSCAPE"
  | "LETTER_PORTRAIT"
  | "BADGE_SQUARE"
  | "CUSTOM";

export type DesignTintModeValue = "ORG_BRAND" | "CUSTOM" | "ORIGINAL";

export type DesignStarterKey =
  | "cert_classic_academic"
  | "cert_modern_minimal"
  | "cert_executive_dark"
  | "cert_portrait_diploma"
  | "badge_tech_hex"
  | "badge_academic_seal"
  | "badge_crest_shield"
  | "badge_ribbon_medallion";

export const ALL_DESIGN_KINDS: readonly DesignKindValue[] = ["CERTIFICATE", "BADGE"] as const;

export const ALL_DESIGN_PRESETS: readonly DesignPresetValue[] = [
  "A4_LANDSCAPE",
  "A4_PORTRAIT",
  "LETTER_LANDSCAPE",
  "LETTER_PORTRAIT",
  "BADGE_SQUARE",
  "CUSTOM",
] as const;

export const ALL_DESIGN_TINT_MODES: readonly DesignTintModeValue[] = [
  "ORG_BRAND",
  "CUSTOM",
  "ORIGINAL",
] as const;

export const ALL_DESIGN_STARTER_KEYS: readonly DesignStarterKey[] = [
  "cert_classic_academic",
  "cert_modern_minimal",
  "cert_executive_dark",
  "cert_portrait_diploma",
  "badge_tech_hex",
  "badge_academic_seal",
  "badge_crest_shield",
  "badge_ribbon_medallion",
] as const;

export const DESIGN_PRESET_DIMENSIONS: Record<
  Exclude<DesignPresetValue, "CUSTOM">,
  { widthPx: number; heightPx: number; kind: DesignKindValue }
> = {
  A4_LANDSCAPE: { widthPx: 1684, heightPx: 1191, kind: "CERTIFICATE" },
  A4_PORTRAIT: { widthPx: 1191, heightPx: 1684, kind: "CERTIFICATE" },
  LETTER_LANDSCAPE: { widthPx: 1584, heightPx: 1224, kind: "CERTIFICATE" },
  LETTER_PORTRAIT: { widthPx: 1224, heightPx: 1584, kind: "CERTIFICATE" },
  BADGE_SQUARE: { widthPx: 1024, heightPx: 1024, kind: "BADGE" },
};

export type DesignElementAlign = "left" | "center" | "right";

export type BuiltInDesignFontFamily =
  | "NotoSans"
  | "NotoSerif"
  | "DancingScript"
  | "NotoSansGeorgian"
  | "NotoSansArabic"
  | "NotoSansCJK";

export type DesignFontFamily = BuiltInDesignFontFamily | (string & {});

export const ORG_FONT_FAMILY_REGEX = /^org_font:[a-z0-9_-]{4,64}$/;
export const IMAGE_BINDING_REGEX = /^\{\{custom\.[a-zA-Z0-9_.-]+\}\}$/;

export const ALL_DESIGN_FONT_FAMILIES: readonly BuiltInDesignFontFamily[] = [
  "NotoSans",
  "NotoSerif",
  "DancingScript",
  "NotoSansGeorgian",
  "NotoSansArabic",
  "NotoSansCJK",
] as const;

export interface DesignTextElement {
  id: string;
  type: "text";
  binding: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily: DesignFontFamily;
  minFontSize: number;
  maxFontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  color: string;
  align: DesignElementAlign;
  direction?: "ltr" | "rtl" | "auto";
  maxLines?: number;
}

export interface DesignQrElement {
  id: string;
  type: "qr";
  x: number;
  y: number;
  size: number;
  foregroundColor?: string;
  backgroundColor?: string;
}

export type DesignImageSource = "storage" | "binding";

export interface DesignImageElement {
  id: string;
  type: "image";
  source?: DesignImageSource;
  storageKey?: string;
  binding?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
  borderRadius?: number;
}

export interface DesignLogoElement {
  id: string;
  type: "logo";
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
}

export type DesignOverlayElement =
  DesignTextElement | DesignQrElement | DesignImageElement | DesignLogoElement;

export interface DesignStarterCatalogItemDto {
  key: DesignStarterKey;
  name: string;
  description: string;
  kind: DesignKindValue;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  defaultAccentColorHex: string;
  supportsBrandTint: boolean;
  defaultElements: DesignOverlayElement[];
}

export interface DesignTemplateDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string | null;
  kind: DesignKindValue;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey: DesignStarterKey | null;
  tintMode: DesignTintModeValue;
  accentColorHex: string | null;
  backgroundStorageKey: string | null;
  backgroundContentType: string | null;
  backgroundUrl: string | null;
  elements: DesignOverlayElement[];
  createdAt: string;
  updatedAt: string;
}

export interface DesignSummaryDto {
  id: string;
  name: string;
  kind: DesignKindValue;
  preset: DesignPresetValue;
  widthPx: number;
  heightPx: number;
  starterKey: DesignStarterKey | null;
  tintMode: DesignTintModeValue;
  accentColorHex: string | null;
  backgroundUrl: string | null;
}

export interface RenderWarningDto {
  elementId: string;
  binding: string;
  reason: "TEXT_OVERFLOW" | "MIN_FONT_REACHED";
  fittedFontSize: number;
}

export interface DesignPreviewResponseDto {
  contentType: string;
  dataUrlOrSvg: string;
  warnings: RenderWarningDto[];
}

export interface UploadDesignAssetResponseDto {
  storageKey: string;
  contentType: string;
  sizeBytes: number;
  url: string;
}

export interface PreviewDesignDraftInput {
  name?: string;
  widthPx?: number;
  heightPx?: number;
  transparentBg?: boolean;
  starterKey?: DesignStarterKey | null;
  tintMode?: DesignTintModeValue;
  accentColorHex?: string | null;
  elements?: DesignOverlayElement[];
}
