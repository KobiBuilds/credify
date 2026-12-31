import { createHmac, hkdfSync } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import type {
  AuditActorTypeValue,
  AuditLogDto,
  CursorPaginatedResponseDto,
  PaginatedAuditLogsDto,
} from "@credify/helpers";
import {
  DEFAULT_V1_CURSOR_LIMIT,
  finalizeKeysetPage,
  normalizeCursorLimit,
  parseKeysetCursorOrThrow,
} from "../../common/cursor-pagination.util.js";
import type { AuditActorType, Prisma } from "../../database/generated/prisma/client.js";
import {
  AuditLogRepository,
  type AuditLogRecord,
} from "../../database/repositories/audit-log.repository.js";
import { UserRepository } from "../../database/repositories/user.repository.js";
import type { V1ListAuditLogsQueryDto } from "../../dtos/b2b/v1-cursor-query.dtos.js";
import type {
  ExportAuditLogsQueryDto,
  ListAuditLogsQueryDto,
} from "../../dtos/governance/governance.dto.js";
import { redactSensitiveData } from "../../observability/redact.util.js";
import { RequestContextStore } from "../../observability/request-context.store.js";
import { serializeCsvRows } from "../rosters/csv-escape.util.js";

const MAX_AUDIT_EXPORT_ROWS = 10_000;

const VALID_ACTOR_TYPES = new Set<AuditActorTypeValue>([
  "USER",
  "API_KEY",
  "MCP_OAUTH",
  "SYSTEM",
  "LMS",
  "WEBHOOK",
]);

function deriveAuditIpHmacKey(): Buffer | null {
  const configuredSalt = process.env.AUDIT_IP_HASH_SALT?.trim();
  if (configuredSalt && configuredSalt.length >= 16) {
    return Buffer.from(configuredSalt, "utf8");
  }
  const jwtSecret = process.env.JWT_SECRET?.trim();
  if (jwtSecret && jwtSecret.length >= 16) {
    return Buffer.from(hkdfSync("sha256", jwtSecret, "credify-audit-ip-hash", "hmac-sha256", 32));
  }
  if (process.env.NODE_ENV?.trim().toLowerCase() === "production") {
    throw new Error(
      "AUDIT_IP_HASH_SALT or JWT_SECRET must be configured in production to compute keyed audit IP hashes.",
    );
  }
  return null;
}

export function computeKeyedIpHash(ipAddress: string | undefined | null): string | null {
  if (!ipAddress) return null;
  const normalized = ipAddress.trim();
  if (!normalized) return null;
  const key = deriveAuditIpHmacKey();
  if (!key) return null;
  return createHmac("sha256", key).update(normalized, "utf8").digest("hex");
}

function normalizeActorType(raw: string | undefined | null): AuditActorType {
  if (raw && VALID_ACTOR_TYPES.has(raw as AuditActorTypeValue)) {
    return raw as AuditActorType;
  }
  return "SYSTEM";
}

export interface RecordAuditLogInput {
  organizationId: string;
  workspaceId?: string | null;
  actorType?: AuditActorTypeValue;
  actorId?: string | null;
  actorLabel?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown> | null;
  ipAddress?: string | null;
}

@Injectable()
export class AuditLogService {
  private readonly logger = new Logger(AuditLogService.name);

  constructor(
    private readonly auditLogRepository: AuditLogRepository,
    @Optional() private readonly userRepository?: UserRepository,
  ) {}

  private async resolveActorNameMap(rows: readonly AuditLogRecord[]): Promise<Map<string, string>> {
    if (!this.userRepository || typeof this.userRepository.findNamesByIds !== "function") {
      return new Map();
    }
    const userIds = rows
      .filter(
        (r) => r.actorType === "USER" && typeof r.actorId === "string" && r.actorId.length > 0,
      )
      .map((r) => r.actorId as string);
    if (userIds.length === 0) {
      return new Map();
    }
    return this.userRepository.findNamesByIds(userIds);
  }

  toDto(row: AuditLogRecord, actorNameMap?: ReadonlyMap<string, string>): AuditLogDto {
    const actorName =
      row.actorType === "USER" && row.actorId && actorNameMap
        ? (actorNameMap.get(row.actorId) ?? null)
        : null;
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      actorType: row.actorType as AuditActorTypeValue,
      actorId: row.actorId,
      actorLabel: row.actorLabel,
      actorName,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      metadataJson:
        row.metadataJson && typeof row.metadataJson === "object" && !Array.isArray(row.metadataJson)
          ? (row.metadataJson as Record<string, unknown>)
          : null,
      ipHash: row.ipHash,
      requestId: row.requestId,
      traceId: row.traceId,
      createdAt: row.createdAt.toISOString(),
    };
  }

  /**
   * Appends an immutable, secret-redacted AuditLog record enriched automatically from RequestContextStore.
   * Best-effort non-throwing wrapper when called with `recordBestEffort`, or throws on direct `record`.
   */
  async record(input: RecordAuditLogInput, tx?: Prisma.TransactionClient): Promise<AuditLogDto> {
    const reqCtx = RequestContextStore.get();
    const actorType = normalizeActorType(input.actorType ?? reqCtx?.actorType);
    const actorId = input.actorId !== undefined ? input.actorId : (reqCtx?.actorId ?? null);
    const actorLabel =
      input.actorLabel !== undefined
        ? input.actorLabel
        : (reqCtx?.actorLabel ?? (actorId ? `${actorType.toLowerCase()}:${actorId}` : null));
    const ipHash = computeKeyedIpHash(input.ipAddress ?? reqCtx?.ipAddress);

    const redactedMetadata = input.metadata
      ? (redactSensitiveData(input.metadata) as Prisma.InputJsonValue)
      : undefined;

    const row = await this.auditLogRepository.append(
      {
        organizationId: input.organizationId,
        workspaceId: input.workspaceId ?? reqCtx?.workspaceId ?? null,
        actorType,
        actorId,
        actorLabel,
        action: input.action,
        resourceType: input.resourceType,
        resourceId: input.resourceId ?? null,
        metadataJson: redactedMetadata,
        ipHash,
        requestId: reqCtx?.requestId ?? null,
        traceId: reqCtx?.traceId ?? null,
      },
      tx,
    );

    return this.toDto(row);
  }

  async recordBestEffort(input: RecordAuditLogInput): Promise<void> {
    try {
      await this.record(input);
    } catch (err) {
      this.logger.warn(
        `Best-effort audit log append failed for ${input.action}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async listLogs(
    organizationId: string,
    query: ListAuditLogsQueryDto = {},
    pinnedWorkspaceId?: string,
  ): Promise<PaginatedAuditLogsDto> {
    const page = Math.max(1, query.page ?? 1);
    const limit = Math.min(100, Math.max(1, query.limit ?? 25));

    const { items, total } = await this.auditLogRepository.listPaginated({
      organizationId,
      workspaceId: pinnedWorkspaceId ?? query.workspaceId,
      action: query.action?.trim() || undefined,
      actorType: query.actorType as AuditActorType | undefined,
      resourceType: query.resourceType?.trim() || undefined,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      page,
      limit,
    });

    const actorNameMap = await this.resolveActorNameMap(items);

    return {
      items: items.map((row) => this.toDto(row, actorNameMap)),
      total,
      page,
      limit,
    };
  }

  async listLogsCursor(
    organizationId: string,
    query: V1ListAuditLogsQueryDto = {},
    pinnedWorkspaceId?: string,
    defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
  ): Promise<CursorPaginatedResponseDto<AuditLogDto>> {
    const cursor = parseKeysetCursorOrThrow(query.cursor, "aud");
    const limit = normalizeCursorLimit(query.limit, defaultLimit);

    const rows = await this.auditLogRepository.listCursor({
      organizationId,
      workspaceId: pinnedWorkspaceId ?? query.workspaceId,
      action: query.action?.trim() || undefined,
      actorType: query.actorType as AuditActorType | undefined,
      resourceType: query.resourceType?.trim() || undefined,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      limit,
      cursor,
    });

    const actorNameMap = await this.resolveActorNameMap(rows);
    return finalizeKeysetPage(rows, limit, (row) => this.toDto(row, actorNameMap));
  }

  async exportLogs(
    organizationId: string,
    query: ExportAuditLogsQueryDto = {},
  ): Promise<{ contentType: string; filename: string; body: string }> {
    const format = query.format === "ndjson" ? "ndjson" : "csv";
    const rows = await this.auditLogRepository.listForExport({
      organizationId,
      workspaceId: query.workspaceId,
      action: query.action?.trim() || undefined,
      actorType: query.actorType as AuditActorType | undefined,
      resourceType: query.resourceType?.trim() || undefined,
      from: query.from ? new Date(query.from) : undefined,
      to: query.to ? new Date(query.to) : undefined,
      maxRows: MAX_AUDIT_EXPORT_ROWS,
    });

    const actorNameMap = format === "ndjson" ? await this.resolveActorNameMap(rows) : undefined;
    const dtos = rows.map((row) => this.toDto(row, actorNameMap));
    const dateStamp = new Date().toISOString().slice(0, 10);

    if (format === "ndjson") {
      return {
        contentType: "application/x-ndjson; charset=utf-8",
        filename: `credify-audit-logs-${dateStamp}.ndjson`,
        body: dtos.map((d) => JSON.stringify(d)).join("\n") + (dtos.length > 0 ? "\n" : ""),
      };
    }

    const csv = serializeCsvRows(
      [
        "id",
        "created_at",
        "action",
        "actor_type",
        "actor_id",
        "actor_label",
        "workspace_id",
        "resource_type",
        "resource_id",
        "ip_hash",
        "request_id",
        "trace_id",
        "metadata_json",
      ],
      dtos.map((d) => [
        d.id,
        d.createdAt,
        d.action,
        d.actorType,
        d.actorId ?? "",
        d.actorLabel ?? "",
        d.workspaceId ?? "",
        d.resourceType,
        d.resourceId ?? "",
        d.ipHash ?? "",
        d.requestId ?? "",
        d.traceId ?? "",
        d.metadataJson ? JSON.stringify(d.metadataJson) : "",
      ]),
    );

    return {
      contentType: "text/csv; charset=utf-8",
      filename: `credify-audit-logs-${dateStamp}.csv`,
      body: csv,
    };
  }
}
