import { BadRequestException } from "@nestjs/common";

const VALID_KEY_REGEX = /^[a-zA-Z0-9!_.*'()-]+(?:\/[a-zA-Z0-9!_.*'()-]+)*$/;
const ENCODED_TRAVERSAL_REGEX = /%(?:2e|2f|5c)/i;
const DANGEROUS_SVG_ELEMENTS_REGEX =
  /<(?:script|foreignObject|iframe|object|embed|applet|animate|set|handler)\b/i;
const INLINE_EVENT_HANDLER_REGEX = /\bon[a-z0-9_-]+\s*=/i;
const DTD_OR_ENTITY_REGEX = /<!(?:DOCTYPE|ENTITY)\b/i;
const URI_ATTR_REGEX =
  /\b(?:href|xlink:href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
const SAFE_RASTER_DATA_URI_PREFIXES = [
  "data:image/png",
  "data:image/jpeg",
  "data:image/jpg",
  "data:image/webp",
  "data:image/gif",
] as const;
const MAX_NESTED_SVG_DATA_URI_DEPTH = 3;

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
  return Number.isInteger(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) =>
      safeFromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => safeFromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&colon;/gi, ":");
}

function stripAsciiWhitespaceAndControls(value: string): string {
  let compact = "";
  for (const ch of value) {
    const code = ch.charCodeAt(0);
    if (code > 0x20 && code !== 0x7f) {
      compact += ch;
    }
  }
  return compact;
}

function isSafeRasterDataUri(lowerCompact: string): boolean {
  return SAFE_RASTER_DATA_URI_PREFIXES.some(
    (prefix) => lowerCompact.startsWith(`${prefix},`) || lowerCompact.startsWith(`${prefix};`),
  );
}

function extractCssUrlValue(rawInsideParens: string): string {
  const trimmed = rawInsideParens.trim();
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    const closingIdx = trimmed.indexOf(quote, 1);
    return closingIdx !== -1 ? trimmed.slice(1, closingIdx) : trimmed.slice(1);
  }
  return trimmed;
}

/**
 * Strictly single-pass O(n) CSS `url(...)` extractor avoiding regex backtracking
 * on repeated unclosed `url((` sequences.
 */
function extractCssUrlValues(svgText: string): string[] {
  const values: string[] = [];
  const lower = svgText.toLowerCase();
  let urlIdx = lower.indexOf("url(", 0);
  let closeIdx = -1;

  while (urlIdx !== -1) {
    const contentStart = urlIdx + 4;
    const nextUrlIdx = lower.indexOf("url(", contentStart);
    if (closeIdx < contentStart) {
      closeIdx = lower.indexOf(")", contentStart);
    }
    if (closeIdx === -1) {
      const lastUrlIdx = nextUrlIdx === -1 ? urlIdx : lower.lastIndexOf("url(");
      values.push(extractCssUrlValue(svgText.slice(lastUrlIdx + 4)));
      break;
    }
    if (nextUrlIdx !== -1 && nextUrlIdx < closeIdx) {
      urlIdx = nextUrlIdx;
      continue;
    }
    values.push(extractCssUrlValue(svgText.slice(contentStart, closeIdx)));
    urlIdx = nextUrlIdx;
  }

  return values;
}

function isDangerousUri(rawValue: string, blockExternalUris = false, depth = 0): boolean {
  if (typeof rawValue !== "string") {
    return true;
  }
  const decoded = decodeHtmlEntities(rawValue);
  // Strip whitespace and control characters that browsers ignore inside URI schemes
  const lower = stripAsciiWhitespaceAndControls(decoded).toLowerCase();

  if (lower.startsWith("javascript:") || lower.startsWith("vbscript:")) {
    return true;
  }

  if (lower.startsWith("data:")) {
    if (lower.startsWith("data:image/svg+xml,") || lower.startsWith("data:image/svg+xml;")) {
      if (depth >= MAX_NESTED_SVG_DATA_URI_DEPTH) {
        return true;
      }
      const commaIdx = decoded.indexOf(",");
      if (commaIdx === -1) {
        return true;
      }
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
      return hasUnsafeSvgMarkup(nestedSvg, blockExternalUris, depth + 1);
    }

    // Strict allowlist for all data: URIs: permit only safe raster image payloads,
    // blocking data:text/html, data:application/xhtml+xml, data:text/javascript, etc.
    return !isSafeRasterDataUri(lower);
  }

  if (blockExternalUris) {
    if (lower.length === 0 || lower.startsWith("#")) {
      return false;
    }
    return true;
  }

  return false;
}

function hasUnsafeSvgMarkup(svgText: string, blockExternalUris = false, depth = 0): boolean {
  if (
    DANGEROUS_SVG_ELEMENTS_REGEX.test(svgText) ||
    INLINE_EVENT_HANDLER_REGEX.test(svgText) ||
    DTD_OR_ENTITY_REGEX.test(svgText)
  ) {
    return true;
  }

  for (const attrMatch of svgText.matchAll(URI_ATTR_REGEX)) {
    const val = attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? "";
    if (isDangerousUri(val, blockExternalUris, depth)) {
      return true;
    }
  }

  for (const val of extractCssUrlValues(svgText)) {
    if (isDangerousUri(val, blockExternalUris, depth)) {
      return true;
    }
  }

  return false;
}

function looksLikeSvgHeader(body: Buffer): boolean {
  const head = body.subarray(0, 4096).toString("utf8");
  let pos = head.startsWith("\uFEFF") ? 1 : 0;

  while (pos < head.length) {
    while (pos < head.length && head.charCodeAt(pos) <= 0x20) {
      pos += 1;
    }
    if (head.slice(pos, pos + 5).toLowerCase() === "<?xml") {
      const endIdx = head.indexOf("?>", pos + 5);
      if (endIdx === -1) {
        break;
      }
      pos = endIdx + 2;
      continue;
    }
    if (head.startsWith("<!--", pos)) {
      const endIdx = head.indexOf("-->", pos + 4);
      if (endIdx === -1) {
        break;
      }
      pos = endIdx + 3;
      continue;
    }
    break;
  }

  return /<svg(?:\s|>|\/|$)/i.test(head.slice(pos));
}

export function assertSafeSvgPayload(
  normalizedKey: string,
  contentType: string,
  body: Buffer,
  options?: { blockExternalUris?: boolean },
): void {
  const isSvg =
    contentType.toLowerCase().includes("image/svg+xml") ||
    normalizedKey.toLowerCase().endsWith(".svg") ||
    looksLikeSvgHeader(body);

  if (!isSvg) {
    return;
  }

  const utf8Text = body.toString("utf8");
  if (hasUnsafeSvgMarkup(utf8Text, options?.blockExternalUris === true)) {
    throw new BadRequestException(
      "SVG payload contains forbidden active content, external entities, or unsafe URIs.",
    );
  }
}
