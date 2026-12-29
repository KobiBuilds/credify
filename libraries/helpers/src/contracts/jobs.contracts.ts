export type AsyncJobTypeValue =
  | "BATCH_ISSUANCE"
  | "CREDENTIAL_RENDER"
  | "CREDENTIAL_RERENDER"
  | "RECIPIENT_EMAIL"
  | "WEBHOOK_DELIVERY"
  | "LMS_ISSUANCE"
  | "DATA_EXPORT";

export const ALL_ASYNC_JOB_TYPES: readonly AsyncJobTypeValue[] = [
  "BATCH_ISSUANCE",
  "CREDENTIAL_RENDER",
  "CREDENTIAL_RERENDER",
  "RECIPIENT_EMAIL",
  "WEBHOOK_DELIVERY",
  "LMS_ISSUANCE",
  "DATA_EXPORT",
];

export type AsyncJobStatusValue =
  "QUEUED" | "RUNNING" | "SUCCEEDED" | "PARTIAL_FAILURE" | "FAILED" | "CANCELLED";

export const ALL_ASYNC_JOB_STATUSES: readonly AsyncJobStatusValue[] = [
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "PARTIAL_FAILURE",
  "FAILED",
  "CANCELLED",
];

export type AsyncJobResourceType =
  "batch" | "credential" | "webhook_delivery" | "lms_event" | "dsar_request";

export type AsyncJobEventStep =
  | "queued"
  | "signed"
  | "rendered"
  | "baked"
  | "email_sent"
  | "webhook_dispatched"
  | "cancelled"
  | "failed"
  | "completed";

export type AsyncJobEventStatus = "info" | "ok" | "warning" | "error";

export interface AsyncJobDto {
  id: string;
  organizationId: string;
  workspaceId: string | null;
  type: AsyncJobTypeValue;
  status: AsyncJobStatusValue;
  isTest: boolean;
  resourceType: AsyncJobResourceType | string;
  resourceId: string;
  title: string;
  progressCurrent: number;
  progressTotal: number;
  failedCount: number;
  attemptCount: number;
  temporalWorkflowId: string | null;
  createdByUserId: string | null;
  errorSummary: string | null;
  metadataJson: Record<string, unknown> | null;
  cancelRequestedAt: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AsyncJobEventDto {
  id: string;
  jobId: string;
  step: string;
  status: string;
  message: string;
  detailJson: Record<string, unknown> | null;
  createdAt: string;
}

export interface AsyncJobDetailDto extends AsyncJobDto {
  events: AsyncJobEventDto[];
}

export interface PaginatedAsyncJobsDto {
  items: AsyncJobDto[];
  total: number;
  page: number;
  limit: number;
}

export interface AsyncJobStreamEventDto {
  event: "job.updated" | "heartbeat";
  job?: AsyncJobDto;
  timestamp: string;
}

export interface MaintenanceCleanupResultDto {
  dryRun: boolean;
  batchSize: number;
  executedAt: string;
  refreshTokensDeleted: number;
  passwordResetTokensDeleted: number;
  emailVerificationTokensDeleted?: number;
  idempotencyRecordsDeleted: number;
  learnerMagicLinksDeleted: number;
  mcpAuthCodesDeleted: number;
  rosterPreflightsExpired: number;
  rosterPreflightObjectsDeleted: number;
  rosterPreflightsDeleted: number;
  webhookDeliveriesCompacted: number;
  webhookDeliveriesDeleted: number;
  asyncJobsDeleted: number;
  dsarExportsDeleted: number;
  auditLogsDeleted: number;
  obv3AuthCodesDeleted?: number;
  obv3TokensDeleted?: number;
  testCredentialsPruned: number;
  testArtifactsDeleted: number;
  storageOrgsReconciled: number;
  orgAuditLogsDeleted: number;
  orphanedDesignAssetsDeleted?: number;
  emailDeliveriesPruned?: number;
}
