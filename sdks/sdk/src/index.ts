export {
  CredifyClient,
  DEFAULT_API_VERSION,
  DEFAULT_BASE_URL,
  SDK_VERSION,
  type BatchIssueCredentialsInput,
  type CreateRosterPreflightInput,
  type CreateTemplateInput,
  type CreateWebhookEndpointInput,
  type CreateWebhookEndpointResponse,
  type CredifyClientOptions,
  type CredentialTemplate,
  type DeletedResponse,
  type DispatchRosterInput,
  type DispatchRosterResponse,
  type DryRunCredentialResponse,
  type EnqueueBatchResponse,
  type IssuanceBatch,
  type IssueCredentialInput,
  type IssuedCredential,
  type ListBatchesParams,
  type ListCredentialsParams,
  type ListRosterRowsParams,
  type ListWebhookDeliveriesParams,
  type PaginatedBatches,
  type PaginatedCredentials,
  type PaginatedRosterRows,
  type PaginatedWebhookDeliveries,
  type PatchCredentialInput,
  type PatchRosterRowInput,
  type PatchRosterRowResponse,
  type PreviewTemplateInput,
  type RosterPreflight,
  type TemplatePreviewResponse,
  type UpdateRosterMappingInput,
  type UpdateTemplateInput,
  type UpdateWebhookEndpointInput,
  type VerificationResult,
  type WaitForBatchOptions,
  type WebhookDelivery,
  type WebhookEndpoint,
} from "./client.js";

export {
  CredifyApiError,
  CredifyError,
  CredifySignatureVerificationError,
  CredifyTimeoutError,
} from "./errors.js";

export {
  WEBHOOK_SIGNATURE_HEADER,
  verifyWebhookSignature,
  type VerifiedWebhookHeader,
  type VerifyWebhookSignatureInput,
} from "./webhooks.js";

export {
  CertifierCompatClient,
  type CertifierCompatClientOptions,
  type CertifierCreateCredentialInput,
  type CertifierListCredentialsInput,
  type CertifierRecipientInput,
} from "./compat/certifier.js";

export type { components, operations, paths } from "./generated/v1-openapi.js";
