import type {
  BillingCreditPackDto,
  BillingInterval,
  BillingOverageConfig,
  BillingPlanCatalogItemDto,
  CloudEntitlementsMap,
  PlanQuotasMap,
  PlanUsageMap,
} from "@credify/helpers";

export {
  ALL_API_KEY_SCOPES,
  ALL_CREDENTIAL_STATUS_MODES,
  ALL_CREDENTIAL_VISIBILITIES,
  ALL_DESIGN_DATE_FORMATS,
  ALL_DESIGN_FONT_FAMILIES,
  ALL_DESIGN_KINDS,
  ALL_DESIGN_PRESETS,
  ALL_DESIGN_STARTER_CATEGORIES,
  ALL_DESIGN_STARTER_KEYS,
  ALL_DESIGN_TINT_MODES,
  ALL_WEBHOOK_EVENTS,
  DESIGN_PRESET_DIMENSIONS,
  SLUG_REGEX,
  SUPPORTED_CREDIFY_API_VERSIONS,
  buildAttributionUrl,
  computeContrastRatio,
  computeEffectiveCredentialStatus,
  fitDesignTextToBox,
  formatRenderDate,
  getContrastingTextColor,
  resolveEffectiveFontWeight,
  validateMarketingUrl,
  type AchievementDto,
  type ApiKeyDto,
  type ApiKeyModeValue,
  type ApiKeyScope,
  type BatchStatusValue,
  type PlaygroundPreviewRequestDto,
  type PublicPlaygroundStarterItemDto,
  type QuickIssueSelfResponseDto,
  type WorkspaceActivationStatusDto,
  type CreateApiKeyResponseDto,
  type CreateWebhookEndpointResponseDto,
  type CredentialEvidenceItem,
  type CredentialStandardKey,
  type CredentialStatusFilter,
  type CredentialStatusKey,
  type CredentialStatusMode,
  type CredentialVisibility,
  type EffectiveCredentialStatusKey,
  type EmailDeliveryKindKey,
  type EmailDeliveryStatusKey,
  type EmailDeliverySummaryDto,
  type DesignDateFormat,
  type DesignElementAlign,
  type DesignFontFamily,
  type DesignImageElement,
  type DesignKindValue,
  type DesignLogoElement,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignPreviewResponseDto,
  type DesignQrElement,
  type DesignStarterCatalogItemDto,
  type DesignStarterCategory,
  type DesignStarterKey,
  type DesignSummaryDto,
  type DesignTemplateDto,
  type DesignTextElement,
  type DesignTintModeValue,
  type DryRunCredentialResponseDto,
  type Ed25519PublicJwk,
  type EnqueueBatchResponseDto,
  type IssuanceBatchDto,
  type IssuanceBatchErrorItem,
  type IssuedCredentialDto,
  type OrgKeyOriginKey,
  type OrgKeyStatusKey,
  type OrganizationDidSummaryDto,
  type PaginatedCredentialsDto,
  type PaginatedWebhookDeliveriesDto,
  type PreviewDesignDraftInput,
  type PublicCredentialResponseDto,
  type PublicOrganizationKeyDto,
  type ReRenderCredentialResponseDto,
  type RenderWarningDto,
  type ResendCredentialEmailResponseDto,
  type RotateWebhookSecretResponseDto,
  type UploadDesignAssetResponseDto,
  type VerificationResultDto,
  type VerificationStatusKey,
  type WebhookDeliveryDto,
  type WebhookDeliveryStatusValue,
  type WebhookEndpointDto,
  type WebhookEventType,
  BRAND_HEX_COLOR_REGEX,
  DOMAIN_HOSTNAME_REGEX,
  type CustomDomainDto,
  type CustomDomainStatusValue,
  type DnsInstructionRecord,
  type DnsRecordPurpose,
  type DomainProviderId,
  type EmailConfigModeValue,
  type EmailVerificationStatusValue,
  type InitOrgDomainVerificationResponseDto,
  type ListOrgDomainsResponseDto,
  type OrgDomainVerificationStatusDto,
  type OrgEmailConfigDto,
  type OrganizationBrandingDto,
  type TestOrgSmtpResponseDto,
  type VerifiedDomainSourceValue,
  ROSTER_MAX_CELL_CHARS,
  ROSTER_MAX_COLUMNS,
  ROSTER_MAX_FILE_BYTES,
  ROSTER_MAX_ROWS,
  ROSTER_MAX_UNCOMPRESSED_BYTES,
  type DispatchRosterResponseDto,
  type PaginatedBatchesDto,
  type PaginatedRosterRowsDto,
  type RosterColumnMappingDto,
  type RosterColumnMatchSource,
  type RosterFileFormatValue,
  type RosterNormalizedRowDto,
  type RosterOverflowPreviewDto,
  type RosterPreflightDto,
  type RosterPreflightStatusValue,
  type RosterPreflightSummaryDto,
  type RosterRowIssueCode,
  type RosterRowIssueDto,
  type RosterRowOverrideInput,
  type RosterRowSeverity,
  type RosterTargetField,
  LINKEDIN_ORG_ID_REGEX,
  isPlatformHost,
  normalizePortalHost,
  type PlatformHostEnv,
  type PortalHostContextDto,
  type PublicIssuerProfileDto,
  type PublicPortalCredentialDto,
  type PublicPortalDownloadsDto,
  type WalletProviderId,
  type WalletShareActionDto,
  RESERVED_LEARNER_USERNAMES,
  type AnalyticsClientDownloadFormat,
  type AnalyticsDailyPointDto,
  type AnalyticsDownloadFormat,
  type AnalyticsDownloadsByFormatDto,
  type AnalyticsEmailFunnelDto,
  type AnalyticsEventType,
  type AnalyticsShareChannel,
  type AnalyticsSharesByChannelDto,
  type AnalyticsSummaryKpisDto,
  type AnalyticsTopCredentialDto,
  type CredentialAnalyticsDetailDto,
  type LearnerBackpackCredentialDto,
  type LearnerBackpackResponseDto,
  type LearnerProfileSelfDto,
  type PublicLearnerCredentialCardDto,
  type PublicLearnerProfileDto,
  type RecordAnalyticsEventResponseDto,
  type WorkspaceAnalyticsOverviewDto,
  type McpAuthorizeContextDto,
  type McpAuthorizeOrgTargetDto,
  type McpAuthorizeWorkspaceTargetDto,
  type McpConnectedGrantDto,
  type McpOAuthClientSummaryDto,
  type CompleteLtiDeepLinkResponseDto,
  type CreateLmsCourseRuleResponseDto,
  type LmsCourseRuleDto,
  type LmsIssuanceEventDto,
  type LmsIssuanceStatusValue,
  type LmsProviderId,
  type LmsRegistrationDto,
  type LmsTriggerSourceValue,
  type LtiDeepLinkAchievementSummaryDto,
  type LtiDeepLinkSessionDto,
  type PaginatedLmsIssuanceEventsDto,
  ALL_ASYNC_JOB_STATUSES,
  ALL_ASYNC_JOB_TYPES,
  type AsyncJobDetailDto,
  type AsyncJobDto,
  type AsyncJobEventDto,
  type AsyncJobEventStatus,
  type AsyncJobEventStep,
  type AsyncJobStatusValue,
  type AsyncJobStreamEventDto,
  type AsyncJobTypeValue,
  type MaintenanceCleanupResultDto,
  type PaginatedAsyncJobsDto,
  ALL_AUDIT_ACTOR_TYPES,
  AUDIT_ACTIONS,
  type AuditActionValue,
  type AuditActorTypeValue,
  type AuditLogDto,
  type DsarErasureResultDto,
  type DsarExportPayloadDto,
  type DsarRequestDto,
  type DsarRequestStatusValue,
  type DsarRequestTypeValue,
  type PaginatedAuditLogsDto,
  OBV3_ACHIEVEMENT_TYPES,
  OBV3_ALIGNMENT_TARGET_TYPES,
  OBV3_EXT_VOCAB_REGEX,
  OBV3_IN_LANGUAGE_REGEX,
  OBV3_RESULT_STATUS_TYPES,
  OBV3_RESULT_TYPES,
  type AchievementMetadataDto,
  type AchievementSubjectMetadataDto,
  type AttachEndorsementResponseDto,
  type AttachedEndorsementRecord,
  type DetachEndorsementResponseDto,
  type EndorsedTargetTypeValue,
  type EndorsementTargetType,
  type EndorsementVerificationSummary,
  type IssuedEndorsementDto,
  type Obv3AchievementType,
  type Obv3AlignmentItem,
  type Obv3AlignmentTargetType,
  type Obv3ResultDescriptionItem,
  type Obv3ResultItem,
  type Obv3ResultStatusType,
  type Obv3ResultType,
  type OrgEndorsementsListResponseDto,
  type PaginatedEndorsementsDto,
  type PublicEndorsementResponseDto,
  ALL_OBV3_OAUTH_SCOPES,
  OBV3_OAUTH_SCOPES,
  type CredentialCryptosuiteKey,
  type DeriveSelectiveDisclosureRequestDto,
  type DeriveSelectiveDisclosureResponseDto,
  type GetOpenBadgeCredentialsResponseDto,
  type LearnerExternalCredentialDto,
  type Obv3AuthorizeContextDto,
  type Obv3ConnectedAppGrantDto,
  type Obv3ImsxStatusInfoDto,
  type Obv3OAuthClientSummaryDto,
  type Obv3OAuthScope,
  type P256PublicJwk,
  type SelectiveDisclosureVerificationSummary,
  type SigningKeyAlgorithm,
  COMMERCIAL_PRIMARY_QUOTA_KEYS,
  SAFETY_SECONDARY_QUOTA_KEYS,
  type BillingCreditPackDto,
  type BillingInterval,
  type BillingOverageConfig,
  type BillingPlanCatalogItemDto,
  type BillingPlanPriceDto,
  type CloudEntitlementKey,
  type CloudEntitlementsMap,
  type OverageMode,
  type PlanQuotaKey,
  type PlanQuotasMap,
  type PlanUsageMap,
  type PlanVisibility,
  ALLOWED_AVATAR_MIME_TYPES,
  MAX_AVATAR_UPLOAD_BYTES,
  type AccountSecurityResponseDto,
  type ActiveSessionDto,
  type AllowedAvatarMimeType,
  type ChangePasswordRequestDto,
  type ChangePasswordResponseDto,
  type ConnectedOAuthIdentityDto,
  type RevokeOtherSessionsResponseDto,
  type RevokeSessionResponseDto,
  type UpdateProfileRequestDto,
  type UploadAvatarRequestDto,
} from "@credify/helpers";

export type SystemRoleKey = "OWNER" | "ADMIN" | "MEMBER" | "VIEWER";

export type AuthProviderId = "local" | "google" | "github" | "generic-oidc";

export interface RoleDto {
  id: string;
  key: SystemRoleKey | string;
  displayName: string;
  description: string | null;
  permissions: string[];
  isSystem: boolean;
}

export interface PublicUserDto {
  id: string;
  email: string;
  name: string;
  avatarUrl: string | null;
  emailVerifiedAt: string | null;
  hasPassword?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AuthProviderInfo {
  id: AuthProviderId;
  kind: "credentials" | "oauth";
  displayName: string;
}

export interface AuthProvidersResponse {
  registrationEnabled: boolean;
  providers: AuthProviderInfo[];
}

export interface AuthSessionResponse {
  user: PublicUserDto;
  accessToken: string;
  organizationId?: string;
}

export interface AuthMeWorkspaceSummary {
  id: string;
  name: string;
  slug: string;
  isDefault: boolean;
  role: string;
}

export interface AuthMeOrgSummary {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  role: string;
  workspaces: AuthMeWorkspaceSummary[];
}

export interface AuthMeResponseDto {
  user: PublicUserDto;
  organizations: AuthMeOrgSummary[];
}

export interface OrganizationDto {
  id: string;
  name: string;
  slug: string;
  logoUrl: string | null;
  defaultLocale?: string;
  searchEngineIndexing?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UserOrgSummaryDto {
  organization: OrganizationDto;
  role: RoleDto;
}

export interface OrganizationContextDto {
  organization: OrganizationDto;
  role: RoleDto;
  permissions: string[];
}

export interface CreateOrgResponseDto {
  organization: OrganizationDto;
  defaultWorkspace: {
    id: string;
    name: string;
    slug: string;
    isDefault: boolean;
  };
}

export interface OrgMemberDto {
  id: string;
  organizationId: string;
  userId: string;
  role: RoleDto;
  user: PublicUserDto;
  createdAt: string;
  updatedAt: string;
}

export interface OrgInviteDto {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  email: string;
  roleId: string;
  invitedByUserId: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  role: RoleDto;
  workspace: { id: string; name: string; slug: string } | null;
}

export interface CreateOrgInviteResponseDto {
  invite: OrgInviteDto;
  inviteUrl: string;
}

export interface InspectOrgInviteResultDto {
  organizationName: string;
  roleKey: string;
  invitedEmail: string;
  workspaceName?: string;
  expiresAt: string;
}

export interface AcceptOrgInviteResultDto {
  organizationId: string;
  workspaceId?: string;
  roleKey: string;
}

export interface WorkspaceDto {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  isDefault: boolean;
  displayName?: string | null;
  logoUrl?: string | null;
  brandPrimaryColor?: string | null;
  faviconUrl?: string | null;
  issuerWebsiteUrl?: string | null;
  portalSupportEmail?: string | null;
  portalFooterText?: string | null;
  linkedinOrganizationId?: string | null;
  defaultLocale?: string | null;
  searchEngineIndexing?: boolean | null;
  monthlyIssuedCap?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface VisibleWorkspaceDto extends WorkspaceDto {
  role: string;
}

export interface WorkspaceContextDto {
  workspace: WorkspaceDto;
  effectiveRoleKey: string;
}

export interface WorkspaceMemberDto {
  id: string;
  workspaceId: string;
  userId: string;
  role: RoleDto | null;
  user: PublicUserDto;
  effectiveRoleKey: string;
  createdAt: string;
  updatedAt: string;
}

export interface BillingSummaryDto {
  billingEnabled: boolean;
  meteredOverageEnabled: boolean;
  mode: "self-hosted" | "cloud";
  planKey: string;
  planLabel: string;
  isHiddenPlan: boolean;
  billingInterval: BillingInterval | null;
  hasHadSubscription: boolean;
  trialEndsAt: string | null;
  overage: BillingOverageConfig;
  inGraceBuffer: boolean;
  extraCredits: number;
  storageUsedBytes?: number;
  overQuotaMetrics?: string[];
  hasBillingCustomer: boolean;
  hasActiveSubscription: boolean;
  billingPeriodStart: string | null;
  billingPeriodEnd: string | null;
  annualPeriodStart: string | null;
  annualPeriodEnd: string | null;
  quotas: PlanQuotasMap;
  usage: PlanUsageMap;
  entitlements: CloudEntitlementsMap;
  availablePlans: BillingPlanCatalogItemDto[];
  availableCreditPacks: BillingCreditPackDto[];
}

export interface BillingCheckoutResponseDto {
  sessionId: string;
  checkoutUrl: string;
}

export interface BillingPortalResponseDto {
  portalUrl: string;
}
