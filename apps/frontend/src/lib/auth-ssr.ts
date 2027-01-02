import type { AuthProvidersResponse } from "@credify/react-shared";

function resolveInternalApiBaseUrl(): string {
  const internalRaw = process.env.INTERNAL_API_URL?.trim();
  if (internalRaw) {
    const trimmed = internalRaw.replace(/\/+$/, "");
    return trimmed.endsWith("/api") ? trimmed : `${trimmed}/api`;
  }

  const publicApiRaw = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
  return publicApiRaw.replace(/\/+$/, "");
}

/**
 * Prefetches enabled authentication providers on the server so /login and /register render
 * OAuth SSO buttons (e.g. "Continue with Google") on initial paint with zero CLS (QA-004).
 */
export async function fetchAuthProvidersSsr(): Promise<AuthProvidersResponse | undefined> {
  const apiBase = resolveInternalApiBaseUrl();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1_500);

  try {
    const res = await fetch(`${apiBase}/auth/providers`, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: controller.signal,
    });
    if (!res.ok) {
      return undefined;
    }
    const payload = (await res.json()) as AuthProvidersResponse;
    if (!payload || !Array.isArray(payload.providers)) {
      return undefined;
    }
    return payload;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
