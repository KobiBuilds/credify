import type {
  PublicCredentialResponseDto,
  VerificationResultDto,
} from "./credentials.contracts.js";

export const LINKEDIN_ORG_ID_REGEX = /^\d{1,20}$/;

const VALID_PORTAL_HOST_REGEX =
  /^(?:localhost|(?:\d{1,3}\.){3}\d{1,3}|\[[0-9a-f:]+\]|(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)$/;

/**
 * Normalizes an incoming HTTP Host / X-Forwarded-Host header to a canonical lowercase
 * hostname without port or trailing dot. Rejects invalid characters or whitespace.
 * Shared between Next.js `proxy.ts` and NestJS `PublicPortalService` (F011 §4.1).
 */
export function normalizePortalHost(rawHost: string | null | undefined): string | null {
  if (typeof rawHost !== "string") {
    return null;
  }

  // When proxies append comma-separated values, take the left-most original host.
  const firstSegment = rawHost.split(",")[0]?.trim() ?? "";
  if (!firstSegment || /\s/.test(firstSegment)) {
    return null;
  }

  const lower = firstSegment.toLowerCase();
  let hostname: string;

  if (lower.startsWith("[")) {
    const closeIdx = lower.indexOf("]");
    if (closeIdx === -1) {
      return null;
    }
    const afterBracket = lower.slice(closeIdx + 1);
    if (afterBracket && !/^:\d{1,5}$/.test(afterBracket)) {
      return null;
    }
    hostname = lower.slice(0, closeIdx + 1);
  } else {
    const colonIdx = lower.indexOf(":");
    if (colonIdx !== -1) {
      const portPart = lower.slice(colonIdx + 1);
      if (!/^\d{1,5}$/.test(portPart)) {
        return null;
      }
      hostname = lower.slice(0, colonIdx);
    } else {
      hostname = lower;
    }
  }

  let end = hostname.length;
  while (end > 0 && hostname.charCodeAt(end - 1) === 0x2e /* '.' */) {
    end -= 1;
  }
  hostname = hostname.slice(0, end);
  if (!hostname || hostname.length > 253) {
    return null;
  }

  if (!VALID_PORTAL_HOST_REGEX.test(hostname)) {
    return null;
  }

  return hostname;
}

export interface PlatformHostEnv {
  mainUrl?: string;
  frontendUrl?: string;
  apiBaseUrl?: string;
  internalApiUrl?: string;
  allowHttpDidWeb?: string;
  nodeEnv?: string;
}

function extractNormalizedUrlHost(rawUrl: string | undefined): string | null {
  if (!rawUrl || !rawUrl.trim()) {
    return null;
  }
  try {
    const parsed = new URL(rawUrl.trim());
    return normalizePortalHost(parsed.hostname);
  } catch {
    return null;
  }
}

/**
 * Classifies whether a normalized hostname belongs to Credify's own platform/API hosts
 * rather than an organization's white-label custom domain (F011 §4.1).
 */
export function isPlatformHost(normalizedHost: string, env: PlatformHostEnv): boolean {
  const host = normalizePortalHost(normalizedHost);
  if (!host) {
    return false;
  }

  const platformHosts = new Set<string>();
  for (const candidate of [
    extractNormalizedUrlHost(env.mainUrl),
    extractNormalizedUrlHost(env.frontendUrl),
    extractNormalizedUrlHost(env.apiBaseUrl),
    extractNormalizedUrlHost(env.internalApiUrl),
  ]) {
    if (candidate) {
      platformHosts.add(candidate);
    }
  }

  if (platformHosts.has(host)) {
    return true;
  }

  const allowLoopback =
    env.allowHttpDidWeb?.trim() === "true" || env.nodeEnv?.trim() !== "production";
  if (allowLoopback && (host === "localhost" || host === "127.0.0.1" || host === "[::1]")) {
    return true;
  }

  return false;
}

const TRUST_PROXY_ALLOWED_KEYWORDS = new Set(["loopback", "linklocal", "uniquelocal"]);
const INTERNAL_DOCKER_SERVICE_HOSTS = new Set(["backend", "frontend", "credify"]);

/**
 * Evaluates whether `TRUST_PROXY` explicitly enables proxy header trust.
 * Rejects `"true"` (disallowed by SEC-M7), `"false"`, `"0"`, empty, and malformed values.
 */
export function isTrustProxyEnabled(rawTrustProxy: string | undefined): boolean {
  const trimmed = rawTrustProxy?.trim();
  if (!trimmed) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (lower === "false" || lower === "true") {
    return false;
  }
  if (/^\d+$/.test(trimmed)) {
    const hops = Number(trimmed);
    return Number.isInteger(hops) && hops >= 1 && hops <= 10;
  }
  const parts = trimmed
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    parts.length > 0 &&
    parts.every(
      (part) =>
        TRUST_PROXY_ALLOWED_KEYWORDS.has(part.toLowerCase()) ||
        /^[0-9a-fA-F:.]+(?:\/\d{1,3})?$/.test(part),
    )
  );
}

/**
 * Extracts the trusted hop from a potentially comma-separated `X-Forwarded-Host` header.
 * Because upstream proxies overwrite or append to the right, selecting the rightmost entry
 * prevents client-prepended spoofed hostnames from winning even under multi-hop TRUST_PROXY.
 */
export function extractTrustedForwardedHost(
  rawForwardedHost: string | null | undefined,
  rawTrustProxy: string | undefined,
): string | null {
  if (!isTrustProxyEnabled(rawTrustProxy) || typeof rawForwardedHost !== "string") {
    return null;
  }
  const segments = rawForwardedHost
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (segments.length === 0) {
    return null;
  }
  return normalizePortalHost(segments[segments.length - 1]);
}

/**
 * Classifies whether a normalized `Host` header refers strictly to an internal/loopback
 * backend hop (never a public `MAIN_URL`, `FRONTEND_URL`, or `API_BASE_URL` domain).
 * Used to scope trust in the internal SSR `x-credify-portal-host` header (SEC-M9).
 */
export function isInternalApiHost(normalizedHost: string, env: PlatformHostEnv): boolean {
  const host = normalizePortalHost(normalizedHost);
  if (!host) {
    return false;
  }
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]") {
    return true;
  }
  if (INTERNAL_DOCKER_SERVICE_HOSTS.has(host)) {
    return true;
  }

  const internalHost = extractNormalizedUrlHost(env.internalApiUrl);
  if (!internalHost || host !== internalHost) {
    return false;
  }

  // Never treat a host as internal if it is also configured as a public platform domain
  const publicHosts = new Set<string>();
  for (const candidate of [
    extractNormalizedUrlHost(env.mainUrl),
    extractNormalizedUrlHost(env.frontendUrl),
    extractNormalizedUrlHost(env.apiBaseUrl),
  ]) {
    if (candidate) {
      publicHosts.add(candidate);
    }
  }
  return !publicHosts.has(host);
}

/**
 * Resolves the trusted request host for frontend proxy and SSR entrypoints (SEC-H5).
 *
 * - When `TRUST_PROXY` is disabled/unset/invalid, ignores `x-forwarded-host` completely.
 * - When `TRUST_PROXY` is enabled and `Host` is already a non-platform, non-internal
 *   custom domain, `Host` strictly wins over `x-forwarded-host`.
 * - Otherwise, consults the rightmost `x-forwarded-host` entry with `Host` fallback.
 */
export function resolveTrustedRequestHost(
  headers: { get(name: string): string | null },
  env: PlatformHostEnv & { trustProxy?: string },
): string | null {
  const normalizedHost = normalizePortalHost(headers.get("host"));
  if (!isTrustProxyEnabled(env.trustProxy)) {
    return normalizedHost;
  }

  if (
    normalizedHost &&
    !isPlatformHost(normalizedHost, env) &&
    !isInternalApiHost(normalizedHost, env)
  ) {
    return normalizedHost;
  }

  const forwardedHost = extractTrustedForwardedHost(
    headers.get("x-forwarded-host"),
    env.trustProxy,
  );
  return forwardedHost ?? normalizedHost;
}

export type WalletProviderId = "linkedin" | "apple_wallet" | "google_wallet";

export interface WalletShareActionDto {
  provider: WalletProviderId;
  label: string;
  kind: "redirect_url" | "pass_download";
  url: string;
}

export interface PublicIssuerProfileDto {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  brandPrimaryColor: string | null;
  faviconUrl: string | null;
  hideCredifyBranding: boolean;
  issuerWebsiteUrl: string | null;
  portalSupportEmail: string | null;
  portalFooterText: string | null;
  linkedinOrganizationId: string | null;
  activeDidUri: string;
  isDomainVerified: boolean;
  verifiedDomain: string | null;
}

export interface PortalHostContextDto {
  isCustomDomain: boolean;
  hostname: string;
  workspaceId?: string | null;
  issuer: PublicIssuerProfileDto | null;
}

export interface PublicPortalDeliverablesDto {
  hasCertificate: boolean;
  hasBadge: boolean;
  defaultView: "certificate" | "badge";
  certificatePreviewUrl: string | null;
  badgePreviewUrl: string | null;
  badgeEmbedHtml: string | null;
  certificateWidthPx?: number | null;
  certificateHeightPx?: number | null;
  badgeWidthPx?: number | null;
  badgeHeightPx?: number | null;
}

export interface PublicPortalDownloadsDto {
  enabled: boolean;
  certificatePdfUrl: string | null;
  certificatePngUrl: string | null;
  certificateSvgUrl: string | null;
  badgePngUrl: string | null;
  badgeSvgUrl: string | null;
  jsonLdUrl: string;
}

export interface PublicPortalCredentialDto {
  credential: PublicCredentialResponseDto;
  issuer: PublicIssuerProfileDto;
  verification: VerificationResultDto;
  canonicalPortalUrl: string;
  previewImageUrl: string | null;
  ogImageUrl: string | null;
  deliverables: PublicPortalDeliverablesDto;
  downloads: PublicPortalDownloadsDto;
  shareActions: WalletShareActionDto[];
  isCustomDomain: boolean;
  searchEngineIndexing: boolean;
}
