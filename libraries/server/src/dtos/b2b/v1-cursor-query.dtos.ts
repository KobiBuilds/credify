import { Transform } from "class-transformer";
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, MaxLength } from "class-validator";
import {
  ALL_ASYNC_JOB_STATUSES,
  ALL_ASYNC_JOB_TYPES,
  ALL_AUDIT_ACTOR_TYPES,
  type AsyncJobStatusValue,
  type AsyncJobTypeValue,
  type AuditActorTypeValue,
  type CredentialStatusKey,
} from "@credify/helpers";
import { CursorQueryDto } from "../common/cursor-query.dto.js";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

function parseStrictBoolean({ value }: { value: unknown }): unknown {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true") return true;
    if (lower === "false") return false;
  }
  return value;
}

export class V1ListCredentialsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsIn(["PENDING", "PROCESSING", "ACTIVE", "SUSPENDED", "REVOKED", "EXPIRED", "FAILED"])
  status?: CredentialStatusKey;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";

  @IsOptional()
  @IsEntityId("ach")
  achievementId?: string;

  @IsOptional()
  @IsEntityId("bat")
  batchId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  externalId?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  hasExternalId?: "true" | "false";
}

export class V1ListAchievementsQueryDto extends CursorQueryDto {}

export class V1ListDesignsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(32)
  kind?: string;
}

export class V1ListBatchesQueryDto extends CursorQueryDto {
  @IsOptional()
  @Transform(parseStrictBoolean)
  @IsBoolean({ message: 'isTest must be a boolean ("true" or "false").' })
  isTest?: boolean;
}

export class V1ListEndorsementsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsIn(["ACTIVE", "REVOKED", "EXPIRED"])
  status?: "ACTIVE" | "REVOKED" | "EXPIRED";

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}

export class V1ListWebhooksQueryDto extends CursorQueryDto {}

export class V1ListWebhookDeliveriesQueryDto extends CursorQueryDto {}

export class V1ListJobsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsIn(ALL_ASYNC_JOB_TYPES)
  type?: AsyncJobTypeValue;

  @IsOptional()
  @IsIn(ALL_ASYNC_JOB_STATUSES)
  status?: AsyncJobStatusValue;

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;
}

export class V1ListAuditLogsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  action?: string;

  @IsOptional()
  @IsIn(ALL_AUDIT_ACTOR_TYPES)
  actorType?: AuditActorTypeValue;

  @IsOptional()
  @IsEntityId("ws")
  workspaceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  resourceType?: string;

  @IsOptional()
  @IsISO8601()
  from?: string;

  @IsOptional()
  @IsISO8601()
  to?: string;
}

export class V1ListRosterRowsQueryDto extends CursorQueryDto {
  @IsOptional()
  @IsIn(["all", "valid", "warning", "error"], {
    message: "severity must be one of: all, valid, warning, error.",
  })
  severity?: "all" | "valid" | "warning" | "error";

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;
}
