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
}

export interface PortalHostContextDto {
  isCustomDomain: boolean;
  hostname: string;
  issuer: PublicIssuerProfileDto | null;
}

export interface PublicPortalDownloadsDto {
  enabled: boolean;
  pdfUrl: string | null;
  pngUrl: string | null;
  svgUrl: string | null;
  jsonLdUrl: string;
}

export interface PublicPortalCredentialDto {
  credential: PublicCredentialResponseDto;
  issuer: PublicIssuerProfileDto;
  verification: VerificationResultDto;
  canonicalPortalUrl: string;
  previewImageUrl: string | null;
  ogImageUrl: string | null;
  downloads: PublicPortalDownloadsDto;
  shareActions: WalletShareActionDto[];
  isCustomDomain: boolean;
}
