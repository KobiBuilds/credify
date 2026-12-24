import type { DesignStarterCatalogItemDto, DesignStarterKey } from "./designs.contracts.js";
import { hasAsciiControlChars } from "../utils/safe-return-to.util.js";

export type HealthComponentStatus = "ok" | "degraded" | "error" | "skipped";

export interface DependencyHealthCheck {
  status: HealthComponentStatus;
  latencyMs: number;
  detail?: string;
}

export interface ReadinessResponse {
  status: "ok" | "degraded";
  service: "credify-backend" | "credify-orchestrator";
  version: string;
  timestamp: string;
  draining: boolean;
  checks: {
    database?: DependencyHealthCheck;
    redis?: DependencyHealthCheck;
    temporal?: DependencyHealthCheck;
    encryption?: DependencyHealthCheck;
    storage?: DependencyHealthCheck;
  };
}

export const RUNTIME_FLAG_KEYS = [
  "maintenance_mode",
  "batch_ingestion_enabled",
  "public_registration_enabled",
  "mcp_transport_enabled",
  "lms_auto_issuance_enabled",
  "wallet_passes_enabled",
] as const;

export type RuntimeFlagKey = (typeof RUNTIME_FLAG_KEYS)[number];
export type RuntimeFlagsSnapshot = Record<RuntimeFlagKey, boolean>;

export function isRuntimeFlagKey(value: string): value is RuntimeFlagKey {
  return (RUNTIME_FLAG_KEYS as readonly string[]).includes(value);
}

export const DEFAULT_APP_VERSION = "0.0.0-dev";
export const SAFE_APP_VERSION_REGEX = /^[A-Za-z0-9._+-]{1,64}$/;
const LEADING_V_SEMVER_PREFIX_REGEX = /^v\d+\.\d+\.\d+/;

export function resolveAppVersion(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): string {
  const raw = env.CREDIFY_VERSION?.trim();
  if (!raw) {
    return DEFAULT_APP_VERSION;
  }
  const normalized = LEADING_V_SEMVER_PREFIX_REGEX.test(raw) ? raw.slice(1) : raw;
  return SAFE_APP_VERSION_REGEX.test(normalized) ? normalized : DEFAULT_APP_VERSION;
}

export const SAFE_MAILTO_EMAIL_REGEX =
  /^[^\s@?#,;<>'"\\/]+@[^\s@?#,;<>'"\\/]+\.[^\s@?#,;<>'"\\/]+$/;
const SUPPORT_URL_MAX_LENGTH = 2048;
const SUPPORT_EMAIL_MAX_LENGTH = 320;
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

export interface ResolvedSupportLink {
  href: string;
  kind: "url" | "email";
  label: string;
}

export function validateSupportUrl(
  raw: string | null | undefined,
  options?: { allowHttp?: boolean },
): { valid: boolean; normalized?: string; error?: string } {
  if (raw === null || raw === undefined) {
    return { valid: true };
  }
  if (hasAsciiControlChars(raw)) {
    return {
      valid: false,
      error: "SUPPORT_URL must not contain ASCII control characters.",
    };
  }

  const normalized = raw.trim();
  if (normalized.length === 0) {
    return { valid: true };
  }
  if (normalized.length > SUPPORT_URL_MAX_LENGTH) {
    return {
      valid: false,
      error: `SUPPORT_URL must be at most ${SUPPORT_URL_MAX_LENGTH} characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { valid: false, error: "SUPPORT_URL is not a valid URL." };
  }

  const allowHttp = options?.allowHttp ?? true;
  const schemeAllowed = parsed.protocol === "https:" || (allowHttp && parsed.protocol === "http:");
  if (!schemeAllowed) {
    return {
      valid: false,
      error: allowHttp
        ? "SUPPORT_URL must use https:// or http://."
        : "SUPPORT_URL must use https:// in production.",
    };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      valid: false,
      error: "SUPPORT_URL must not contain embedded credentials.",
    };
  }

  return { valid: true, normalized };
}

export function validateMarketingUrl(
  raw: string | null | undefined,
  options?: { allowLoopbackHttp?: boolean },
): { valid: boolean; normalized?: string; error?: string } {
  if (raw === null || raw === undefined) {
    return { valid: true };
  }
  if (hasAsciiControlChars(raw)) {
    return {
      valid: false,
      error: "MARKETING_URL must not contain ASCII control characters.",
    };
  }

  const normalized = raw.trim();
  if (normalized.length === 0) {
    return { valid: true };
  }
  if (normalized.length > SUPPORT_URL_MAX_LENGTH) {
    return {
      valid: false,
      error: `MARKETING_URL must be at most ${SUPPORT_URL_MAX_LENGTH} characters.`,
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { valid: false, error: "MARKETING_URL is not a valid URL." };
  }

  if (parsed.username !== "" || parsed.password !== "") {
    return {
      valid: false,
      error: "MARKETING_URL must not contain embedded credentials.",
    };
  }

  const allowLoopbackHttp = options?.allowLoopbackHttp ?? false;
  const isLoopback = LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  const schemeAllowed =
    parsed.protocol === "https:" ||
    (allowLoopbackHttp && parsed.protocol === "http:" && isLoopback);
  if (!schemeAllowed) {
    return {
      valid: false,
      error: allowLoopbackHttp
        ? "MARKETING_URL must use https:// (or http:// on localhost/127.0.0.1 in development)."
        : "MARKETING_URL must use https://.",
    };
  }

  return { valid: true, normalized };
}

export function buildAttributionUrl(
  baseUrl: string,
  utm: { source: string; medium: string; campaign: string },
): string {
  const url = new URL(baseUrl);
  url.searchParams.set("utm_source", utm.source);
  url.searchParams.set("utm_medium", utm.medium);
  url.searchParams.set("utm_campaign", utm.campaign);
  return url.toString();
}

export function validateSupportEmail(raw: string | null | undefined): {
  valid: boolean;
  normalized?: string;
  error?: string;
} {
  if (raw === null || raw === undefined) {
    return { valid: true };
  }
  if (hasAsciiControlChars(raw)) {
    return {
      valid: false,
      error: "SUPPORT_EMAIL must not contain ASCII control characters.",
    };
  }

  const normalized = raw.trim();
  if (normalized.length === 0) {
    return { valid: true };
  }
  if (normalized.length > SUPPORT_EMAIL_MAX_LENGTH) {
    return {
      valid: false,
      error: `SUPPORT_EMAIL must be at most ${SUPPORT_EMAIL_MAX_LENGTH} characters.`,
    };
  }
  if (!SAFE_MAILTO_EMAIL_REGEX.test(normalized)) {
    return {
      valid: false,
      error: "SUPPORT_EMAIL must be a valid email address without mailto: injection characters.",
    };
  }

  return { valid: true, normalized };
}

export function resolveSupportLink(input: {
  supportUrl?: string | null;
  supportEmail?: string | null;
  allowHttp?: boolean;
}): ResolvedSupportLink | null {
  const urlResult = validateSupportUrl(input.supportUrl, { allowHttp: input.allowHttp });
  if (urlResult.valid && urlResult.normalized) {
    return {
      href: urlResult.normalized,
      kind: "url",
      label: "Help & Support",
    };
  }

  const emailResult = validateSupportEmail(input.supportEmail);
  if (emailResult.valid && emailResult.normalized) {
    return {
      href: `mailto:${emailResult.normalized}`,
      kind: "email",
      label: "Help & Support",
    };
  }

  return null;
}

export interface WorkspaceActivationStatusDto {
  hasBranding: boolean;
  hasDesign: boolean;
  hasAchievement: boolean;
  hasIssuedCredential: boolean;
  hasViewedPortal: boolean;
  firstCredentialPublicCode: string | null;
  completedSteps: number;
  totalSteps: 4;
}

export interface QuickIssueSelfResponseDto {
  credentialId: string;
  publicCode: string;
  portalUrl: string;
}

export interface PublicPlaygroundStarterItemDto extends DesignStarterCatalogItemDto {
  thumbnailUrl: string;
}

export interface PlaygroundPreviewRequestDto {
  starterKey: DesignStarterKey;
  accentColorHex?: string;
  issuerName: string;
  achievementName: string;
  achievementDescription?: string;
  recipientName: string;
}
