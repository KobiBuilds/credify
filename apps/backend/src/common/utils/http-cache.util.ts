/**
 * RFC 9110 §13.1.2 weak entity-tag comparison for If-None-Match headers.
 * Supports `*`, comma-separated tag lists, and weak/strong prefix normalization (`W/`).
 */
export function matchesIfNoneMatch(
  ifNoneMatch: string | undefined,
  etag: string | undefined,
): boolean {
  if (!ifNoneMatch || !etag) {
    return false;
  }
  const normalizedTarget = etag.trim().replace(/^W\//, "");
  return ifNoneMatch.split(",").some((rawTag) => {
    const token = rawTag.trim();
    if (!token) {
      return false;
    }
    if (token === "*") {
      return true;
    }
    return token.replace(/^W\//, "") === normalizedTarget;
  });
}
