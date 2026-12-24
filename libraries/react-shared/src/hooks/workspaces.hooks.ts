"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  VisibleWorkspaceDto,
  WorkspaceActivationStatusDto,
  WorkspaceContextDto,
  WorkspaceMemberDto,
} from "../api/types.js";

export function useWorkspaces(
  orgId: string | null | undefined,
): SWRResponse<VisibleWorkspaceDto[], ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<VisibleWorkspaceDto[], ApiError>(
    orgId ? ["/workspaces", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<VisibleWorkspaceDto[]>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useCurrentWorkspace(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
): SWRResponse<WorkspaceContextDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<WorkspaceContextDto, ApiError>(
    orgId && workspaceId ? ["/workspaces/current", orgId, workspaceId, apiBaseUrl] : null,
    ([path, activeOrgId, activeWorkspaceId, baseUrl]: [string, string, string, string]) =>
      apiFetch<WorkspaceContextDto>(path, {
        orgId: activeOrgId,
        workspaceId: activeWorkspaceId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useWorkspaceMembers(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
): SWRResponse<WorkspaceMemberDto[], ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<WorkspaceMemberDto[], ApiError>(
    orgId && workspaceId ? ["/workspaces/current/members", orgId, workspaceId, apiBaseUrl] : null,
    ([path, activeOrgId, activeWorkspaceId, baseUrl]: [string, string, string, string]) =>
      apiFetch<WorkspaceMemberDto[]>(path, {
        orgId: activeOrgId,
        workspaceId: activeWorkspaceId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useWorkspaceActivationStatus(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<WorkspaceActivationStatusDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<WorkspaceActivationStatusDto, ApiError>(
    enabled && orgId && workspaceId
      ? ["workspace-activation-status", orgId, workspaceId, apiBaseUrl]
      : null,
    ([, activeOrgId, activeWorkspaceId, baseUrl]: [string, string, string, string]) =>
      apiFetch<WorkspaceActivationStatusDto>("/workspaces/current/activation-status", {
        orgId: activeOrgId,
        workspaceId: activeWorkspaceId,
        baseUrl,
      }),
    {
      shouldRetryOnError: false,
    },
  );
}
