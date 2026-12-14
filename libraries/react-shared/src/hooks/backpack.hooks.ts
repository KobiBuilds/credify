"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch } from "../api/api-client.js";
import type { LearnerBackpackResponseDto, Obv3ConnectedAppGrantDto } from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export function useLearnerBackpack(enabled = true): SWRResponse<LearnerBackpackResponseDto> {
  const { apiBaseUrl } = useVariables();
  const key = enabled ? [apiBaseUrl, "/learner/backpack"] : null;
  return useSWR<LearnerBackpackResponseDto>(
    key,
    ([base, p]: readonly string[]) =>
      apiFetch<LearnerBackpackResponseDto>(p, {
        baseUrl: base,
        skipAuthRefresh: true,
      }),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
}

export function useObv3OAuthGrants(
  enabled = true,
): SWRResponse<{ items: Obv3ConnectedAppGrantDto[] }> {
  const { apiBaseUrl } = useVariables();
  const key = enabled ? [apiBaseUrl, "/learner/oauth/grants"] : null;
  return useSWR<{ items: Obv3ConnectedAppGrantDto[] }>(
    key,
    ([base, p]: readonly string[]) =>
      apiFetch<{ items: Obv3ConnectedAppGrantDto[] }>(p, {
        baseUrl: base,
        skipAuthRefresh: true,
      }),
    {
      shouldRetryOnError: false,
      revalidateOnFocus: false,
    },
  );
}
