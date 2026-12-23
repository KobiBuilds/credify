import { Transform, Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import type { RosterTargetField } from "@credify/helpers";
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

export class RosterMappingEntryDto {
  @IsOptional()
  @IsInt({ message: "columnIndex must be a non-negative integer." })
  @Min(0, { message: "columnIndex must be >= 0." })
  columnIndex?: number;

  @IsString({ message: "sourceHeader must be a string." })
  @MaxLength(256, { message: "sourceHeader must be at most 256 characters." })
  sourceHeader!: string;

  @IsOptional()
  @IsString({ message: "targetField must be a string or null." })
  @MaxLength(128, { message: "targetField must be at most 128 characters." })
  targetField?: RosterTargetField;
}

export class CreateRosterPreflightDto {
  @IsOptional()
  @IsString({ message: "fileName must be a string." })
  @MaxLength(255, { message: "fileName must be at most 255 characters." })
  fileName?: string;

  @IsOptional()
  @IsString({ message: "csvText must be a string." })
  csvText?: string;

  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" && value.trim() === "" ? undefined : value))
  @IsEntityId("ach")
  achievementId?: string;

  @IsOptional()
  @Transform(parseStrictBoolean)
  @IsBoolean({ message: 'isTest must be a boolean ("true" or "false").' })
  isTest?: boolean;

  @IsOptional()
  @IsString({ message: "sheetName must be a string." })
  @MaxLength(128, { message: "sheetName must be at most 128 characters." })
  sheetName?: string;

  @IsOptional()
  @IsString({ message: "mappingJson must be a JSON string." })
  mappingJson?: string;

  @IsOptional()
  @IsArray({ message: "mapping must be an array." })
  @ValidateNested({ each: true })
  @Type(() => RosterMappingEntryDto)
  mapping?: RosterMappingEntryDto[];
}

export class UpdateRosterMappingDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === "string" && value.trim() === "" ? null : value))
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsEntityId("ach")
  achievementId?: string | null;

  @IsOptional()
  @IsBoolean({ message: "isTest must be a boolean." })
  isTest?: boolean;

  @IsArray({ message: "mappings must be an array." })
  @ValidateNested({ each: true })
  @Type(() => RosterMappingEntryDto)
  mappings!: RosterMappingEntryDto[];
}

export class PatchRosterRowDto {
  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: "recipientName must be a string." })
  @MaxLength(200, { message: "recipientName must be at most 200 characters." })
  recipientName?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: "recipientEmail must be a string." })
  @MaxLength(320, { message: "recipientEmail must be at most 320 characters." })
  recipientEmail?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: "achievementName must be a string." })
  @MaxLength(200, { message: "achievementName must be at most 200 characters." })
  achievementName?: string;

  @ValidateIf((_, value) => value !== undefined)
  @IsString({ message: "achievementDescription must be a string." })
  @MaxLength(4000, { message: "achievementDescription must be at most 4000 characters." })
  achievementDescription?: string;

  @IsOptional()
  @IsString({ message: "achievementCriteriaNarrative must be a string or null." })
  @MaxLength(4000, { message: "achievementCriteriaNarrative must be at most 4000 characters." })
  achievementCriteriaNarrative?: string | null;

  @IsOptional()
  @IsString({ message: "achievementImageUrl must be a string or null." })
  @MaxLength(2048, { message: "achievementImageUrl must be at most 2048 characters." })
  achievementImageUrl?: string | null;

  @IsOptional()
  @IsString({ message: "expiresAt must be a string or null." })
  @MaxLength(128, { message: "expiresAt must be at most 128 characters." })
  expiresAt?: string | null;

  @IsOptional()
  @IsBoolean({ message: "sendRecipientEmail must be a boolean or null." })
  sendRecipientEmail?: boolean | null;

  @IsOptional()
  @IsObject({ message: "customFields must be a key-value object or null." })
  customFields?: Record<string, string | number | boolean> | null;
}

export class DispatchRosterDto {
  @IsOptional()
  @IsBoolean({ message: "skipInvalidRows must be a boolean." })
  skipInvalidRows?: boolean;

  @IsOptional()
  @IsBoolean({ message: "deduplicateEmails must be a boolean." })
  deduplicateEmails?: boolean;

  @IsOptional()
  @IsBoolean({ message: "sendRecipientEmail must be a boolean." })
  sendRecipientEmail?: boolean;

  @IsOptional()
  @IsISO8601({}, { message: "validFrom must be a valid ISO-8601 date-time." })
  validFrom?: string;
}

export class ListRosterRowsQueryDto {
  @IsOptional()
  @IsIn(["all", "valid", "warning", "error"], {
    message: "severity must be one of: all, valid, warning, error.",
  })
  severity?: "all" | "valid" | "warning" | "error";

  @IsOptional()
  @IsString()
  @MaxLength(200)
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class ListBatchesQueryDto {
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
  @Transform(parseStrictBoolean)
  @IsBoolean({ message: 'isTest must be a boolean ("true" or "false").' })
  isTest?: boolean;
}
