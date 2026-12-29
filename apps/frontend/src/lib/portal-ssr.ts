import { cache } from "react";
import {
  BRAND_HEX_COLOR_REGEX,
  normalizePortalHost,
  resolveTrustedRequestHost as resolveTrustedRequestHostWithEnv,
  type PortalHostContextDto,
  type PublicLearnerProfileDto,
  type PublicPortalCredentialDto,
} from "@credify/helpers";

export type PortalSsrResult<T> =
  | { status: "ok"; data: T }
  | { status: "not_found" }
  | { status: "quarantined" }
  | { status: "error"; httpStatus: number };

export type PortalCredentialSsrResult<T> =
  | PortalSsrResult<T>
  | { status: "owner_access_required" };

export function resolveTrustedRequestHost(hdrs: {
  get(name: string): string | null;
}): string | null {
  return resolveTrustedRequestHostWithEnv(hdrs, {
    mainUrl: process.env.MAIN_URL,
    frontendUrl: process.env.FRONTEND_URL,
    apiBaseUrl: process.env.API_BASE_URL,
    internalApiUrl: process.env.INTERNAL_API_URL,
    allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
    nodeEnv: process.env.NODE_ENV,
    trustProxy: process.env.TRUST_PROXY,
  });
}

function resolveInternalApiBaseUrl(): string {
  const internalRaw = process.env.INTERNAL_API_URL?.trim();
  if (internalRaw) {
    const trimmed = internalRaw.replace(/\/+$/, "");
    return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
  }

  const publicApiRaw = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
  return publicApiRaw.replace(/\/+$/, "");
}

function buildSsrHeaders(rawHost: string | null | undefined): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  const normalized = normalizePortalHost(rawHost);
  if (normalized) {
    headers["x-credify-portal-host"] = normalized;
  }
  const internalPortalSecret = process.env.INTERNAL_PORTAL_SECRET?.trim();
  if (internalPortalSecret) {
    headers["x-credify-portal-secret"] = internalPortalSecret;
  }
  return headers;
}

/**
 * Deduplicates SSR host-context lookups across PublicLayout, generateMetadata, and page.tsx
 * within a single Next.js request using React.cache() (F011 §4.4).
 */
export const fetchPortalHostContext = cache(
  async (rawHost: string | null | undefined): Promise<PortalSsrResult<PortalHostContextDto>> => {
    const apiBase = resolveInternalApiBaseUrl();
    try {
      const response = await fetch(`${apiBase}/public/portal/host-context`, {
        headers: buildSsrHeaders(rawHost),
        cache: "no-store",
      });
      if (response.status === 404) {
        return { status: "not_found" };
      }
      if (response.status === 451) {
        return { status: "quarantined" };
      }
      if (!response.ok) {
        return { status: "error", httpStatus: response.status };
      }
      const data = (await response.json()) as PortalHostContextDto;
      return { status: "ok", data };
    } catch {
      return { status: "error", httpStatus: 503 };
    }
  },
);

/**
 * Deduplicates SSR portal credential lookups across generateMetadata and page.tsx
 * within a single Next.js request using React.cache() (F011 §4.4).
 */
export const fetchPortalCredential = cache(
  async (
    credentialId: string,
    rawHost: string | null | undefined,
  ): Promise<PortalCredentialSsrResult<PublicPortalCredentialDto>> => {
    const apiBase = resolveInternalApiBaseUrl();
    try {
      const response = await fetch(
        `${apiBase}/public/portal/credentials/${encodeURIComponent(credentialId)}`,
        {
          headers: buildSsrHeaders(rawHost),
          cache: "no-store",
        },
      );
      if (response.status === 403) {
        return { status: "owner_access_required" };
      }
      if (response.status === 404) {
        return { status: "not_found" };
      }
      if (response.status === 451) {
        return { status: "quarantined" };
      }
      if (!response.ok) {
        return { status: "error", httpStatus: response.status };
      }
      const data = (await response.json()) as PublicPortalCredentialDto;
      return { status: "ok", data };
    } catch {
      return { status: "error", httpStatus: 503 };
    }
  },
);

/**
 * Deduplicates SSR public learner portfolio lookups across generateMetadata and page.tsx
 * within a single Next.js request using React.cache() (F012 §4.6).
 */
export const fetchPublicLearnerProfile = cache(
  async (
    username: string,
    rawHost: string | null | undefined,
  ): Promise<PortalSsrResult<PublicLearnerProfileDto>> => {
    const apiBase = resolveInternalApiBaseUrl();
    try {
      const response = await fetch(`${apiBase}/public/profiles/${encodeURIComponent(username)}`, {
        headers: buildSsrHeaders(rawHost),
        cache: "no-store",
      });
      if (response.status === 404) {
        return { status: "not_found" };
      }
      if (!response.ok) {
        return { status: "error", httpStatus: response.status };
      }
      const data = (await response.json()) as PublicLearnerProfileDto;
      return { status: "ok", data };
    } catch {
      return { status: "error", httpStatus: 503 };
    }
  },
);

/**
 * Computes a safely darkened hover hex shade for `--credify-brand-hover` after strict
 * `#RRGGBB` validation to prevent CSS injection (F011 §4.4 & §5).
 */
export function computeBrandHoverHex(hex: string | null | undefined): string | null {
  if (!hex || !BRAND_HEX_COLOR_REGEX.test(hex.trim())) {
    return null;
  }
  const clean = hex.trim().slice(1);
  const r = Math.max(0, Math.round(parseInt(clean.slice(0, 2), 16) * 0.85));
  const g = Math.max(0, Math.round(parseInt(clean.slice(2, 4), 16) * 0.85));
  const b = Math.max(0, Math.round(parseInt(clean.slice(4, 6), 16) * 0.85));
  return `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`;
}
