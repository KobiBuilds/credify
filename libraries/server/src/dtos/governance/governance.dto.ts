import { Type } from "class-transformer";
import {
  IsEmail,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from "class-validator";
import { ALL_AUDIT_ACTOR_TYPES, type AuditActorTypeValue } from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class ListAuditLogsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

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

export class ExportAuditLogsQueryDto {
  @IsOptional()
  @IsIn(["csv", "ndjson"])
  format?: "csv" | "ndjson";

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

export class DsarExportRequestDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class DsarEraseRequestDto {
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @IsEmail()
  @MaxLength(320)
  confirmEmail!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
