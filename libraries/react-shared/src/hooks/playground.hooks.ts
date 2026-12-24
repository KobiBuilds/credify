"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type { PublicPlaygroundStarterItemDto } from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export function usePublicPlaygroundStarters(
  enabled = true,
): SWRResponse<{ items: PublicPlaygroundStarterItemDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: PublicPlaygroundStarterItemDto[] }, ApiError>(
    enabled ? ["/public/playground/starters", apiBaseUrl] : null,
    ([path, baseUrl]: [string, string]) =>
      apiFetch<{ items: PublicPlaygroundStarterItemDto[] }>(path, { baseUrl }),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
}
