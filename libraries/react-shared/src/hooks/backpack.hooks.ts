"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch } from "../api/api-client.js";
import type { LearnerBackpackResponseDto } from "../api/types.js";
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
