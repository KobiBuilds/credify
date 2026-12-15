import {
  Children,
  Fragment,
  isValidElement,
  type CSSProperties,
  type ReactElement,
  type ReactNode,
} from "react";

export type CertificateFormat =
  | "CERTIFICATE_A4_LANDSCAPE"
  | "CERTIFICATE_LETTER_LANDSCAPE"
  | "BADGE_SQUARE"
  | "CUSTOM_SVG"
  | "CUSTOM_PNG";

export type CertificateFontFamily =
  "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK";

export type CertificateTextAlign = "left" | "center" | "right";
export type CertificateTextDirection = "ltr" | "rtl" | "auto";
export type CertificateFontWeight = 400 | 500 | 600 | 700;

export const CERTIFICATE_FORMAT_PRESETS: Record<
  "CERTIFICATE_A4_LANDSCAPE" | "CERTIFICATE_LETTER_LANDSCAPE" | "BADGE_SQUARE",
  { widthPx: number; heightPx: number }
> = {
  CERTIFICATE_A4_LANDSCAPE: { widthPx: 1684, heightPx: 1191 },
  CERTIFICATE_LETTER_LANDSCAPE: { widthPx: 1584, heightPx: 1224 },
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

export type CompiledOverlayElement = CompiledTextElement | CompiledQrElement | CompiledImageElement;

export interface CompiledCertificateTemplate {
  name: string;
  description?: string;
  format: CertificateFormat;
  widthPx: number;
  heightPx: number;
  backgroundSvg?: string;
  backgroundPngBase64?: string;
  backgroundStorageKey?: string;
  elements: CompiledOverlayElement[];
  defaultAchievementName: string;
  defaultAchievementDescription: string;
  defaultCriteriaNarrative?: string;
}

export interface CertificateProps {
  name: string;
  description?: string;
  format?: CertificateFormat;
  width?: number;
  height?: number;
  backgroundSvg?: string;
  backgroundPngBase64?: string;
  backgroundStorageKey?: string;
  defaultAchievementName: string;
  defaultAchievementDescription: string;
  defaultCriteriaNarrative?: string;
  sampleData?: Record<string, string | number | boolean>;
  children?: ReactNode;
}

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

  // If the string already contains {{...}} placeholders, normalize each token inside braces.
  if (raw.includes("{{") && raw.includes("}}")) {
    return raw.replace(/\{\{([^{}]+)\}\}/g, (match, inner: string) => {
      const trimmed = inner.trim();
      return trimmed ? `{{${normalizeTokenName(trimmed)}}}` : match;
    });
  }

  // If caller passed a known dot/snake/custom shorthand via `binding`, wrap in {{...}}.
  if (binding !== undefined) {
    const normalized = normalizeTokenName(raw);
    if (normalized in DOT_TO_SNAKE_BINDINGS || normalized.startsWith("custom.")) {
      return `{{${normalized}}}`;
    }
    return `{{${normalized}}}`;
  }

  return raw;
}

function resolveDefaultDimensions(format: CertificateFormat): {
  widthPx: number;
  heightPx: number;
} {
  if (format === "CERTIFICATE_LETTER_LANDSCAPE") {
    return CERTIFICATE_FORMAT_PRESETS.CERTIFICATE_LETTER_LANDSCAPE;
  }
  if (format === "BADGE_SQUARE") {
    return CERTIFICATE_FORMAT_PRESETS.BADGE_SQUARE;
  }
  return CERTIFICATE_FORMAT_PRESETS.CERTIFICATE_A4_LANDSCAPE;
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

export function Certificate({
  name,
  format = "CERTIFICATE_A4_LANDSCAPE",
  width,
  height,
  children,
}: CertificateProps) {
  const defaults = resolveDefaultDimensions(format);
  const widthPx = width ?? defaults.widthPx;
  const heightPx = height ?? defaults.heightPx;
  return (
    <div
      data-credify-certificate={name}
      data-credify-format={format}
      style={{
        position: "relative",
        width: `${widthPx}px`,
        height: `${heightPx}px`,
        overflow: "hidden",
        backgroundColor: "#ffffff",
      }}
    >
      {children}
    </div>
  );
}
Certificate.displayName = "CredifyCertificate";

function matchesComponent(type: unknown, component: unknown, displayName: string): boolean {
  if (type === component) {
    return true;
  }
  return (
    typeof type === "function" && (type as { displayName?: string }).displayName === displayName
  );
}

function unwrapRootCertificate(element: ReactElement): ReactElement<CertificateProps> {
  let current: ReactElement = element;
  for (let depth = 0; depth < 10; depth += 1) {
    if (matchesComponent(current.type, Certificate, "CredifyCertificate")) {
      return current as ReactElement<CertificateProps>;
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
  throw new Error(
    "compileCertificateTemplate() requires a root <Certificate> element (or a functional component returning <Certificate>).",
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
      if (!key.startsWith("public/templates/")) {
        throw new Error(
          `ImageLayer "${p.id}" storageKey must start with "public/templates/" (got "${key}").`,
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
    throw new Error("Every template element must have a non-empty string id (1–100 chars).");
  }
  if (seenIds.has(id)) {
    throw new Error(`Duplicate template element id "${id}".`);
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

export function compileCertificateTemplate(element: ReactElement): CompiledCertificateTemplate {
  const root = unwrapRootCertificate(element);
  const props = root.props;

  if (!props.name || props.name.trim().length === 0) {
    throw new Error("<Certificate> requires a non-empty `name` prop.");
  }
  if (!props.defaultAchievementName || props.defaultAchievementName.trim().length === 0) {
    throw new Error("<Certificate> requires a non-empty `defaultAchievementName` prop.");
  }
  if (
    !props.defaultAchievementDescription ||
    props.defaultAchievementDescription.trim().length === 0
  ) {
    throw new Error("<Certificate> requires a non-empty `defaultAchievementDescription` prop.");
  }

  const format: CertificateFormat = props.format ?? "CERTIFICATE_A4_LANDSCAPE";
  const defaults = resolveDefaultDimensions(format);
  const widthPx = props.width ?? defaults.widthPx;
  const heightPx = props.height ?? defaults.heightPx;

  if (
    !Number.isInteger(widthPx) ||
    widthPx < 256 ||
    widthPx > 4096 ||
    !Number.isInteger(heightPx) ||
    heightPx < 256 ||
    heightPx > 4096
  ) {
    throw new Error(
      `<Certificate> dimensions (${widthPx}x${heightPx}) must be integers between 256 and 4096.`,
    );
  }

  const elements: CompiledOverlayElement[] = [];
  const seenIds = new Set<string>();
  collectElements(props.children, elements, widthPx, heightPx, seenIds);

  if (elements.length < 1 || elements.length > 50) {
    throw new Error(
      `<Certificate> must contain between 1 and 50 overlay elements (found ${elements.length}).`,
    );
  }

  return {
    name: props.name.trim(),
    ...(props.description ? { description: props.description.trim() } : {}),
    format,
    widthPx,
    heightPx,
    ...(props.backgroundSvg ? { backgroundSvg: props.backgroundSvg } : {}),
    ...(props.backgroundPngBase64 ? { backgroundPngBase64: props.backgroundPngBase64 } : {}),
    ...(props.backgroundStorageKey ? { backgroundStorageKey: props.backgroundStorageKey } : {}),
    elements,
    defaultAchievementName: props.defaultAchievementName.trim(),
    defaultAchievementDescription: props.defaultAchievementDescription.trim(),
    ...(props.defaultCriteriaNarrative
      ? { defaultCriteriaNarrative: props.defaultCriteriaNarrative.trim() }
      : {}),
  };
}
