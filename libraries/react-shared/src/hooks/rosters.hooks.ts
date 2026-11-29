"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  PaginatedBatchesDto,
  PaginatedRosterRowsDto,
  RosterPreflightDto,
} from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export function useRosterPreflight(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  preflightId: string | null | undefined,
  enabled = true,
): SWRResponse<RosterPreflightDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<RosterPreflightDto, ApiError>(
    orgId && workspaceId && preflightId && enabled
      ? [`/v1/rosters/${encodeURIComponent(preflightId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([path, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<RosterPreflightDto>(path, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    { shouldRetryOnError: false },
  );
}

export interface UseRosterRowsParams {
  severity?: "all" | "valid" | "warning" | "error";
  search?: string;
  page?: number;
  limit?: number;
}

export function useRosterRows(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  preflightId: string | null | undefined,
  params: UseRosterRowsParams = {},
  enabled = true,
): SWRResponse<PaginatedRosterRowsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const qs = new URLSearchParams();
  if (params.severity && params.severity !== "all") qs.set("severity", params.severity);
  if (params.search?.trim()) qs.set("search", params.search.trim());
  if (params.page) qs.set("page", String(params.page));
  if (params.limit) qs.set("limit", String(params.limit));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";

  return useSWR<PaginatedRosterRowsDto, ApiError>(
    orgId && workspaceId && preflightId && enabled
      ? [
          `/v1/rosters/${encodeURIComponent(preflightId)}/rows${suffix}`,
          orgId,
          workspaceId,
          apiBaseUrl,
        ]
      : null,
    ([path, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<PaginatedRosterRowsDto>(path, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    { shouldRetryOnError: false },
  );
}

export interface UseBatchesParams {
  page?: number;
  limit?: number;
  isTest?: boolean;
}

export function useBatches(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  params: UseBatchesParams = {},
  enabled = true,
): SWRResponse<PaginatedBatchesDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const qs = new URLSearchParams();
  if (params.page) qs.set("page", String(params.page));
  if (params.limit) qs.set("limit", String(params.limit));
  if (params.isTest !== undefined) qs.set("isTest", String(params.isTest));
  const suffix = qs.toString() ? `?${qs.toString()}` : "";

  return useSWR<PaginatedBatchesDto, ApiError>(
    orgId && workspaceId && enabled
      ? [`/v1/batches${suffix}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([path, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<PaginatedBatchesDto>(path, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    { shouldRetryOnError: false },
  );
}
