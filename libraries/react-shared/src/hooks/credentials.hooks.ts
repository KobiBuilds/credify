"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  CredentialStatusFilter,
  EmailDeliverySummaryDto,
  IssuedCredentialDto,
  PaginatedCredentialsDto,
} from "../api/types.js";

export interface UseCredentialsParams {
  page?: number;
  limit?: number;
  status?: CredentialStatusFilter | "";
  q?: string;
  achievementId?: string;
  isTest?: "all" | "live" | "test";
}

export function useCredentials(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  params: UseCredentialsParams = {},
  enabled = true,
): SWRResponse<PaginatedCredentialsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const page = params.page ?? 1;
  const limit = params.limit ?? 20;
  const status = params.status ?? "";
  const q = params.q?.trim() ?? "";
  const achievementId = params.achievementId?.trim() ?? "";
  const isTest = params.isTest ?? "all";

  const search = new URLSearchParams();
  search.set("page", String(page));
  search.set("limit", String(limit));
  if (status) {
    search.set("status", status);
  }
  if (q) {
    search.set("q", q);
  }
  if (achievementId) {
    search.set("achievementId", achievementId);
  }
  if (isTest === "live") {
    search.set("isTest", "false");
  } else if (isTest === "test") {
    search.set("isTest", "true");
  }

  const queryStr = search.toString();
  const path = `/credentials?${queryStr}`;

  return useSWR<PaginatedCredentialsDto, ApiError>(
    orgId && workspaceId && enabled ? [path, orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<PaginatedCredentialsDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useCredential(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  credentialId: string | null | undefined,
  enabled = true,
): SWRResponse<IssuedCredentialDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<IssuedCredentialDto, ApiError>(
    orgId && workspaceId && credentialId && enabled
      ? [`/credentials/${encodeURIComponent(credentialId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<IssuedCredentialDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useCredentialEmailDeliveries(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  credentialId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: EmailDeliverySummaryDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: EmailDeliverySummaryDto[] }, ApiError>(
    orgId && workspaceId && credentialId && enabled
      ? [
          `/credentials/${encodeURIComponent(credentialId)}/email-deliveries`,
          orgId,
          workspaceId,
          apiBaseUrl,
        ]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: EmailDeliverySummaryDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
