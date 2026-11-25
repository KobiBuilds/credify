export function sanitizeClientReturnTo(
  raw: string | null | undefined,
  fallback = "/",
): string {
  if (!raw) {
    return fallback;
  }

  const trimmed = raw.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /^\/?[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)
  ) {
    return fallback;
  }

  return trimmed;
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
