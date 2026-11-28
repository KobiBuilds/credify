"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type { CredentialTemplateDto } from "../api/types.js";

export function useTemplates(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: CredentialTemplateDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: CredentialTemplateDto[] }, ApiError>(
    orgId && workspaceId && enabled ? ["/templates", orgId, workspaceId, apiBaseUrl] : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<{ items: CredentialTemplateDto[] }>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useTemplate(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  templateId: string | null | undefined,
  enabled = true,
): SWRResponse<CredentialTemplateDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<CredentialTemplateDto, ApiError>(
    orgId && workspaceId && templateId && enabled
      ? [`/templates/${encodeURIComponent(templateId)}`, orgId, workspaceId, apiBaseUrl]
      : null,
    ([reqPath, activeOrgId, activeWsId, baseUrl]: [string, string, string, string]) =>
      apiFetch<CredentialTemplateDto>(reqPath, {
        orgId: activeOrgId,
        workspaceId: activeWsId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
