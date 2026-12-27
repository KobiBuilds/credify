import {
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { plainToInstance } from "class-transformer";
import { validateSync, type ValidationError } from "class-validator";
import {
  isPrefixedId,
  type ApiKeyScope,
  type WebhookDeliveryStatusValue,
  type WebhookEventType,
} from "@credify/helpers";
import { DEFAULT_MCP_CURSOR_LIMIT } from "../../common/cursor-pagination.util.js";
import { AnalyticsDateRangeQueryDto } from "../../dtos/analytics/analytics.dto.js";
import { BatchIssueCredentialsDto } from "../../dtos/b2b/batch-issue-credentials.dto.js";
import { IssueV1CredentialDto } from "../../dtos/b2b/issue-v1-credential.dto.js";
import {
  V1ListCredentialsQueryDto,
  V1ListEndorsementsQueryDto,
  V1ListJobsQueryDto,
} from "../../dtos/b2b/v1-cursor-query.dtos.js";
import { PatchCredentialDto } from "../../dtos/credentials/patch-credential.dto.js";
import { CreateEndorsementDto } from "../../dtos/endorsements/endorsement.dto.js";
import {
  CreateRosterPreflightDto,
  DispatchRosterDto,
} from "../../dtos/rosters/roster-preflight.dto.js";
import { AchievementsService } from "../achievements/achievements.service.js";
import { AnalyticsService } from "../analytics/analytics.service.js";
import { B2bCredentialsService } from "../b2b/b2b-credentials.service.js";
import { IdempotencyService, hashCanonicalRequestBody } from "../b2b/idempotency.service.js";
import { WebhooksService } from "../b2b/webhooks.service.js";
import { DesignsService } from "../designs/designs.service.js";
import { EndorsementsService } from "../endorsements/endorsements.service.js";
import { AsyncJobsService } from "../jobs/async-jobs.service.js";
import { DidService } from "../keys/did.service.js";
import { RosterPreflightService } from "../rosters/roster-preflight.service.js";
import { VerifierService } from "../verifier/verifier.service.js";
import type { AuthenticatedMcpPrincipal } from "./mcp-oauth.service.js";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"] as const;

export const DEFAULT_MCP_PROTOCOL_VERSION = "2025-06-18";

export const MAX_MCP_JSONRPC_BATCH_SIZE = 20;

const IDEMPOTENCY_KEY_REGEX = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_MCP_DIRECT_BATCH_ITEMS = 100;

export interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
  requiredAnyScopes?: readonly ApiKeyScope[];
}

interface McpToolCallResult {
  content: Array<{ type: "text"; text: string }>;
  structuredContent?: unknown;
  isError?: boolean;
}

const MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: "get_workspace_context",
    description:
      "Return the active organization, workspace, environment mode (TEST/LIVE), granted scopes, and active did:web URI for this MCP connection.",
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "list_designs",
    description:
      "List active Certificate and Digital Badge visual designs in the bound workspace with cursor pagination, including {{snake_case}} merge-tag overlays and starter tint settings.",
    requiredAnyScopes: ["designs:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        kind: { type: "string", enum: ["CERTIFICATE", "BADGE"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_design",
    description:
      "Fetch a single Certificate or Badge design in the bound workspace by prefixed ID (dsn_...).",
    requiredAnyScopes: ["designs:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["designId"],
      properties: {
        designId: { type: "string" },
      },
    },
  },
  {
    name: "list_achievements",
    description:
      "List active credential definitions (OB 3.0 Achievements) in the bound workspace with cursor pagination, including linked Certificate and Badge designs, skills metadata, and delivery settings.",
    requiredAnyScopes: ["achievements:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_achievement",
    description:
      "Fetch a single credential definition (Achievement) in the bound workspace by prefixed ID (ach_...).",
    requiredAnyScopes: ["achievements:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["achievementId"],
      properties: {
        achievementId: { type: "string" },
      },
    },
  },
  {
    name: "list_credentials",
    description:
      "Search and cursor-paginate issued credentials strictly scoped to the token's workspace and mode (TEST or LIVE).",
    requiredAnyScopes: ["credentials:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        status: {
          type: "string",
          enum: [
            "PENDING",
            "PROCESSING",
            "ACTIVE",
            "NOT_YET_VALID",
            "SUSPENDED",
            "REVOKED",
            "EXPIRED",
            "FAILED",
          ],
        },
        achievementId: { type: "string" },
        search: { type: "string" },
      },
    },
  },
  {
    name: "get_credential",
    description: "Fetch a single issued credential and its portalUrl by prefixed ID (crd_...).",
    requiredAnyScopes: ["credentials:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["credentialId"],
      properties: {
        credentialId: { type: "string" },
      },
    },
  },
  {
    name: "issue_credential",
    description:
      "Issue a cryptographically signed OBv3 credential (or run a zero-write preview when dryRun=true) using an achievementId or headless ad-hoc metadata with optional certificateDesignId/badgeDesignId.",
    requiredAnyScopes: ["credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["recipientName", "recipientEmail"],
      properties: {
        dryRun: { type: "boolean" },
        idempotencyKey: { type: "string" },
        achievementId: { type: "string" },
        certificateDesignId: { type: "string" },
        badgeDesignId: { type: "string" },
        recipientName: { type: "string" },
        recipientEmail: { type: "string", format: "email" },
        achievementName: { type: "string" },
        achievementDescription: { type: "string" },
        achievementCriteriaNarrative: { type: "string" },
        achievementImageUrl: { type: "string" },
        achievementType: { type: "string" },
        achievementMetadata: { type: "object" },
        subjectMetadata: { type: "object" },
        expiresAt: { type: "string", format: "date-time" },
        customFields: { type: "object" },
        sendRecipientEmail: { type: "boolean" },
      },
    },
  },
  {
    name: "update_credential",
    description: "Live-patch an active credential and re-sign/re-render its artifacts.",
    requiredAnyScopes: ["credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["credentialId"],
      properties: {
        credentialId: { type: "string" },
        recipientName: { type: "string" },
        recipientEmail: { type: "string", format: "email" },
        achievementName: { type: "string" },
        achievementDescription: { type: "string" },
        achievementCriteriaNarrative: { type: ["string", "null"] },
        achievementImageUrl: { type: ["string", "null"] },
        achievementType: { type: ["string", "null"] },
        achievementMetadata: { type: ["object", "null"] },
        subjectMetadata: { type: ["object", "null"] },
        expiresAt: { type: ["string", "null"] },
        customFields: { type: ["object", "null"] },
      },
    },
  },
  {
    name: "revoke_credential",
    description:
      "Revoke an issued credential via the W3C Bitstring Status List with a mandatory reason (leaves deletedAt untouched).",
    requiredAnyScopes: ["credentials:revoke"],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["credentialId", "reason"],
      properties: {
        credentialId: { type: "string" },
        reason: { type: "string", minLength: 1, maxLength: 500 },
        idempotencyKey: { type: "string" },
      },
    },
  },
  {
    name: "list_endorsements",
    description:
      "Search and cursor-paginate OB 3.0 EndorsementCredentials issued by this workspace, strictly scoped to the token's mode (TEST or LIVE).",
    requiredAnyScopes: ["credentials:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        status: { type: "string", enum: ["ACTIVE", "REVOKED", "EXPIRED"] },
        search: { type: "string" },
      },
    },
  },
  {
    name: "issue_endorsement",
    description:
      "Issue a cryptographically signed OB 3.0 EndorsementCredential endorsing an external Profile (did:web), Achievement HTTPS URL, or Credential URI. Supports idempotencyKey.",
    requiredAnyScopes: ["credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["name", "endorsedTargetId", "endorsedTargetType"],
      properties: {
        idempotencyKey: { type: "string" },
        name: { type: "string", minLength: 1, maxLength: 200 },
        description: { type: "string", maxLength: 2000 },
        endorsedTargetId: { type: "string", maxLength: 2048 },
        endorsedTargetType: { type: "string", enum: ["PROFILE", "ACHIEVEMENT", "CREDENTIAL"] },
        endorsementComment: { type: "string", maxLength: 2000 },
        expiresAt: { type: "string", format: "date-time" },
        externalId: { type: "string", minLength: 1, maxLength: 255 },
      },
    },
  },
  {
    name: "revoke_endorsement",
    description:
      "Revoke an issued OB 3.0 EndorsementCredential via the W3C Bitstring Status List with a mandatory reason (leaves deletedAt untouched).",
    requiredAnyScopes: ["credentials:revoke"],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["endorsementId", "reason"],
      properties: {
        endorsementId: { type: "string" },
        reason: { type: "string", minLength: 1, maxLength: 500 },
        idempotencyKey: { type: "string" },
      },
    },
  },
  {
    name: "issue_credentials_batch",
    description:
      "Enqueue an async credential issuance batch of 1–100 items. For >100 rows, use preflight_roster_csv followed by dispatch_roster_preflight.",
    requiredAnyScopes: ["credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["items"],
      properties: {
        achievementId: { type: "string" },
        certificateDesignId: { type: "string" },
        badgeDesignId: { type: "string" },
        sendRecipientEmail: { type: "boolean" },
        idempotencyKey: { type: "string" },
        items: { type: "array", minItems: 1, maxItems: 100 },
      },
    },
  },
  {
    name: "get_batch_status",
    description:
      "Retrieve live progress and errors for an issuance batch by prefixed ID (bat_...).",
    requiredAnyScopes: ["credentials:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["batchId"],
      properties: {
        batchId: { type: "string" },
      },
    },
  },
  {
    name: "preflight_roster_csv",
    description:
      "Parse and validate a CSV roster (up to 5,000 rows / 10 MB) with fuzzy header matching, chrono-node date parsing, and overflow previews without issuing.",
    requiredAnyScopes: ["rosters:write", "credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: {
      type: "object",
      required: ["csvText"],
      properties: {
        csvText: { type: "string" },
        achievementId: { type: "string" },
        fileName: { type: "string" },
      },
    },
  },
  {
    name: "dispatch_roster_preflight",
    description: "Dispatch a staged roster preflight into async batch issuance.",
    requiredAnyScopes: ["rosters:write", "credentials:write"],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["preflightId"],
      properties: {
        preflightId: { type: "string" },
        skipInvalidRows: { type: "boolean" },
        deduplicateEmails: { type: "boolean" },
        sendRecipientEmail: { type: "boolean" },
        idempotencyKey: { type: "string" },
      },
    },
  },
  {
    name: "verify_credential",
    description:
      "Cryptographically verify an Open Badges 3.0 credential either from credentialJson directly or by workspace credentialId.",
    requiredAnyScopes: ["credentials:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        credentialId: { type: "string" },
        credentialJson: { type: "object" },
      },
    },
  },
  {
    name: "get_analytics_overview",
    description:
      "Retrieve privacy-respecting workspace credential engagement KPIs and time series.",
    requiredAnyScopes: ["analytics:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        from: { type: "string" },
        to: { type: "string" },
        achievementId: { type: "string" },
      },
    },
  },
  {
    name: "list_webhook_deliveries",
    description:
      "List recent outbound webhook deliveries in the workspace strictly isolated to the token mode (TEST vs LIVE) with cursor pagination.",
    requiredAnyScopes: ["webhooks:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        endpointId: { type: "string" },
        status: { type: "string", enum: ["PENDING", "SUCCEEDED", "FAILED"] },
        eventType: { type: "string" },
      },
    },
  },
  {
    name: "replay_webhook_delivery",
    description: "Replay a failed or past webhook delivery matching the token's TEST/LIVE mode.",
    requiredAnyScopes: ["webhooks:manage"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["deliveryId"],
      properties: {
        deliveryId: { type: "string" },
      },
    },
  },
  {
    name: "list_jobs",
    description:
      "List recent asynchronous workspace jobs (batches, renders, emails, webhooks, LMS issuances) strictly scoped to the token's workspace and mode (TEST or LIVE) with cursor pagination.",
    requiredAnyScopes: ["jobs:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 100 },
        type: {
          type: "string",
          enum: [
            "BATCH_ISSUANCE",
            "CREDENTIAL_RENDER",
            "CREDENTIAL_RERENDER",
            "RECIPIENT_EMAIL",
            "WEBHOOK_DELIVERY",
            "LMS_ISSUANCE",
          ],
        },
        status: {
          type: "string",
          enum: ["QUEUED", "RUNNING", "SUCCEEDED", "PARTIAL_FAILURE", "FAILED", "CANCELLED"],
        },
        search: { type: "string" },
      },
    },
  },
  {
    name: "get_job_status",
    description:
      "Retrieve live status, progress counts, and ordered step-level execution timeline for a workspace async job by prefixed ID (job_...).",
    requiredAnyScopes: ["jobs:read"],
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
      },
    },
  },
  {
    name: "retry_job",
    description:
      "Retry a failed batch, render, or webhook delivery job safely without double-charging quota. Supports idempotencyKey.",
    requiredAnyScopes: ["jobs:manage"],
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
        idempotencyKey: { type: "string" },
      },
    },
  },
  {
    name: "cancel_job",
    description:
      "Cooperatively cancel a queued or running batch issuance job while preserving already-issued credentials.",
    requiredAnyScopes: ["jobs:manage"],
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
    inputSchema: {
      type: "object",
      required: ["jobId"],
      properties: {
        jobId: { type: "string" },
      },
    },
  },
];

const MCP_RESOURCES = [
  {
    uri: "credify://workspace/info",
    name: "Workspace Context",
    description: "Active organization, workspace, mode, granted scopes, and did:web URI.",
    mimeType: "application/json",
  },
  {
    uri: "credify://designs",
    name: "Workspace Designs",
    description: "Active Certificate and Digital Badge visual designs in the bound workspace.",
    mimeType: "application/json",
  },
  {
    uri: "credify://achievements",
    name: "Workspace Credentials (Achievements)",
    description: "Active OB 3.0 credential definitions in the bound workspace.",
    mimeType: "application/json",
  },
];

const MCP_RESOURCE_TEMPLATES = [
  {
    uriTemplate: "credify://designs/{designId}",
    name: "Design Template",
    description: "Fetch a specific workspace Certificate or Badge design by prefixed ID (dsn_...).",
    mimeType: "application/json",
  },
  {
    uriTemplate: "credify://achievements/{achievementId}",
    name: "Credential Definition (Achievement)",
    description:
      "Fetch a specific workspace credential definition (Achievement) by prefixed ID (ach_...).",
    mimeType: "application/json",
  },
  {
    uriTemplate: "credify://credentials/{credentialId}",
    name: "Issued Credential",
    description: "Fetch a specific mode-scoped issued credential by prefixed ID (crd_...).",
    mimeType: "application/json",
  },
];

const MCP_PROMPTS = [
  {
    name: "issue-cohort-safely",
    description:
      "Step-by-step safe issuance workflow using list_achievements, list_designs, preflight_roster_csv, and dryRun verification before live issuance.",
    arguments: [
      {
        name: "cohortName",
        description: "Name of the cohort or course graduating.",
        required: false,
      },
    ],
  },
  {
    name: "audit-credential-verification",
    description:
      "Audit cryptographic proof, did:web resolution, and Bitstring Status List revocation state for a credential.",
    arguments: [
      {
        name: "credentialId",
        description: "Prefixed ID (crd_...) of the credential to audit.",
        required: true,
      },
    ],
  },
];

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === "object" && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asString(val: unknown): string | undefined {
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function asBoolean(val: unknown): boolean | undefined {
  return typeof val === "boolean" ? val : undefined;
}

function asNumber(val: unknown): number | undefined {
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}

function formatToolSuccess(data: unknown): McpToolCallResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

function formatToolError(
  code: string,
  message: string,
  statusCode?: number,
  details?: Record<string, unknown>,
): McpToolCallResult {
  const payload = {
    error: code,
    ...(statusCode !== undefined ? { statusCode } : {}),
    message,
    ...(details ? { details } : {}),
  };
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
  };
}

function collectValidationMessages(errors: ValidationError[], prefix = ""): string[] {
  const messages: string[] = [];
  for (const err of errors) {
    const propPath = prefix ? `${prefix}.${err.property}` : err.property;
    if (err.constraints) {
      for (const msg of Object.values(err.constraints)) {
        messages.push(`${propPath}: ${msg}`);
      }
    }
    if (err.children && err.children.length > 0) {
      messages.push(...collectValidationMessages(err.children, propPath));
    }
  }
  return messages;
}

function validateMcpDto<T extends object>(
  dtoClass: new () => T,
  raw: Record<string, unknown>,
): { ok: true; value: T } | { ok: false; message: string } {
  const instance = plainToInstance(dtoClass, raw);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: false,
  });
  if (errors.length > 0) {
    const messages = collectValidationMessages(errors);
    return {
      ok: false,
      message: messages.slice(0, 5).join("; ") || "Invalid tool arguments.",
    };
  }
  return { ok: true, value: instance };
}

function parseOptionalCursorArg(
  raw: unknown,
): { ok: true; value?: string } | { ok: false; error: McpToolCallResult } {
  if (raw === undefined) {
    return { ok: true, value: undefined };
  }
  if (typeof raw !== "string") {
    return {
      ok: false,
      error: formatToolError("INVALID_CURSOR", "cursor must be a string.", 400),
    };
  }
  return { ok: true, value: raw };
}

@Injectable()
export class McpServerService {
  constructor(
    private readonly didService: DidService,
    private readonly designsService: DesignsService,
    private readonly achievementsService: AchievementsService,
    private readonly b2bCredentialsService: B2bCredentialsService,
    private readonly rosterPreflightService: RosterPreflightService,
    private readonly verifierService: VerifierService,
    private readonly analyticsService: AnalyticsService,
    private readonly webhooksService: WebhooksService,
    private readonly idempotencyService: IdempotencyService,
    @Optional() private readonly asyncJobsService?: AsyncJobsService,
    @Optional() private readonly endorsementsService?: EndorsementsService,
  ) {}

  async handleJsonRpcPayload(
    principal: AuthenticatedMcpPrincipal,
    payload: unknown,
  ): Promise<{
    isNotificationOnly: boolean;
    isInitialize: boolean;
    response: JsonRpcResponse | JsonRpcResponse[] | null;
  }> {
    if (Array.isArray(payload)) {
      if (payload.length === 0) {
        return {
          isNotificationOnly: false,
          isInitialize: false,
          response: {
            jsonrpc: "2.0",
            id: null,
            error: { code: -32600, message: "Invalid JSON-RPC batch request." },
          },
        };
      }

      if (payload.length > MAX_MCP_JSONRPC_BATCH_SIZE) {
        return {
          isNotificationOnly: false,
          isInitialize: false,
          response: {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `JSON-RPC batch size exceeds maximum of ${MAX_MCP_JSONRPC_BATCH_SIZE} requests.`,
            },
          },
        };
      }

      const responses: JsonRpcResponse[] = [];
      let sawInit = false;
      for (const item of payload) {
        const single = await this.handleSingleMessage(principal, item);
        if (single.isInitialize) sawInit = true;
        if (single.response) responses.push(single.response);
      }

      if (responses.length === 0) {
        return { isNotificationOnly: true, isInitialize: sawInit, response: null };
      }

      return { isNotificationOnly: false, isInitialize: sawInit, response: responses };
    }

    const single = await this.handleSingleMessage(principal, payload);
    return {
      isNotificationOnly: single.response === null,
      isInitialize: single.isInitialize,
      response: single.response,
    };
  }

  private async handleSingleMessage(
    principal: AuthenticatedMcpPrincipal,
    raw: unknown,
  ): Promise<{ isInitialize: boolean; response: JsonRpcResponse | null }> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return {
        isInitialize: false,
        response: {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid JSON-RPC 2.0 request object." },
        },
      };
    }

    const req = raw as JsonRpcRequest;
    const hasId = Object.prototype.hasOwnProperty.call(req, "id") && req.id !== undefined;
    const id = hasId ? (req.id ?? null) : null;

    if (req.jsonrpc !== "2.0" || typeof req.method !== "string" || req.method.trim().length === 0) {
      return {
        isInitialize: false,
        response: {
          jsonrpc: "2.0",
          id,
          error: { code: -32600, message: 'Request must include jsonrpc: "2.0" and method.' },
        },
      };
    }

    const method = req.method.trim();
    const params = asRecord(req.params);

    // Notifications (no id or notifications/*) produce 202 Accepted with no JSON-RPC body
    if (!hasId || method.startsWith("notifications/")) {
      return { isInitialize: false, response: null };
    }

    try {
      switch (method) {
        case "initialize": {
          const requestedVersion = asString(params.protocolVersion);
          const protocolVersion =
            requestedVersion &&
            (SUPPORTED_MCP_PROTOCOL_VERSIONS as readonly string[]).includes(requestedVersion)
              ? requestedVersion
              : DEFAULT_MCP_PROTOCOL_VERSION;
          return {
            isInitialize: true,
            response: {
              jsonrpc: "2.0",
              id,
              result: {
                protocolVersion,
                capabilities: {
                  tools: { listChanged: false },
                  resources: { subscribe: false, listChanged: false },
                  prompts: { listChanged: false },
                },
                serverInfo: {
                  name: "credify-mcp",
                  version: "1.0.0",
                },
              },
            },
          };
        }

        case "ping": {
          return { isInitialize: false, response: { jsonrpc: "2.0", id, result: {} } };
        }

        case "tools/list": {
          const tools = MCP_TOOLS.map(({ requiredAnyScopes: _scopes, ...tool }) => tool);
          return { isInitialize: false, response: { jsonrpc: "2.0", id, result: { tools } } };
        }

        case "tools/call": {
          const toolName = asString(params.name);
          if (!toolName) {
            return {
              isInitialize: false,
              response: {
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: 'tools/call requires a string "name" parameter.' },
              },
            };
          }
          const args = asRecord(params.arguments);
          const result = await this.executeTool(principal, toolName, args);
          return { isInitialize: false, response: { jsonrpc: "2.0", id, result } };
        }

        case "resources/list": {
          return {
            isInitialize: false,
            response: { jsonrpc: "2.0", id, result: { resources: MCP_RESOURCES } },
          };
        }

        case "resources/templates/list": {
          return {
            isInitialize: false,
            response: {
              jsonrpc: "2.0",
              id,
              result: { resourceTemplates: MCP_RESOURCE_TEMPLATES },
            },
          };
        }

        case "resources/read": {
          const uri = asString(params.uri);
          if (!uri) {
            return {
              isInitialize: false,
              response: {
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: 'resources/read requires a "uri" parameter.' },
              },
            };
          }
          const resourceData = await this.readResource(principal, uri);
          return {
            isInitialize: false,
            response: {
              jsonrpc: "2.0",
              id,
              result: {
                contents: [
                  {
                    uri,
                    mimeType: "application/json",
                    text: JSON.stringify(resourceData, null, 2),
                  },
                ],
              },
            },
          };
        }

        case "prompts/list": {
          return {
            isInitialize: false,
            response: { jsonrpc: "2.0", id, result: { prompts: MCP_PROMPTS } },
          };
        }

        case "prompts/get": {
          const promptName = asString(params.name);
          const promptArgs = asRecord(params.arguments);
          const promptResult = this.getPrompt(promptName ?? "", promptArgs);
          if (!promptResult) {
            return {
              isInitialize: false,
              response: {
                jsonrpc: "2.0",
                id,
                error: { code: -32602, message: `Unknown prompt "${promptName ?? ""}".` },
              },
            };
          }
          return { isInitialize: false, response: { jsonrpc: "2.0", id, result: promptResult } };
        }

        default: {
          return {
            isInitialize: false,
            response: {
              jsonrpc: "2.0",
              id,
              error: { code: -32601, message: `Method "${method}" not found.` },
            },
          };
        }
      }
    } catch (err) {
      const status = this.extractHttpStatus(err);
      const message = this.extractSafeErrorMessage(err, status);
      const rpcCode = status === 403 ? -32003 : status === 404 ? -32004 : -32603;
      return {
        isInitialize: false,
        response: {
          jsonrpc: "2.0",
          id,
          error: {
            code: rpcCode,
            message,
            ...(status !== undefined && status >= 400 && status < 500
              ? { data: { statusCode: status } }
              : {}),
          },
        },
      };
    }
  }

  private hasAnyRequiredScope(
    principal: AuthenticatedMcpPrincipal,
    requiredAny?: readonly ApiKeyScope[],
  ): boolean {
    if (!requiredAny || requiredAny.length === 0) {
      return true;
    }
    const granted = new Set<string>(principal.scopes);
    return requiredAny.some((scope) => granted.has(scope));
  }

  private async runWithOptionalIdempotency(
    principal: AuthenticatedMcpPrincipal,
    toolName: string,
    args: Record<string, unknown>,
    executor: () => Promise<McpToolCallResult>,
  ): Promise<McpToolCallResult> {
    const rawKey = asString(args.idempotencyKey);
    if (!rawKey) {
      return executor();
    }
    if (!IDEMPOTENCY_KEY_REGEX.test(rawKey)) {
      return formatToolError(
        "INVALID_IDEMPOTENCY_KEY",
        "idempotencyKey must be 1–128 URL-safe characters ([A-Za-z0-9._:-]).",
        400,
      );
    }

    const workspaceId = principal.workspaceContext.workspace.id;
    const pathKey = `MCP:${toolName}`;
    const { idempotencyKey: _ignored, ...canonicalArgs } = args;
    const requestHash = hashCanonicalRequestBody({
      mode: principal.mode,
      args: canonicalArgs,
    });

    const existing = await this.idempotencyService.lookupReadOnly({
      workspaceId,
      method: "POST",
      path: pathKey,
      idempotencyKey: rawKey,
      requestHash,
    });
    if (existing.kind === "REPLAY") {
      return existing.responseJson as McpToolCallResult;
    }
    if (existing.kind === "CONFLICT_PAYLOAD") {
      return formatToolError(
        "IDEMPOTENCY_CONFLICT",
        "Idempotency key was already used with a different request payload.",
        409,
      );
    }
    if (existing.kind === "IN_PROGRESS") {
      return formatToolError(
        "IDEMPOTENCY_IN_PROGRESS",
        "A request with this idempotencyKey is currently in progress.",
        409,
      );
    }

    const { recordId } = await this.idempotencyService.acquireInFlightLock({
      workspaceId,
      method: "POST",
      path: pathKey,
      idempotencyKey: rawKey,
      requestHash,
    });

    try {
      const result = await executor();
      if (result.isError) {
        await this.idempotencyService.rollbackInFlight(recordId);
        return result;
      }
      await this.idempotencyService.commitResponse({
        recordId,
        workspaceId,
        method: "POST",
        path: pathKey,
        idempotencyKey: rawKey,
        requestHash,
        statusCode: 200,
        responseJson: result,
      });
      return result;
    } catch (err) {
      await this.idempotencyService.rollbackInFlight(recordId);
      throw err;
    }
  }

  private async executeTool(
    principal: AuthenticatedMcpPrincipal,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<McpToolCallResult> {
    const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
    if (!toolDef) {
      return formatToolError("UNKNOWN_TOOL", `Unknown MCP tool "${toolName}".`, 404);
    }

    if (!this.hasAnyRequiredScope(principal, toolDef.requiredAnyScopes)) {
      return formatToolError(
        "FORBIDDEN",
        `Token lacks required scope (${(toolDef.requiredAnyScopes ?? []).join(" or ")}) for tool "${toolName}".`,
        403,
      );
    }

    const orgId = principal.orgContext.organization.id;
    const workspaceId = principal.workspaceContext.workspace.id;
    const mode = principal.mode;

    try {
      switch (toolName) {
        case "get_workspace_context": {
          const activeDidUri = await this.didService.resolveActiveIssuerDid(orgId);
          return formatToolSuccess({
            organization: {
              id: principal.orgContext.organization.id,
              name: principal.orgContext.organization.name,
              slug: principal.orgContext.organization.slug,
            },
            workspace: {
              id: principal.workspaceContext.workspace.id,
              name: principal.workspaceContext.workspace.name,
              slug: principal.workspaceContext.workspace.slug,
            },
            mode,
            grantedScopes: principal.scopes,
            activeDidUri,
          });
        }

        case "list_designs": {
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const data = await this.designsService.listDesignsCursor(
            orgId,
            workspaceId,
            {
              cursor: parsedCursor.value,
              limit: asNumber(args.limit),
              kind: asString(args.kind),
            },
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(data);
        }

        case "get_design": {
          const designId = asString(args.designId);
          if (!designId) {
            return formatToolError("INVALID_ARGUMENTS", "designId is required.", 400);
          }
          const data = await this.designsService.getDesign(orgId, workspaceId, designId);
          return formatToolSuccess(data);
        }

        case "list_achievements": {
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const data = await this.achievementsService.listAchievementsCursor(
            orgId,
            workspaceId,
            {
              cursor: parsedCursor.value,
              limit: asNumber(args.limit),
            },
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(data);
        }

        case "get_achievement": {
          const achievementId = asString(args.achievementId);
          if (!achievementId) {
            return formatToolError("INVALID_ARGUMENTS", "achievementId is required.", 400);
          }
          const data = await this.achievementsService.getAchievement(
            orgId,
            workspaceId,
            achievementId,
          );
          return formatToolSuccess(data);
        }

        case "list_credentials": {
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const rawLimit = asNumber(args.limit);
          const limit =
            rawLimit !== undefined
              ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
              : DEFAULT_MCP_CURSOR_LIMIT;
          const queryRaw: Record<string, unknown> = {
            ...(parsedCursor.value !== undefined ? { cursor: parsedCursor.value } : {}),
            limit,
            ...(asString(args.status) ? { status: asString(args.status) } : {}),
            ...(asString(args.achievementId)
              ? { achievementId: asString(args.achievementId) }
              : {}),
            ...(asString(args.search) ? { q: asString(args.search) } : {}),
          };
          const validatedQuery = validateMcpDto(V1ListCredentialsQueryDto, queryRaw);
          if (!validatedQuery.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedQuery.message, 400);
          }
          const data = await this.b2bCredentialsService.listCredentialsV1(
            orgId,
            workspaceId,
            validatedQuery.value,
            undefined,
            mode,
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(data);
        }

        case "get_credential": {
          const credentialId = asString(args.credentialId);
          if (!credentialId) {
            return formatToolError("INVALID_ARGUMENTS", "credentialId is required.", 400);
          }
          const data = await this.b2bCredentialsService.getCredentialV1(
            orgId,
            workspaceId,
            credentialId,
            mode,
          );
          return formatToolSuccess(data);
        }

        case "issue_credential": {
          const dryRun = asBoolean(args.dryRun) === true;
          const recipientName = asString(args.recipientName);
          const recipientEmail = asString(args.recipientEmail);
          if (!recipientName || !recipientEmail) {
            return formatToolError(
              "INVALID_ARGUMENTS",
              "recipientName and recipientEmail are required.",
              400,
            );
          }

          const rawDto: Record<string, unknown> = {
            achievementId: asString(args.achievementId),
            certificateDesignId: asString(args.certificateDesignId),
            badgeDesignId: asString(args.badgeDesignId),
            recipientName,
            recipientEmail,
            achievementName: asString(args.achievementName),
            achievementDescription: asString(args.achievementDescription),
            achievementCriteriaNarrative: asString(args.achievementCriteriaNarrative),
            achievementImageUrl: asString(args.achievementImageUrl),
            achievementType: asString(args.achievementType),
            achievementMetadata:
              args.achievementMetadata !== undefined ? args.achievementMetadata : undefined,
            subjectMetadata: args.subjectMetadata !== undefined ? args.subjectMetadata : undefined,
            expiresAt: asString(args.expiresAt),
            customFields: args.customFields !== undefined ? args.customFields : undefined,
            isTest: mode === "TEST",
            sendRecipientEmail: asBoolean(args.sendRecipientEmail),
          };
          const validatedDto = validateMcpDto(IssueV1CredentialDto, rawDto);
          if (!validatedDto.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedDto.message, 400);
          }
          const dto = validatedDto.value;

          if (dryRun) {
            const preview = await this.b2bCredentialsService.dryRunCredential(
              orgId,
              workspaceId,
              dto,
              mode,
            );
            return formatToolSuccess(preview);
          }

          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const issued = await this.b2bCredentialsService.issueCredentialV1(
              orgId,
              workspaceId,
              dto,
              mode,
            );
            return formatToolSuccess(issued);
          });
        }

        case "update_credential": {
          const credentialId = asString(args.credentialId);
          if (!credentialId) {
            return formatToolError("INVALID_ARGUMENTS", "credentialId is required.", 400);
          }
          const rawPatch: Record<string, unknown> = {
            ...(asString(args.recipientName)
              ? { recipientName: asString(args.recipientName) }
              : {}),
            ...(asString(args.recipientEmail)
              ? { recipientEmail: asString(args.recipientEmail) }
              : {}),
            ...(asString(args.achievementName)
              ? { achievementName: asString(args.achievementName) }
              : {}),
            ...(asString(args.achievementDescription)
              ? { achievementDescription: asString(args.achievementDescription) }
              : {}),
            ...(args.achievementCriteriaNarrative !== undefined
              ? { achievementCriteriaNarrative: args.achievementCriteriaNarrative }
              : {}),
            ...(args.achievementImageUrl !== undefined
              ? { achievementImageUrl: args.achievementImageUrl }
              : {}),
            ...(args.achievementType !== undefined
              ? { achievementType: args.achievementType }
              : {}),
            ...(args.achievementMetadata !== undefined
              ? { achievementMetadata: args.achievementMetadata }
              : {}),
            ...(args.subjectMetadata !== undefined
              ? { subjectMetadata: args.subjectMetadata }
              : {}),
            ...(args.expiresAt !== undefined ? { expiresAt: args.expiresAt } : {}),
            ...(args.customFields !== undefined ? { customFields: args.customFields } : {}),
          };
          const validatedPatch = validateMcpDto(PatchCredentialDto, rawPatch);
          if (!validatedPatch.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedPatch.message, 400);
          }
          const updated = await this.b2bCredentialsService.patchCredentialV1(
            orgId,
            workspaceId,
            credentialId,
            validatedPatch.value,
            mode,
          );
          return formatToolSuccess(updated);
        }

        case "revoke_credential": {
          const credentialId = asString(args.credentialId);
          const reason = asString(args.reason);
          if (!credentialId || !reason || reason.length > 500) {
            return formatToolError(
              "INVALID_ARGUMENTS",
              "credentialId and reason (1–500 chars) are required.",
              400,
            );
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const revoked = await this.b2bCredentialsService.revokeCredentialV1(
              orgId,
              workspaceId,
              credentialId,
              reason,
              mode,
            );
            return formatToolSuccess(revoked);
          });
        }

        case "list_endorsements": {
          if (!this.endorsementsService) {
            return formatToolError("UNAVAILABLE", "Endorsements service is unavailable.", 503);
          }
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const rawLimit = asNumber(args.limit);
          const limit =
            rawLimit !== undefined
              ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
              : DEFAULT_MCP_CURSOR_LIMIT;
          const queryRaw: Record<string, unknown> = {
            ...(parsedCursor.value !== undefined ? { cursor: parsedCursor.value } : {}),
            limit,
            ...(asString(args.status) ? { status: asString(args.status) } : {}),
            ...(asString(args.search) ? { q: asString(args.search) } : {}),
          };
          const validatedQuery = validateMcpDto(V1ListEndorsementsQueryDto, queryRaw);
          if (!validatedQuery.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedQuery.message, 400);
          }
          const data = await this.endorsementsService.listEndorsementsCursor(
            orgId,
            workspaceId,
            validatedQuery.value,
            mode,
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(data);
        }

        case "issue_endorsement": {
          if (!this.endorsementsService) {
            return formatToolError("UNAVAILABLE", "Endorsements service is unavailable.", 503);
          }
          const name = asString(args.name);
          const endorsedTargetId = asString(args.endorsedTargetId);
          const endorsedTargetType = asString(args.endorsedTargetType);
          if (!name || !endorsedTargetId || !endorsedTargetType) {
            return formatToolError(
              "INVALID_ARGUMENTS",
              "name, endorsedTargetId, and endorsedTargetType are required.",
              400,
            );
          }
          const rawDto: Record<string, unknown> = {
            name,
            ...(asString(args.description) ? { description: asString(args.description) } : {}),
            endorsedTargetId,
            endorsedTargetType,
            ...(asString(args.endorsementComment)
              ? { endorsementComment: asString(args.endorsementComment) }
              : {}),
            ...(asString(args.expiresAt) ? { expiresAt: asString(args.expiresAt) } : {}),
            ...(asString(args.externalId) ? { externalId: asString(args.externalId) } : {}),
            isTest: mode === "TEST",
          };
          const validatedDto = validateMcpDto(CreateEndorsementDto, rawDto);
          if (!validatedDto.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedDto.message, 400);
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const issued = await this.endorsementsService!.issueEndorsement(
              orgId,
              workspaceId,
              validatedDto.value,
              { apiKeyMode: mode },
            );
            return formatToolSuccess(issued);
          });
        }

        case "revoke_endorsement": {
          if (!this.endorsementsService) {
            return formatToolError("UNAVAILABLE", "Endorsements service is unavailable.", 503);
          }
          const endorsementId = asString(args.endorsementId);
          const reason = asString(args.reason);
          if (!endorsementId || !reason || reason.length > 500) {
            return formatToolError(
              "INVALID_ARGUMENTS",
              "endorsementId and reason (1–500 chars) are required.",
              400,
            );
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const revoked = await this.endorsementsService!.revokeEndorsement(
              orgId,
              workspaceId,
              endorsementId,
              reason,
              mode,
            );
            return formatToolSuccess(revoked);
          });
        }

        case "issue_credentials_batch": {
          const items = Array.isArray(args.items) ? args.items : [];
          if (items.length < 1) {
            return formatToolError(
              "INVALID_ARGUMENTS",
              "items must contain at least 1 entry.",
              400,
            );
          }
          if (items.length > MAX_MCP_DIRECT_BATCH_ITEMS) {
            return formatToolError(
              "BATCH_SIZE_EXCEEDED",
              `Direct MCP issue_credentials_batch is capped at ${MAX_MCP_DIRECT_BATCH_ITEMS} items. Use preflight_roster_csv followed by dispatch_roster_preflight for rosters up to 5,000 rows.`,
              400,
              { maxItems: MAX_MCP_DIRECT_BATCH_ITEMS, receivedItems: items.length },
            );
          }
          const validatedBatch = validateMcpDto(BatchIssueCredentialsDto, {
            achievementId: asString(args.achievementId),
            certificateDesignId: asString(args.certificateDesignId),
            badgeDesignId: asString(args.badgeDesignId),
            isTest: mode === "TEST",
            sendRecipientEmail: asBoolean(args.sendRecipientEmail),
            items,
          });
          if (!validatedBatch.ok) {
            return formatToolError("INVALID_ARGUMENTS", validatedBatch.message, 400);
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const enqueued = await this.b2bCredentialsService.issueBatchV1(
              orgId,
              workspaceId,
              principal.userId,
              validatedBatch.value,
              mode,
              MAX_MCP_DIRECT_BATCH_ITEMS,
            );
            return formatToolSuccess(enqueued);
          });
        }

        case "get_batch_status": {
          const batchId = asString(args.batchId);
          if (!batchId) {
            return formatToolError("INVALID_ARGUMENTS", "batchId is required.", 400);
          }
          const batch = await this.b2bCredentialsService.getBatch(
            orgId,
            workspaceId,
            batchId,
            mode,
          );
          return formatToolSuccess(batch);
        }

        case "preflight_roster_csv": {
          const csvText = typeof args.csvText === "string" ? args.csvText : "";
          if (!csvText.trim()) {
            return formatToolError("INVALID_ARGUMENTS", "csvText is required.", 400);
          }
          const validated = validateMcpDto(CreateRosterPreflightDto, {
            csvText,
            fileName: asString(args.fileName) ?? "roster.csv",
            achievementId: asString(args.achievementId),
            isTest: mode === "TEST",
          });
          if (!validated.ok) {
            return formatToolError("INVALID_ARGUMENTS", validated.message, 400);
          }
          const preflight = await this.rosterPreflightService.createPreflight({
            organizationId: orgId,
            workspaceId,
            createdByUserId: principal.userId,
            dto: validated.value,
            apiKeyMode: mode,
          });
          return formatToolSuccess(preflight);
        }

        case "dispatch_roster_preflight": {
          const preflightId = asString(args.preflightId);
          if (!preflightId) {
            return formatToolError("INVALID_ARGUMENTS", "preflightId is required.", 400);
          }
          const validated = validateMcpDto(DispatchRosterDto, {
            skipInvalidRows: asBoolean(args.skipInvalidRows),
            deduplicateEmails: asBoolean(args.deduplicateEmails),
            sendRecipientEmail: asBoolean(args.sendRecipientEmail),
          });
          if (!validated.ok) {
            return formatToolError("INVALID_ARGUMENTS", validated.message, 400);
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const dispatched = await this.rosterPreflightService.dispatchPreflight({
              organizationId: orgId,
              workspaceId,
              createdByUserId: principal.userId,
              preflightId,
              dto: validated.value,
              apiKeyMode: mode,
            });
            return formatToolSuccess(dispatched);
          });
        }

        case "verify_credential": {
          let payloadToVerify: Record<string, unknown> | null = null;
          if (args.credentialJson && typeof args.credentialJson === "object") {
            payloadToVerify = args.credentialJson as Record<string, unknown>;
          } else {
            const credentialId = asString(args.credentialId);
            if (!credentialId) {
              return formatToolError(
                "INVALID_ARGUMENTS",
                "Provide either credentialJson or credentialId.",
                400,
              );
            }
            const cred = await this.b2bCredentialsService.getCredentialV1(
              orgId,
              workspaceId,
              credentialId,
              mode,
            );
            const resolvedPayload = cred.signedPayloadJson ?? cred.signedPayloadCompact;
            if (!resolvedPayload) {
              return formatToolError("NOT_FOUND", "Credential signed payload is unavailable.", 404);
            }
            const verified = await this.verifierService.verifyJsonCredential(resolvedPayload, {
              skipRefresh: true,
            });
            return formatToolSuccess(verified);
          }
          const verified = await this.verifierService.verifyJsonCredential(payloadToVerify);
          return formatToolSuccess(verified);
        }

        case "get_analytics_overview": {
          const validated = validateMcpDto(AnalyticsDateRangeQueryDto, {
            from: asString(args.from),
            to: asString(args.to),
            achievementId: asString(args.achievementId),
          });
          if (!validated.ok) {
            return formatToolError("INVALID_ARGUMENTS", validated.message, 400);
          }
          const overview = await this.analyticsService.getWorkspaceOverview(
            orgId,
            workspaceId,
            validated.value,
          );
          return formatToolSuccess(overview);
        }

        case "list_webhook_deliveries": {
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const limit = asNumber(args.limit);
          const deliveries = await this.webhooksService.listWorkspaceDeliveriesCursor(
            orgId,
            workspaceId,
            {
              cursor: parsedCursor.value,
              limit:
                limit !== undefined
                  ? Math.min(100, Math.max(1, Math.floor(limit)))
                  : DEFAULT_MCP_CURSOR_LIMIT,
              endpointId: asString(args.endpointId),
              status: asString(args.status) as WebhookDeliveryStatusValue | undefined,
              eventType: asString(args.eventType) as WebhookEventType | undefined,
              isTest: mode === "TEST",
            },
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(deliveries);
        }

        case "replay_webhook_delivery": {
          const deliveryId = asString(args.deliveryId);
          if (!deliveryId) {
            return formatToolError("INVALID_ARGUMENTS", "deliveryId is required.", 400);
          }
          const replayed = await this.webhooksService.replayDelivery(
            orgId,
            workspaceId,
            deliveryId,
            mode === "TEST",
          );
          return formatToolSuccess(replayed);
        }

        case "list_jobs": {
          if (!this.asyncJobsService) {
            return formatToolError("UNAVAILABLE", "Async jobs service is unavailable.", 503);
          }
          const parsedCursor = parseOptionalCursorArg(args.cursor);
          if (!parsedCursor.ok) {
            return parsedCursor.error;
          }
          const rawLimit = asNumber(args.limit);
          const validated = validateMcpDto(V1ListJobsQueryDto, {
            ...(parsedCursor.value !== undefined ? { cursor: parsedCursor.value } : {}),
            limit:
              rawLimit !== undefined
                ? Math.min(100, Math.max(1, Math.floor(rawLimit)))
                : DEFAULT_MCP_CURSOR_LIMIT,
            type: asString(args.type),
            status: asString(args.status),
            search: asString(args.search),
          });
          if (!validated.ok) {
            return formatToolError("INVALID_ARGUMENTS", validated.message, 400);
          }
          const jobs = await this.asyncJobsService.listJobsCursor(
            {
              organizationId: orgId,
              workspaceId,
              includeOrgDataExports: false,
              apiKeyMode: mode,
            },
            validated.value,
            DEFAULT_MCP_CURSOR_LIMIT,
          );
          return formatToolSuccess(jobs);
        }

        case "get_job_status": {
          if (!this.asyncJobsService) {
            return formatToolError("UNAVAILABLE", "Async jobs service is unavailable.", 503);
          }
          const jobId = asString(args.jobId);
          if (!jobId) {
            return formatToolError("INVALID_ARGUMENTS", "jobId is required.", 400);
          }
          const detail = await this.asyncJobsService.getJobDetail(
            {
              organizationId: orgId,
              workspaceId,
              includeOrgDataExports: false,
              apiKeyMode: mode,
            },
            jobId,
          );
          return formatToolSuccess(detail);
        }

        case "retry_job": {
          if (!this.asyncJobsService) {
            return formatToolError("UNAVAILABLE", "Async jobs service is unavailable.", 503);
          }
          const jobId = asString(args.jobId);
          if (!jobId) {
            return formatToolError("INVALID_ARGUMENTS", "jobId is required.", 400);
          }
          return await this.runWithOptionalIdempotency(principal, toolName, args, async () => {
            const retried = await this.asyncJobsService!.retryJob(
              {
                organizationId: orgId,
                workspaceId,
                includeOrgDataExports: false,
                apiKeyMode: mode,
              },
              jobId,
            );
            return formatToolSuccess(retried);
          });
        }

        case "cancel_job": {
          if (!this.asyncJobsService) {
            return formatToolError("UNAVAILABLE", "Async jobs service is unavailable.", 503);
          }
          const jobId = asString(args.jobId);
          if (!jobId) {
            return formatToolError("INVALID_ARGUMENTS", "jobId is required.", 400);
          }
          const cancelled = await this.asyncJobsService.cancelJob(
            {
              organizationId: orgId,
              workspaceId,
              includeOrgDataExports: false,
              apiKeyMode: mode,
            },
            jobId,
          );
          return formatToolSuccess(cancelled);
        }

        default:
          return formatToolError("UNKNOWN_TOOL", `Unknown MCP tool "${toolName}".`, 404);
      }
    } catch (err) {
      const status = this.extractHttpStatus(err);
      const message = this.extractSafeErrorMessage(err, status);
      const safeStatus = status !== undefined && status >= 400 && status < 500 ? status : undefined;
      let explicitCode: string | undefined;
      if (err instanceof HttpException) {
        const res = err.getResponse();
        if (typeof res === "object" && res !== null && "code" in res) {
          const candidate = (res as { code?: unknown }).code;
          if (typeof candidate === "string" && candidate.trim().length > 0) {
            explicitCode = candidate.trim();
          }
        }
      }
      const code =
        explicitCode ??
        (safeStatus === 402
          ? "PLAN_LIMIT_EXCEEDED"
          : safeStatus === 429
            ? "RATE_LIMIT_EXCEEDED"
            : safeStatus === 403
              ? "FORBIDDEN"
              : safeStatus === 404
                ? "NOT_FOUND"
                : safeStatus === 409
                  ? "CONFLICT"
                  : safeStatus === 400
                    ? "BAD_REQUEST"
                    : "TOOL_EXECUTION_ERROR");
      return formatToolError(code, message, safeStatus);
    }
  }

  private async readResource(principal: AuthenticatedMcpPrincipal, uri: string): Promise<unknown> {
    const orgId = principal.orgContext.organization.id;
    const workspaceId = principal.workspaceContext.workspace.id;

    if (uri === "credify://workspace/info") {
      const activeDidUri = await this.didService.resolveActiveIssuerDid(orgId);
      return {
        organization: {
          id: principal.orgContext.organization.id,
          name: principal.orgContext.organization.name,
          slug: principal.orgContext.organization.slug,
        },
        workspace: {
          id: principal.workspaceContext.workspace.id,
          name: principal.workspaceContext.workspace.name,
          slug: principal.workspaceContext.workspace.slug,
        },
        mode: principal.mode,
        grantedScopes: principal.scopes,
        activeDidUri,
      };
    }

    if (uri === "credify://designs") {
      if (!this.hasAnyRequiredScope(principal, ["designs:read"])) {
        throw new ForbiddenException("Missing required scope: designs:read.");
      }
      return this.designsService.listDesigns(orgId, workspaceId);
    }

    const designMatch = uri.match(/^credify:\/\/designs\/([^/]+)$/);
    if (designMatch && isPrefixedId(designMatch[1], "dsn")) {
      if (!this.hasAnyRequiredScope(principal, ["designs:read"])) {
        throw new ForbiddenException("Missing required scope: designs:read.");
      }
      return this.designsService.getDesign(orgId, workspaceId, designMatch[1]);
    }

    if (uri === "credify://achievements") {
      if (!this.hasAnyRequiredScope(principal, ["achievements:read"])) {
        throw new ForbiddenException("Missing required scope: achievements:read.");
      }
      return this.achievementsService.listAchievements(orgId, workspaceId);
    }

    const achievementMatch = uri.match(/^credify:\/\/achievements\/([^/]+)$/);
    if (achievementMatch && isPrefixedId(achievementMatch[1], "ach")) {
      if (!this.hasAnyRequiredScope(principal, ["achievements:read"])) {
        throw new ForbiddenException("Missing required scope: achievements:read.");
      }
      return this.achievementsService.getAchievement(orgId, workspaceId, achievementMatch[1]);
    }

    const credentialMatch = uri.match(/^credify:\/\/credentials\/([^/]+)$/);
    if (credentialMatch && isPrefixedId(credentialMatch[1], "crd")) {
      if (!this.hasAnyRequiredScope(principal, ["credentials:read"])) {
        throw new ForbiddenException("Missing required scope: credentials:read.");
      }
      return this.b2bCredentialsService.getCredentialV1(
        orgId,
        workspaceId,
        credentialMatch[1],
        principal.mode,
      );
    }

    throw new NotFoundException(`Resource URI "${uri}" not found.`);
  }

  private getPrompt(
    name: string,
    args: Record<string, unknown>,
  ): {
    description: string;
    messages: Array<{ role: "user"; content: { type: "text"; text: string } }>;
  } | null {
    if (name === "issue-cohort-safely") {
      const cohort = asString(args.cohortName) ?? "the cohort";
      return {
        description: "Safe cohort issuance checklist via Credify MCP.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Safely issue credentials for ${cohort}: 1) Call get_workspace_context to confirm whether you are in TEST or LIVE mode. 2) Call list_achievements and list_designs to inspect credential definitions and design merge tags. 3) Run preflight_roster_csv (or issue_credential with dryRun=true) to check validation and overflow warnings before dispatching with an idempotencyKey.`,
            },
          },
        ],
      };
    }

    if (name === "audit-credential-verification") {
      const credentialId = asString(args.credentialId) ?? "<credentialId>";
      return {
        description: "Cryptographic verification and revocation audit.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Audit credential ${credentialId}: 1) Call get_credential to inspect status, revision, issuer DID, deliverables, and portalUrl. 2) Call verify_credential to verify the Ed25519 Data Integrity signature and W3C Bitstring Status List revocation check. 3) Summarize every verification check clearly.`,
            },
          },
        ],
      };
    }

    return null;
  }

  private extractHttpStatus(err: unknown): number | undefined {
    if (err instanceof HttpException) {
      return err.getStatus();
    }
    if (err && typeof err === "object") {
      if ("getStatus" in err && typeof (err as { getStatus: unknown }).getStatus === "function") {
        return (err as { getStatus: () => number }).getStatus();
      }
      if ("status" in err && typeof (err as { status: unknown }).status === "number") {
        return (err as { status: number }).status;
      }
    }
    return undefined;
  }

  private extractSafeErrorMessage(err: unknown, status: number | undefined): string {
    if (err instanceof HttpException && status !== undefined && status >= 400 && status < 500) {
      const response = err.getResponse();
      if (typeof response === "string" && response.trim().length > 0) {
        return response;
      }
      if (response && typeof response === "object" && "message" in response) {
        const msg = (response as { message?: unknown }).message;
        if (typeof msg === "string" && msg.trim().length > 0) {
          return msg;
        }
        if (Array.isArray(msg) && msg.length > 0) {
          return msg.map(String).join("; ");
        }
      }
      if (err.message.trim().length > 0) {
        return err.message;
      }
    }
    return "Internal server error.";
  }
}
