import type { WebhookEventType } from "@credify/helpers";

export const TEMPORAL_TASK_QUEUES = {
  MAIN: "main",
  RENDER: "render",
  EMAIL: "email",
  WEBHOOKS: "webhooks",
} as const;

export type TemporalTaskQueue = (typeof TEMPORAL_TASK_QUEUES)[keyof typeof TEMPORAL_TASK_QUEUES];

export const SYSTEM_PING_WORKFLOW_V1 = "systemPingWorkflowV1" as const;
export const ISSUE_CREDENTIAL_WORKFLOW_V1 = "issueCredentialWorkflowV1" as const;
export const ISSUE_CREDENTIAL_WORKFLOW_V2 = "issueCredentialWorkflowV2" as const;
export const RE_RENDER_CREDENTIAL_WORKFLOW_V1 = "reRenderCredentialWorkflowV1" as const;
export const RE_RENDER_CREDENTIAL_WORKFLOW_V2 = "reRenderCredentialWorkflowV2" as const;
export const ISSUE_BATCH_WORKFLOW_V1 = "issueBatchWorkflowV1" as const;
export const ISSUE_BATCH_WORKFLOW_V2 = "issueBatchWorkflowV2" as const;
export const ISSUE_BATCH_WORKFLOW_V3 = "issueBatchWorkflowV3" as const;
export const ISSUE_BATCH_WORKFLOW_V4 = "issueBatchWorkflowV4" as const;
export const ISSUE_BATCH_WORKFLOW_V5 = "issueBatchWorkflowV5" as const;
export const DELIVER_WEBHOOK_WORKFLOW_V1 = "deliverWebhookWorkflowV1" as const;
export const FLUSH_BILLING_METERS_WORKFLOW_V1 = "flushBillingMetersWorkflowV1" as const;
export const MAINTENANCE_CLEANUP_WORKFLOW_V1 = "maintenanceCleanupWorkflowV1" as const;

export const CANCEL_BATCH_SIGNAL = "cancelBatch" as const;
export const MAINTENANCE_CLEANUP_SCHEDULE_ID = "credify-maintenance-cleanup-v1" as const;

export const MAX_TEMPORAL_PAYLOAD_BYTES = 65_536;

export interface SystemPingInput {
  correlationId?: string;
}

export interface QueueProbeReport {
  queue: TemporalTaskQueue;
  ok: true;
  workerPid: number;
  checkedAtIso: string;
  systemRoleCount?: number;
  storageProvider?: string;
  emailProvider?: string;
  billingEnabled?: boolean;
}

export interface SystemPingResult {
  workflowVersion: "v1";
  correlationId: string;
  queues: Record<TemporalTaskQueue, QueueProbeReport>;
}

export interface IssueCredentialWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  templateId?: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
}

export interface IssueCredentialWorkflowV2Input {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest: boolean;
  sendRecipientEmail: boolean;
}

export interface ReRenderCredentialWorkflowInput {
  organizationId: string;
  workspaceId: string;
  credentialId: string;
  revision: number;
}

export type ReRenderCredentialWorkflowV2Input = ReRenderCredentialWorkflowInput;

export interface IssueBatchWorkflowInput {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  templateId?: string | null;
  isTest: boolean;
  itemsStorageKey: string;
}

export interface IssueBatchWorkflowV2Input {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  templateId?: string | null;
  isTest: boolean;
  itemsStorageKey: string;
  totalCount?: number;
  nextOffset?: number;
  processedCount?: number;
  failedCount?: number;
  errors?: Array<{ index: number; recipientEmail?: string; reason: string }>;
}

export type IssueBatchWorkflowV3Input = IssueBatchWorkflowV2Input;

export type IssueBatchWorkflowV4Input = IssueBatchWorkflowV2Input;

export interface IssueBatchWorkflowV5Input {
  organizationId: string;
  workspaceId: string;
  batchId: string;
  achievementId?: string | null;
  certificateDesignId?: string | null;
  badgeDesignId?: string | null;
  isTest: boolean;
  itemsStorageKey: string;
  totalCount?: number;
  nextOffset?: number;
  processedCount?: number;
  failedCount?: number;
  errors?: Array<{ index: number; recipientEmail?: string; reason: string }>;
}

export interface MaintenanceCleanupWorkflowInput {
  dryRun?: boolean;
  batchSize?: number;
}

export interface DeliverWebhookWorkflowInput {
  deliveryId: string;
}

export interface EnqueueWebhookDeliveriesInput {
  organizationId: string;
  workspaceId: string;
  eventType: WebhookEventType;
  isTest: boolean;
  payload: Record<string, unknown>;
}

export interface FlushBillingMetersWorkflowInput {
  includeActiveHostedSnapshot?: boolean;
  snapshotBucketKey?: string;
  batchSize?: number;
}

export interface FlushBillingMetersWorkflowResult {
  billingEnabled: boolean;
  reportedCount: number;
  failedCount: number;
  snapshotsQueued: number;
}
