export type LmsProviderId = "lti-1.3";

export type LmsTriggerSourceValue = "LTI_LAUNCH" | "WEBHOOK";

export type LmsIssuanceStatusValue = "PROCESSING" | "ISSUED" | "SKIPPED_SCORE" | "FAILED";

export interface LmsRegistrationDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  provider: LmsProviderId;
  name: string;
  issuer: string;
  clientId: string;
  deploymentId: string | null;
  authLoginUrl: string;
  authTokenUrl: string;
  jwksUrl: string;
  platformInstanceOrigin: string | null;
  toolKeyKid: string;
  isActive: boolean;
  lastLaunchedAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Copyable Credify LTI 1.3 tool URLs for Canvas, Moodle, and Open edX setup */
  toolUrls: {
    oidcLoginUrl: string;
    launchUrl: string;
    deepLinkUrl: string;
    jwksUrl: string;
  };
}

export interface LmsCourseRuleDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  registrationId: string;
  achievementId: string;
  contextId: string;
  contextTitle: string | null;
  resourceLinkId: string | null;
  minimumScorePct: number | null;
  agsLineItemUrl: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
  isActive: boolean;
  webhookUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateLmsCourseRuleResponseDto {
  rule: LmsCourseRuleDto;
  webhookUrl: string;
  webhookSecret: string;
}

export interface LmsIssuanceEventDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  registrationId: string;
  ruleId: string;
  triggerSource: LmsTriggerSourceValue;
  externalEventId: string;
  lmsUserSub: string;
  recipientEmail: string;
  recipientName: string;
  status: LmsIssuanceStatusValue;
  scorePct: number | null;
  credentialId: string | null;
  errorMessage: string | null;
  processedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedLmsIssuanceEventsDto {
  items: LmsIssuanceEventDto[];
  total: number;
  page: number;
  limit: number;
}

export interface LtiDeepLinkAchievementSummaryDto {
  id: string;
  name: string;
  description: string;
  achievementType: string | null;
  hasCertificate: boolean;
  hasBadge: boolean;
}

export interface LtiDeepLinkSessionDto {
  registrationId: string;
  registrationName: string;
  organizationId: string;
  workspaceId: string;
  contextId: string;
  contextTitle: string | null;
  deepLinkReturnUrl: string;
  achievements: LtiDeepLinkAchievementSummaryDto[];
  existingRules: LmsCourseRuleDto[];
}

export interface CompleteLtiDeepLinkResponseDto {
  rule: LmsCourseRuleDto;
  deepLinkReturnUrl: string;
  jwt: string;
}
