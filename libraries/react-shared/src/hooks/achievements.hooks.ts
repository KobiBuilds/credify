"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type { AchievementDto } from "../api/types.js";

export function useAchievements(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: AchievementDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: AchievementDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/achievements", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: AchievementDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useAchievement(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  achievementId: string | null | undefined,
  enabled = true,
): SWRResponse<AchievementDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<AchievementDto, ApiError>(
    orgId && workspaceId && achievementId && enabled
      ? [`/achievements/${encodeURIComponent(achievementId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<AchievementDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
