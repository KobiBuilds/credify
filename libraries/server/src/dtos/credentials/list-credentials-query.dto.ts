import { Type } from "class-transformer";
import { IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import type { CredentialStatusKey } from "@credify/helpers";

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
  @IsIn(["PENDING", "PROCESSING", "ACTIVE", "REVOKED", "EXPIRED", "FAILED"])
  status?: CredentialStatusKey;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";
}
