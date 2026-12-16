const SCHEME_PREFIX_REGEX = /^\/?[a-zA-Z][a-zA-Z0-9+.-]*:/;

/**
 * Checks for ASCII control characters (0x00..0x1f and 0x7f) without triggering ESLint
 * `no-control-regex`. Browsers strip tabs/newlines during WHATWG URL parsing, so raw
 * redirect inputs containing control characters (e.g. `/\t/evil.com`) MUST be rejected
 * before `.trim()` or URL normalization.
 */
export function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes an application-relative `returnTo` path against open redirects, including
 * control-character smuggling (`/\t/evil.com`, `\t//evil.com`, `\r\n`, NUL), backslash
 * authority tricks (`/\evil.com`), protocol-relative URLs (`//evil.com`), and scheme
 * prefixes (`javascript:`, `/https://`).
 */
export function sanitizeRelativeReturnTo(raw: string | null | undefined, fallback = "/"): string {
  if (typeof raw !== "string" || raw.length === 0) {
    return fallback;
  }

  // Reject ASCII control chars on the raw input BEFORE .trim()
  if (hasAsciiControlChars(raw)) {
    return fallback;
  }

  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    SCHEME_PREFIX_REGEX.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "https://credify.invalid");
    if (
      parsed.origin !== "https://credify.invalid" ||
      parsed.username !== "" ||
      parsed.password !== "" ||
      !parsed.pathname.startsWith("/") ||
      parsed.pathname.startsWith("//")
    ) {
      return fallback;
    }
  } catch {
    return fallback;
  }

  return trimmed;
}

/**
 * Strict validator for Learner Backpack OBv3 OAuth magic-link `returnTo` paths.
 * Permits only relative `/backpack/oauth/authorize?<query>` destinations with zero
 * control characters, backslashes, or scheme markers.
 */
export function isSafeBackpackOAuthReturnTo(raw: string | null | undefined): boolean {
  if (typeof raw !== "string" || raw.length === 0 || hasAsciiControlChars(raw)) {
    return false;
  }

  const sanitized = sanitizeRelativeReturnTo(raw, "");
  if (
    !sanitized ||
    !sanitized.startsWith("/backpack/oauth/authorize?") ||
    sanitized.includes("://")
  ) {
    return false;
  }

  try {
    const parsed = new URL(sanitized, "https://credify.invalid");
    return (
      parsed.origin === "https://credify.invalid" &&
      parsed.pathname === "/backpack/oauth/authorize" &&
      parsed.search.length > 1
    );
  } catch {
    return false;
  }
}
