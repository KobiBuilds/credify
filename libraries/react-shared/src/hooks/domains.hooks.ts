"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  ListOrgDomainsResponseDto,
  OrgDomainVerificationStatusDto,
  OrgEmailConfigDto,
  OrganizationBrandingDto,
} from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export function useOrgDomains(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<ListOrgDomainsResponseDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<ListOrgDomainsResponseDto, ApiError>(
    orgId && enabled ? ["/orgs/current/domains", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<ListOrgDomainsResponseDto>(path, { orgId: activeOrgId, baseUrl }),
    { shouldRetryOnError: false },
  );
}

export function useOrgDomainVerification(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<OrgDomainVerificationStatusDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<OrgDomainVerificationStatusDto, ApiError>(
    orgId && enabled ? ["/orgs/current/domain-verification", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<OrgDomainVerificationStatusDto>(path, { orgId: activeOrgId, baseUrl }),
    { shouldRetryOnError: false },
  );
}

export function useOrgBranding(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<{ branding: OrganizationBrandingDto }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ branding: OrganizationBrandingDto }, ApiError>(
    orgId && enabled ? ["/orgs/current/branding", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<{ branding: OrganizationBrandingDto }>(path, { orgId: activeOrgId, baseUrl }),
    { shouldRetryOnError: false },
  );
}

export function useOrgEmailConfig(
  orgId: string | null | undefined,
  enabled = true,
): SWRResponse<{ config: OrgEmailConfigDto }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ config: OrgEmailConfigDto }, ApiError>(
    orgId && enabled ? ["/orgs/current/email-config", orgId, apiBaseUrl] : null,
    ([path, activeOrgId, baseUrl]: [string, string, string]) =>
      apiFetch<{ config: OrgEmailConfigDto }>(path, { orgId: activeOrgId, baseUrl }),
    { shouldRetryOnError: false },
  );
}
