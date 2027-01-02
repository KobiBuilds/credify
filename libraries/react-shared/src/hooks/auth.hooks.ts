"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  AccountSecurityResponseDto,
  AuthMeResponseDto,
  AuthProvidersResponse,
} from "../api/types.js";

export function useAuthProviders(
  fallbackData?: AuthProvidersResponse,
): SWRResponse<AuthProvidersResponse, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<AuthProvidersResponse, ApiError>(
    ["/auth/providers", apiBaseUrl],
    ([path, baseUrl]: [string, string]) =>
      apiFetch<AuthProvidersResponse>(path, { baseUrl, skipAuthRefresh: true }),
    {
      fallbackData,
      revalidateOnFocus: false,
    },
  );
}

export function useAuthMe(enabled = true): SWRResponse<AuthMeResponseDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<AuthMeResponseDto, ApiError>(
    enabled ? ["/auth/me", apiBaseUrl] : null,
    ([path, baseUrl]: [string, string]) => apiFetch<AuthMeResponseDto>(path, { baseUrl }),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
}

export function useAccountSecurity(
  enabled = true,
): SWRResponse<AccountSecurityResponseDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<AccountSecurityResponseDto, ApiError>(
    enabled ? ["/auth/security", apiBaseUrl] : null,
    ([path, baseUrl]: [string, string]) => apiFetch<AccountSecurityResponseDto>(path, { baseUrl }),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
}
