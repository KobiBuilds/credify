export const RESERVED_ORG_SLUGS: ReadonlySet<string> = new Set([
  "admin",
  "api",
  "app",
  "assets",
  "auth",
  "backpack",
  "batch",
  "billing",
  "c",
  "catalog",
  "cdn",
  "cloud",
  "credify",
  "credentials",
  "dashboard",
  "designs",
  "did",
  "directory",
  "docs",
  "domains",
  "f",
  "forms",
  "health",
  "help",
  "ims",
  "integrations",
  "issued",
  "jobs",
  "legal",
  "login",
  "lti",
  "mail",
  "mcp",
  "metrics",
  "oauth",
  "onboarding",
  "org",
  "orgs",
  "p",
  "pathways",
  "portal",
  "privacy",
  "public",
  "register",
  "reset-password",
  "retrieve",
  "root",
  "security",
  "settings",
  "signin",
  "signup",
  "static",
  "status",
  "support",
  "system",
  "team",
  "terms",
  "try",
  "v1",
  "verify",
  "verify-email",
  "wallet",
  "webhooks",
  "well-known",
  "workspaces",
  "www",
]);

export const FREEMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "gmail.com",
  "yahoo.com",
  "outlook.com",
  "hotmail.com",
  "icloud.com",
  "proton.me",
]);

export const EXTRA_RESERVED_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

export function parseExtraReservedSlugs(raw: string | undefined): Set<string> {
  const result = new Set<string>();
  if (!raw) {
    return result;
  }
  for (const part of raw.split(",")) {
    const normalized = part.trim().toLowerCase();
    if (normalized && EXTRA_RESERVED_SLUG_REGEX.test(normalized)) {
      result.add(normalized);
    }
  }
  return result;
}

export function isReservedOrgSlug(slug: string, extraRaw?: string): boolean {
  const normalized = slug.trim().toLowerCase();
  if (!normalized) {
    return false;
  }
  if (RESERVED_ORG_SLUGS.has(normalized)) {
    return true;
  }
  return parseExtraReservedSlugs(extraRaw).has(normalized);
}

export function isFreemailDomain(domain: string): boolean {
  let normalized = domain.trim().toLowerCase();
  while (normalized.endsWith(".")) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized) {
    return false;
  }
  if (FREEMAIL_DOMAINS.has(normalized)) {
    return true;
  }
  for (const freemail of FREEMAIL_DOMAINS) {
    if (normalized.endsWith(`.${freemail}`)) {
      return true;
    }
  }
  return false;
}

export function resolveNewOrgEmailRampDay1(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env["NEW_ORG_EMAIL_RAMP_DAY1"]?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 100_000) {
      return parsed;
    }
  }
  return 25;
}

export function resolveNewOrgEmailRampDay7(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env["NEW_ORG_EMAIL_RAMP_DAY7"]?.trim();
  if (raw && /^\d+$/.test(raw)) {
    const parsed = Number(raw);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 1_000_000) {
      return parsed;
    }
  }
  return 100;
}
