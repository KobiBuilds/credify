import { isPrefixedId, type EntityIdPrefix } from "./prefixed-id.util.js";

export const MAX_CURSOR_LENGTH = 256;

const BASE64URL_REGEX = /^[A-Za-z0-9_-]+$/;
const ISO_TIMESTAMP_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

export class InvalidCursorError extends Error {
  readonly code = "INVALID_CURSOR" as const;

  constructor(message: string) {
    super(message);
    this.name = "InvalidCursorError";
  }
}

export interface DecodedKeysetCursor {
  createdAt: Date;
  createdAtIso: string;
  id: string;
}

export interface DecodedRowIndexCursor {
  rowIndex: number;
}

function encodeBase64UrlUtf8(input: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(input, "utf8").toString("base64url");
  }
  const bytes = new TextEncoder().encode(input);
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64UrlUtf8(encoded: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(encoded, "base64url").toString("utf8");
  }
  const padded =
    encoded.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (encoded.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

function parseRawCursorObject(raw: string): Record<string, unknown> {
  if (raw.length === 0 || raw.length > MAX_CURSOR_LENGTH) {
    throw new InvalidCursorError("Cursor is empty or exceeds maximum length.");
  }
  if (!BASE64URL_REGEX.test(raw)) {
    throw new InvalidCursorError("Cursor contains invalid base64url characters.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodeBase64UrlUtf8(raw));
  } catch {
    throw new InvalidCursorError("Cursor could not be decoded as valid JSON.");
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidCursorError("Cursor payload must be a JSON object.");
  }

  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) {
    throw new InvalidCursorError("Unsupported cursor version.");
  }
  return obj;
}

export function encodeKeysetCursor(createdAt: Date | string, id: string): string {
  const iso = createdAt instanceof Date ? createdAt.toISOString() : createdAt;
  if (!ISO_TIMESTAMP_REGEX.test(iso) || Number.isNaN(Date.parse(iso))) {
    throw new InvalidCursorError("Cannot encode cursor with invalid createdAt timestamp.");
  }
  if (!id || typeof id !== "string") {
    throw new InvalidCursorError("Cannot encode cursor without entity id.");
  }
  return encodeBase64UrlUtf8(JSON.stringify({ v: 1, t: iso, id }));
}

export function decodeKeysetCursor(
  raw: string,
  expectedPrefix: EntityIdPrefix,
): DecodedKeysetCursor {
  const obj = parseRawCursorObject(raw);
  const t = obj.t;
  const id = obj.id;

  if (typeof t !== "string" || !ISO_TIMESTAMP_REGEX.test(t)) {
    throw new InvalidCursorError("Cursor timestamp is invalid.");
  }
  const createdAt = new Date(t);
  if (Number.isNaN(createdAt.getTime())) {
    throw new InvalidCursorError("Cursor timestamp could not be parsed.");
  }

  if (typeof id !== "string" || !isPrefixedId(id, expectedPrefix)) {
    throw new InvalidCursorError(
      `Cursor id does not match expected entity prefix "${expectedPrefix}_".`,
    );
  }

  return {
    createdAt,
    createdAtIso: createdAt.toISOString(),
    id,
  };
}

export function encodeRowIndexCursor(rowIndex: number): string {
  if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) {
    throw new InvalidCursorError("Row index cursor must be a non-negative integer.");
  }
  return encodeBase64UrlUtf8(JSON.stringify({ v: 1, r: rowIndex }));
}

export function decodeRowIndexCursor(raw: string): DecodedRowIndexCursor {
  const obj = parseRawCursorObject(raw);
  const r = obj.r;
  if (typeof r !== "number" || !Number.isSafeInteger(r) || r < 0) {
    throw new InvalidCursorError("Row index cursor must contain a non-negative integer.");
  }
  return { rowIndex: r };
}

/**
 * Builds an RFC 8288 `Link: <...>; rel="next"` header using exclusively the configured
 * `API_BASE_URL` origin (never trusting `Host` headers) and validated query parameters.
 */
export function buildNextPageLinkHeader(
  apiBaseUrl: string,
  v1Path: string,
  queryParams: Record<string, string | number | boolean | undefined | null>,
  nextCursor: string,
): string {
  const origin = new URL(apiBaseUrl).origin;
  const trimmedPath = v1Path.trim();
  const normalizedPath = trimmedPath.startsWith("/api/v1/")
    ? trimmedPath
    : trimmedPath.startsWith("/")
      ? `/api/v1${trimmedPath}`
      : `/api/v1/${trimmedPath}`;

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(queryParams)) {
    if (key === "cursor" || value === undefined || value === null || value === "") {
      continue;
    }
    search.set(key, String(value));
  }
  search.set("cursor", nextCursor);

  return `<${origin}${normalizedPath}?${search.toString()}>; rel="next"`;
}
