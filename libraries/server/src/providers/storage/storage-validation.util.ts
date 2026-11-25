import { BadRequestException } from "@nestjs/common";

const VALID_KEY_REGEX = /^[a-zA-Z0-9!_.*'()-]+(?:\/[a-zA-Z0-9!_.*'()-]+)*$/;
const ENCODED_TRAVERSAL_REGEX = /%(?:2e|2f|5c)/i;
const DANGEROUS_SVG_ELEMENTS_REGEX =
  /<(?:script|foreignObject|iframe|object|embed|applet)\b/i;
const INLINE_EVENT_HANDLER_REGEX = /\bon[a-z0-9_-]+\s*=/i;
const DTD_OR_ENTITY_REGEX = /<!(?:DOCTYPE|ENTITY)\b/i;
const URI_ATTR_REGEX = /\b(?:href|xlink:href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const CSS_URL_REGEX = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]+))\s*\)/gi;

export function canonicalizeStorageKey(rawKey: string): string {
  if (typeof rawKey !== "string" || rawKey.length === 0) {
    throw new BadRequestException("Storage key must be a non-empty string.");
  }

  for (let i = 0; i < rawKey.length; i++) {
    const code = rawKey.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      throw new BadRequestException("Storage key contains invalid control characters.");
    }
  }

  if (rawKey.startsWith("/") || rawKey.endsWith("/") || rawKey.includes("\\")) {
    throw new BadRequestException("Storage key must be a relative POSIX path without backslashes.");
  }

  if (rawKey.includes("//") || ENCODED_TRAVERSAL_REGEX.test(rawKey)) {
    throw new BadRequestException("Storage key contains invalid path traversal sequences.");
  }

  const segments = rawKey.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      throw new BadRequestException("Storage key contains invalid '.' or '..' segments.");
    }
  }

  if (!VALID_KEY_REGEX.test(rawKey)) {
    throw new BadRequestException("Storage key contains unsupported characters.");
  }

  if (rawKey.toLowerCase().endsWith(".meta.json")) {
    throw new BadRequestException("Storage key cannot end with '.meta.json'.");
  }

  return rawKey;
}

export function encodeStoragePathSegments(normalizedKey: string): string {
  return normalizedKey
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function safeFromCodePoint(code: number): string {
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff
    ? String.fromCodePoint(code)
    : "";
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) =>
      safeFromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);?/g, (_m, dec: string) =>
      safeFromCodePoint(Number.parseInt(dec, 10)),
    )
    .replace(/&colon;/gi, ":");
}

function isDangerousUri(rawValue: string): boolean {
  const decoded = decodeHtmlEntities(rawValue);
  // Strip whitespace and control characters that browsers ignore inside URI schemes
  let compact = "";
  for (let i = 0; i < decoded.length; i++) {
    const code = decoded.charCodeAt(i);
    if (code > 0x20 && code !== 0x7f) {
      compact += decoded[i];
    }
  }
  const lower = compact.toLowerCase();

  if (
    lower.startsWith("javascript:") ||
    lower.startsWith("vbscript:") ||
    lower.startsWith("data:text/html") ||
    lower.startsWith("data:application/javascript")
  ) {
    return true;
  }

  if (lower.startsWith("data:image/svg+xml")) {
    const commaIdx = decoded.indexOf(",");
    if (commaIdx !== -1) {
      const meta = decoded.slice(0, commaIdx).toLowerCase();
      const payloadRaw = decoded.slice(commaIdx + 1);
      let nestedSvg: string;
      if (meta.includes(";base64")) {
        nestedSvg = Buffer.from(payloadRaw, "base64").toString("utf8");
      } else {
        try {
          nestedSvg = decodeURIComponent(payloadRaw);
        } catch {
          nestedSvg = payloadRaw;
        }
      }
      if (hasUnsafeSvgMarkup(nestedSvg)) {
        return true;
      }
    }
  }

  return false;
}

function hasUnsafeSvgMarkup(svgText: string): boolean {
  if (
    DANGEROUS_SVG_ELEMENTS_REGEX.test(svgText) ||
    INLINE_EVENT_HANDLER_REGEX.test(svgText) ||
    DTD_OR_ENTITY_REGEX.test(svgText)
  ) {
    return true;
  }

  URI_ATTR_REGEX.lastIndex = 0;
  let attrMatch: RegExpExecArray | null;
  while ((attrMatch = URI_ATTR_REGEX.exec(svgText)) !== null) {
    const val = attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? "";
    if (isDangerousUri(val)) {
      return true;
    }
  }

  CSS_URL_REGEX.lastIndex = 0;
  let cssMatch: RegExpExecArray | null;
  while ((cssMatch = CSS_URL_REGEX.exec(svgText)) !== null) {
    const val = cssMatch[1] ?? cssMatch[2] ?? cssMatch[3] ?? "";
    if (isDangerousUri(val)) {
      return true;
    }
  }

  return false;
}

function looksLikeSvgHeader(body: Buffer): boolean {
  const head = body.subarray(0, 4096).toString("utf8");
  const stripped = head
    .replace(/^\uFEFF/, "")
    .replace(/<\?xml[\s\S]*?\?>/gi, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .trimStart();

  return /<svg(?:\s|>|\/|$)/i.test(stripped);
}

export function assertSafeSvgPayload(
  normalizedKey: string,
  contentType: string,
  body: Buffer,
): void {
  const isSvg =
    contentType.toLowerCase().includes("image/svg+xml") ||
    normalizedKey.toLowerCase().endsWith(".svg") ||
    looksLikeSvgHeader(body);

  if (!isSvg) {
    return;
  }

  const utf8Text = body.toString("utf8");
  if (hasUnsafeSvgMarkup(utf8Text)) {
    throw new BadRequestException(
      "SVG payload contains forbidden active content, external entities, or unsafe URIs.",
    );
  }
}
