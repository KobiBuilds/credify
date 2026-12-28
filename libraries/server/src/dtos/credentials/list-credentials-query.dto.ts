import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { ALL_CREDENTIAL_STATUS_FILTERS, type CredentialStatusFilter } from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class ListCredentialsQueryDto {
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
  @IsIn(ALL_CREDENTIAL_STATUS_FILTERS)
  status?: CredentialStatusFilter;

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
