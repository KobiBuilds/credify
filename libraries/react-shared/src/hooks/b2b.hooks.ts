"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  ApiKeyDto,
  IssuanceBatchDto,
  PaginatedWebhookDeliveriesDto,
  WebhookEndpointDto,
} from "../api/types.js";

export function useApiKeys(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: ApiKeyDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: ApiKeyDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/api-keys", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: ApiKeyDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useWebhookEndpoints(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: WebhookEndpointDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: WebhookEndpointDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/webhooks", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: WebhookEndpointDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useWebhookDeliveries(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  endpointId: string | null | undefined,
  params: { page?: number; limit?: number; refreshInterval?: number } = {},
  enabled = true,
): SWRResponse<PaginatedWebhookDeliveriesDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const page = params.page ?? 1;
  const limit = params.limit ?? 20;
  const path = endpointId
    ? `/webhooks/${encodeURIComponent(endpointId)}/deliveries?page=${page}&limit=${limit}`
    : null;

  return useSWR<PaginatedWebhookDeliveriesDto, ApiError>(
    orgId && workspaceId && path && enabled ? [path, orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<PaginatedWebhookDeliveriesDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
      ...(params.refreshInterval !== undefined ? { refreshInterval: params.refreshInterval } : {}),
    },
  );
}

export function useBatchStatus(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  batchId: string | null | undefined,
  enabled = true,
  refreshInterval?: number | ((latestData?: IssuanceBatchDto) => number),
): SWRResponse<IssuanceBatchDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const resolvedRefreshInterval =
    typeof refreshInterval === "number"
      ? (latestData?: IssuanceBatchDto) => {
          if (
            latestData &&
            (latestData.status === "COMPLETED" ||
              latestData.status === "PARTIAL_FAILURE" ||
              latestData.status === "FAILED")
          ) {
            return 0;
          }
          return refreshInterval;
        }
      : refreshInterval;

  return useSWR<IssuanceBatchDto, ApiError>(
    orgId && workspaceId && batchId && enabled
      ? [`/v1/batches/${encodeURIComponent(batchId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<IssuanceBatchDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
      ...(resolvedRefreshInterval !== undefined
        ? { refreshInterval: resolvedRefreshInterval }
        : {}),
    },
  );
}
