"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type { PaginatedEndorsementsDto } from "../api/types.js";

export interface UseEndorsementsParams {
  page?: number;
  limit?: number;
  status?: "ACTIVE" | "REVOKED" | "EXPIRED";
  isTest?: boolean;
  q?: string;
}

export function useEndorsements(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  params: UseEndorsementsParams = {},
  enabled = true,
): SWRResponse<PaginatedEndorsementsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const search = new URLSearchParams();
  if (params.page) search.set("page", String(params.page));
  if (params.limit) search.set("limit", String(params.limit));
  if (params.status) search.set("status", params.status);
  if (params.isTest !== undefined) search.set("isTest", params.isTest ? "true" : "false");
  if (params.q?.trim()) search.set("q", params.q.trim());
  const qs = search.toString();
  const path = qs ? `/endorsements?${qs}` : "/endorsements";

  return useSWR<PaginatedEndorsementsDto, ApiError>(
    orgId && workspaceId && enabled ? [path, orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWorkspaceId, baseUrl]: [string, string, string, string]) =>
      apiFetch<PaginatedEndorsementsDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWorkspaceId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
