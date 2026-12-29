import type { components } from "./generated/v1-openapi.js";
import {
  CredifyApiError,
  CredifyError,
  CredifyTimeoutError,
  PlanLimitExceededError,
  RateLimitExceededError,
} from "./errors.js";

export const SDK_VERSION = "1.0.0";
export const DEFAULT_API_VERSION = "2027-01-01";

type Schemas = components["schemas"];

export interface CursorPaginatedResponse<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface RosterRowsCursorPaginatedResponse<T> extends CursorPaginatedResponse<T> {
  preflightId: string;
}

export async function* iterateCursor<T>(
  fetcher: (cursor?: string) => Promise<CursorPaginatedResponse<T>>,
): AsyncGenerator<T, void, undefined> {
  let cursor: string | undefined;
  for (;;) {
    const page = await fetcher(cursor);
    for (const item of page.data) {
      yield item;
    }
    if (!page.hasMore || !page.nextCursor || page.nextCursor === cursor) {
      break;
    }
    cursor = page.nextCursor;
  }
}

export type IssuedCredential = Schemas["IssuedCredentialDto"];
export type IssuedCredentialArtifact = Schemas["IssuedCredentialArtifactDto"];
export type CredentialVisibility = IssuedCredential["visibility"];
export type PaginatedCredentials = Schemas["PaginatedCredentialsDto"];
export type IssueCredentialInput = Schemas["IssueV1CredentialDto"];
export type DryRunCredentialResponse = Schemas["DryRunCredentialResponseDto"];
export type BatchIssueCredentialsInput = Schemas["BatchIssueCredentialsDto"];
export type EnqueueBatchResponse = Schemas["EnqueueBatchResponseDto"];
export type IssuanceBatch = Schemas["IssuanceBatchDto"];
export type PaginatedBatches = Schemas["PaginatedBatchesDto"];
export type CredentialStatusMode = IssuedCredential["statusMode"];
export type PatchCredentialInput = Schemas["PatchCredentialDto"];
export type SuspendCredentialInput = Schemas["SuspendCredentialDto"];
export type ReRenderCredentialInput = Schemas["ReRenderCredentialDto"];
export type ReRenderCredentialResponse = Schemas["ReRenderCredentialResponseDto"];
export type ResendCredentialEmailResponse = Schemas["ResendCredentialEmailResponseDto"];
export type DesignTemplate = Schemas["DesignTemplateDto"];
export type PaginatedDesigns = Schemas["ListDesignsResponseDto"];
export type DesignSummary = Schemas["DesignSummaryDto"];
export type DesignStarterCatalogItem = Schemas["DesignStarterCatalogItemDto"];
export type CreateDesignInput = Schemas["CreateDesignDto"];
export type UpdateDesignInput = Schemas["UpdateDesignDto"];
export type PreviewDesignDraft = Schemas["PreviewDesignDraftDto"];
export type PreviewDesignInput = Schemas["PreviewDesignDto"];
export type DesignPreviewResponse = Schemas["DesignPreviewResponseDto"];
export type UploadDesignAssetInput = Schemas["UploadDesignAssetDto"];
export type UploadDesignAssetResponse = Schemas["UploadDesignAssetResponseDto"];
export type Achievement = Schemas["AchievementDto"];
export type PaginatedAchievements = Schemas["ListAchievementsResponseDto"];
export type CreateAchievementInput = Schemas["CreateAchievementDto"];
export type UpdateAchievementInput = Schemas["UpdateAchievementDto"];
export type RosterPreflight = Schemas["RosterPreflightDto"];
export type RosterNormalizedRow = Schemas["RosterNormalizedRowDto"];
export type CreateRosterPreflightInput = Schemas["CreateRosterPreflightDto"];
export type UpdateRosterMappingInput = Schemas["UpdateRosterMappingDto"];
export type PatchRosterRowInput = Schemas["PatchRosterRowDto"];
export type PatchRosterRowResponse = Schemas["PatchRosterRowResponseDto"];
export type PaginatedRosterRows = Schemas["PaginatedRosterRowsDto"];
export type DispatchRosterInput = Schemas["DispatchRosterDto"];
export type DispatchRosterResponse = Schemas["DispatchRosterResponseDto"];
export type WebhookEndpoint = Schemas["WebhookEndpointDto"];
export type PaginatedWebhookEndpoints = Schemas["ListWebhookEndpointsResponseDto"];
export type CreateWebhookEndpointInput = Schemas["CreateWebhookEndpointDto"];
export type CreateWebhookEndpointResponse = Schemas["CreateWebhookEndpointResponseDto"];
export type UpdateWebhookEndpointInput = Schemas["UpdateWebhookEndpointDto"];
export type RotateWebhookSecretInput = Schemas["RotateWebhookSecretDto"];
export type RotateWebhookSecretResponse = Schemas["RotateWebhookSecretResponseDto"];
export type WebhookDelivery = Schemas["WebhookDeliveryDto"];
export type PaginatedWebhookDeliveries = Schemas["CursorPaginatedWebhookDeliveriesDto"];
export type AsyncJobEvent = Schemas["AsyncJobEventDto"];
export type AsyncJob = Schemas["AsyncJobDto"];
export type AsyncJobDetail = Schemas["AsyncJobDetailDto"];
export type PaginatedAsyncJobs = Schemas["PaginatedAsyncJobsDto"];
export type AuditLog = Schemas["AuditLogDto"];
export type PaginatedAuditLogs = Schemas["PaginatedAuditLogsDto"];
export type DeletedResponse = Schemas["DeletedResponseDto"];
export type IssuedEndorsement = Schemas["IssuedEndorsementDto"];
export type PaginatedEndorsements = Schemas["PaginatedEndorsementsDto"];
export type IssueEndorsementInput = Schemas["CreateEndorsementDto"];
export type AttachEndorsementInput = Schemas["AttachEndorsementDto"];
export type AttachEndorsementResponse = Schemas["AttachEndorsementResponseDto"];
export type DetachEndorsementResponse = Schemas["DetachEndorsementResponseDto"];
export type AttachedEndorsement = Schemas["AttachedEndorsementRecordDto"];

export type VerificationStatus =
  | "VALID"
  | "REVOKED"
  | "SUSPENDED"
  | "EXPIRED"
  | "NOT_YET_VALID"
  | "RECIPIENT_MISMATCH"
  | "INVALID_SIGNATURE"
  | "UNTRUSTED_ISSUER"
  | "MALFORMED";

export interface EndorsementVerificationSummary {
  targetType: "credential" | "achievement" | "issuer" | "creator";
  targetId: string;
  endorsementId: string | null;
  endorserDid: string | null;
  endorserName: string | null;
  endorsementComment: string | null;
  proofFormat: string | null;
  valid: boolean;
  status: VerificationStatus;
  issuedAt: string | null;
  expiresAt: string | null;
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface SelectiveDisclosureVerificationSummary {
  isBaseProof: boolean;
  isDerivedProof: boolean;
  mandatoryPointersCount?: number;
  revealedStatementCount?: number;
}

export interface VerificationResult {
  valid: boolean;
  status: VerificationStatus;
  standardType: string | null;
  issuerDid: string | null;
  subjectName: string | null;
  achievementName: string | null;
  issuedAt: string | null;
  awardedAt?: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  revocationReason: string | null;
  suspendedAt?: string | null;
  suspensionReason?: string | null;
  statusMessage?: string | null;
  refreshed?: boolean;
  originalValidFrom?: string | null;
  recipientVerified?: boolean | null;
  proofFormat?: string | null;
  cryptosuite?: string | null;
  selectiveDisclosure?: SelectiveDisclosureVerificationSummary | null;
  credentialType?: "AchievementCredential" | "EndorsementCredential" | null;
  endorsedTargetId?: string | null;
  endorsementComment?: string | null;
  endorsements?: EndorsementVerificationSummary[];
  checks: Array<{ name: string; passed: boolean; detail: string }>;
}

export interface VerifyJsonOptions {
  skipRefresh?: boolean;
  recipientIdentifier?: string;
  recipientIdentifierType?: string;
}

export interface CredifyClientOptions {
  apiKey: string;
  baseUrl: string;
  apiVersion?: string;
  timeoutMs?: number;
  maxRetries?: number;
  fetch?: typeof globalThis.fetch;
}

export interface CursorPaginationParams {
  cursor?: string;
  limit?: number;
}

export interface ListCredentialsParams extends CursorPaginationParams {
  status?: IssuedCredential["status"] | "NOT_YET_VALID";
  q?: string;
  isTest?: boolean | "true" | "false";
  achievementId?: string;
  batchId?: string;
  externalId?: string;
  hasExternalId?: boolean | "true" | "false";
}

export type ListAchievementsParams = CursorPaginationParams;

export interface ListDesignsParams extends CursorPaginationParams {
  kind?: "CERTIFICATE" | "BADGE";
}

export interface ListEndorsementsParams extends CursorPaginationParams {
  status?: IssuedEndorsement["status"];
  isTest?: boolean | "true" | "false";
  q?: string;
}

export interface ListBatchesParams extends CursorPaginationParams {
  isTest?: boolean | "true" | "false";
}

export interface ListJobsParams extends CursorPaginationParams {
  type?: AsyncJob["type"];
  status?: AsyncJob["status"];
  isTest?: boolean | "true" | "false";
  search?: string;
}

export interface ListAuditLogsParams extends CursorPaginationParams {
  action?: string;
  actorType?: AuditLog["actorType"];
  workspaceId?: string;
  resourceType?: string;
  from?: string;
  to?: string;
}

export interface ListRosterRowsParams extends CursorPaginationParams {
  severity?: "all" | "valid" | "warning" | "error";
  search?: string;
}

export type ListWebhookEndpointsParams = CursorPaginationParams;

export type ListWebhookDeliveriesParams = CursorPaginationParams;

export interface WaitForBatchOptions {
  pollIntervalMs?: number;
  timeoutMs?: number;
  onProgress?: (batch: IssuanceBatch) => void;
}

function generateIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return `cred_idem_${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `cred_idem_${rand}`;
}

function parseRetryAfterSeconds(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.max(0, Number(trimmed));
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
  }
  return undefined;
}

function buildQueryString(params?: Record<string, unknown>): string {
  if (!params) return "";
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    search.set(key, String(value));
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : "";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isFormDataBody(body: unknown): body is FormData {
  return typeof FormData !== "undefined" && body instanceof FormData;
}

export class CredifyClient {
  public readonly baseUrl: string;
  public readonly apiVersion: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly fetchFn: typeof globalThis.fetch;

  public readonly credentials: {
    issue: (
      input: IssueCredentialInput,
      options?: { idempotencyKey?: string; dryRun?: false },
    ) => Promise<IssuedCredential>;
    dryRun: (input: IssueCredentialInput) => Promise<DryRunCredentialResponse>;
    issueBatch: (
      input: BatchIssueCredentialsInput,
      options?: { idempotencyKey?: string },
    ) => Promise<EnqueueBatchResponse>;
    list: (query?: ListCredentialsParams) => Promise<PaginatedCredentials>;
    iterate: (
      query?: Omit<ListCredentialsParams, "cursor">,
    ) => AsyncGenerator<IssuedCredential, void, undefined>;
    get: (id: string) => Promise<IssuedCredential>;
    update: (id: string, patch: PatchCredentialInput) => Promise<IssuedCredential>;
    reRender: (
      id: string,
      input?: ReRenderCredentialInput,
      options?: { idempotencyKey?: string },
    ) => Promise<ReRenderCredentialResponse>;
    resendEmail: (
      id: string,
      options?: { idempotencyKey?: string },
    ) => Promise<ResendCredentialEmailResponse>;
    revoke: (
      id: string,
      input: { reason: string; idempotencyKey?: string },
    ) => Promise<IssuedCredential>;
    suspend: (
      id: string,
      input?: { reason?: string; idempotencyKey?: string },
    ) => Promise<IssuedCredential>;
    reinstate: (id: string, options?: { idempotencyKey?: string }) => Promise<IssuedCredential>;
  };

  public readonly batches: {
    list: (query?: ListBatchesParams) => Promise<PaginatedBatches>;
    iterate: (
      query?: Omit<ListBatchesParams, "cursor">,
    ) => AsyncGenerator<IssuanceBatch, void, undefined>;
    get: (id: string) => Promise<IssuanceBatch>;
    waitForCompletion: (id: string, options?: WaitForBatchOptions) => Promise<IssuanceBatch>;
  };

  public readonly jobs: {
    list: (query?: ListJobsParams) => Promise<PaginatedAsyncJobs>;
    iterate: (query?: Omit<ListJobsParams, "cursor">) => AsyncGenerator<AsyncJob, void, undefined>;
    get: (id: string) => Promise<AsyncJobDetail>;
    retry: (id: string, options?: { idempotencyKey?: string }) => Promise<AsyncJob>;
    cancel: (id: string) => Promise<AsyncJob>;
    downloadErrorsCsv: (id: string) => Promise<string>;
  };

  public readonly auditLogs: {
    list: (query?: ListAuditLogsParams) => Promise<PaginatedAuditLogs>;
    iterate: (
      query?: Omit<ListAuditLogsParams, "cursor">,
    ) => AsyncGenerator<AuditLog, void, undefined>;
  };

  public readonly endorsements: {
    list: (query?: ListEndorsementsParams) => Promise<PaginatedEndorsements>;
    iterate: (
      query?: Omit<ListEndorsementsParams, "cursor">,
    ) => AsyncGenerator<IssuedEndorsement, void, undefined>;
    create: (
      input: IssueEndorsementInput,
      options?: { idempotencyKey?: string },
    ) => Promise<IssuedEndorsement>;
    get: (id: string) => Promise<IssuedEndorsement>;
    revoke: (
      id: string,
      input: { reason: string; idempotencyKey?: string },
    ) => Promise<IssuedEndorsement>;
  };

  public readonly designs: {
    list: (query?: ListDesignsParams) => Promise<PaginatedDesigns>;
    iterate: (
      query?: Omit<ListDesignsParams, "cursor">,
    ) => AsyncGenerator<DesignTemplate, void, undefined>;
    listStarters: (query?: { kind?: "CERTIFICATE" | "BADGE" }) => Promise<{
      items: DesignStarterCatalogItem[];
    }>;
    get: (id: string) => Promise<DesignTemplate>;
    create: (
      input: CreateDesignInput,
      options?: { idempotencyKey?: string },
    ) => Promise<DesignTemplate>;
    update: (id: string, patch: UpdateDesignInput) => Promise<DesignTemplate>;
    delete: (id: string) => Promise<DeletedResponse>;
    preview: (id: string, input?: PreviewDesignInput) => Promise<DesignPreviewResponse>;
    uploadAsset: (input: UploadDesignAssetInput) => Promise<UploadDesignAssetResponse>;
  };

  public readonly achievements: {
    list: (query?: ListAchievementsParams) => Promise<PaginatedAchievements>;
    iterate: (
      query?: Omit<ListAchievementsParams, "cursor">,
    ) => AsyncGenerator<Achievement, void, undefined>;
    get: (id: string) => Promise<Achievement>;
    create: (
      input: CreateAchievementInput,
      options?: { idempotencyKey?: string },
    ) => Promise<Achievement>;
    update: (id: string, patch: UpdateAchievementInput) => Promise<Achievement>;
    delete: (id: string) => Promise<DeletedResponse>;
    attachEndorsement: (
      id: string,
      input: AttachEndorsementInput,
      options?: { idempotencyKey?: string },
    ) => Promise<AttachEndorsementResponse>;
    detachEndorsement: (id: string, attachmentId: string) => Promise<DetachEndorsementResponse>;
  };

  public readonly rosters: {
    preflight: (input: CreateRosterPreflightInput | FormData) => Promise<RosterPreflight>;
    getPreflight: (id: string) => Promise<RosterPreflight>;
    listRows: (id: string, query?: ListRosterRowsParams) => Promise<PaginatedRosterRows>;
    iterateRows: (
      id: string,
      query?: Omit<ListRosterRowsParams, "cursor">,
    ) => AsyncGenerator<RosterNormalizedRow, void, undefined>;
    updateMapping: (id: string, input: UpdateRosterMappingInput) => Promise<RosterPreflight>;
    patchRow: (
      id: string,
      rowIndex: number,
      patch: PatchRosterRowInput,
    ) => Promise<PatchRosterRowResponse>;
    getRowPreview: (
      id: string,
      rowIndex: number,
      format?: "png" | "svg",
    ) => Promise<DesignPreviewResponse>;
    exportErrorsCsv: (id: string) => Promise<string>;
    dispatch: (
      id: string,
      input?: DispatchRosterInput,
      options?: { idempotencyKey?: string },
    ) => Promise<DispatchRosterResponse>;
  };

  public readonly webhooks: {
    listEndpoints: (query?: ListWebhookEndpointsParams) => Promise<PaginatedWebhookEndpoints>;
    iterateEndpoints: (
      query?: Omit<ListWebhookEndpointsParams, "cursor">,
    ) => AsyncGenerator<WebhookEndpoint, void, undefined>;
    createEndpoint: (
      input: CreateWebhookEndpointInput,
      options?: { idempotencyKey?: string },
    ) => Promise<CreateWebhookEndpointResponse>;
    updateEndpoint: (id: string, patch: UpdateWebhookEndpointInput) => Promise<WebhookEndpoint>;
    rotateSecret: (
      id: string,
      input?: RotateWebhookSecretInput,
      options?: { idempotencyKey?: string },
    ) => Promise<RotateWebhookSecretResponse>;
    deleteEndpoint: (id: string) => Promise<DeletedResponse>;
    listDeliveries: (
      endpointId: string,
      query?: ListWebhookDeliveriesParams,
    ) => Promise<PaginatedWebhookDeliveries>;
    iterateDeliveries: (
      endpointId: string,
      query?: Omit<ListWebhookDeliveriesParams, "cursor">,
    ) => AsyncGenerator<WebhookDelivery, void, undefined>;
    replayDelivery: (
      deliveryId: string,
      options?: { idempotencyKey?: string },
    ) => Promise<WebhookDelivery>;
  };

  public readonly verify: {
    json: (
      credential: Record<string, unknown> | string,
      options?: VerifyJsonOptions,
    ) => Promise<VerificationResult>;
  };

  constructor(options: CredifyClientOptions) {
    if (!options.apiKey?.trim()) {
      throw new Error("CredifyClient requires an apiKey.");
    }
    const rawBaseUrl = options.baseUrl?.trim();
    if (!rawBaseUrl) {
      throw new Error(
        'CredifyClient requires a baseUrl (for example, "https://your-credify.example.com/api/v1").',
      );
    }
    let parsedBase: URL;
    try {
      parsedBase = new URL(rawBaseUrl);
    } catch {
      throw new Error(`CredifyClient baseUrl must be a valid http(s) URL: "${rawBaseUrl}".`);
    }
    if (parsedBase.protocol !== "https:" && parsedBase.protocol !== "http:") {
      throw new Error(`CredifyClient baseUrl must use http:// or https://: "${rawBaseUrl}".`);
    }
    const host = parsedBase.hostname.toLowerCase();
    const isLoopback =
      host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host === "::1";
    if (parsedBase.protocol === "http:" && !isLoopback) {
      console.warn(
        `[@credify/sdk] Warning: baseUrl "${parsedBase.origin}" uses plaintext http://. Send API keys over https:// outside localhost.`,
      );
    }
    this.apiKey = options.apiKey;
    let baseEnd = rawBaseUrl.length;
    while (baseEnd > 0 && rawBaseUrl.charCodeAt(baseEnd - 1) === 47) {
      baseEnd -= 1;
    }
    this.baseUrl = baseEnd === rawBaseUrl.length ? rawBaseUrl : rawBaseUrl.slice(0, baseEnd);
    this.apiVersion = options.apiVersion ?? DEFAULT_API_VERSION;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.fetchFn = options.fetch ?? globalThis.fetch.bind(globalThis);

    this.credentials = {
      issue: (input, opts) =>
        this.request<IssuedCredential>({
          method: "POST",
          path: "/credentials",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      dryRun: (input) =>
        this.request<DryRunCredentialResponse>({
          method: "POST",
          path: "/credentials/dry-run",
          body: input,
        }),
      issueBatch: (input, opts) =>
        this.request<EnqueueBatchResponse>({
          method: "POST",
          path: "/credentials/batch",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      list: (query) =>
        this.request<PaginatedCredentials>({
          method: "GET",
          path: `/credentials${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.credentials.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      get: (id) =>
        this.request<IssuedCredential>({
          method: "GET",
          path: `/credentials/${encodeURIComponent(id)}`,
        }),
      update: (id, patch) =>
        this.request<IssuedCredential>({
          method: "PATCH",
          path: `/credentials/${encodeURIComponent(id)}`,
          body: patch,
        }),
      reRender: (id, input = {}, opts) =>
        this.request<ReRenderCredentialResponse>({
          method: "POST",
          path: `/credentials/${encodeURIComponent(id)}/re-render`,
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      resendEmail: (id, opts) =>
        this.request<ResendCredentialEmailResponse>({
          method: "POST",
          path: `/credentials/${encodeURIComponent(id)}/resend-email`,
          body: {},
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      revoke: (id, input) =>
        this.request<IssuedCredential>({
          method: "POST",
          path: `/credentials/${encodeURIComponent(id)}/revoke`,
          body: { reason: input.reason },
          idempotencyKey: input.idempotencyKey ?? generateIdempotencyKey(),
        }),
      suspend: (id, input) =>
        this.request<IssuedCredential>({
          method: "POST",
          path: `/credentials/${encodeURIComponent(id)}/suspend`,
          body: input?.reason !== undefined ? { reason: input.reason } : {},
          idempotencyKey: input?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      reinstate: (id, opts) =>
        this.request<IssuedCredential>({
          method: "POST",
          path: `/credentials/${encodeURIComponent(id)}/reinstate`,
          body: {},
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
    };

    this.batches = {
      list: (query) =>
        this.request<PaginatedBatches>({
          method: "GET",
          path: `/batches${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.batches.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      get: (id) =>
        this.request<IssuanceBatch>({
          method: "GET",
          path: `/batches/${encodeURIComponent(id)}`,
        }),
      waitForCompletion: async (id, opts) => {
        const pollIntervalMs = opts?.pollIntervalMs ?? 1_000;
        const timeoutMs = opts?.timeoutMs ?? 120_000;
        const deadline = Date.now() + timeoutMs;

        for (;;) {
          const batch = await this.batches.get(id);
          opts?.onProgress?.(batch);
          if (
            batch.status === "COMPLETED" ||
            batch.status === "PARTIAL_FAILURE" ||
            batch.status === "FAILED" ||
            batch.status === "CANCELLED"
          ) {
            return batch;
          }
          if (Date.now() >= deadline) {
            throw new CredifyTimeoutError(
              `Batch ${id} did not complete within ${timeoutMs}ms (last status: ${batch.status}).`,
              timeoutMs,
            );
          }
          await sleep(Math.min(pollIntervalMs, Math.max(10, deadline - Date.now())));
        }
      },
    };

    this.jobs = {
      list: (query) =>
        this.request<PaginatedAsyncJobs>({
          method: "GET",
          path: `/jobs${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.jobs.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      get: (id) =>
        this.request<AsyncJobDetail>({
          method: "GET",
          path: `/jobs/${encodeURIComponent(id)}`,
        }),
      retry: (id, opts) =>
        this.request<AsyncJob>({
          method: "POST",
          path: `/jobs/${encodeURIComponent(id)}/retry`,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      cancel: (id) =>
        this.request<AsyncJob>({
          method: "POST",
          path: `/jobs/${encodeURIComponent(id)}/cancel`,
        }),
      downloadErrorsCsv: (id) =>
        this.request<string>({
          method: "GET",
          path: `/jobs/${encodeURIComponent(id)}/errors.csv`,
          responseType: "text",
        }),
    };

    this.auditLogs = {
      list: (query) =>
        this.request<PaginatedAuditLogs>({
          method: "GET",
          path: `/audit-logs${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.auditLogs.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
    };

    this.endorsements = {
      list: (query) =>
        this.request<PaginatedEndorsements>({
          method: "GET",
          path: `/endorsements${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.endorsements.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      create: (input, opts) =>
        this.request<IssuedEndorsement>({
          method: "POST",
          path: "/endorsements",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      get: (id) =>
        this.request<IssuedEndorsement>({
          method: "GET",
          path: `/endorsements/${encodeURIComponent(id)}`,
        }),
      revoke: (id, input) =>
        this.request<IssuedEndorsement>({
          method: "POST",
          path: `/endorsements/${encodeURIComponent(id)}/revoke`,
          body: { reason: input.reason },
          idempotencyKey: input.idempotencyKey ?? generateIdempotencyKey(),
        }),
    };

    this.designs = {
      list: (query) =>
        this.request<PaginatedDesigns>({
          method: "GET",
          path: `/designs${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.designs.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      listStarters: (query) =>
        this.request<{ items: DesignStarterCatalogItem[] }>({
          method: "GET",
          path: `/designs/starters${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      get: (id) =>
        this.request<DesignTemplate>({
          method: "GET",
          path: `/designs/${encodeURIComponent(id)}`,
        }),
      create: (input, opts) =>
        this.request<DesignTemplate>({
          method: "POST",
          path: "/designs",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      update: (id, patch) =>
        this.request<DesignTemplate>({
          method: "PATCH",
          path: `/designs/${encodeURIComponent(id)}`,
          body: patch,
        }),
      delete: (id) =>
        this.request<DeletedResponse>({
          method: "DELETE",
          path: `/designs/${encodeURIComponent(id)}`,
        }),
      preview: (id, input) =>
        this.request<DesignPreviewResponse>({
          method: "POST",
          path: `/designs/${encodeURIComponent(id)}/preview`,
          body: input ?? {},
        }),
      uploadAsset: (input) =>
        this.request<UploadDesignAssetResponse>({
          method: "POST",
          path: "/designs/assets",
          body: input,
        }),
    };

    this.achievements = {
      list: (query) =>
        this.request<PaginatedAchievements>({
          method: "GET",
          path: `/achievements${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterate: (query) =>
        iterateCursor((cursor) =>
          this.achievements.list({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      get: (id) =>
        this.request<Achievement>({
          method: "GET",
          path: `/achievements/${encodeURIComponent(id)}`,
        }),
      create: (input, opts) =>
        this.request<Achievement>({
          method: "POST",
          path: "/achievements",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      update: (id, patch) =>
        this.request<Achievement>({
          method: "PATCH",
          path: `/achievements/${encodeURIComponent(id)}`,
          body: patch,
        }),
      delete: (id) =>
        this.request<DeletedResponse>({
          method: "DELETE",
          path: `/achievements/${encodeURIComponent(id)}`,
        }),
      attachEndorsement: (id, input, opts) =>
        this.request<AttachEndorsementResponse>({
          method: "POST",
          path: `/achievements/${encodeURIComponent(id)}/endorsements`,
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      detachEndorsement: (id, attachmentId) =>
        this.request<DetachEndorsementResponse>({
          method: "DELETE",
          path: `/achievements/${encodeURIComponent(id)}/endorsements/${encodeURIComponent(attachmentId)}`,
        }),
    };

    this.rosters = {
      preflight: (input) =>
        this.request<RosterPreflight>({
          method: "POST",
          path: "/rosters/preflight",
          body: input,
        }),
      getPreflight: (id) =>
        this.request<RosterPreflight>({
          method: "GET",
          path: `/rosters/${encodeURIComponent(id)}`,
        }),
      listRows: (id, query) =>
        this.request<PaginatedRosterRows>({
          method: "GET",
          path: `/rosters/${encodeURIComponent(id)}/rows${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterateRows: (id, query) =>
        iterateCursor((cursor) =>
          this.rosters.listRows(id, {
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      updateMapping: (id, input) =>
        this.request<RosterPreflight>({
          method: "PATCH",
          path: `/rosters/${encodeURIComponent(id)}/mapping`,
          body: input,
        }),
      patchRow: (id, rowIndex, patch) =>
        this.request<PatchRosterRowResponse>({
          method: "PATCH",
          path: `/rosters/${encodeURIComponent(id)}/rows/${rowIndex}`,
          body: patch,
        }),
      getRowPreview: (id, rowIndex, format) =>
        this.request<DesignPreviewResponse>({
          method: "GET",
          path: `/rosters/${encodeURIComponent(id)}/rows/${rowIndex}/preview${buildQueryString({ format })}`,
        }),
      exportErrorsCsv: (id) =>
        this.request<string>({
          method: "GET",
          path: `/rosters/${encodeURIComponent(id)}/errors.csv`,
          responseType: "text",
        }),
      dispatch: (id, input, opts) =>
        this.request<DispatchRosterResponse>({
          method: "POST",
          path: `/rosters/${encodeURIComponent(id)}/dispatch`,
          body: input ?? {},
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
    };

    this.webhooks = {
      listEndpoints: (query) =>
        this.request<PaginatedWebhookEndpoints>({
          method: "GET",
          path: `/webhooks${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterateEndpoints: (query) =>
        iterateCursor((cursor) =>
          this.webhooks.listEndpoints({
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      createEndpoint: (input, opts) =>
        this.request<CreateWebhookEndpointResponse>({
          method: "POST",
          path: "/webhooks",
          body: input,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      updateEndpoint: (id, patch) =>
        this.request<WebhookEndpoint>({
          method: "PATCH",
          path: `/webhooks/${encodeURIComponent(id)}`,
          body: patch,
        }),
      rotateSecret: (id, input, opts) =>
        this.request<RotateWebhookSecretResponse>({
          method: "POST",
          path: `/webhooks/${encodeURIComponent(id)}/rotate-secret`,
          body: input ?? {},
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
      deleteEndpoint: (id) =>
        this.request<DeletedResponse>({
          method: "DELETE",
          path: `/webhooks/${encodeURIComponent(id)}`,
        }),
      listDeliveries: (endpointId, query) =>
        this.request<PaginatedWebhookDeliveries>({
          method: "GET",
          path: `/webhooks/${encodeURIComponent(endpointId)}/deliveries${buildQueryString(query as Record<string, unknown> | undefined)}`,
        }),
      iterateDeliveries: (endpointId, query) =>
        iterateCursor((cursor) =>
          this.webhooks.listDeliveries(endpointId, {
            ...query,
            ...(cursor ? { cursor } : {}),
          }),
        ),
      replayDelivery: (deliveryId, opts) =>
        this.request<WebhookDelivery>({
          method: "POST",
          path: `/webhooks/deliveries/${encodeURIComponent(deliveryId)}/replay`,
          idempotencyKey: opts?.idempotencyKey ?? generateIdempotencyKey(),
        }),
    };

    this.verify = {
      json: (credential, options) => {
        const apiRoot = this.baseUrl.replace(/\/v1\/?$/, "");
        return this.request<VerificationResult>({
          method: "POST",
          absoluteUrl: `${apiRoot}/verify`,
          body: {
            credential,
            ...(options?.skipRefresh !== undefined ? { skipRefresh: options.skipRefresh } : {}),
            ...(options?.recipientIdentifier
              ? { recipientIdentifier: options.recipientIdentifier }
              : {}),
            ...(options?.recipientIdentifierType
              ? { recipientIdentifierType: options.recipientIdentifierType }
              : {}),
          },
          omitAuth: true,
        });
      },
    };
  }

  getHeaders(
    idempotencyKey?: string,
    options?: { isFormData?: boolean; omitAuth?: boolean },
  ): Record<string, string> {
    return {
      ...(options?.omitAuth ? {} : { Authorization: `Bearer ${this.apiKey}` }),
      ...(options?.isFormData ? {} : { "Content-Type": "application/json" }),
      Accept: "application/json",
      "Credify-Version": this.apiVersion,
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    };
  }

  private async request<T>(opts: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    path?: string;
    absoluteUrl?: string;
    body?: unknown;
    idempotencyKey?: string;
    responseType?: "json" | "text";
    omitAuth?: boolean;
  }): Promise<T> {
    const url = opts.absoluteUrl ?? `${this.baseUrl}${opts.path ?? ""}`;
    const isForm = isFormDataBody(opts.body);
    const headers = this.getHeaders(opts.idempotencyKey, {
      isFormData: isForm,
      omitAuth: opts.omitAuth,
    });
    const encodedBody: RequestInit["body"] =
      opts.body === undefined
        ? undefined
        : isFormDataBody(opts.body)
          ? opts.body
          : JSON.stringify(opts.body);

    const retryableMethod =
      opts.method === "GET" || opts.method === "DELETE" || Boolean(opts.idempotencyKey);

    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);

      try {
        const res = await this.fetchFn(url, {
          method: opts.method,
          headers,
          body: encodedBody,
          signal: controller.signal,
        });

        clearTimeout(timer);

        if (res.ok) {
          if (opts.responseType === "text") {
            return (await res.text()) as unknown as T;
          }
          if (res.status === 204) {
            return undefined as unknown as T;
          }
          return (await res.json()) as T;
        }

        const rawText = await res.text().catch(() => "");
        let parsedBody: Record<string, unknown> | null = null;
        try {
          parsedBody = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
        } catch {
          parsedBody = null;
        }

        const headerRetryAfter = parseRetryAfterSeconds(res.headers.get("retry-after"));
        const bodyRetryAfter =
          typeof parsedBody?.retryAfterSeconds === "number" &&
          Number.isFinite(parsedBody.retryAfterSeconds)
            ? parsedBody.retryAfterSeconds
            : undefined;
        const retryAfterSeconds = headerRetryAfter ?? bodyRetryAfter;

        const messageField = parsedBody?.message;
        const message = Array.isArray(messageField)
          ? messageField.join("; ")
          : typeof messageField === "string"
            ? messageField
            : rawText || `Credify API error (${res.status})`;
        const code =
          typeof parsedBody?.code === "string" && parsedBody.code.trim().length > 0
            ? parsedBody.code.trim()
            : typeof parsedBody?.error === "string" && parsedBody.error.trim().length > 0
              ? parsedBody.error.trim()
              : `HTTP_${res.status}`;

        // Only auto-retry transient HTTP 503 OR short-window per-minute 429 RATE_LIMIT_EXCEEDED (<= 60s).
        // Daily/concurrency SAFETY_LIMIT_EXCEEDED or long Retry-After windows throw immediately without sleeping (F035 §4.7).
        const isShortRateLimitRetry =
          res.status === 429 &&
          (code === "RATE_LIMIT_EXCEEDED" || code === "HTTP_429") &&
          (retryAfterSeconds ?? 0) <= 60;
        const isTransientServiceUnavailable = res.status === 503;

        if (
          (isShortRateLimitRetry || isTransientServiceUnavailable) &&
          retryableMethod &&
          attempt < this.maxRetries
        ) {
          const backoffMs =
            retryAfterSeconds !== undefined
              ? retryAfterSeconds * 1000
              : Math.min(4_000, 250 * 2 ** attempt);
          await sleep(backoffMs);
          continue;
        }

        const metric =
          typeof parsedBody?.metric === "string" && parsedBody.metric.trim().length > 0
            ? parsedBody.metric.trim()
            : undefined;

        if (res.status === 402) {
          throw new PlanLimitExceededError({
            status: res.status,
            code,
            message,
            metric,
            currentUsage:
              typeof parsedBody?.currentUsage === "number" ? parsedBody.currentUsage : undefined,
            effectiveLimit:
              typeof parsedBody?.effectiveLimit === "number"
                ? parsedBody.effectiveLimit
                : undefined,
            upgradeUrl:
              typeof parsedBody?.upgradeUrl === "string" ? parsedBody.upgradeUrl : undefined,
            details: parsedBody ?? rawText,
          });
        }

        if (res.status === 429) {
          throw new RateLimitExceededError({
            status: res.status,
            code,
            message,
            metric,
            retryAfterSeconds,
            details: parsedBody ?? rawText,
          });
        }

        throw new CredifyApiError({
          status: res.status,
          code,
          message,
          retryAfterSeconds,
          details: parsedBody ?? rawText,
        });
      } catch (err) {
        clearTimeout(timer);
        if (err instanceof CredifyError) {
          throw err;
        }
        const isAbort =
          err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError");
        if (retryableMethod && attempt < this.maxRetries) {
          await sleep(Math.min(4_000, 250 * 2 ** attempt));
          continue;
        }
        if (isAbort) {
          throw new CredifyTimeoutError(
            `Credify request timed out after ${this.timeoutMs}ms (${opts.method} ${url}).`,
            this.timeoutMs,
          );
        }
        throw new CredifyError(err instanceof Error ? err.message : String(err));
      }
    }
  }
}
