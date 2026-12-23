"use client";

import useSWR, { type SWRResponse } from "swr";
import { apiFetch, type ApiError } from "../api/api-client.js";
import type {
  CompleteLtiDeepLinkResponseDto,
  CreateLmsCourseRuleResponseDto,
  LmsCourseRuleDto,
  LmsIssuanceStatusValue,
  LmsProviderId,
  LmsRegistrationDto,
  LtiDeepLinkSessionDto,
  PaginatedLmsIssuanceEventsDto,
} from "../api/types.js";
import { useVariables } from "../context/variable-context.js";

export interface CreateLmsRegistrationInput {
  provider?: LmsProviderId;
  name: string;
  issuer: string;
  clientId: string;
  deploymentId?: string | null;
  authLoginUrl: string;
  authTokenUrl: string;
  jwksUrl: string;
  platformInstanceOrigin?: string | null;
}

export interface UpdateLmsRegistrationInput {
  name?: string;
  deploymentId?: string | null;
  authLoginUrl?: string;
  authTokenUrl?: string;
  jwksUrl?: string;
  platformInstanceOrigin?: string | null;
  isActive?: boolean;
}

export interface CreateLmsCourseRuleInput {
  registrationId: string;
  achievementId: string;
  contextId: string;
  contextTitle?: string | null;
  resourceLinkId?: string | null;
  minimumScorePct?: number | null;
  agsLineItemUrl?: string | null;
  isTest?: boolean;
  sendRecipientEmail?: boolean;
}

export interface UpdateLmsCourseRuleInput {
  achievementId?: string;
  contextTitle?: string | null;
  resourceLinkId?: string | null;
  minimumScorePct?: number | null;
  agsLineItemUrl?: string | null;
  isTest?: boolean;
  sendRecipientEmail?: boolean;
  isActive?: boolean;
}

export interface CompleteLtiDeepLinkInput {
  achievementId: string;
  minimumScorePct?: number | null;
  title?: string;
  isTest?: boolean;
  sendRecipientEmail?: boolean;
}

export function useLmsRegistrations(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  enabled = true,
): SWRResponse<{ items: LmsRegistrationDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<{ items: LmsRegistrationDto[] }, ApiError>(
    enabled && orgId && workspaceId ? ["lms-registrations", orgId, workspaceId, apiBaseUrl] : null,
    () =>
      apiFetch<{ items: LmsRegistrationDto[] }>("/lms/registrations", {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
        workspaceId: workspaceId ?? undefined,
      }),
  );
}

export function useLmsCourseRules(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  registrationId?: string | null,
  enabled = true,
): SWRResponse<{ items: LmsCourseRuleDto[] }, ApiError> {
  const { apiBaseUrl } = useVariables();
  const suffix = registrationId ? `?registrationId=${encodeURIComponent(registrationId)}` : "";
  return useSWR<{ items: LmsCourseRuleDto[] }, ApiError>(
    enabled && orgId && workspaceId
      ? ["lms-rules", orgId, workspaceId, registrationId ?? "", apiBaseUrl]
      : null,
    () =>
      apiFetch<{ items: LmsCourseRuleDto[] }>(`/lms/rules${suffix}`, {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
        workspaceId: workspaceId ?? undefined,
      }),
  );
}

export function useLmsIssuanceEvents(
  orgId: string | null | undefined,
  workspaceId: string | null | undefined,
  options?: { ruleId?: string; status?: LmsIssuanceStatusValue; page?: number; limit?: number },
  enabled = true,
): SWRResponse<PaginatedLmsIssuanceEventsDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  const params = new URLSearchParams();
  if (options?.ruleId) params.set("ruleId", options.ruleId);
  if (options?.status) params.set("status", options.status);
  if (options?.page) params.set("page", String(options.page));
  if (options?.limit) params.set("limit", String(options.limit));
  const queryStr = params.toString() ? `?${params.toString()}` : "";

  return useSWR<PaginatedLmsIssuanceEventsDto, ApiError>(
    enabled && orgId && workspaceId
      ? ["lms-events", orgId, workspaceId, queryStr, apiBaseUrl]
      : null,
    () =>
      apiFetch<PaginatedLmsIssuanceEventsDto>(`/lms/events${queryStr}`, {
        baseUrl: apiBaseUrl,
        orgId: orgId ?? undefined,
        workspaceId: workspaceId ?? undefined,
      }),
  );
}

export function useLtiDeepLinkSession(
  sessionToken: string | null,
): SWRResponse<LtiDeepLinkSessionDto, ApiError> {
  const { apiBaseUrl } = useVariables();
  return useSWR<LtiDeepLinkSessionDto, ApiError>(
    sessionToken ? ["lti-deep-link-session", sessionToken, apiBaseUrl] : null,
    () =>
      apiFetch<LtiDeepLinkSessionDto>("/lti/deep-link/session", {
        baseUrl: apiBaseUrl,
        skipAuthRefresh: true,
        headers: {
          Authorization: `Bearer ${sessionToken}`,
        },
      }),
    { revalidateOnFocus: false },
  );
}

export async function createLmsRegistration(
  orgId: string,
  workspaceId: string,
  input: CreateLmsRegistrationInput,
  baseUrl?: string,
): Promise<LmsRegistrationDto> {
  return apiFetch<LmsRegistrationDto>("/lms/registrations", {
    method: "POST",
    baseUrl,
    orgId,
    workspaceId,
    body: input,
  });
}

export async function updateLmsRegistration(
  orgId: string,
  workspaceId: string,
  id: string,
  input: UpdateLmsRegistrationInput,
  baseUrl?: string,
): Promise<LmsRegistrationDto> {
  return apiFetch<LmsRegistrationDto>(`/lms/registrations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    baseUrl,
    orgId,
    workspaceId,
    body: input,
  });
}

export async function deleteLmsRegistration(
  orgId: string,
  workspaceId: string,
  id: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/lms/registrations/${encodeURIComponent(id)}`, {
    method: "DELETE",
    baseUrl,
    orgId,
    workspaceId,
  });
}

export async function createLmsCourseRule(
  orgId: string,
  workspaceId: string,
  input: CreateLmsCourseRuleInput,
  baseUrl?: string,
): Promise<CreateLmsCourseRuleResponseDto> {
  return apiFetch<CreateLmsCourseRuleResponseDto>("/lms/rules", {
    method: "POST",
    baseUrl,
    orgId,
    workspaceId,
    body: input,
  });
}

export async function updateLmsCourseRule(
  orgId: string,
  workspaceId: string,
  id: string,
  input: UpdateLmsCourseRuleInput,
  baseUrl?: string,
): Promise<LmsCourseRuleDto> {
  return apiFetch<LmsCourseRuleDto>(`/lms/rules/${encodeURIComponent(id)}`, {
    method: "PATCH",
    baseUrl,
    orgId,
    workspaceId,
    body: input,
  });
}

export async function rotateLmsCourseRuleSecret(
  orgId: string,
  workspaceId: string,
  id: string,
  baseUrl?: string,
): Promise<CreateLmsCourseRuleResponseDto> {
  return apiFetch<CreateLmsCourseRuleResponseDto>(
    `/lms/rules/${encodeURIComponent(id)}/rotate-secret`,
    {
      method: "POST",
      baseUrl,
      orgId,
      workspaceId,
    },
  );
}

export async function deleteLmsCourseRule(
  orgId: string,
  workspaceId: string,
  id: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/lms/rules/${encodeURIComponent(id)}`, {
    method: "DELETE",
    baseUrl,
    orgId,
    workspaceId,
  });
}

export async function completeLtiDeepLink(
  sessionToken: string,
  input: CompleteLtiDeepLinkInput,
  baseUrl?: string,
): Promise<CompleteLtiDeepLinkResponseDto> {
  return apiFetch<CompleteLtiDeepLinkResponseDto>("/lti/deep-link/complete", {
    method: "POST",
    baseUrl,
    skipAuthRefresh: true,
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
    body: input,
  });
}
