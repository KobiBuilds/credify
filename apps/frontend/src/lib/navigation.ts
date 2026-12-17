import { hasAsciiControlChars, sanitizeRelativeReturnTo } from "@credify/helpers";

const FORBIDDEN_NATIVE_SCHEMES = new Set([
  "javascript:",
  "data:",
  "vbscript:",
  "file:",
  "blob:",
  "about:",
]);

export interface SanitizeExternalUrlOptions {
  /** Allowed safe relative path prefixes (e.g. `["/api/storage/public/"]`). */
  allowRelativePaths?: readonly string[];
  /** Allow plaintext `http://` for loopback hosts (`localhost`, `127.0.0.1`, `[::1]`). Defaults to `true`. */
  allowLoopbackHttp?: boolean;
  /** Explicit native URI schemes (e.g. `["cursor:", "claude:"]`) for desktop OAuth callbacks. */
  allowNativeSchemes?: readonly string[];
}

export function isLoopbackOriginUrl(raw: string | null | undefined): boolean {
  if (!raw || !raw.trim()) {
    return false;
  }
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
  } catch {
    return false;
  }
}

export function sanitizeExternalUrl(
  raw: string | null | undefined,
  options: SanitizeExternalUrlOptions = {},
): string | null {
  if (!raw || typeof raw !== "string" || hasAsciiControlChars(raw)) {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return null;
  }

  if (options.allowRelativePaths && options.allowRelativePaths.length > 0) {
    const matchesRelativePrefix = options.allowRelativePaths.some((prefix) =>
      trimmed.startsWith(prefix),
    );
    if (
      matchesRelativePrefix &&
      trimmed.startsWith("/") &&
      !trimmed.startsWith("//") &&
      !trimmed.startsWith("/\\") &&
      !trimmed.includes("\\")
    ) {
      const pathPart = trimmed.split(/[?#]/, 1)[0] ?? "";
      if (pathPart.split("/").includes("..")) {
        return null;
      }
      try {
        const decoded = decodeURIComponent(pathPart);
        if (
          hasAsciiControlChars(decoded) ||
          decoded.includes("\\") ||
          decoded.split("/").includes("..")
        ) {
          return null;
        }
      } catch {
        return null;
      }
      return trimmed;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "https:") {
    return parsed.toString();
  }

  const allowLoopbackHttp = options.allowLoopbackHttp ?? true;
  if (allowLoopbackHttp && protocol === "http:") {
    const host = parsed.hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1") {
      return parsed.toString();
    }
  }

  if (options.allowNativeSchemes && options.allowNativeSchemes.length > 0) {
    const normalizedAllowed = options.allowNativeSchemes
      .map((s) => {
        const lower = s.trim().toLowerCase();
        return lower.endsWith(":") ? lower : `${lower}:`;
      })
      .filter((s) => !FORBIDDEN_NATIVE_SCHEMES.has(s) && s !== "http:" && s !== "https:");
    if (normalizedAllowed.includes(protocol)) {
      return parsed.toString();
    }
  }

  return null;
}

export function isSafeExternalHttpUrl(
  raw: string | null | undefined,
  options: Omit<SanitizeExternalUrlOptions, "allowNativeSchemes"> = {},
): boolean {
  return sanitizeExternalUrl(raw, options) !== null;
}

export function safeNavigateExternal(
  raw: string | null | undefined,
  options: SanitizeExternalUrlOptions = {},
  targetWindow: { location: { assign: (url: string) => void } } | undefined = typeof window !==
  "undefined"
    ? window
    : undefined,
): boolean {
  const safe = sanitizeExternalUrl(raw, options);
  if (!safe || !targetWindow) {
    return false;
  }
  targetWindow.location.assign(safe);
  return true;
}

export function safeOpenExternal(
  raw: string | null | undefined,
  options: SanitizeExternalUrlOptions = {},
  targetWindow: { open: typeof window.open } | undefined = typeof window !== "undefined"
    ? window
    : undefined,
): boolean {
  const safe = sanitizeExternalUrl(raw, options);
  if (!safe || !targetWindow) {
    return false;
  }
  targetWindow.open(safe, "_blank", "noopener,noreferrer");
  return true;
}

export function sanitizeClientReturnTo(raw: string | null | undefined, fallback = "/"): string {
  return sanitizeRelativeReturnTo(raw, fallback);
}

export function slugifyName(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 63)
    .replace(/-+$/, "");

  return base;
}

export function buildOAuthStartUrl(
  apiBaseUrl: string,
  providerId: string,
  options: { inviteToken?: string | null; returnTo?: string } = {},
): string {
  const normalizedBase = apiBaseUrl.replace(/\/+$/, "");
  const params = new URLSearchParams();
  if (options.inviteToken) {
    params.set("inviteToken", options.inviteToken);
  }
  if (options.returnTo) {
    params.set("returnTo", sanitizeClientReturnTo(options.returnTo, "/"));
  }
  const qs = params.toString();
  return `${normalizedBase}/auth/oauth/${encodeURIComponent(providerId)}${qs ? `?${qs}` : ""}`;
}
