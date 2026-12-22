"use client";

import useSWR, { type SWRResponse } from "swr";
import { trimTrailingSlashes } from "@credify/helpers";
import {
  ApiError,
  CREDIFY_API_VERSION,
  apiFetch,
  extractResponseRequestId,
  refreshAuthSession,
} from "../api/api-client.js";
import type {
  AuditActorTypeValue,
  DsarErasureResultDto,
  DsarRequestDto,
  PaginatedAuditLogsDto,
} from "../api/types.js";
import { loadVars, useVariables } from "../context/variable-context.js";

export interface UseAuditLogsParams {
  page?: number;
  limit?: number;
  action?: string;
  actorType?: AuditActorTypeValue | "";
  workspaceId?: string;
  resourceType?: string;
  from?: string;
  to?: string;
}

function buildAuditQuery(params: UseAuditLogsParams & { format?: "csv" | "ndjson" }): string {
  const search = new URLSearchParams();
  if (params.page) search.set("page", String(params.page));
  if (params.limit) search.set("limit", String(params.limit));
  if (params.action?.trim()) search.set("action", params.action.trim());
  if (params.actorType) search.set("actorType", params.actorType);
  if (params.workspaceId?.trim()) search.set("workspaceId", params.workspaceId.trim());
  if (params.resourceType?.trim()) search.set("resourceType", params.resourceType.trim());
  if (params.from?.trim()) search.set("from", params.from.trim());
  if (params.to?.trim()) search.set("to", params.to.trim());
  if (params.format) search.set("format", params.format);
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

export function useAuditLogs(
  orgId: string | null | undefined,
  params: UseAuditLogsParams = {},
  enabled = true,
): SWRResponse<PaginatedAuditLogsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const queryStr = buildAuditQuery(params);

  return useSWR<PaginatedAuditLogsDto, ApiError>(
    enabled && orgId ? ["audit-logs", orgId, queryStr, apiBaseUrl] : null,
    () =>
      apiFetch<PaginatedAuditLogsDto>(`/orgs/current/audit-logs${queryStr}`, {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
      }),
  );
}

export function useDsarRequests(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: DsarRequestDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();

  return useSWR<{ items: DsarRequestDto[] }, ApiError>(
    enabled && orgId ? ["dsar-requests", orgId, apiBaseUrl] : null,
    () =>
      apiFetch<{ items: DsarRequestDto[] }>("/orgs/current/privacy/dsar", {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
      }),
  );
}

async function fetchAuthenticatedOrgText(
  orgId: string,
  path: string,
  baseUrl?: string,
): Promise<{ text: string; filename: string | null; contentType: string }> {
  const resolvedBase = trimTrailingSlashes(baseUrl ?? loadVars().apiBaseUrl);
  const url = `${resolvedBase}${path}`;

  const exec = () =>
    fetch(url, {
      method: "GET",
      credentials: "include",
      headers: {
        "Credify-Version": CREDIFY_API_VERSION,
        "x-credify-org": orgId,
      },
    });

  let response = await exec();
  if (response.status === 401) {
    const refreshed = await refreshAuthSession(resolvedBase);
    if (refreshed) {
      response = await exec();
    }
  }

  if (!response.ok) {
    const message = await response.text().catch(() => "Failed to download governance export.");
    throw new ApiError(
      response.status,
      message || `HTTP ${response.status}`,
      undefined,
      undefined,
      extractResponseRequestId(response),
    );
  }

  const disposition = response.headers.get("content-disposition") ?? "";
  const match = /filename="([^"]+)"/.exec(disposition);
  return {
    text: await response.text(),
    filename: match?.[1] ?? null,
    contentType: response.headers.get("content-type") ?? "text/plain; charset=utf-8",
  };
}

export async function downloadAuditLogsExport(
  orgId: string,
  params: UseAuditLogsParams & { format: "csv" | "ndjson" },
  baseUrl?: string,
): Promise<{ text: string; filename: string; contentType: string }> {
  const queryStr = buildAuditQuery(params);
  const result = await fetchAuthenticatedOrgText(
    orgId,
    `/orgs/current/audit-logs/export${queryStr}`,
    baseUrl,
  );
  return {
    text: result.text,
    filename: result.filename ?? `credify-audit-logs.${params.format}`,
    contentType: result.contentType,
  };
}

export async function exportDsarData(
  orgId: string,
  email: string,
  baseUrl?: string,
): Promise<DsarRequestDto> {
  return apiFetch<DsarRequestDto>("/orgs/current/privacy/dsar/export", {
    method: "POST",
    orgId,
    baseUrl,
    body: { email },
  });
}

export async function downloadDsarExport(
  orgId: string,
  requestId: string,
  baseUrl?: string,
): Promise<{ text: string; filename: string }> {
  const result = await fetchAuthenticatedOrgText(
    orgId,
    `/orgs/current/privacy/dsar/${encodeURIComponent(requestId)}/download`,
    baseUrl,
  );
  return {
    text: result.text,
    filename: result.filename ?? `dsar-export-${requestId}.json`,
  };
}

export async function eraseDsarData(
  orgId: string,
  input: { email: string; confirmEmail: string; reason?: string },
  baseUrl?: string,
): Promise<DsarErasureResultDto> {
  return apiFetch<DsarErasureResultDto>("/orgs/current/privacy/dsar/erase", {
    method: "POST",
    orgId,
    baseUrl,
    body: input,
  });
}
