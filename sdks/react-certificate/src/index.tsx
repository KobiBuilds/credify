import {
  Children,
  Fragment,
  isValidElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";

export type DesignKind = "CERTIFICATE" | "BADGE";

export type DesignPreset =
  | "A4_LANDSCAPE"
  | "A4_PORTRAIT"
  | "LETTER_LANDSCAPE"
  | "LETTER_PORTRAIT"
  | "BADGE_SQUARE"
  | "CUSTOM";

export type DesignTintMode = "ORG_BRAND" | "CUSTOM" | "ORIGINAL";

export const ALL_DESIGN_STARTER_KEYS = [
  "cert_classic_academic",
  "cert_modern_minimal",
  "cert_executive_dark",
  "cert_portrait_diploma",
  "badge_tech_hex",
  "badge_academic_seal",
  "badge_crest_shield",
  "badge_ribbon_medallion",
  "cert_course_swiss_grid",
  "cert_course_ribbon_header",
  "cert_certification_guilloche",
  "cert_certification_letter_formal",
  "cert_certification_obsidian_gold",
  "cert_workshop_geometric_band",
  "cert_workshop_studio_clean",
  "cert_webinar_gradient_frame",
  "cert_webinar_spotlight_dark",
  "cert_award_laurel_crest",
  "cert_event_summit_modern",
  "cert_event_conference_portrait",
  "badge_course_laurel",
  "badge_workshop_diamond",
  "badge_award_starburst",
  "badge_event_octagon",
] as const;

export type DesignStarterKey = (typeof ALL_DESIGN_STARTER_KEYS)[number];

export const ALL_DESIGN_DATE_FORMATS = ["iso", "long", "short", "dmy"] as const;
export type DesignDateFormat = (typeof ALL_DESIGN_DATE_FORMATS)[number];

export type CertificateFontFamily =
  | "NotoSans"
  | "NotoSerif"
  | "DancingScript"
  | "Cinzel"
  | "GreatVibes"
  | "NotoSansGeorgian"
  | "NotoSansArabic"
  | "NotoSansCJK";

export type CertificateTextAlign = "left" | "center" | "right";
export type CertificateTextDirection = "ltr" | "rtl" | "auto";
export type CertificateFontWeight = 400 | 500 | 600 | 700;

export const DESIGN_PRESETS: Record<
  Exclude<DesignPreset, "CUSTOM">,
  { widthPx: number; heightPx: number }
> = {
  A4_LANDSCAPE: { widthPx: 1684, heightPx: 1191 },
  A4_PORTRAIT: { widthPx: 1191, heightPx: 1684 },
  LETTER_LANDSCAPE: { widthPx: 1584, heightPx: 1224 },
  LETTER_PORTRAIT: { widthPx: 1224, heightPx: 1584 },
  BADGE_SQUARE: { widthPx: 1024, heightPx: 1024 },
};

export interface CompiledTextElement {
  id: string;
  type: "text";
  binding: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily: CertificateFontFamily;
  minFontSize: number;
  maxFontSize: number;
  fontWeight: CertificateFontWeight;
  color: string;
  align: CertificateTextAlign;
  direction?: CertificateTextDirection;
  maxLines?: number;
  dateFormat?: DesignDateFormat;
}

export interface CompiledQrElement {
  id: string;
  type: "qr";
  x: number;
  y: number;
  size: number;
  foregroundColor?: string;
  backgroundColor?: string;
}

export interface CompiledImageElement {
  id: string;
  type: "image";
  storageKey: string;
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
}

export interface CompiledLogoElement {
  id: string;
  type: "logo";
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
}

export type CompiledOverlayElement =
  CompiledTextElement | CompiledQrElement | CompiledImageElement | CompiledLogoElement;

export interface CompiledDesignTemplate {
  name: string;
  description?: string;
  kind: DesignKind;
  preset: DesignPreset;
  widthPx: number;
  heightPx: number;
  transparentBg: boolean;
  starterKey?: DesignStarterKey;
  tintMode?: DesignTintMode;
  accentColorHex?: string;
  backgroundSvg?: string;
  backgroundPngBase64?: string;
  backgroundStorageKey?: string;
  elements: CompiledOverlayElement[];
}

export type CompiledCertificateTemplate = CompiledDesignTemplate & { kind: "CERTIFICATE" };
export type CompiledBadgeTemplate = CompiledDesignTemplate & { kind: "BADGE" };

export interface BaseDesignProps {
  name: string;
  description?: string;
  preset?: DesignPreset;
  width?: number;
  height?: number;
  transparentBg?: boolean;
  starterKey?: DesignStarterKey;
  tintMode?: DesignTintMode;
  accentColorHex?: string;
  backgroundSvg?: string;
  backgroundPngBase64?: string;
  backgroundStorageKey?: string;
  sampleData?: Record<string, string | number | boolean>;
  children?: ReactNode;
}

export type CertificateProps = BaseDesignProps;
export type BadgeProps = BaseDesignProps;

export interface TextFieldProps {
  id: string;
  binding?: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily?: CertificateFontFamily;
  fontSize?: number;
  fontWeight?: CertificateFontWeight;
  color?: string;
  align?: CertificateTextAlign;
  direction?: CertificateTextDirection;
  maxLines?: number;
  dateFormat?: DesignDateFormat;
}

export interface AutoShrinkTextProps {
  id: string;
  binding?: string;
  text?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontFamily?: CertificateFontFamily;
  minFontSize?: number;
  maxFontSize?: number;
  fontWeight?: CertificateFontWeight;
  color?: string;
  align?: CertificateTextAlign;
  direction?: CertificateTextDirection;
  maxLines?: number;
  dateFormat?: DesignDateFormat;
}

export interface QrCodeSlotProps {
  id: string;
  x: number;
  y: number;
  size?: number;
  foregroundColor?: string;
  backgroundColor?: string;
}

export interface ImageLayerProps {
  id: string;
  storageKey: string;
  previewSrc?: string;
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
}

export interface OrgLogoSlotProps {
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  objectFit?: "contain" | "cover";
  previewSrc?: string;
}

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

const DOT_TO_SNAKE_BINDINGS: Record<string, string> = {
  "recipient.name": "recipient_name",
  recipient_name: "recipient_name",
  "achievement.name": "achievement_name",
  achievement_name: "achievement_name",
  "achievement.description": "achievement_description",
  achievement_description: "achievement_description",
  "issuer.name": "issuer_name",
  issuer_name: "issuer_name",
  "credential.issuedAt": "issued_at",
  "credential.issued_at": "issued_at",
  issued_at: "issued_at",
  "credential.validFrom": "valid_from",
  "credential.valid_from": "valid_from",
  valid_from: "valid_from",
  "credential.expiresAt": "expires_at",
  "credential.expires_at": "expires_at",
  expires_at: "expires_at",
  "credential.publicCode": "public_code",
  "credential.public_code": "public_code",
  public_code: "public_code",
  "credential.id": "credential_id",
  "credential.credential_id": "credential_id",
  credential_id: "credential_id",
};

function normalizeTokenName(token: string): string {
  const trimmed = token.trim();
  if (trimmed in DOT_TO_SNAKE_BINDINGS) {
    return DOT_TO_SNAKE_BINDINGS[trimmed]!;
  }
  if (trimmed.startsWith("custom.")) {
    return trimmed;
  }
  return trimmed;
}

export function normalizeTemplateBinding(binding?: string, text?: string): string {
  if (typeof text === "string" && text.length > 0 && !binding) {
    return text;
  }
  const raw = (binding ?? text ?? "").trim();
  if (!raw) {
    throw new Error("Text element requires either a non-empty `binding` or `text` prop.");
  }

  if (raw.includes("{{") && raw.includes("}}")) {
    return raw.replace(/\{\{([^{}]+)\}\}/g, (match, inner: string) => {
      const trimmed = inner.trim();
      return trimmed ? `{{${normalizeTokenName(trimmed)}}}` : match;
    });
  }

  if (binding !== undefined) {
    const normalized = normalizeTokenName(raw);
    return `{{${normalized}}}`;
  }

  return raw;
}

function resolveDefaultDimensions(
  kind: DesignKind,
  preset: DesignPreset,
): { widthPx: number; heightPx: number } {
  if (preset !== "CUSTOM") {
    return DESIGN_PRESETS[preset];
  }
  return kind === "BADGE" ? DESIGN_PRESETS.BADGE_SQUARE : DESIGN_PRESETS.A4_LANDSCAPE;
}

function assertHexColor(value: string, field: string, elementId: string): void {
  if (!HEX_COLOR_REGEX.test(value)) {
    throw new Error(
      `Element "${elementId}" field "${field}" must be a 6-digit #RRGGBB hex color (got "${value}").`,
    );
  }
}

export function TextField({
  id,
  binding,
  text,
  x,
  y,
  width,
  height,
  fontFamily = "NotoSans",
  fontSize = 32,
  fontWeight = 600,
  color = "#0f172a",
  align = "center",
  direction = "auto",
  maxLines = 1,
}: TextFieldProps) {
  const style: CSSProperties = {
    position: "absolute",
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    fontFamily,
    fontSize: `${fontSize}px`,
    fontWeight,
    color,
    textAlign: align,
    direction: direction === "auto" ? undefined : direction,
    overflow: "hidden",
    lineHeight: 1.2,
  };
  return (
    <div data-credify-element={id} data-credify-kind="text" data-max-lines={maxLines} style={style}>
      {text ?? binding ?? ""}
    </div>
  );
}
TextField.displayName = "CredifyTextField";

export function AutoShrinkText({
  id,
  binding,
  text,
  x,
  y,
  width,
  height,
  fontFamily = "NotoSans",
  minFontSize = 16,
  maxFontSize = 48,
  fontWeight = 700,
  color = "#0f172a",
  align = "center",
  direction = "auto",
  maxLines = 2,
}: AutoShrinkTextProps) {
  const style: CSSProperties = {
    position: "absolute",
    left: `${x}px`,
    top: `${y}px`,
    width: `${width}px`,
    height: `${height}px`,
    fontFamily,
    fontSize: `${maxFontSize}px`,
    fontWeight,
    color,
    textAlign: align,
    direction: direction === "auto" ? undefined : direction,
    overflow: "hidden",
    lineHeight: 1.2,
  };
  return (
    <div
      data-credify-element={id}
      data-credify-kind="auto-shrink-text"
      data-min-font-size={minFontSize}
      data-max-lines={maxLines}
      style={style}
    >
      {text ?? binding ?? ""}
    </div>
  );
}
AutoShrinkText.displayName = "CredifyAutoShrinkText";

export function QrCodeSlot({
  id,
  x,
  y,
  size = 140,
  foregroundColor = "#0f172a",
  backgroundColor = "#ffffff",
}: QrCodeSlotProps) {
  return (
    <div
      data-credify-element={id}
      data-credify-kind="qr"
      style={{
        position: "absolute",
        left: `${x}px`,
        top: `${y}px`,
        width: `${size}px`,
        height: `${size}px`,
        backgroundColor,
        border: `2px dashed ${foregroundColor}`,
        color: foregroundColor,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "12px",
        fontWeight: 600,
      }}
    >
      QR
    </div>
  );
}
QrCodeSlot.displayName = "CredifyQrCodeSlot";

export function ImageLayer({
  id,
  storageKey,
  previewSrc,
  x,
  y,
  width,
  height,
  objectFit = "contain",
}: ImageLayerProps) {
  return (
    <div
      data-credify-element={id}
      data-credify-kind="image"
      data-storage-key={storageKey}
      style={{
        position: "absolute",
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
        overflow: "hidden",
      }}
    >
      {previewSrc ? (
        <img src={previewSrc} alt={id} style={{ width: "100%", height: "100%", objectFit }} />
      ) : null}
    </div>
  );
}
ImageLayer.displayName = "CredifyImageLayer";

export function OrgLogoSlot({
  id,
  x,
  y,
  width,
  height,
  objectFit = "contain",
  previewSrc,
}: OrgLogoSlotProps) {
  return (
    <div
      data-credify-element={id}
      data-credify-kind="logo"
      style={{
        position: "absolute",
        left: `${x}px`,
        top: `${y}px`,
        width: `${width}px`,
        height: `${height}px`,
        overflow: "hidden",
        border: "1px dashed #94a3b8",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        fontSize: "12px",
        fontWeight: 600,
        color: "#64748b",
      }}
    >
      {previewSrc ? (
        <img src={previewSrc} alt={id} style={{ width: "100%", height: "100%", objectFit }} />
      ) : (
        "ORG LOGO"
      )}
    </div>
  );
}
OrgLogoSlot.displayName = "CredifyOrgLogoSlot";

export function Certificate({
  name,
  preset = "A4_LANDSCAPE",
  width,
  height,
  transparentBg = false,
  children,
}: CertificateProps) {
  const defaults = resolveDefaultDimensions("CERTIFICATE", preset);
  const widthPx = width ?? defaults.widthPx;
  const heightPx = height ?? defaults.heightPx;
  return (
    <div
      data-credify-design={name}
      data-credify-certificate={name}
      data-credify-kind="CERTIFICATE"
      data-credify-preset={preset}
      style={{
        position: "relative",
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        overflow: "hidden",
        backgroundColor: transparentBg ? "transparent" : "#ffffff",
      }}
    >
      {children}
    </div>
  );
}
Certificate.displayName = "CredifyCertificate";

export function Badge({
  name,
  preset = "BADGE_SQUARE",
  width,
  height,
  transparentBg = true,
  children,
}: BadgeProps) {
  const defaults = resolveDefaultDimensions("BADGE", preset);
  const widthPx = width ?? defaults.widthPx;
  const heightPx = height ?? defaults.heightPx;
  return (
    <div
      data-credify-design={name}
      data-credify-badge={name}
      data-credify-kind="BADGE"
      data-credify-preset={preset}
      style={{
        position: "relative",
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        overflow: "hidden",
        backgroundColor: transparentBg ? "transparent" : "#ffffff",
      }}
    >
      {children}
    </div>
  );
}
Badge.displayName = "CredifyBadge";

function matchesComponent(type: unknown, component: unknown, displayName: string): boolean {
  if (type === component) {
    return true;
  }
  return (
    typeof type === "function" && (type as { displayName?: string }).displayName === displayName
  );
}

function unwrapRootDesign(
  element: ReactElement,
  expectedKind?: DesignKind,
): { kind: DesignKind; root: ReactElement<BaseDesignProps> } {
  let current: ReactElement = element;
  for (let depth = 0; depth < 10; depth += 1) {
    if (matchesComponent(current.type, Certificate, "CredifyCertificate")) {
      if (expectedKind && expectedKind !== "CERTIFICATE") {
        throw new Error(`Expected root <Badge> element, got <Certificate>.`);
      }
      return { kind: "CERTIFICATE", root: current as ReactElement<BaseDesignProps> };
    }
    if (matchesComponent(current.type, Badge, "CredifyBadge")) {
      if (expectedKind && expectedKind !== "BADGE") {
        throw new Error(`Expected root <Certificate> element, got <Badge>.`);
      }
      return { kind: "BADGE", root: current as ReactElement<BaseDesignProps> };
    }
    if (typeof current.type === "function") {
      const renderFn = current.type as (props: Record<string, unknown>) => ReactNode;
      const rendered = renderFn(current.props as Record<string, unknown>);
      if (isValidElement(rendered)) {
        current = rendered;
        continue;
      }
    }
    break;
  }
  const target =
    expectedKind === "CERTIFICATE"
      ? "<Certificate>"
      : expectedKind === "BADGE"
        ? "<Badge>"
        : "<Certificate> or <Badge>";
  throw new Error(
    `Design compiler requires a root ${target} element (or a functional component returning ${target}).`,
  );
}

function collectElements(
  node: ReactNode,
  out: CompiledOverlayElement[],
  widthPx: number,
  heightPx: number,
  seenIds: Set<string>,
): void {
  Children.forEach(node, (child) => {
    if (child === null || child === undefined || typeof child === "boolean") {
      return;
    }
    if (Array.isArray(child)) {
      collectElements(child, out, widthPx, heightPx, seenIds);
      return;
    }
    if (!isValidElement(child)) {
      return;
    }

    if (child.type === Fragment) {
      const fragProps = child.props as { children?: ReactNode };
      collectElements(fragProps.children, out, widthPx, heightPx, seenIds);
      return;
    }

    if (matchesComponent(child.type, TextField, "CredifyTextField")) {
      const p = child.props as TextFieldProps;
      const fontSize = p.fontSize ?? 32;
      const color = p.color ?? "#0f172a";
      validateCommonBounds(p.id, p.x, p.y, widthPx, heightPx, seenIds);
      assertBoxBounds(p.id, p.width, p.height);
      assertFontBounds(p.id, fontSize, fontSize);
      assertHexColor(color, "color", p.id);
      if (
        p.dateFormat !== undefined &&
        !(ALL_DESIGN_DATE_FORMATS as readonly string[]).includes(p.dateFormat)
      ) {
        throw new Error(
          `Text element "${p.id}" dateFormat "${String(p.dateFormat)}" must be one of: ${ALL_DESIGN_DATE_FORMATS.join(", ")}.`,
        );
      }
      out.push({
        id: p.id,
        type: "text",
        binding: normalizeTemplateBinding(p.binding, p.text),
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        fontFamily: p.fontFamily ?? "NotoSans",
        minFontSize: fontSize,
        maxFontSize: fontSize,
        fontWeight: p.fontWeight ?? 600,
        color,
        align: p.align ?? "center",
        direction: p.direction ?? "auto",
        maxLines: p.maxLines ?? 1,
        ...(p.dateFormat !== undefined ? { dateFormat: p.dateFormat } : {}),
      });
      return;
    }

    if (matchesComponent(child.type, AutoShrinkText, "CredifyAutoShrinkText")) {
      const p = child.props as AutoShrinkTextProps;
      const minFontSize = p.minFontSize ?? 16;
      const maxFontSize = p.maxFontSize ?? 48;
      const color = p.color ?? "#0f172a";
      validateCommonBounds(p.id, p.x, p.y, widthPx, heightPx, seenIds);
      assertBoxBounds(p.id, p.width, p.height);
      assertFontBounds(p.id, minFontSize, maxFontSize);
      assertHexColor(color, "color", p.id);
      if (
        p.dateFormat !== undefined &&
        !(ALL_DESIGN_DATE_FORMATS as readonly string[]).includes(p.dateFormat)
      ) {
        throw new Error(
          `Text element "${p.id}" dateFormat "${String(p.dateFormat)}" must be one of: ${ALL_DESIGN_DATE_FORMATS.join(", ")}.`,
        );
      }
      out.push({
        id: p.id,
        type: "text",
        binding: normalizeTemplateBinding(p.binding, p.text),
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        fontFamily: p.fontFamily ?? "NotoSans",
        minFontSize,
        maxFontSize,
        fontWeight: p.fontWeight ?? 700,
        color,
        align: p.align ?? "center",
        direction: p.direction ?? "auto",
        maxLines: p.maxLines ?? 2,
        ...(p.dateFormat !== undefined ? { dateFormat: p.dateFormat } : {}),
      });
      return;
    }

    if (matchesComponent(child.type, QrCodeSlot, "CredifyQrCodeSlot")) {
      const p = child.props as QrCodeSlotProps;
      const size = p.size ?? 140;
      const fg = p.foregroundColor ?? "#0f172a";
      const bg = p.backgroundColor ?? "#ffffff";
      validateCommonBounds(p.id, p.x, p.y, widthPx, heightPx, seenIds);
      if (!Number.isFinite(size) || size < 24 || size > 2048) {
        throw new Error(`QR element "${p.id}" size must be between 24 and 2048.`);
      }
      assertHexColor(fg, "foregroundColor", p.id);
      assertHexColor(bg, "backgroundColor", p.id);
      out.push({
        id: p.id,
        type: "qr",
        x: p.x,
        y: p.y,
        size,
        foregroundColor: fg,
        backgroundColor: bg,
      });
      return;
    }

    if (matchesComponent(child.type, ImageLayer, "CredifyImageLayer")) {
      const p = child.props as ImageLayerProps;
      validateCommonBounds(p.id, p.x, p.y, widthPx, heightPx, seenIds);
      assertBoxBounds(p.id, p.width, p.height);
      const key = (p.storageKey ?? "").trim();
      if (!key.startsWith("public/designs/")) {
        throw new Error(
          `ImageLayer "${p.id}" storageKey must start with "public/designs/" (got "${key}").`,
        );
      }
      out.push({
        id: p.id,
        type: "image",
        storageKey: key,
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        objectFit: p.objectFit ?? "contain",
      });
      return;
    }

    if (matchesComponent(child.type, OrgLogoSlot, "CredifyOrgLogoSlot")) {
      const p = child.props as OrgLogoSlotProps;
      validateCommonBounds(p.id, p.x, p.y, widthPx, heightPx, seenIds);
      assertBoxBounds(p.id, p.width, p.height);
      out.push({
        id: p.id,
        type: "logo",
        x: p.x,
        y: p.y,
        width: p.width,
        height: p.height,
        objectFit: p.objectFit ?? "contain",
      });
      return;
    }

    if (typeof child.type === "function") {
      const renderFn = child.type as (props: Record<string, unknown>) => ReactNode;
      const rendered = renderFn(child.props as Record<string, unknown>);
      collectElements(rendered, out, widthPx, heightPx, seenIds);
      return;
    }

    const props = child.props as { children?: ReactNode } | undefined;
    if (props?.children) {
      collectElements(props.children, out, widthPx, heightPx, seenIds);
    }
  });
}

function validateCommonBounds(
  id: string,
  x: number,
  y: number,
  widthPx: number,
  heightPx: number,
  seenIds: Set<string>,
): void {
  if (typeof id !== "string" || id.trim().length === 0 || id.length > 100) {
    throw new Error("Every design element must have a non-empty string id (1–100 chars).");
  }
  if (seenIds.has(id)) {
    throw new Error(`Duplicate design element id "${id}".`);
  }
  seenIds.add(id);

  if (!Number.isFinite(x) || x < 0 || x >= widthPx) {
    throw new Error(`Element "${id}" x (${x}) must satisfy 0 <= x < ${widthPx}.`);
  }
  if (!Number.isFinite(y) || y < 0 || y >= heightPx) {
    throw new Error(`Element "${id}" y (${y}) must satisfy 0 <= y < ${heightPx}.`);
  }
}

function assertBoxBounds(id: string, width: number, height: number): void {
  if (!Number.isFinite(width) || width < 1 || width > 4096) {
    throw new Error(`Element "${id}" width (${width}) must be between 1 and 4096.`);
  }
  if (!Number.isFinite(height) || height < 1 || height > 4096) {
    throw new Error(`Element "${id}" height (${height}) must be between 1 and 4096.`);
  }
}

function assertFontBounds(id: string, minFontSize: number, maxFontSize: number): void {
  if (!Number.isFinite(minFontSize) || minFontSize < 8 || minFontSize > 400) {
    throw new Error(`Element "${id}" minFontSize (${minFontSize}) must be between 8 and 400.`);
  }
  if (!Number.isFinite(maxFontSize) || maxFontSize < 8 || maxFontSize > 400) {
    throw new Error(`Element "${id}" maxFontSize (${maxFontSize}) must be between 8 and 400.`);
  }
  if (minFontSize > maxFontSize) {
    throw new Error(
      `Element "${id}" minFontSize (${minFontSize}) cannot exceed maxFontSize (${maxFontSize}).`,
    );
  }
}

function compileInternal(element: ReactElement, expectedKind?: DesignKind): CompiledDesignTemplate {
  const { kind, root } = unwrapRootDesign(element, expectedKind);
  const props = root.props;
  const tagName = kind === "BADGE" ? "<Badge>" : "<Certificate>";

  if (!props.name || props.name.trim().length === 0) {
    throw new Error(`${tagName} requires a non-empty \`name\` prop.`);
  }

  const backgroundSources = [
    props.starterKey,
    props.backgroundSvg,
    props.backgroundPngBase64,
    props.backgroundStorageKey,
  ].filter((v) => typeof v === "string" && v.trim().length > 0);
  if (backgroundSources.length > 1) {
    throw new Error(
      `${tagName} accepts at most one background source (starterKey, backgroundSvg, backgroundPngBase64, or backgroundStorageKey).`,
    );
  }

  if (props.accentColorHex && !HEX_COLOR_REGEX.test(props.accentColorHex)) {
    throw new Error(
      `${tagName} accentColorHex must be a 6-digit #RRGGBB hex color (got "${props.accentColorHex}").`,
    );
  }
  if (props.tintMode === "CUSTOM" && !props.accentColorHex) {
    throw new Error(`${tagName} requires accentColorHex when tintMode="CUSTOM".`);
  }

  const preset: DesignPreset = props.preset ?? (kind === "BADGE" ? "BADGE_SQUARE" : "A4_LANDSCAPE");
  const defaults = resolveDefaultDimensions(kind, preset);
  const widthPx = props.width ?? defaults.widthPx;
  const heightPx = props.height ?? defaults.heightPx;
  const transparentBg = props.transparentBg ?? kind === "BADGE";

  if (
    !Number.isInteger(widthPx) ||
    widthPx < 256 ||
    widthPx > 4096 ||
    !Number.isInteger(heightPx) ||
    heightPx < 256 ||
    heightPx > 4096
  ) {
    throw new Error(
      `${tagName} dimensions (${widthPx}x${heightPx}) must be integers between 256 and 4096.`,
    );
  }

  const elements: CompiledOverlayElement[] = [];
  const seenIds = new Set<string>();
  collectElements(props.children, elements, widthPx, heightPx, seenIds);

  const minElements = kind === "BADGE" ? 0 : 1;
  if (elements.length < minElements || elements.length > 50) {
    throw new Error(
      `${tagName} must contain between ${minElements} and 50 overlay elements (found ${elements.length}).`,
    );
  }

  let resolvedStarterKey: DesignStarterKey | undefined;
  if (props.starterKey !== undefined) {
    const trimmed = props.starterKey.trim() as DesignStarterKey;
    if (!(ALL_DESIGN_STARTER_KEYS as readonly string[]).includes(trimmed)) {
      throw new Error(`${tagName} starterKey "${props.starterKey}" is not a valid starter key.`);
    }
    resolvedStarterKey = trimmed;
  }

  return {
    name: props.name.trim(),
    ...(props.description ? { description: props.description.trim() } : {}),
    kind,
    preset,
    widthPx,
    heightPx,
    transparentBg,
    ...(resolvedStarterKey ? { starterKey: resolvedStarterKey } : {}),
    ...(props.tintMode ? { tintMode: props.tintMode } : {}),
    ...(props.accentColorHex ? { accentColorHex: props.accentColorHex } : {}),
    ...(props.backgroundSvg ? { backgroundSvg: props.backgroundSvg } : {}),
    ...(props.backgroundPngBase64 ? { backgroundPngBase64: props.backgroundPngBase64 } : {}),
    ...(props.backgroundStorageKey ? { backgroundStorageKey: props.backgroundStorageKey } : {}),
    elements,
  };
}

export function compileDesignTemplate(element: ReactElement): CompiledDesignTemplate {
  return compileInternal(element);
}

export function compileCertificateTemplate(element: ReactElement): CompiledCertificateTemplate {
  return compileInternal(element, "CERTIFICATE") as CompiledCertificateTemplate;
}

export function compileBadgeTemplate(element: ReactElement): CompiledBadgeTemplate {
  return compileInternal(element, "BADGE") as CompiledBadgeTemplate;
}
