import type {
  AchievementMetadataDto,
  AchievementSubjectMetadataDto,
} from "./obv3-rich.contracts.js";

export type AuditActorTypeValue = "USER" | "API_KEY" | "MCP_OAUTH" | "SYSTEM" | "LMS" | "WEBHOOK";

export const ALL_AUDIT_ACTOR_TYPES: readonly AuditActorTypeValue[] = [
  "USER",
  "API_KEY",
  "MCP_OAUTH",
  "SYSTEM",
  "LMS",
  "WEBHOOK",
];

export const AUDIT_ACTIONS = {
  CREDENTIAL_ISSUED: "credential.issued",
  CREDENTIAL_PATCHED: "credential.patched",
  CREDENTIAL_SUSPENDED: "credential.suspended",
  CREDENTIAL_REINSTATED: "credential.reinstated",
  CREDENTIAL_REVOKED: "credential.revoked",
  CREDENTIAL_EMAIL_RESENT: "credential.email_resent",
  DESIGN_CREATED: "design.created",
  DESIGN_UPDATED: "design.updated",
  DESIGN_DELETED: "design.deleted",
  ACHIEVEMENT_CREATED: "achievement.created",
  ACHIEVEMENT_UPDATED: "achievement.updated",
  ACHIEVEMENT_DELETED: "achievement.deleted",
  ENDORSEMENT_ISSUED: "endorsement.issued",
  ENDORSEMENT_REVOKED: "endorsement.revoked",
  ENDORSEMENT_ATTACHED: "endorsement.attached",
  ENDORSEMENT_DETACHED: "endorsement.detached",
  BATCH_DISPATCHED: "batch.dispatched",
  BATCH_CANCELLED: "batch.cancelled",
  ORG_KEY_GENERATED: "org_key.generated",
  ORG_KEY_ROTATED: "org_key.rotated",
  ORG_KEY_IMPORTED_BYOK: "org_key.imported_byok",
  ORG_KEY_REVOKED: "org_key.revoked",
  API_KEY_CREATED: "api_key.created",
  API_KEY_REVOKED: "api_key.revoked",
  MEMBER_INVITED: "member.invited",
  MEMBER_ROLE_UPDATED: "member.role_updated",
  MEMBER_REMOVED: "member.removed",
  ORG_UPDATED: "org.updated",
  ORG_DOMAIN_VERIFIED: "org.domain_verified",
  DOMAIN_CREATED: "domain.created",
  DOMAIN_VERIFIED: "domain.verified",
  DOMAIN_DELETED: "domain.deleted",
  EMAIL_CONFIG_UPDATED: "email_config.updated",
  WEBHOOK_CREATED: "webhook.created",
  WEBHOOK_DELETED: "webhook.deleted",
  LMS_REGISTRATION_CREATED: "lms.registration_created",
  LMS_REGISTRATION_DELETED: "lms.registration_deleted",
  BILLING_PLAN_CHANGED: "billing.plan_changed",
  BILLING_QUOTA_GRACE_ENTERED: "billing.quota_grace_entered",
  BILLING_CREDIT_PACK_PURCHASED: "billing.credit_pack_purchased",
  BILLING_OVERRIDES_UPDATED: "billing.overrides_updated",
  BILLING_PLAN_UPDATED: "billing.plan_updated",
  BILLING_CREDITS_GRANTED: "billing.credits_granted",
  BILLING_TRIAL_UPDATED: "billing.trial_updated",
  BILLING_DOWNGRADED_OVER_QUOTA: "billing.downgraded_over_quota",
  WEBHOOK_DELIVERY_RATE_LIMITED: "webhook.delivery_rate_limited",
  ORG_SUSPENDED: "org.suspended",
  ORG_UNSUSPENDED: "org.unsuspended",
  USER_SUSPENDED: "user.suspended",
  USER_UNSUSPENDED: "user.unsuspended",
  PRIVACY_DSAR_EXPORTED: "privacy.dsar.exported",
  PRIVACY_DSAR_ERASED: "privacy.dsar.erased",
} as const;

export type AuditActionValue = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];

export interface AuditLogDto {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  actorType: AuditActorTypeValue;
  actorId: string | null;
  actorLabel: string | null;
  actorName?: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadataJson: Record<string, unknown> | null;
  ipHash: string | null;
  requestId: string | null;
  traceId: string | null;
  createdAt: string;
}

export interface PaginatedAuditLogsDto {
  items: AuditLogDto[];
  total: number;
  page: number;
  limit: number;
}

export type DsarRequestTypeValue = "EXPORT" | "ERASURE";
export type DsarRequestStatusValue = "PROCESSING" | "COMPLETED" | "FAILED";

export interface DsarRequestDto {
  id: string;
  organizationId: string;
  type: DsarRequestTypeValue;
  status: DsarRequestStatusValue;
  subjectEmailHash: string;
  requestedByUserId: string | null;
  affectedCredentialsCount: number;
  affectedEventsCount: number;
  hasDownloadableExport: boolean;
  errorMessage: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DsarExportPayloadDto {
  schemaVersion: "1.0";
  exportedAt: string;
  requestId: string;
  organization: {
    id: string;
    name: string;
    slug: string;
  };
  subjectEmail: string;
  subjectEmailHash: string;
  credentials: Array<{
    id: string;
    workspaceId: string;
    standardType: string;
    status: string;
    statusMode?: string;
    revision: number;
    recipientName: string;
    recipientEmail: string;
    achievementName: string;
    achievementDescription: string;
    achievementType?: string | null;
    achievementMetadata?: AchievementMetadataDto | null;
    subjectMetadata?: AchievementSubjectMetadataDto | null;
    portalUrl: string;
    issuedAt: string;
    validFrom?: string;
    expiresAt: string | null;
    revokedAt: string | null;
    revocationReason: string | null;
    suspendedAt?: string | null;
    suspensionReason?: string | null;
    firstViewedAt: string | null;
    claimedAt: string | null;
    erasedAt: string | null;
    customFields: Record<string, unknown> | null;
    evidence: unknown[] | null;
  }>;
  lmsIssuanceEvents: Array<{
    id: string;
    workspaceId: string;
    ruleId: string;
    triggerSource: string;
    status: string;
    recipientEmail: string;
    recipientName: string;
    scorePct: number | null;
    credentialId: string | null;
    createdAt: string;
  }>;
  organizationInvites: Array<{
    id: string;
    email: string;
    acceptedAt: string | null;
    revokedAt: string | null;
    expiresAt: string;
    createdAt: string;
  }>;
  emailDeliveries?: Array<{
    id: string;
    credentialId: string | null;
    kind: string;
    provider: string;
    status: string;
    sentAt: string | null;
    deliveredAt: string | null;
    openedAt: string | null;
    bouncedAt: string | null;
    complainedAt: string | null;
  }>;
}

export interface DsarErasureResultDto {
  request: DsarRequestDto;
  erasedCredentialsCount: number;
  scrubbedLmsEventsCount: number;
  scrubbedOrgInvitesCount: number;
  scrubbedBatchErrorsCount: number;
  deletedArtifactsCount: number;
}
