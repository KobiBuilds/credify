import { BadRequestException } from "@nestjs/common";

const VALID_KEY_REGEX = /^[a-zA-Z0-9!_.*'()-]+(?:\/[a-zA-Z0-9!_.*'()-]+)*$/;
const ENCODED_TRAVERSAL_REGEX = /%(?:2e|2f|5c)/i;
const SAFE_RASTER_DATA_URI_PREFIXES = [
  "data:image/png",
  "data:image/jpeg",
  "data:image/jpg",
  "data:image/webp",
  "data:image/gif",
] as const;
const MAX_NESTED_SVG_DATA_URI_DEPTH = 3;
const MAX_SVG_XML_NESTING_DEPTH = 256;
const SVG_SNIFF_SCAN_LIMIT_BYTES = 65_536;

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";
const XML_NS = "http://www.w3.org/XML/1998/namespace";
const OBV3_NAMESPACES = new Set([
  "https://purl.imsglobal.org/ob/v3p0",
  "https://purl.imsglobal.org/spec/ob/v3p0",
]);

const ALLOWED_SVG_ELEMENTS = new Set([
  // Structural & container
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "switch",
  "metadata",
  "title",
  "desc",
  "a",
  // Shapes
  "circle",
  "ellipse",
  "line",
  "path",
  "polygon",
  "polyline",
  "rect",
  // Text
  "text",
  "tspan",
  "textpath",
  // Images
  "image",
  // Paint servers, clipping, masking, markers
  "lineargradient",
  "radialgradient",
  "stop",
  "pattern",
  "clippath",
  "mask",
  "marker",
  // Static filter primitives (feImage intentionally excluded)
  "filter",
  "feblend",
  "fecolormatrix",
  "fecomponenttransfer",
  "fecomposite",
  "feconvolvematrix",
  "fediffuselighting",
  "fedisplacementmap",
  "fedistantlight",
  "fedropshadow",
  "feflood",
  "fefunca",
  "fefuncb",
  "fefuncg",
  "fefuncr",
  "fegaussianblur",
  "femerge",
  "femergenode",
  "femorphology",
  "feoffset",
  "fepointlight",
  "fespecularlighting",
  "fespotlight",
  "fetile",
  "feturbulence",
  // Styling (text content validated strictly)
  "style",
]);

const ALLOWED_ATTR_NAMESPACES = new Set([SVG_NS, XLINK_NS, XML_NS]);

const URI_LOCAL_ATTRIBUTES = new Set([
  "href",
  "src",
  "action",
  "formaction",
  "poster",
  "data",
  "from",
  "to",
  "values",
  "begin",
  "end",
]);

const CSS_FUNC_ATTR_LOCAL_NAMES = new Set([
  "fill",
  "stroke",
  "filter",
  "clip-path",
  "mask",
  "marker",
  "marker-start",
  "marker-mid",
  "marker-end",
  "cursor",
]);

const XML_NAME_REGEX = /^[A-Za-z_][A-Za-z0-9._-]*$/;

export function isSvgAsset(normalizedKey: string, contentType?: string): boolean {
  return (
    (contentType ?? "").toLowerCase().includes("svg") ||
    normalizedKey.toLowerCase().endsWith(".svg")
  );
}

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

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);?/g, (_m, hex: string) =>
      safeFromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#([0-9]+);?/g, (_m, dec: string) => safeFromCodePoint(Number.parseInt(dec, 10)))
    .replace(/&colon;/gi, ":")
    .replace(/&tab;/gi, "\t")
    .replace(/&newline;/gi, "\n")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

/**
 * Unescapes CSS backslash escapes (`\75` -> `u`, `\u` -> `u`) in linear time so obfuscated
 * `@import`, `url(...)`, `expression(`, or `javascript:` cannot bypass inspection.
 */
function unescapeCssText(cssText: string): string {
  let out = "";
  const len = cssText.length;
  let i = 0;

  while (i < len) {
    const ch = cssText[i];
    if (ch !== "\\" || i + 1 >= len) {
      out += ch;
      i += 1;
      continue;
    }

    const next = cssText[i + 1];
    if (next === "\n" || next === "\r") {
      i += next === "\r" && cssText[i + 2] === "\n" ? 3 : 2;
      continue;
    }

    let hexEnd = i + 1;
    while (hexEnd < len && hexEnd - (i + 1) < 6 && /[0-9a-fA-F]/.test(cssText[hexEnd] ?? "")) {
      hexEnd += 1;
    }

    if (hexEnd > i + 1) {
      const code = Number.parseInt(cssText.slice(i + 1, hexEnd), 16);
      out += safeFromCodePoint(code);
      i = hexEnd;
      if (
        i < len &&
        (cssText[i] === " " || cssText[i] === "\t" || cssText[i] === "\n" || cssText[i] === "\r")
      ) {
        if (cssText[i] === "\r" && cssText[i + 1] === "\n") {
          i += 2;
        } else {
          i += 1;
        }
      }
      continue;
    }

    out += next;
    i += 2;
  }

  return out;
}

/**
 * Quote-aware CSS comment stripper executed BEFORE CSS escape unescaping so string
 * literals like `"/*"` or escapes like `\2f*` cannot swallow subsequent CSS declarations.
 * Returns `null` on unclosed `/*` comments (fail closed).
 */
function stripCssComments(cssText: string): string | null {
  let out = "";
  let i = 0;
  const len = cssText.length;
  let activeQuote: string | null = null;

  while (i < len) {
    const ch = cssText[i];

    if (activeQuote !== null) {
      out += ch;
      if (ch === "\\" && i + 1 < len) {
        if (cssText[i + 1] === "\r" && i + 2 < len && cssText[i + 2] === "\n") {
          out += "\r\n";
          i += 3;
          continue;
        }
        out += cssText[i + 1];
        i += 2;
        continue;
      }
      if (ch === "\n" || ch === "\r" || ch === "\f") {
        // CSS Syntax Level 3 §4.3.4: unescaped newline terminates a string as <bad-string-token>;
        // fail closed so quote state can never desynchronize from browsers.
        return null;
      }
      if (ch === activeQuote) {
        activeQuote = null;
      }
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'") {
      activeQuote = ch;
      out += ch;
      i += 1;
      continue;
    }

    if (ch === "/" && i + 1 < len && cssText[i + 1] === "*") {
      const end = cssText.indexOf("*/", i + 2);
      if (end === -1) {
        return null;
      }
      i = end + 2;
      continue;
    }

    out += ch;
    i += 1;
  }

  if (activeQuote !== null) {
    return null;
  }

  return out;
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

/**
 * Forgiving WHATWG Fetch `data:` percent-decoder.
 * Decodes every valid `%XX` UTF-8 byte sequence while preserving literal `%` characters
 * (such as `width="100%"` or malformed `%ZZ`) so `%ZZ` can never disable decoding of `%3Cscript%3E`.
 */
function decodePercentForgiving(raw: string): string {
  const bytes: number[] = [];
  const len = raw.length;
  let i = 0;
  const encoder = new TextEncoder();

  while (i < len) {
    if (i + 2 < len && raw[i] === "%") {
      const hex = raw.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 3;
        continue;
      }
    }
    const ch = raw[i];
    const code = raw.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      for (const b of encoder.encode(ch)) {
        bytes.push(b);
      }
    }
    i += 1;
  }

  return Buffer.from(bytes).toString("utf8");
}

/**
 * Strictly linear O(n) quote-aware CSS `url(...)` extractor.
 * Never skips an outer quoted `url("...#url(#ok)")` payload and fails closed on
 * malformed/unclosed `url(` syntax or nested unquoted `url(`.
 */
function extractCssUrlValues(cssText: string): { values: string[]; malformed: boolean } {
  const values: string[] = [];
  const lower = cssText.toLowerCase();
  const len = cssText.length;
  let i = 0;

  while (i < len) {
    const urlIdx = lower.indexOf("url(", i);
    if (urlIdx === -1) {
      break;
    }

    let cursor = urlIdx + 4;
    while (cursor < len && cssText.charCodeAt(cursor) <= 0x20) {
      cursor += 1;
    }
    if (cursor >= len) {
      return { values, malformed: true };
    }

    const firstCh = cssText[cursor];
    if (firstCh === '"' || firstCh === "'") {
      const quote = firstCh;
      cursor += 1;
      const valStart = cursor;
      let closed = false;
      while (cursor < len) {
        const ch = cssText[cursor];
        if (ch === "\\" && cursor + 1 < len) {
          cursor += 2;
          continue;
        }
        if (ch === quote) {
          closed = true;
          break;
        }
        cursor += 1;
      }
      if (!closed) {
        return { values, malformed: true };
      }
      values.push(cssText.slice(valStart, cursor));
      cursor += 1;
      while (cursor < len && cssText.charCodeAt(cursor) <= 0x20) {
        cursor += 1;
      }
      if (cursor >= len || cssText[cursor] !== ")") {
        return { values, malformed: true };
      }
      i = cursor + 1;
      continue;
    }

    const closeIdx = cssText.indexOf(")", cursor);
    if (closeIdx === -1) {
      return { values, malformed: true };
    }
    const rawUnquoted = cssText.slice(cursor, closeIdx).trim();
    if (rawUnquoted.toLowerCase().includes("url(")) {
      return { values, malformed: true };
    }
    values.push(rawUnquoted);
    i = closeIdx + 1;
  }

  return { values, malformed: false };
}

function isDangerousUri(rawValue: string, blockExternalUris = false, depth = 0): boolean {
  if (typeof rawValue !== "string") {
    return true;
  }
  const decoded = decodeXmlEntities(rawValue);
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
      const nestedSvg = meta.includes(";base64")
        ? Buffer.from(payloadRaw, "base64").toString("utf8")
        : decodePercentForgiving(payloadRaw);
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

function hasUnsafeCssContent(rawCss: string, blockExternalUris: boolean, depth: number): boolean {
  const xmlDecoded = decodeXmlEntities(rawCss);
  const commentsStripped = stripCssComments(xmlDecoded);
  if (commentsStripped === null) {
    return true;
  }
  const normalized = unescapeCssText(commentsStripped);
  const lower = normalized.toLowerCase();

  if (
    lower.includes("@import") ||
    lower.includes("expression(") ||
    lower.includes("-moz-binding") ||
    lower.includes("behavior:") ||
    lower.includes("javascript:") ||
    lower.includes("vbscript:")
  ) {
    return true;
  }

  const extracted = extractCssUrlValues(normalized);
  if (extracted.malformed) {
    return true;
  }
  for (const val of extracted.values) {
    if (isDangerousUri(val, blockExternalUris, depth)) {
      return true;
    }
  }

  return false;
}

interface ParsedQName {
  prefix: string | null;
  local: string;
}

function parseXmlQName(raw: string): ParsedQName | null {
  const colonIdx = raw.indexOf(":");
  if (colonIdx === -1) {
    return XML_NAME_REGEX.test(raw) ? { prefix: null, local: raw } : null;
  }
  if (raw.indexOf(":", colonIdx + 1) !== -1) {
    return null;
  }
  const prefix = raw.slice(0, colonIdx);
  const local = raw.slice(colonIdx + 1);
  if (!XML_NAME_REGEX.test(prefix) || !XML_NAME_REGEX.test(local)) {
    return null;
  }
  return { prefix, local };
}

interface ElementFrame {
  qname: string;
  localLower: string;
  namespace: string;
  namespaces: Map<string, string>;
  defaultNamespace: string;
  styleChunks?: string[];
}

/**
 * Strictly linear O(n) XML/SVG allowlist validator.
 * Rejects malformed XML, DTDs/ENTITY declarations, non-leading/non-`xml` Processing Instructions
 * (including `<?xml-stylesheet?>`), disallowed namespaces (e.g. XHTML/MathML), non-allowlisted
 * elements regardless of prefix, inline event handlers, dangerous/external URIs, and obfuscated CSS.
 */
function hasUnsafeSvgMarkup(svgText: string, blockExternalUris = false, depth = 0): boolean {
  if (depth > MAX_NESTED_SVG_DATA_URI_DEPTH || svgText.length === 0) {
    return true;
  }

  const len = svgText.length;
  let pos = svgText.startsWith("\uFEFF") ? 1 : 0;
  let sawXmlDeclaration = false;
  let sawRootElement = false;
  let rootClosed = false;

  const stack: ElementFrame[] = [];

  const isAsciiWs = (idx: number): boolean => {
    const code = svgText.charCodeAt(idx);
    return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d;
  };

  while (pos < len) {
    const lt = svgText.indexOf("<", pos);
    if (lt === -1) {
      // Trailing text after last tag
      const trailing = svgText.slice(pos);
      if (!sawRootElement || !rootClosed) {
        return true;
      }
      for (let i = 0; i < trailing.length; i++) {
        const code = trailing.charCodeAt(i);
        if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
          return true;
        }
      }
      break;
    }

    // Text node between pos and lt
    if (lt > pos) {
      const textChunk = svgText.slice(pos, lt);
      if (stack.length === 0) {
        // Only whitespace is legal outside the root element
        for (let i = 0; i < textChunk.length; i++) {
          const code = textChunk.charCodeAt(i);
          if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
            return true;
          }
        }
      } else {
        const current = stack[stack.length - 1];
        if (current && current.localLower === "style" && current.styleChunks) {
          current.styleChunks.push(textChunk);
        }
      }
    }

    pos = lt;
    if (pos + 1 >= len) {
      return true;
    }

    const nextCh = svgText[pos + 1];

    // 1. Processing Instruction: `<?...?>`
    if (nextCh === "?") {
      const piEnd = svgText.indexOf("?>", pos + 2);
      if (piEnd === -1) {
        return true;
      }
      // Only a single leading `<?xml ...?>` declaration before the root element is permitted.
      // Reject `<?xml-stylesheet ...?>`, duplicate `<?xml?>`, and all other PIs.
      if (sawRootElement || sawXmlDeclaration) {
        return true;
      }
      const piBody = svgText.slice(pos + 2, piEnd);
      const targetMatch = /^([A-Za-z_][A-Za-z0-9._-]*)(?:[\s]|$)/.exec(piBody);
      if (!targetMatch || targetMatch[1]?.toLowerCase() !== "xml") {
        return true;
      }
      sawXmlDeclaration = true;
      pos = piEnd + 2;
      continue;
    }

    // 2. Comment (`<!--...-->`), CDATA (`<![CDATA[...]]>`), or forbidden DTD/ENTITY (`<!...`)
    if (nextCh === "!") {
      if (svgText.startsWith("<!--", pos)) {
        const commentEnd = svgText.indexOf("-->", pos + 4);
        if (commentEnd === -1) {
          return true;
        }
        pos = commentEnd + 3;
        continue;
      }

      if (svgText.startsWith("<![CDATA[", pos)) {
        const cdataEnd = svgText.indexOf("]]>", pos + 9);
        if (cdataEnd === -1) {
          return true;
        }
        const current = stack[stack.length - 1];
        if (!current) {
          return true;
        }
        const cdataText = svgText.slice(pos + 9, cdataEnd);
        if (current.localLower === "credential" && OBV3_NAMESPACES.has(current.namespace)) {
          // Baked OBv3 JSON-LD payload inside <openbadges:credential><![CDATA[...]]></openbadges:credential>
          pos = cdataEnd + 3;
          continue;
        }
        if (current.localLower === "style" && current.styleChunks) {
          current.styleChunks.push(cdataText);
          pos = cdataEnd + 3;
          continue;
        }
        // Reject unexpected CDATA sections elsewhere to prevent parser-differential smuggling
        return true;
      }

      // Reject all <!DOCTYPE, <!ENTITY, <!ELEMENT, <!ATTLIST, <!NOTATION, etc.
      return true;
    }

    // 3. Closing tag: `</name>`
    if (nextCh === "/") {
      pos += 2;
      const nameStart = pos;
      while (pos < len && !isAsciiWs(pos) && svgText[pos] !== ">") {
        pos += 1;
      }
      const closeQName = svgText.slice(nameStart, pos);
      while (pos < len && isAsciiWs(pos)) {
        pos += 1;
      }
      if (pos >= len || svgText[pos] !== ">") {
        return true;
      }
      pos += 1;

      const popped = stack.pop();
      if (!popped || popped.qname !== closeQName) {
        return true;
      }
      if (
        popped.localLower === "style" &&
        popped.styleChunks &&
        hasUnsafeCssContent(popped.styleChunks.join(""), blockExternalUris, depth)
      ) {
        return true;
      }
      if (stack.length === 0) {
        rootClosed = true;
      }
      continue;
    }

    // 4. Opening / self-closing tag: `<name ...>`
    if (rootClosed || stack.length >= MAX_SVG_XML_NESTING_DEPTH) {
      return true;
    }
    // Disallow child elements inside <style> (CSS text/CDATA only)
    if (stack.length > 0 && stack[stack.length - 1]?.localLower === "style") {
      return true;
    }

    pos += 1;
    const tagStart = pos;
    while (pos < len && !isAsciiWs(pos) && svgText[pos] !== ">" && svgText[pos] !== "/") {
      pos += 1;
    }
    const rawTagName = svgText.slice(tagStart, pos);
    const parsedTag = parseXmlQName(rawTagName);
    if (!parsedTag) {
      return true;
    }

    // Parse attributes in strict O(n) single pass
    const attrs: Array<{ rawName: string; parsed: ParsedQName; value: string }> = [];
    const seenAttrNames = new Set<string>();
    let selfClosing = false;

    while (pos < len) {
      while (pos < len && isAsciiWs(pos)) {
        pos += 1;
      }
      if (pos >= len) {
        return true;
      }
      if (svgText[pos] === ">") {
        pos += 1;
        break;
      }
      if (svgText[pos] === "/") {
        if (svgText[pos + 1] !== ">") {
          return true;
        }
        selfClosing = true;
        pos += 2;
        break;
      }

      const attrStart = pos;
      while (
        pos < len &&
        !isAsciiWs(pos) &&
        svgText[pos] !== "=" &&
        svgText[pos] !== ">" &&
        svgText[pos] !== "/"
      ) {
        pos += 1;
      }
      const rawAttrName = svgText.slice(attrStart, pos);
      const parsedAttr = parseXmlQName(rawAttrName);
      if (!parsedAttr || seenAttrNames.has(rawAttrName)) {
        return true;
      }
      seenAttrNames.add(rawAttrName);

      while (pos < len && isAsciiWs(pos)) {
        pos += 1;
      }
      if (pos >= len || svgText[pos] !== "=") {
        return true;
      }
      pos += 1;
      while (pos < len && isAsciiWs(pos)) {
        pos += 1;
      }
      if (pos >= len) {
        return true;
      }

      const quote = svgText[pos];
      if (quote !== '"' && quote !== "'") {
        return true;
      }
      pos += 1;
      const valStart = pos;
      const valEnd = svgText.indexOf(quote, valStart);
      if (valEnd === -1) {
        return true;
      }
      const attrValue = svgText.slice(valStart, valEnd);
      pos = valEnd + 1;

      attrs.push({ rawName: rawAttrName, parsed: parsedAttr, value: attrValue });
    }

    // Build scoped XML namespace map for this element
    const parent = stack[stack.length - 1];
    const namespaces = new Map<string, string>(parent ? parent.namespaces : [["xml", XML_NS]]);
    let defaultNamespace = parent ? parent.defaultNamespace : SVG_NS;

    for (const attr of attrs) {
      if (attr.parsed.prefix === null && attr.parsed.local === "xmlns") {
        defaultNamespace = decodeXmlEntities(attr.value).trim();
      } else if (attr.parsed.prefix === "xmlns") {
        namespaces.set(attr.parsed.local, decodeXmlEntities(attr.value).trim());
      }
    }

    // Resolve element namespace & enforce strict allowlist
    let elemNs: string;
    if (parsedTag.prefix === null) {
      elemNs = defaultNamespace;
    } else {
      const resolved = namespaces.get(parsedTag.prefix);
      if (!resolved) {
        return true;
      }
      elemNs = resolved;
    }

    const elemLocalLower = parsedTag.local.toLowerCase();

    if (!sawRootElement) {
      sawRootElement = true;
      if (elemLocalLower !== "svg" || elemNs !== SVG_NS) {
        return true;
      }
    } else if (elemNs === SVG_NS) {
      if (!ALLOWED_SVG_ELEMENTS.has(elemLocalLower)) {
        return true;
      }
    } else if (OBV3_NAMESPACES.has(elemNs)) {
      if (elemLocalLower !== "credential") {
        return true;
      }
    } else {
      // Disallowed XML namespace (e.g. XHTML, MathML, arbitrary namespace)
      return true;
    }

    // Validate all non-xmlns attributes on this element
    for (const attr of attrs) {
      if (
        (attr.parsed.prefix === null && attr.parsed.local === "xmlns") ||
        attr.parsed.prefix === "xmlns"
      ) {
        continue;
      }

      if (attr.parsed.prefix !== null) {
        const attrNs = namespaces.get(attr.parsed.prefix);
        if (!attrNs || !ALLOWED_ATTR_NAMESPACES.has(attrNs)) {
          return true;
        }
      }

      const attrLocalLower = attr.parsed.local.toLowerCase();

      // Reject ALL inline event handlers (on*) and XML Events (`event`) regardless of prefix
      if (/^on[a-z0-9_-]*$/.test(attrLocalLower) || attrLocalLower === "event") {
        return true;
      }

      if (attrLocalLower === "style") {
        if (hasUnsafeCssContent(attr.value, blockExternalUris, depth)) {
          return true;
        }
        continue;
      }

      if (URI_LOCAL_ATTRIBUTES.has(attrLocalLower)) {
        // On <use>, strictly forbid all external references (internal #fragment only)
        const forceInternalOnly = elemLocalLower === "use" || blockExternalUris;
        if (isDangerousUri(attr.value, forceInternalOnly, depth)) {
          return true;
        }
        continue;
      }

      if (CSS_FUNC_ATTR_LOCAL_NAMES.has(attrLocalLower)) {
        if (hasUnsafeCssContent(attr.value, blockExternalUris, depth)) {
          return true;
        }
      }
    }

    if (selfClosing) {
      if (stack.length === 0) {
        rootClosed = true;
      }
    } else {
      stack.push({
        qname: rawTagName,
        localLower: elemLocalLower,
        namespace: elemNs,
        namespaces,
        defaultNamespace,
        ...(elemLocalLower === "style" ? { styleChunks: [] } : {}),
      });
    }
  }

  return !sawRootElement || !rootClosed || stack.length !== 0;
}

function looksLikeSvgHeader(body: Buffer): boolean {
  const initialLen = Math.min(body.length, SVG_SNIFF_SCAN_LIMIT_BYTES);
  let head = body.subarray(0, initialLen).toString("utf8");
  let pos = head.startsWith("\uFEFF") ? 1 : 0;

  while (pos < head.length) {
    while (pos < head.length && head.charCodeAt(pos) <= 0x20) {
      pos += 1;
    }
    if (head.startsWith("<?", pos)) {
      const piSlice = head.slice(pos + 2, pos + 32);
      const isXmlDecl = /^xml(?:[\s?]|$)/i.test(piSlice);
      if (!isXmlDecl) {
        // Any non-`<?xml` Processing Instruction (e.g. `<?xml-stylesheet?>` or `<?foo ?>`)
        // routes through strict XML/SVG validation so spoofed uploads cannot smuggle PIs.
        return true;
      }
      let endIdx = head.indexOf("?>", pos + 5);
      if (endIdx === -1 && head.length < body.length) {
        head = body.toString("utf8");
        endIdx = head.indexOf("?>", pos + 5);
      }
      if (endIdx === -1) {
        return true;
      }
      pos = endIdx + 2;
      continue;
    }
    if (head.startsWith("<!--", pos)) {
      let endIdx = head.indexOf("-->", pos + 4);
      if (endIdx === -1 && head.length < body.length) {
        head = body.toString("utf8");
        endIdx = head.indexOf("-->", pos + 4);
      }
      if (endIdx === -1) {
        break;
      }
      pos = endIdx + 3;
      continue;
    }
    if (head.slice(pos, pos + 9).toLowerCase() === "<!doctype") {
      const gtIdx = head.indexOf(">", pos + 9);
      const slice = gtIdx === -1 ? head.slice(pos) : head.slice(pos, gtIdx + 1);
      if (/\bsvg\b/i.test(slice)) {
        return true;
      }
      break;
    }
    break;
  }

  const remaining = head.slice(pos, pos + 256);
  return /^<(?:[A-Za-z_][A-Za-z0-9._-]*:)?svg(?:\s|>|\/|$)/i.test(remaining);
}

export function assertSafeSvgPayload(
  normalizedKey: string,
  contentType: string,
  body: Buffer,
  options?: { blockExternalUris?: boolean },
): void {
  const isSvg = isSvgAsset(normalizedKey, contentType) || looksLikeSvgHeader(body);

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
