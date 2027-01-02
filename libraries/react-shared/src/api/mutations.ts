import {
  ApiError,
  CREDIFY_API_VERSION,
  apiFetch,
  extractResponseRequestId,
  refreshAuthSession,
} from "./api-client.js";
import { loadVars } from "../context/variable-context.js";
import type {
  AcceptOrgInviteResultDto,
  AuthSessionResponse,
  BillingCheckoutResponseDto,
  BillingPortalResponseDto,
  ChangePasswordRequestDto,
  ChangePasswordResponseDto,
  CreateOrgInviteResponseDto,
  CreateOrgResponseDto,
  InspectOrgInviteResultDto,
  OrgMemberDto,
  OrganizationDto,
  PlaygroundPreviewRequestDto,
  PublicUserDto,
  QuickIssueSelfResponseDto,
  RevokeOtherSessionsResponseDto,
  RevokeSessionResponseDto,
  SystemRoleKey,
  UpdateProfileRequestDto,
  UploadAvatarRequestDto,
  WorkspaceDto,
  WorkspaceMemberDto,
} from "./types.js";

export function login(
  input: { email: string; password: string },
  baseUrl?: string,
): Promise<AuthSessionResponse> {
  return apiFetch<AuthSessionResponse>("/auth/login", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function register(
  input: {
    email: string;
    password: string;
    name: string;
    inviteToken?: string;
    captchaToken?: string;
  },
  baseUrl?: string,
): Promise<AuthSessionResponse> {
  return apiFetch<AuthSessionResponse>("/auth/register", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export const CLIENT_SESSION_HINT_COOKIE = "credify_session_hint";
export const LEARNER_SESSION_HINT_COOKIE = "credify_learner_session_hint";

export function setClientSessionHint(): void {
  if (typeof document === "undefined") {
    return;
  }
  const secure =
    typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CLIENT_SESSION_HINT_COOKIE}=1; Path=/; SameSite=Lax; Max-Age=2592000${secure}`;
}

export function clearClientSessionHint(): void {
  if (typeof document === "undefined") {
    return;
  }
  const secure =
    typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${CLIENT_SESSION_HINT_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

export function setLearnerSessionHint(): void {
  if (typeof document === "undefined") {
    return;
  }
  const secure =
    typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${LEARNER_SESSION_HINT_COOKIE}=1; Path=/; SameSite=Lax; Max-Age=2592000${secure}`;
}

export function clearLearnerSessionHint(): void {
  if (typeof document === "undefined") {
    return;
  }
  const secure =
    typeof window !== "undefined" && window.location?.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${LEARNER_SESSION_HINT_COOKIE}=; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

export function fetchAuthMe(baseUrl?: string): Promise<import("./types.js").AuthMeResponseDto> {
  return apiFetch<import("./types.js").AuthMeResponseDto>("/auth/me", { baseUrl });
}

export async function logout(baseUrl?: string): Promise<{ loggedOut: true }> {
  try {
    return await apiFetch<{ loggedOut: true }>("/auth/logout", {
      method: "POST",
      body: {},
      skipAuthRefresh: true,
      baseUrl,
    });
  } finally {
    clearStarterPreviewCache();
    clearClientSessionHint();
  }
}

export function forgotPassword(
  input: { email: string; captchaToken?: string },
  baseUrl?: string,
): Promise<{ accepted: true }> {
  return apiFetch<{ accepted: true }>("/auth/forgot-password", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function verifyEmail(
  input: { token: string },
  baseUrl?: string,
): Promise<{ verified: true }> {
  return apiFetch<{ verified: true }>("/auth/verify-email", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function resendVerificationEmail(
  baseUrl?: string,
): Promise<{ sent: true; alreadyVerified?: boolean }> {
  return apiFetch<{ sent: true; alreadyVerified?: boolean }>("/auth/resend-verification", {
    method: "POST",
    body: {},
    baseUrl,
  });
}

export function resetPassword(
  input: { token: string; newPassword: string },
  baseUrl?: string,
): Promise<{ reset: true }> {
  return apiFetch<{ reset: true }>("/auth/reset-password", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function updateMyProfile(
  input: UpdateProfileRequestDto,
  baseUrl?: string,
): Promise<{ user: PublicUserDto }> {
  return apiFetch<{ user: PublicUserDto }>("/auth/me", {
    method: "PATCH",
    body: input,
    baseUrl,
  });
}

export function uploadMyAvatar(
  input: UploadAvatarRequestDto,
  baseUrl?: string,
): Promise<{ user: PublicUserDto }> {
  return apiFetch<{ user: PublicUserDto }>("/auth/me/avatar", {
    method: "POST",
    body: input,
    baseUrl,
  });
}

export function removeMyAvatar(baseUrl?: string): Promise<{ user: PublicUserDto }> {
  return apiFetch<{ user: PublicUserDto }>("/auth/me/avatar", {
    method: "DELETE",
    baseUrl,
  });
}

export function changeMyPassword(
  input: ChangePasswordRequestDto,
  baseUrl?: string,
): Promise<ChangePasswordResponseDto> {
  return apiFetch<ChangePasswordResponseDto>("/auth/change-password", {
    method: "POST",
    body: input,
    baseUrl,
  });
}

export function revokeMySession(
  sessionId: string,
  baseUrl?: string,
): Promise<RevokeSessionResponseDto> {
  return apiFetch<RevokeSessionResponseDto>(`/auth/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    baseUrl,
  });
}

export function revokeOtherSessions(baseUrl?: string): Promise<RevokeOtherSessionsResponseDto> {
  return apiFetch<RevokeOtherSessionsResponseDto>("/auth/sessions", {
    method: "DELETE",
    baseUrl,
  });
}

export function inspectInvite(
  input: { token: string },
  baseUrl?: string,
): Promise<InspectOrgInviteResultDto> {
  return apiFetch<InspectOrgInviteResultDto>("/orgs/invites/inspect", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function acceptInvite(
  input: { token: string },
  baseUrl?: string,
): Promise<AcceptOrgInviteResultDto> {
  return apiFetch<AcceptOrgInviteResultDto>("/orgs/invites/accept", {
    method: "POST",
    body: input,
    baseUrl,
  });
}

export function createOrganization(
  input: { name: string; slug: string; logoUrl?: string; brandPrimaryColor?: string },
  baseUrl?: string,
): Promise<CreateOrgResponseDto> {
  return apiFetch<CreateOrgResponseDto>("/orgs", {
    method: "POST",
    body: input,
    baseUrl,
  });
}

export function updateOrganization(
  orgId: string,
  input: { name?: string; slug?: string; logoUrl?: string },
  baseUrl?: string,
): Promise<OrganizationDto> {
  return apiFetch<OrganizationDto>("/orgs/current", {
    method: "PATCH",
    orgId,
    body: input,
    baseUrl,
  });
}

export function deleteOrganization(orgId: string, baseUrl?: string): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>("/orgs/current", {
    method: "DELETE",
    orgId,
    baseUrl,
  });
}

export function updateOrgMemberRole(
  orgId: string,
  userId: string,
  roleKey: SystemRoleKey,
  baseUrl?: string,
): Promise<OrgMemberDto> {
  return apiFetch<OrgMemberDto>(`/orgs/current/members/${encodeURIComponent(userId)}`, {
    method: "PATCH",
    orgId,
    body: { roleKey },
    baseUrl,
  });
}

export function removeOrgMember(
  orgId: string,
  userId: string,
  baseUrl?: string,
): Promise<{ removed: true }> {
  return apiFetch<{ removed: true }>(`/orgs/current/members/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    orgId,
    baseUrl,
  });
}

export function createOrgInvite(
  orgId: string,
  input: { email: string; roleKey: SystemRoleKey; workspaceId?: string },
  baseUrl?: string,
): Promise<CreateOrgInviteResponseDto> {
  return apiFetch<CreateOrgInviteResponseDto>("/orgs/current/invites", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function revokeOrgInvite(
  orgId: string,
  inviteId: string,
  baseUrl?: string,
): Promise<{ revoked: true }> {
  return apiFetch<{ revoked: true }>(`/orgs/current/invites/${encodeURIComponent(inviteId)}`, {
    method: "DELETE",
    orgId,
    baseUrl,
  });
}

export function createWorkspace(
  orgId: string,
  input: { name: string; slug: string },
  baseUrl?: string,
): Promise<WorkspaceDto> {
  return apiFetch<WorkspaceDto>("/workspaces", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function updateWorkspace(
  orgId: string,
  workspaceId: string,
  input: { name?: string; slug?: string },
  baseUrl?: string,
): Promise<WorkspaceDto> {
  return apiFetch<WorkspaceDto>("/workspaces/current", {
    method: "PATCH",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function deleteWorkspace(
  orgId: string,
  workspaceId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>("/workspaces/current", {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function addWorkspaceMember(
  orgId: string,
  workspaceId: string,
  input: { userId: string; roleKey?: SystemRoleKey },
  baseUrl?: string,
): Promise<WorkspaceMemberDto> {
  return apiFetch<WorkspaceMemberDto>("/workspaces/current/members", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function removeWorkspaceMember(
  orgId: string,
  workspaceId: string,
  userId: string,
  baseUrl?: string,
): Promise<{ removed: true }> {
  return apiFetch<{ removed: true }>(`/workspaces/current/members/${encodeURIComponent(userId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function createBillingCheckout(
  orgId: string,
  input: { planKey: string; priceKey?: string; successPath?: string; cancelPath?: string },
  baseUrl?: string,
): Promise<BillingCheckoutResponseDto> {
  return apiFetch<BillingCheckoutResponseDto>("/orgs/current/billing/checkout", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function createCreditPackCheckout(
  orgId: string,
  input: { creditPackKey: string; successPath?: string; cancelPath?: string },
  baseUrl?: string,
): Promise<BillingCheckoutResponseDto> {
  return apiFetch<BillingCheckoutResponseDto>("/orgs/current/billing/credit-packs/checkout", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function createBillingPortal(
  orgId: string,
  input: {
    returnPath?: string;
    planKey?: string;
    priceKey?: string;
    afterCompletionPath?: string;
  } = {},
  baseUrl?: string,
): Promise<BillingPortalResponseDto> {
  return apiFetch<BillingPortalResponseDto>("/orgs/current/billing/portal", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function rotateOrgSigningKey(
  orgId: string,
  input: {
    keyFragment?: string;
    algorithm?: import("./types.js").SigningKeyAlgorithm;
  } = {},
  baseUrl?: string,
): Promise<import("./types.js").PublicOrganizationKeyDto> {
  return apiFetch<import("./types.js").PublicOrganizationKeyDto>("/orgs/current/keys/rotate", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function importOrgSigningKey(
  orgId: string,
  input: {
    format: "jwk" | "pem";
    algorithm?: import("./types.js").SigningKeyAlgorithm;
    privateKeyJwk?: Record<string, unknown>;
    privateKeyPem?: string;
    keyFragment?: string;
    activateImmediately?: boolean;
  },
  baseUrl?: string,
): Promise<import("./types.js").PublicOrganizationKeyDto> {
  return apiFetch<import("./types.js").PublicOrganizationKeyDto>("/orgs/current/keys/import", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function revokeOrgSigningKey(
  orgId: string,
  keyId: string,
  input: { reason: string },
  baseUrl?: string,
): Promise<{
  revokedKey: import("./types.js").PublicOrganizationKeyDto;
  replacementKey?: import("./types.js").PublicOrganizationKeyDto;
}> {
  return apiFetch<{
    revokedKey: import("./types.js").PublicOrganizationKeyDto;
    replacementKey?: import("./types.js").PublicOrganizationKeyDto;
  }>(`/orgs/current/keys/${encodeURIComponent(keyId)}/revoke`, {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function createCredential(
  orgId: string,
  workspaceId: string,
  input: {
    standardType?: "OBV3";
    achievementId?: string;
    certificateDesignId?: string;
    badgeDesignId?: string;
    recipientName: string;
    recipientEmail: string;
    achievementName?: string;
    achievementDescription?: string;
    achievementCriteriaNarrative?: string;
    achievementImageUrl?: string;
    achievementType?: string;
    achievementMetadata?: import("./types.js").AchievementMetadataDto;
    subjectMetadata?: import("./types.js").AchievementSubjectMetadataDto;
    validFrom?: string | null;
    statusMode?: import("./types.js").CredentialStatusMode;
    visibility?: import("./types.js").CredentialVisibility;
    expiresAt?: string | null;
    sendRecipientEmail?: boolean;
    externalId?: string;
    customFields?: Record<string, string | number | boolean>;
    cryptosuite?: import("./types.js").CredentialCryptosuiteKey;
    mandatoryPointers?: string[];
  },
  baseUrl?: string,
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>("/credentials", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function patchCredential(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  input: {
    recipientName?: string;
    recipientEmail?: string;
    achievementName?: string;
    achievementDescription?: string;
    achievementCriteriaNarrative?: string | null;
    achievementImageUrl?: string | null;
    achievementType?: string | null;
    achievementMetadata?: import("./types.js").AchievementMetadataDto | null;
    subjectMetadata?: import("./types.js").AchievementSubjectMetadataDto | null;
    validFrom?: string;
    expiresAt?: string | null;
    visibility?: import("./types.js").CredentialVisibility;
    customFields?: Record<string, string | number | boolean> | null;
  },
  baseUrl?: string,
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>(
    `/credentials/${encodeURIComponent(credentialId)}`,
    {
      method: "PATCH",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function reRenderCredential(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  input: { designSource?: "live" | "snapshot" } = {},
  baseUrl?: string,
): Promise<import("./types.js").ReRenderCredentialResponseDto> {
  return apiFetch<import("./types.js").ReRenderCredentialResponseDto>(
    `/credentials/${encodeURIComponent(credentialId)}/re-render`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function resendCredentialEmail(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  baseUrl?: string,
): Promise<import("./types.js").ResendCredentialEmailResponseDto> {
  return apiFetch<import("./types.js").ResendCredentialEmailResponseDto>(
    `/credentials/${encodeURIComponent(credentialId)}/resend-email`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: {},
      baseUrl,
    },
  );
}

export function revokeCredential(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  input: { reason: string },
  baseUrl?: string,
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>(
    `/credentials/${encodeURIComponent(credentialId)}/revoke`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function suspendCredential(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  input: { reason?: string } = {},
  baseUrl?: string,
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>(
    `/credentials/${encodeURIComponent(credentialId)}/suspend`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function reinstateCredential(
  orgId: string,
  workspaceId: string,
  credentialId: string,
  baseUrl?: string,
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>(
    `/credentials/${encodeURIComponent(credentialId)}/reinstate`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: {},
      baseUrl,
    },
  );
}

export function fetchPublicCredential(
  credentialId: string,
  baseUrl?: string,
): Promise<{ credential: import("./types.js").PublicCredentialResponseDto }> {
  return apiFetch<{ credential: import("./types.js").PublicCredentialResponseDto }>(
    `/public/credentials/${encodeURIComponent(credentialId)}?format=envelope`,
    {
      method: "GET",
      credentials: "omit",
      skipAuthRefresh: true,
      baseUrl,
    },
  );
}

export interface VerifyCredentialClientOptions {
  skipRefresh?: boolean;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
}

export function verifyCredentialJson(
  credential: Record<string, unknown> | string,
  baseUrl?: string,
  options?: VerifyCredentialClientOptions,
): Promise<import("./types.js").VerificationResultDto> {
  return apiFetch<import("./types.js").VerificationResultDto>("/verify", {
    method: "POST",
    credentials: "omit",
    body: {
      credential,
      ...(options?.skipRefresh !== undefined ? { skipRefresh: options.skipRefresh } : {}),
      ...(options?.recipientIdentifier?.trim()
        ? { recipientIdentifier: options.recipientIdentifier.trim() }
        : {}),
      ...(options?.recipientIdentifierType?.trim()
        ? { recipientIdentifierType: options.recipientIdentifierType.trim() }
        : {}),
    },
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function verifyCredentialFile(
  file: File,
  baseUrl?: string,
  options?: VerifyCredentialClientOptions,
): Promise<import("./types.js").VerificationResultDto> {
  const formData = new FormData();
  formData.append("file", file);
  if (options?.skipRefresh !== undefined) {
    formData.append("skipRefresh", options.skipRefresh ? "true" : "false");
  }
  if (options?.recipientIdentifier?.trim()) {
    formData.append("recipientIdentifier", options.recipientIdentifier.trim());
  }
  if (options?.recipientIdentifierType?.trim()) {
    formData.append("recipientIdentifierType", options.recipientIdentifierType.trim());
  }
  return apiFetch<import("./types.js").VerificationResultDto>("/verify/file", {
    method: "POST",
    credentials: "omit",
    body: formData,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function createDesign(
  orgId: string,
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    kind?: import("./types.js").DesignKindValue;
    preset?: import("./types.js").DesignPresetValue;
    widthPx?: number;
    heightPx?: number;
    transparentBg?: boolean;
    starterKey?: import("./types.js").DesignStarterKey;
    tintMode?: import("./types.js").DesignTintModeValue;
    accentColorHex?: string;
    backgroundSvg?: string;
    backgroundPngBase64?: string;
    backgroundStorageKey?: string;
    elements?: import("./types.js").DesignOverlayElement[];
  },
  baseUrl?: string,
): Promise<import("./types.js").DesignTemplateDto> {
  return apiFetch<import("./types.js").DesignTemplateDto>("/designs", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function updateDesign(
  orgId: string,
  workspaceId: string,
  designId: string,
  input: {
    name?: string;
    description?: string | null;
    preset?: import("./types.js").DesignPresetValue;
    widthPx?: number;
    heightPx?: number;
    transparentBg?: boolean;
    starterKey?: import("./types.js").DesignStarterKey | null;
    tintMode?: import("./types.js").DesignTintModeValue;
    accentColorHex?: string | null;
    backgroundSvg?: string;
    backgroundPngBase64?: string;
    backgroundStorageKey?: string | null;
    elements?: import("./types.js").DesignOverlayElement[];
  },
  baseUrl?: string,
): Promise<import("./types.js").DesignTemplateDto> {
  return apiFetch<import("./types.js").DesignTemplateDto>(
    `/designs/${encodeURIComponent(designId)}`,
    {
      method: "PATCH",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function deleteDesign(
  orgId: string,
  workspaceId: string,
  designId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/designs/${encodeURIComponent(designId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function cloneDesign(
  orgId: string,
  workspaceId: string,
  designId: string,
  input?: { name?: string },
  baseUrl?: string,
): Promise<import("./types.js").DesignTemplateDto> {
  return apiFetch<import("./types.js").DesignTemplateDto>(
    `/designs/${encodeURIComponent(designId)}/clone`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input ?? {},
      baseUrl,
    },
  );
}

export function previewDesign(
  orgId: string,
  workspaceId: string,
  designId: string,
  input: {
    sampleData?: Record<string, unknown>;
    format?: "png" | "svg" | "pdf";
    isTest?: boolean;
    draft?: import("./types.js").PreviewDesignDraftInput;
  } = {},
  baseUrl?: string,
): Promise<import("./types.js").DesignPreviewResponseDto> {
  return apiFetch<import("./types.js").DesignPreviewResponseDto>(
    `/designs/${encodeURIComponent(designId)}/preview`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function uploadDesignAsset(
  orgId: string,
  workspaceId: string,
  input: {
    fileName?: string;
    mimeType: "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml";
    dataBase64: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").UploadDesignAssetResponseDto> {
  return apiFetch<import("./types.js").UploadDesignAssetResponseDto>("/designs/assets", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

const MAX_STARTER_PREVIEW_CACHE_ENTRIES = 96;
const STARTER_PREVIEW_CACHE_TTL_MS = 5 * 60 * 1000;

const starterPreviewBlobCache = new Map<string, { blob: Blob; cachedAt: number }>();
const inflightStarterPreviewBlobs = new Map<string, Promise<Blob>>();
let starterPreviewGlobalGen = 0;
const starterPreviewOrgGen = new Map<string, number>();

export function clearStarterPreviewCache(orgId?: string): void {
  if (!orgId) {
    starterPreviewGlobalGen += 1;
    starterPreviewOrgGen.clear();
    starterPreviewBlobCache.clear();
    inflightStarterPreviewBlobs.clear();
    return;
  }
  starterPreviewOrgGen.set(orgId, (starterPreviewOrgGen.get(orgId) ?? 0) + 1);
  const prefix = `${orgId}|`;
  for (const key of starterPreviewBlobCache.keys()) {
    if (key.startsWith(prefix)) {
      starterPreviewBlobCache.delete(key);
    }
  }
  for (const key of inflightStarterPreviewBlobs.keys()) {
    if (key.startsWith(prefix)) {
      inflightStarterPreviewBlobs.delete(key);
    }
  }
}

function setStarterPreviewBlobCache(cacheKey: string, blob: Blob): void {
  if (starterPreviewBlobCache.has(cacheKey)) {
    starterPreviewBlobCache.delete(cacheKey);
  } else if (starterPreviewBlobCache.size >= MAX_STARTER_PREVIEW_CACHE_ENTRIES) {
    const oldestKey = starterPreviewBlobCache.keys().next().value;
    if (oldestKey !== undefined) {
      starterPreviewBlobCache.delete(oldestKey);
    }
  }
  starterPreviewBlobCache.set(cacheKey, { blob, cachedAt: Date.now() });
}

function createAbortError(): Error {
  if (typeof DOMException !== "undefined") {
    return new DOMException("The operation was aborted.", "AbortError");
  }
  const err = new Error("The operation was aborted.");
  err.name = "AbortError";
  return err;
}

function raceWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(createAbortError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export async function fetchStarterPreviewBlobUrl(
  orgId: string,
  workspaceId: string,
  starterKey: import("./types.js").DesignStarterKey,
  options?: {
    tintMode?: import("./types.js").DesignTintModeValue;
    accentColorHex?: string;
    thumb?: boolean;
    signal?: AbortSignal;
    baseUrl?: string;
  },
): Promise<string> {
  if (options?.signal?.aborted) {
    throw createAbortError();
  }

  const qs = new URLSearchParams();
  if (options?.tintMode) qs.set("tintMode", options.tintMode);
  if (options?.accentColorHex) qs.set("accentColorHex", options.accentColorHex);
  if (options?.thumb) qs.set("thumb", "true");
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const resolvedBase = stripTrailingSlashes(options?.baseUrl ?? loadVars().apiBaseUrl);
  const url = `${resolvedBase}/designs/starters/${encodeURIComponent(starterKey)}/preview${suffix}`;
  const cacheKey = `${orgId}|${workspaceId}|${url}`;

  const cached = starterPreviewBlobCache.get(cacheKey);
  if (cached && Date.now() - cached.cachedAt < STARTER_PREVIEW_CACHE_TTL_MS) {
    starterPreviewBlobCache.delete(cacheKey);
    starterPreviewBlobCache.set(cacheKey, cached);
    return URL.createObjectURL(cached.blob);
  }
  if (cached) {
    starterPreviewBlobCache.delete(cacheKey);
  }

  let blobPromise = inflightStarterPreviewBlobs.get(cacheKey);
  if (!blobPromise) {
    const capturedGlobalGen = starterPreviewGlobalGen;
    const capturedOrgGen = starterPreviewOrgGen.get(orgId) ?? 0;
    const doFetch = () =>
      fetch(url, {
        method: "GET",
        credentials: "include",
        headers: {
          Accept: "image/webp,image/png,*/*;q=0.8",
          "x-credify-org": orgId,
          "x-credify-workspace": workspaceId,
          "Credify-Version": CREDIFY_API_VERSION,
        },
      });

    const createdPromise = (async () => {
      let res = await doFetch();
      if (res.status === 401) {
        const refreshed = await refreshAuthSession(resolvedBase);
        if (refreshed) {
          res = await doFetch();
        }
      }
      if (!res.ok) {
        throw new Error(`Failed to load starter preview (${res.status}).`);
      }
      const blob = await res.blob();
      if (
        capturedGlobalGen === starterPreviewGlobalGen &&
        capturedOrgGen === (starterPreviewOrgGen.get(orgId) ?? 0)
      ) {
        setStarterPreviewBlobCache(cacheKey, blob);
      }
      return blob;
    })();

    blobPromise = createdPromise.finally(() => {
      if (inflightStarterPreviewBlobs.get(cacheKey) === blobPromise) {
        inflightStarterPreviewBlobs.delete(cacheKey);
      }
    });

    inflightStarterPreviewBlobs.set(cacheKey, blobPromise);
  }

  const blob = await raceWithSignal(blobPromise, options?.signal);
  return URL.createObjectURL(blob);
}

export function createAchievement(
  orgId: string,
  workspaceId: string,
  input: {
    name: string;
    description: string;
    criteriaNarrative?: string;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    achievementType?: string;
    achievementMetadata?: import("./types.js").AchievementMetadataDto;
    defaultCryptosuite?: import("./types.js").CredentialCryptosuiteKey;
    defaultMandatoryPointers?: string[];
    defaultStatusMode?: import("./types.js").CredentialStatusMode;
    defaultExpiresInDays?: number | null;
    defaultLocale?: string | null;
    searchEngineIndexing?: boolean | null;
    defaultVisibility?: import("./types.js").CredentialVisibility;
    preventDuplicateRecipientEmail?: boolean;
    isPublicCatalog?: boolean;
    enrollUrl?: string | null;
    emailSubjectTemplate?: string | null;
    emailIntroText?: string | null;
  },
  baseUrl?: string,
): Promise<import("./types.js").AchievementDto> {
  return apiFetch<import("./types.js").AchievementDto>("/achievements", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function updateAchievement(
  orgId: string,
  workspaceId: string,
  achievementId: string,
  input: {
    name?: string;
    description?: string;
    criteriaNarrative?: string | null;
    certificateDesignId?: string | null;
    badgeDesignId?: string | null;
    achievementType?: string | null;
    achievementMetadata?: import("./types.js").AchievementMetadataDto | null;
    defaultCryptosuite?: import("./types.js").CredentialCryptosuiteKey;
    defaultMandatoryPointers?: string[] | null;
    defaultStatusMode?: import("./types.js").CredentialStatusMode;
    defaultExpiresInDays?: number | null;
    defaultLocale?: string | null;
    searchEngineIndexing?: boolean | null;
    defaultVisibility?: import("./types.js").CredentialVisibility;
    preventDuplicateRecipientEmail?: boolean;
    isPublicCatalog?: boolean;
    enrollUrl?: string | null;
    emailSubjectTemplate?: string | null;
    emailIntroText?: string | null;
  },
  baseUrl?: string,
): Promise<import("./types.js").AchievementDto> {
  return apiFetch<import("./types.js").AchievementDto>(
    `/achievements/${encodeURIComponent(achievementId)}`,
    {
      method: "PATCH",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function deleteAchievement(
  orgId: string,
  workspaceId: string,
  achievementId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/achievements/${encodeURIComponent(achievementId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function cloneAchievement(
  orgId: string,
  workspaceId: string,
  achievementId: string,
  input?: { name?: string },
  baseUrl?: string,
): Promise<import("./types.js").AchievementDto> {
  return apiFetch<import("./types.js").AchievementDto>(
    `/achievements/${encodeURIComponent(achievementId)}/clone`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input ?? {},
      baseUrl,
    },
  );
}

export function createApiKey(
  orgId: string,
  workspaceId: string,
  input: {
    name: string;
    mode?: import("./types.js").ApiKeyModeValue;
    scopes: import("./types.js").ApiKeyScope[];
    apiVersion?: string;
    expiresAt?: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").CreateApiKeyResponseDto> {
  return apiFetch<import("./types.js").CreateApiKeyResponseDto>("/api-keys", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function revokeApiKey(
  orgId: string,
  workspaceId: string,
  keyId: string,
  baseUrl?: string,
): Promise<import("./types.js").ApiKeyDto> {
  return apiFetch<import("./types.js").ApiKeyDto>(`/api-keys/${encodeURIComponent(keyId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function createWebhookEndpoint(
  orgId: string,
  workspaceId: string,
  input: {
    url: string;
    description?: string;
    events: import("./types.js").WebhookEventType[];
    isActive?: boolean;
  },
  baseUrl?: string,
): Promise<import("./types.js").CreateWebhookEndpointResponseDto> {
  return apiFetch<import("./types.js").CreateWebhookEndpointResponseDto>("/webhooks", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function updateWebhookEndpoint(
  orgId: string,
  workspaceId: string,
  endpointId: string,
  input: {
    url?: string;
    description?: string | null;
    events?: import("./types.js").WebhookEventType[];
    isActive?: boolean;
  },
  baseUrl?: string,
): Promise<import("./types.js").WebhookEndpointDto> {
  return apiFetch<import("./types.js").WebhookEndpointDto>(
    `/webhooks/${encodeURIComponent(endpointId)}`,
    {
      method: "PATCH",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function rotateWebhookSecret(
  orgId: string,
  workspaceId: string,
  endpointId: string,
  baseUrl?: string,
): Promise<import("./types.js").RotateWebhookSecretResponseDto> {
  return apiFetch<import("./types.js").RotateWebhookSecretResponseDto>(
    `/webhooks/${encodeURIComponent(endpointId)}/rotate-secret`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: {},
      baseUrl,
    },
  );
}

export function deleteWebhookEndpoint(
  orgId: string,
  workspaceId: string,
  endpointId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/webhooks/${encodeURIComponent(endpointId)}`, {
    method: "DELETE",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export function replayWebhookDelivery(
  orgId: string,
  workspaceId: string,
  deliveryId: string,
  baseUrl?: string,
): Promise<import("./types.js").WebhookDeliveryDto> {
  return apiFetch<import("./types.js").WebhookDeliveryDto>(
    `/webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: {},
      baseUrl,
    },
  );
}

export function issueV1Credential(
  orgId: string,
  workspaceId: string,
  input: {
    achievementId?: string;
    certificateDesignId?: string;
    badgeDesignId?: string;
    recipientName: string;
    recipientEmail: string;
    achievementName?: string;
    achievementDescription?: string;
    achievementCriteriaNarrative?: string;
    achievementType?: string;
    achievementMetadata?: import("./types.js").AchievementMetadataDto;
    subjectMetadata?: import("./types.js").AchievementSubjectMetadataDto;
    cryptosuite?: import("./types.js").CredentialCryptosuiteKey;
    mandatoryPointers?: string[];
    validFrom?: string | null;
    statusMode?: import("./types.js").CredentialStatusMode;
    visibility?: import("./types.js").CredentialVisibility;
    expiresAt?: string | null;
    isTest?: boolean;
    sendRecipientEmail?: boolean;
    externalId?: string;
    customFields?: Record<string, string | number | boolean>;
  },
  options?: { idempotencyKey?: string; baseUrl?: string },
): Promise<import("./types.js").IssuedCredentialDto> {
  return apiFetch<import("./types.js").IssuedCredentialDto>("/v1/credentials", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    headers: options?.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined,
    baseUrl: options?.baseUrl,
  });
}

export function dryRunV1Credential(
  orgId: string,
  workspaceId: string,
  input: {
    achievementId?: string;
    certificateDesignId?: string;
    badgeDesignId?: string;
    recipientName: string;
    recipientEmail: string;
    achievementName?: string;
    achievementDescription?: string;
    achievementCriteriaNarrative?: string;
    achievementType?: string;
    achievementMetadata?: import("./types.js").AchievementMetadataDto;
    subjectMetadata?: import("./types.js").AchievementSubjectMetadataDto;
    cryptosuite?: import("./types.js").CredentialCryptosuiteKey;
    mandatoryPointers?: string[];
    validFrom?: string | null;
    statusMode?: import("./types.js").CredentialStatusMode;
    visibility?: import("./types.js").CredentialVisibility;
    expiresAt?: string | null;
    isTest?: boolean;
    sendRecipientEmail?: boolean;
    externalId?: string;
    customFields?: Record<string, string | number | boolean>;
  },
  baseUrl?: string,
): Promise<import("./types.js").DryRunCredentialResponseDto> {
  return apiFetch<import("./types.js").DryRunCredentialResponseDto>("/v1/credentials/dry-run", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

// --- F009: Custom Domains, Org Branding & Per-Org Email ---

export function createOrgDomain(
  orgId: string,
  input: { hostname: string },
  baseUrl?: string,
): Promise<{ domain: import("./types.js").CustomDomainDto }> {
  return apiFetch<{ domain: import("./types.js").CustomDomainDto }>("/orgs/current/domains", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function verifyOrgDomain(
  orgId: string,
  domainId: string,
  baseUrl?: string,
): Promise<{ domain: import("./types.js").CustomDomainDto }> {
  return apiFetch<{ domain: import("./types.js").CustomDomainDto }>(
    `/orgs/current/domains/${encodeURIComponent(domainId)}/verify`,
    {
      method: "POST",
      orgId,
      baseUrl,
    },
  );
}

export function setPrimaryOrgDomain(
  orgId: string,
  domainId: string,
  baseUrl?: string,
): Promise<{ domain: import("./types.js").CustomDomainDto }> {
  return apiFetch<{ domain: import("./types.js").CustomDomainDto }>(
    `/orgs/current/domains/${encodeURIComponent(domainId)}/primary`,
    {
      method: "PATCH",
      orgId,
      baseUrl,
    },
  );
}

export function deleteOrgDomain(
  orgId: string,
  domainId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(`/orgs/current/domains/${encodeURIComponent(domainId)}`, {
    method: "DELETE",
    orgId,
    baseUrl,
  });
}

export function initOrgDomainVerification(
  orgId: string,
  input: { domain: string },
  baseUrl?: string,
): Promise<import("./types.js").InitOrgDomainVerificationResponseDto> {
  return apiFetch<import("./types.js").InitOrgDomainVerificationResponseDto>(
    "/orgs/current/domain-verification/init",
    {
      method: "POST",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

export function verifyOrgDomainVerification(
  orgId: string,
  baseUrl?: string,
): Promise<import("./types.js").OrgDomainVerificationStatusDto> {
  return apiFetch<import("./types.js").OrgDomainVerificationStatusDto>(
    "/orgs/current/domain-verification/verify",
    {
      method: "POST",
      orgId,
      baseUrl,
    },
  );
}

export async function updateOrgBranding(
  orgId: string,
  input: Partial<Omit<import("./types.js").OrganizationBrandingDto, "canHideCredifyBranding">>,
  baseUrl?: string,
): Promise<{ branding: import("./types.js").OrganizationBrandingDto }> {
  const result = await apiFetch<{ branding: import("./types.js").OrganizationBrandingDto }>(
    "/orgs/current/branding",
    {
      method: "PATCH",
      orgId,
      body: input,
      baseUrl,
    },
  );
  clearStarterPreviewCache(orgId);
  return result;
}

export function uploadOrganizationLogo(
  orgId: string,
  input: { pngBase64?: string; svg?: string },
  baseUrl?: string,
): Promise<{ branding: import("./types.js").OrganizationBrandingDto }> {
  return apiFetch<{ branding: import("./types.js").OrganizationBrandingDto }>(
    "/orgs/current/branding/logo",
    {
      method: "POST",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

export function upsertOrgSmtpConfig(
  orgId: string,
  input: {
    smtpHost: string;
    smtpPort: number;
    smtpSecure: boolean;
    smtpUsername?: string | null;
    smtpPassword?: string | null;
    clearSmtpPassword?: boolean;
    fromName: string;
    fromAddress: string;
    replyTo?: string | null;
  },
  baseUrl?: string,
): Promise<{ config: import("./types.js").OrgEmailConfigDto }> {
  return apiFetch<{ config: import("./types.js").OrgEmailConfigDto }>(
    "/orgs/current/email-config/smtp",
    {
      method: "PUT",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

export function testOrgSmtpConfig(
  orgId: string,
  input: { testRecipientEmail: string; activateOnSuccess?: boolean },
  baseUrl?: string,
): Promise<import("./types.js").TestOrgSmtpResponseDto> {
  return apiFetch<import("./types.js").TestOrgSmtpResponseDto>(
    "/orgs/current/email-config/smtp/test",
    {
      method: "POST",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

export function initOrgSesDkim(
  orgId: string,
  input: {
    sesDomain: string;
    fromName: string;
    fromAddress: string;
    replyTo?: string | null;
  },
  baseUrl?: string,
): Promise<{ config: import("./types.js").OrgEmailConfigDto }> {
  return apiFetch<{ config: import("./types.js").OrgEmailConfigDto }>(
    "/orgs/current/email-config/ses/init",
    {
      method: "POST",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

export function verifyOrgSesDkim(
  orgId: string,
  baseUrl?: string,
): Promise<{ config: import("./types.js").OrgEmailConfigDto }> {
  return apiFetch<{ config: import("./types.js").OrgEmailConfigDto }>(
    "/orgs/current/email-config/ses/verify",
    {
      method: "POST",
      orgId,
      baseUrl,
    },
  );
}

export function revertOrgEmailToDefault(
  orgId: string,
  input: { clearSavedConfig?: boolean } = {},
  baseUrl?: string,
): Promise<{ config: import("./types.js").OrgEmailConfigDto }> {
  return apiFetch<{ config: import("./types.js").OrgEmailConfigDto }>(
    "/orgs/current/email-config/revert-default",
    {
      method: "POST",
      orgId,
      body: input,
      baseUrl,
    },
  );
}

// --- F010: Fuzzy Roster Preflight & Batch Studio ---

export function uploadRosterPreflight(
  orgId: string,
  workspaceId: string,
  input: {
    file: File;
    achievementId?: string;
    isTest?: boolean;
    sheetName?: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").RosterPreflightDto> {
  const form = new FormData();
  form.append("file", input.file, input.file.name);
  if (input.achievementId) form.append("achievementId", input.achievementId);
  if (input.isTest !== undefined) form.append("isTest", String(input.isTest));
  if (input.sheetName) form.append("sheetName", input.sheetName);

  return apiFetch<import("./types.js").RosterPreflightDto>("/v1/rosters/preflight", {
    method: "POST",
    orgId,
    workspaceId,
    body: form,
    baseUrl,
  });
}

export function updateRosterMapping(
  orgId: string,
  workspaceId: string,
  preflightId: string,
  input: {
    achievementId?: string | null;
    isTest?: boolean;
    mappings: Array<{
      columnIndex?: number;
      sourceHeader: string;
      targetField: import("./types.js").RosterTargetField;
    }>;
  },
  baseUrl?: string,
): Promise<import("./types.js").RosterPreflightDto> {
  return apiFetch<import("./types.js").RosterPreflightDto>(
    `/v1/rosters/${encodeURIComponent(preflightId)}/mapping`,
    {
      method: "PATCH",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function patchRosterRow(
  orgId: string,
  workspaceId: string,
  preflightId: string,
  rowIndex: number,
  input: import("./types.js").RosterRowOverrideInput,
  baseUrl?: string,
): Promise<{
  row: import("./types.js").RosterNormalizedRowDto;
  summary: import("./types.js").RosterPreflightSummaryDto;
}> {
  return apiFetch<{
    row: import("./types.js").RosterNormalizedRowDto;
    summary: import("./types.js").RosterPreflightSummaryDto;
  }>(`/v1/rosters/${encodeURIComponent(preflightId)}/rows/${rowIndex}`, {
    method: "PATCH",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function fetchRosterRowPreview(
  orgId: string,
  workspaceId: string,
  preflightId: string,
  rowIndex: number,
  format: "svg" | "png" = "svg",
  baseUrl?: string,
): Promise<import("./types.js").DesignPreviewResponseDto> {
  return apiFetch<import("./types.js").DesignPreviewResponseDto>(
    `/v1/rosters/${encodeURIComponent(preflightId)}/rows/${rowIndex}/preview?format=${format}`,
    {
      method: "GET",
      orgId,
      workspaceId,
      baseUrl,
    },
  );
}

export function dispatchRosterPreflight(
  orgId: string,
  workspaceId: string,
  preflightId: string,
  input: {
    skipInvalidRows?: boolean;
    deduplicateEmails?: boolean;
    sendRecipientEmail?: boolean;
    validFrom?: string;
  },
  options?: { idempotencyKey?: string; baseUrl?: string },
): Promise<import("./types.js").DispatchRosterResponseDto> {
  return apiFetch<import("./types.js").DispatchRosterResponseDto>(
    `/v1/rosters/${encodeURIComponent(preflightId)}/dispatch`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      headers: options?.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : undefined,
      baseUrl: options?.baseUrl,
    },
  );
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f /* '/' */) {
    end -= 1;
  }
  return value.slice(0, end);
}

export async function downloadRosterErrorsCsv(
  orgId: string,
  workspaceId: string,
  preflightId: string,
  baseUrl: string,
): Promise<{ blob: Blob; filename: string }> {
  const normalizedBase = stripTrailingSlashes(baseUrl);
  const res = await fetch(
    `${normalizedBase}/v1/rosters/${encodeURIComponent(preflightId)}/errors.csv`,
    {
      method: "GET",
      credentials: "include",
      headers: {
        "x-credify-org": orgId,
        "x-credify-workspace": workspaceId,
        "Credify-Version": CREDIFY_API_VERSION,
      },
    },
  );

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to download errors CSV (HTTP ${res.status}).`);
  }

  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || `roster-issues-${preflightId}.csv`;
  const blob = await res.blob();
  return { blob, filename };
}

// --- F012: Privacy Analytics & Optional Learner Backpack ---

export function recordPublicAnalyticsEvent(
  input: {
    credentialId: string;
    eventType: import("./types.js").AnalyticsEventType;
    format?: import("./types.js").AnalyticsClientDownloadFormat;
    channel?: import("./types.js").AnalyticsShareChannel;
    claimToken?: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").RecordAnalyticsEventResponseDto> {
  return apiFetch<import("./types.js").RecordAnalyticsEventResponseDto>(
    "/public/analytics/events",
    {
      method: "POST",
      body: input,
      credentials: "omit",
      skipAuthRefresh: true,
      baseUrl,
    },
  );
}

export async function downloadAnalyticsCsv(
  orgId: string,
  workspaceId: string,
  params: { from?: string; to?: string; achievementId?: string },
  baseUrl: string,
): Promise<{ blob: Blob; filename: string }> {
  const qs = new URLSearchParams();
  if (params.from) qs.set("from", params.from);
  if (params.to) qs.set("to", params.to);
  if (params.achievementId) qs.set("achievementId", params.achievementId);
  const suffix = qs.toString() ? `?${qs.toString()}` : "";
  const normalizedBase = stripTrailingSlashes(baseUrl);

  const res = await fetch(`${normalizedBase}/analytics/export.csv${suffix}`, {
    method: "GET",
    credentials: "include",
    headers: {
      "x-credify-org": orgId,
      "x-credify-workspace": workspaceId,
      "Credify-Version": CREDIFY_API_VERSION,
    },
  });

  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(text || `Failed to export analytics CSV (HTTP ${res.status}).`);
  }

  const disposition = res.headers.get("Content-Disposition") ?? "";
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || "credify-analytics.csv";
  const blob = await res.blob();
  return { blob, filename };
}

export function requestLearnerMagicLink(
  input: {
    email: string;
    credentialId?: string;
    oauthClientId?: string;
    returnTo?: string;
    captchaToken?: string;
  },
  baseUrl?: string,
): Promise<{ sent: true; message: string }> {
  return apiFetch<{ sent: true; message: string }>("/learner/auth/magic-link", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export async function verifyLearnerMagicLink(
  token: string,
  baseUrl?: string,
): Promise<{ profile: import("./types.js").LearnerProfileSelfDto }> {
  const res = await apiFetch<{ profile: import("./types.js").LearnerProfileSelfDto }>(
    "/learner/auth/verify-magic-link",
    {
      method: "POST",
      body: { token },
      skipAuthRefresh: true,
      baseUrl,
    },
  );
  setLearnerSessionHint();
  return res;
}

export async function logoutLearner(baseUrl?: string): Promise<{ ok: true }> {
  try {
    return await apiFetch<{ ok: true }>("/learner/auth/logout", {
      method: "POST",
      body: {},
      skipAuthRefresh: true,
      baseUrl,
    });
  } finally {
    clearLearnerSessionHint();
  }
}

export function updateLearnerProfile(
  input: {
    username?: string | null;
    displayName?: string;
    headline?: string | null;
    bio?: string | null;
    avatarUrl?: string | null;
    linkedinUrl?: string | null;
    websiteUrl?: string | null;
    learnerDid?: string | null;
    isPublic?: boolean;
  },
  baseUrl?: string,
): Promise<{ profile: import("./types.js").LearnerProfileSelfDto }> {
  return apiFetch<{ profile: import("./types.js").LearnerProfileSelfDto }>("/learner/profile", {
    method: "PATCH",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function setLearnerCredentialVisibility(
  credentialId: string,
  input: { isVisible: boolean; sortOrder?: number },
  baseUrl?: string,
): Promise<{ credentialId: string; isVisible: boolean; sortOrder: number }> {
  return apiFetch<{ credentialId: string; isVisible: boolean; sortOrder: number }>(
    `/learner/credentials/${encodeURIComponent(credentialId)}/visibility`,
    {
      method: "PATCH",
      body: input,
      skipAuthRefresh: true,
      baseUrl,
    },
  );
}

export async function deleteLearnerProfile(baseUrl?: string): Promise<{ deleted: true }> {
  try {
    return await apiFetch<{ deleted: true }>("/learner/profile", {
      method: "DELETE",
      skipAuthRefresh: true,
      baseUrl,
    });
  } finally {
    clearLearnerSessionHint();
  }
}

// --- F028: OB 3.0 Host OAuth 2.0, External Credentials & ecdsa-sd-2023 Selective Disclosure ---

export function fetchObv3AuthorizeContext(
  query: {
    client_id?: string;
    redirect_uri?: string;
    response_type?: string;
    scope?: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").Obv3AuthorizeContextDto> {
  const params = new URLSearchParams();
  if (query.client_id) params.set("client_id", query.client_id);
  if (query.redirect_uri) params.set("redirect_uri", query.redirect_uri);
  if (query.response_type) params.set("response_type", query.response_type);
  if (query.scope) params.set("scope", query.scope);
  if (query.state) params.set("state", query.state);
  if (query.code_challenge) params.set("code_challenge", query.code_challenge);
  if (query.code_challenge_method) params.set("code_challenge_method", query.code_challenge_method);

  return apiFetch<import("./types.js").Obv3AuthorizeContextDto>(
    `/learner/oauth/authorize/context?${params.toString()}`,
    {
      method: "GET",
      skipAuthRefresh: true,
      baseUrl,
    },
  );
}

export function submitObv3AuthorizeDecision(
  input: {
    client_id: string;
    redirect_uri: string;
    response_type: string;
    scope: string;
    state?: string;
    code_challenge?: string;
    code_challenge_method?: string;
    approved: boolean;
  },
  baseUrl?: string,
): Promise<{ redirectUrl: string }> {
  return apiFetch<{ redirectUrl: string }>("/learner/oauth/authorize", {
    method: "POST",
    body: input,
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function revokeObv3OAuthGrant(
  familyId: string,
  baseUrl?: string,
): Promise<{ revoked: true }> {
  return apiFetch<{ revoked: true }>(`/learner/oauth/grants/${encodeURIComponent(familyId)}`, {
    method: "DELETE",
    skipAuthRefresh: true,
    baseUrl,
  });
}

export function deleteExternalCredential(
  externalCredentialId: string,
  baseUrl?: string,
): Promise<{ deleted: true }> {
  return apiFetch<{ deleted: true }>(
    `/learner/external-credentials/${encodeURIComponent(externalCredentialId)}`,
    {
      method: "DELETE",
      skipAuthRefresh: true,
      baseUrl,
    },
  );
}

export function deriveSelectiveDisclosureCredential(
  input: {
    kind: "credify" | "external";
    id: string;
    selectivePointers: string[];
  },
  baseUrl?: string,
): Promise<import("./types.js").DeriveSelectiveDisclosureResponseDto> {
  const path =
    input.kind === "external"
      ? `/learner/external-credentials/${encodeURIComponent(input.id)}/derive`
      : `/learner/credentials/${encodeURIComponent(input.id)}/derive`;
  return apiFetch<import("./types.js").DeriveSelectiveDisclosureResponseDto>(path, {
    method: "POST",
    body: { selectivePointers: input.selectivePointers },
    skipAuthRefresh: true,
    baseUrl,
  });
}

// --- F027: OB 3.0 Endorsements ---

export function issueEndorsement(
  orgId: string,
  workspaceId: string,
  input: {
    name: string;
    description?: string;
    endorsedTargetId: string;
    endorsedTargetType: import("./types.js").EndorsedTargetTypeValue;
    endorsementComment?: string;
    expiresAt?: string;
    isTest?: boolean;
    externalId?: string;
  },
  baseUrl?: string,
): Promise<import("./types.js").IssuedEndorsementDto> {
  return apiFetch<import("./types.js").IssuedEndorsementDto>("/endorsements", {
    method: "POST",
    orgId,
    workspaceId,
    body: input,
    baseUrl,
  });
}

export function revokeEndorsement(
  orgId: string,
  workspaceId: string,
  endorsementId: string,
  input: { reason: string },
  baseUrl?: string,
): Promise<import("./types.js").IssuedEndorsementDto> {
  return apiFetch<import("./types.js").IssuedEndorsementDto>(
    `/endorsements/${encodeURIComponent(endorsementId)}/revoke`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function attachAchievementEndorsement(
  orgId: string,
  workspaceId: string,
  achievementId: string,
  input: { endorsement: Record<string, unknown> | string },
  baseUrl?: string,
): Promise<import("./types.js").AttachEndorsementResponseDto> {
  return apiFetch<import("./types.js").AttachEndorsementResponseDto>(
    `/achievements/${encodeURIComponent(achievementId)}/endorsements`,
    {
      method: "POST",
      orgId,
      workspaceId,
      body: input,
      baseUrl,
    },
  );
}

export function detachAchievementEndorsement(
  orgId: string,
  workspaceId: string,
  achievementId: string,
  attachmentId: string,
  baseUrl?: string,
): Promise<import("./types.js").DetachEndorsementResponseDto> {
  return apiFetch<import("./types.js").DetachEndorsementResponseDto>(
    `/achievements/${encodeURIComponent(achievementId)}/endorsements/${encodeURIComponent(attachmentId)}`,
    {
      method: "DELETE",
      orgId,
      workspaceId,
      baseUrl,
    },
  );
}

export function attachOrgEndorsement(
  orgId: string,
  input: { endorsement: Record<string, unknown> | string },
  baseUrl?: string,
): Promise<import("./types.js").AttachEndorsementResponseDto> {
  return apiFetch<import("./types.js").AttachEndorsementResponseDto>("/orgs/current/endorsements", {
    method: "POST",
    orgId,
    body: input,
    baseUrl,
  });
}

export function detachOrgEndorsement(
  orgId: string,
  attachmentId: string,
  baseUrl?: string,
): Promise<import("./types.js").DetachEndorsementResponseDto> {
  return apiFetch<import("./types.js").DetachEndorsementResponseDto>(
    `/orgs/current/endorsements/${encodeURIComponent(attachmentId)}`,
    {
      method: "DELETE",
      orgId,
      baseUrl,
    },
  );
}

export function quickIssueSelfCredential(
  orgId: string,
  workspaceId: string,
  baseUrl?: string,
): Promise<QuickIssueSelfResponseDto> {
  return apiFetch<QuickIssueSelfResponseDto>("/workspaces/current/activation/quick-issue-self", {
    method: "POST",
    orgId,
    workspaceId,
    baseUrl,
  });
}

export async function renderPlaygroundPreview(
  payload: PlaygroundPreviewRequestDto,
  apiBaseUrl?: string,
  signal?: AbortSignal,
): Promise<Blob> {
  const resolvedBase = stripTrailingSlashes(apiBaseUrl ?? loadVars().apiBaseUrl);
  const res = await fetch(`${resolvedBase}/public/playground/preview`, {
    method: "POST",
    signal,
    headers: {
      "Content-Type": "application/json",
      Accept: "image/png, application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    let message = `Preview request failed (${res.status}).`;
    let code: string | undefined;
    let details: Record<string, unknown> | undefined;
    try {
      const parsed = (await res.json()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        details = parsed as Record<string, unknown>;
        if (typeof details.code === "string") {
          code = details.code;
        }
        if (typeof details.message === "string") {
          message = details.message;
        } else if (Array.isArray(details.message)) {
          message = details.message.map((m) => String(m)).join("; ");
        }
      }
    } catch {
      // Non-JSON error body
    }
    const requestId = extractResponseRequestId(res, details);
    throw new ApiError(res.status, message, code, details, requestId);
  }

  return res.blob();
}
