"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  DesignKindValue,
  DesignStarterCatalogItemDto,
  DesignTemplateDto,
} from "../api/types.js";

export function useDesigns(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  kind?: DesignKindValue,
  enabled = true,
): SWRResponse<{ items: DesignTemplateDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  const path = kind ? `/designs?kind=${encodeURIComponent(kind)}` : "/designs";
  return useSWR<{ items: DesignTemplateDto[] }, ApiError>(
    orgId && workspaceId && enabled ? [path, orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: DesignTemplateDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useDesign(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  designId: string | null | undefined,
  enabled = true,
): SWRResponse<DesignTemplateDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<DesignTemplateDto, ApiError>(
    orgId && workspaceId && designId && enabled
      ? [`/designs/${encodeURIComponent(designId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<DesignTemplateDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useDesignStarters(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: DesignStarterCatalogItemDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: DesignStarterCatalogItemDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/designs/starters", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: DesignStarterCatalogItemDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
