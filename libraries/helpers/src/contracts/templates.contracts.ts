import type { CredentialCryptosuiteKey } from "./credentials.contracts.js";
import type { AchievementMetadataDto, AttachedEndorsementRecord } from "./obv3-rich.contracts.js";

export type TemplateFormatValue =
  | "CERTIFICATE_A4_LANDSCAPE"
  | "CERTIFICATE_LETTER_LANDSCAPE"
  | "BADGE_SQUARE"
  | "CUSTOM_SVG"
  | "CUSTOM_PNG";

export type TemplateElementAlign = "left" | "center" | "right";

export type TemplateFontFamily = "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK";

export interface TemplateTextElement {
  id: string;
  type: "text";
  binding: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily: TemplateFontFamily;
  minFontSize: number;
  maxFontSize: number;
  fontWeight: 400 | 500 | 600 | 700;
  color: string;
  align: TemplateElementAlign;
  direction?: "ltr" | "rtl" | "auto";
  maxLines?: number;
}

export interface TemplateQrElement {
  id: string;
  type: "qr";
  x: number;
  y: number;
  size: number;
  foregroundColor?: string;
  backgroundColor?: string;
}

export interface TemplateImageElement {
  id: string;
  type: "image";
  storageKey: string;
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
}

export type TemplateOverlayElement = TemplateTextElement | TemplateQrElement | TemplateImageElement;

export interface CredentialTemplateDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  description: string | null;
  format: TemplateFormatValue;
  widthPx: number;
  heightPx: number;
  backgroundStorageKey: string | null;
  backgroundContentType: string | null;
  backgroundUrl: string | null;
  elements: TemplateOverlayElement[];
  defaultAchievementName: string;
  defaultAchievementDescription: string;
  defaultCriteriaNarrative: string | null;
  defaultBadgeImageKey: string | null;
  achievementType?: string | null;
  achievementMetadata?: AchievementMetadataDto | null;
  attachedEndorsements?: AttachedEndorsementRecord[];
  defaultCryptosuite?: CredentialCryptosuiteKey;
  defaultMandatoryPointers?: string[] | null;
  publicAchievementUrl?: string;
  canonicalAchievementId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RenderWarningDto {
  elementId: string;
  binding: string;
  reason: "TEXT_OVERFLOW" | "MIN_FONT_REACHED";
  fittedFontSize: number;
}

export interface TemplatePreviewResponseDto {
  contentType: string;
  dataUrlOrSvg: string;
  warnings: RenderWarningDto[];
}
