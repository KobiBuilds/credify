"use client";

import useSWR, { type SWRResponse } from "swr";
import type {
  ApiKeyModeValue,
  ApiKeyScope,
  McpAuthorizeContextDto,
  McpConnectedGrantDto,
} from "@credify/helpers";
import { apiFetch, type ApiError } from "../api/api-client.js";
import { useVariables } from "../context/variable-context.js";

export function useMcpAuthorizeContext(
  queryString: string | null | undefined,
  enabled = true,
): SWRResponse<McpAuthorizeContextDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const normalizedQs = queryString ? queryString.replace(/^\?/, "") : "";
  const path = normalizedQs ? `/oauth/authorize/context?${normalizedQs}` : null;

  return useSWR<McpAuthorizeContextDto, ApiError>(
    path && enabled ? [path, apiBaseUrl] : null,
    ([reqPath, baseUrl]: [string, string]) =>
      apiFetch<McpAuthorizeContextDto>(reqPath, {
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useMcpGrants(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: McpConnectedGrantDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: McpConnectedGrantDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/mcp/grants", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: McpConnectedGrantDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function submitMcpAuthorizeDecision(
  input: {
    clientId: string;
    redirectUri: string;
    state?: string;
    codeChallenge: string;
    codeChallengeMethod: "S256";
    resource?: string;
    decision: "approve" | "deny";
    organizationId?: string;
    workspaceId?: string;
    mode?: ApiKeyModeValue;
    scopes?: ApiKeyScope[];
  },
  baseUrl?: string,
): Promise<{ redirectTo: string }> {
  return apiFetch<{ redirectTo: string }>("/oauth/authorize/decision", {
    method: "POST",
    body: input,
    baseUrl,
  });
}

export function revokeMcpGrant(
  orgId: string,
  workspaceId: string,
  familyId: string,
  baseUrl?: string,
): Promise<{ revoked: true }> {
  return apiFetch<{ revoked: true }>(`/mcp/grants/${encodeURIComponent(familyId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}
