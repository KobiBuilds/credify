"use client";

import useSWR, { type SWRResponse } from "swr";
import { useVariables } from "../context/variable-context.js";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  BillingSummaryDto,
  OrgEndorsementsListResponseDto,
  OrgInviteDto,
  OrgMemberDto,
  OrganizationContextDto,
  OrganizationDidSummaryDto,
  UserOrgSummaryDto,
} from "../api/types.js";

export function useOrganizations(enabled = true): SWRResponse<UserOrgSummaryDto[], ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<UserOrgSummaryDto[], ApiError>(
    enabled ? ["/orgs", apiBaseUrl] : null,
    ([path, baseUrl]: [string, string]) => apiFetch<UserOrgSummaryDto[]>(path, { baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useCurrentOrganization(
  orgId: string | null | undefined,
): SWRResponse<OrganizationContextDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrganizationContextDto, ApiError>(
    orgId ? ["/orgs/current", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrganizationContextDto>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useOrgMembers(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<OrgMemberDto[], ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrgMemberDto[], ApiError>(
    orgId && enabled ? ["/orgs/current/members", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrgMemberDto[]>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useOrgInvites(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<OrgInviteDto[], ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrgInviteDto[], ApiError>(
    orgId && enabled ? ["/orgs/current/invites", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrgInviteDto[]>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useOrgBilling(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<BillingSummaryDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<BillingSummaryDto, ApiError>(
    orgId && enabled ? ["/orgs/current/billing", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<BillingSummaryDto>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useOrgSigningKeys(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<OrganizationDidSummaryDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrganizationDidSummaryDto, ApiError>(
    orgId && enabled ? ["/orgs/current/keys", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrganizationDidSummaryDto>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}

export function useOrgEndorsements(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<OrgEndorsementsListResponseDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrgEndorsementsListResponseDto, ApiError>(
    orgId && enabled ? ["/orgs/current/endorsements", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrgEndorsementsListResponseDto>(path, { orgId: activeOrgId, baseUrl }),
    {
      shouldRetryOnError: false,
    },
  );
}
