"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch } from "../api/api-client.js";
import type { CredentialAnalyticsDetailDto, WorkspaceAnalyticsOverviewDto } from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export interface UseAnalyticsOverviewParams {
  from?: string;
  to?: string;
  achievementId?: string;
}

export function useAnalyticsOverview(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  params: UseAnalyticsOverviewParams = {},
  enabled = true,
): SWRResponse<WorkspaceAnalyticsOverviewDto> {
  const { apiBaseUrl } = useVariables();
  const qs = new URLSearchParams();
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  if (params.achievementId) qs.set("achievementId", params.achievementId);
  const queryStr = qs.toString();
  const path = queryStr ? `/analytics/overview?${queryStr}` : "/analytics/overview";

  const key = enabled && orgId && workspaceId ? [apiBaseUrl, orgId, workspaceId, path] : null;
  return useSWR<WorkspaceAnalyticsOverviewDto>(key, ([base, org, ws, p]: readonly string[]) =>
    apiFetch<WorkspaceAnalyticsOverviewDto>(p, { orgId: org, workspaceId: ws, baseUrl: base }),
  );
}

export function useCredentialAnalytics(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  credentialId: string | null | undefined,
  params: { from?: string; to?: string } = {},
  enabled = true,
): SWRResponse<CredentialAnalyticsDetailDto> {
  const { apiBaseUrl } = useVariables();
  const qs = new URLSearchParams();
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  const queryStr = qs.toString();
  const basePath = credentialId
    ? `/analytics/credentials/${encodeURIComponent(credentialId)}`
    : null;
  const path = basePath ? (queryStr ? `${basePath}?${queryStr}` : basePath) : null;

  const key =
    enabled && orgId && workspaceId && path ? [apiBaseUrl, orgId, workspaceId, path] : null;
  return useSWR<CredentialAnalyticsDetailDto>(key, ([base, org, ws, p]: readonly string[]) =>
    apiFetch<CredentialAnalyticsDetailDto>(p, { orgId: org, workspaceId: ws, baseUrl: base }),
  );
}
