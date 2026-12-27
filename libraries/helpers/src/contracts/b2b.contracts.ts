import type {
  CredentialCryptosuiteKey,
  CredentialStandardKey,
  CredentialStatusMode,
} from "./credentials.contracts.js";
import type { RenderWarningDto } from "./designs.contracts.js";

export const CREDIFY_API_VERSION = "2027-01-01" as const;

export const SUPPORTED_CREDIFY_API_VERSIONS: readonly string[] = [CREDIFY_API_VERSION];

export type ApiKeyModeValue = "LIVE" | "TEST";

export type ApiKeyScope =
  | "credentials:read"
  | "credentials:write"
  | "credentials:revoke"
  | "designs:read"
  | "designs:manage"
  | "achievements:read"
  | "achievements:manage"
  | "rosters:write"
  | "webhooks:read"
  | "webhooks:manage"
  | "analytics:read"
  | "jobs:read"
  | "jobs:manage"
  | "audit:read";

export const ALL_API_KEY_SCOPES: readonly ApiKeyScope[] = [
  "credentials:read",
  "credentials:write",
  "credentials:revoke",
  "designs:read",
  "designs:manage",
  "achievements:read",
  "achievements:manage",
  "rosters:write",
  "webhooks:read",
  "webhooks:manage",
  "analytics:read",
  "jobs:read",
  "jobs:manage",
  "audit:read",
];

export interface ApiKeyDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  name: string;
  mode: ApiKeyModeValue;
  keyPrefix: string;
  scopes: ApiKeyScope[];
  apiVersion: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateApiKeyResponseDto {
  apiKey: ApiKeyDto;
  rawKey: string;
}

export type WebhookEventType =
  | "credential.issued"
  | "credential.rendered"
  | "credential.updated"
  | "credential.suspended"
  | "credential.reinstated"
  | "credential.revoked"
  | "batch.completed";

export const ALL_WEBHOOK_EVENTS: readonly WebhookEventType[] = [
  "credential.issued",
  "credential.rendered",
  "credential.updated",
  "credential.suspended",
  "credential.reinstated",
  "credential.revoked",
  "batch.completed",
];

export type WebhookDeliveryStatusValue = "PENDING" | "SUCCEEDED" | "FAILED";

export interface WebhookEndpointDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  url: string;
  description: string | null;
  events: WebhookEventType[];
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWebhookEndpointResponseDto {
  endpoint: WebhookEndpointDto;
  secret: string;
}

export interface RotateWebhookSecretResponseDto extends CreateWebhookEndpointResponseDto {
  previousSecretExpiresAt: string | null;
}

export interface WebhookDeliveryDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  webhookEndpointId: string;
  eventId: string;
  eventType: WebhookEventType;
  isTest: boolean;
  payloadJson: Record<string, unknown>;
  status: WebhookDeliveryStatusValue;
  attemptCount: number;
  httpStatus: number | null;
  responseBodyPreview: string | null;
  errorMessage: string | null;
  replayedFromDeliveryId: string | null;
  nextAttemptAt: string | null;
  deliveredAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedWebhookDeliveriesDto {
  items: WebhookDeliveryDto[];
  total: number;
  page: number;
  limit: number;
}

export type BatchStatusValue =
  "QUEUED" | "PROCESSING" | "COMPLETED" | "PARTIAL_FAILURE" | "FAILED" | "CANCELLED";

export interface IssuanceBatchErrorItem {
  index: number;
  recipientEmail?: string;
  reason: string;
}

export interface IssuanceBatchDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  achievementId: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  status: BatchStatusValue;
  isTest: boolean;
  sourceFileName?: string | null;
  totalCount: number;
  processedCount: number;
  failedCount: number;
  temporalWorkflowId: string | null;
  errors: IssuanceBatchErrorItem[];
  createdAt: string;
  updatedAt: string;
}

export interface EnqueueBatchResponseDto {
  batchId: string;
  status: "QUEUED";
  totalCount: number;
  isTest: boolean;
}

export interface DryRunCredentialResponseDto {
  dryRun: true;
  valid: true;
  isTest: boolean;
  standardType: CredentialStandardKey;
  cryptosuite?: CredentialCryptosuiteKey;
  statusMode?: CredentialStatusMode;
  issuerDid: string;
  achievementId: string | null;
  certificateDesignId: string | null;
  badgeDesignId: string | null;
  warnings: RenderWarningDto[];
  previewPayloadJson: Record<string, unknown>;
}
