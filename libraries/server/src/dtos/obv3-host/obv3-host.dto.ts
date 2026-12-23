import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { RFC6901_POINTER_PATTERN } from "../achievements/create-achievement.dto.js";

export class RegisterObv3OAuthClientDto {
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  client_name!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  client_uri!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(5)
  @IsString({ each: true })
  @MaxLength(2048, { each: true })
  redirect_uris!: string[];

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  logo_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  tos_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  policy_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  software_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  software_version?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(320, { each: true })
  contacts?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  grant_types?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(5)
  @IsString({ each: true })
  response_types?: string[];

  @IsOptional()
  @IsIn(["client_secret_basic", "client_secret_post", "none"])
  token_endpoint_auth_method?: "client_secret_basic" | "client_secret_post" | "none";

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  scope?: string;
}

export class Obv3OAuthTokenRequestDto {
  @IsString()
  @MaxLength(64)
  grant_type!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  redirect_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  client_secret?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  code_verifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  refresh_token?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  scope?: string;
}

export class Obv3OAuthRevokeRequestDto {
  @IsString()
  @MinLength(1)
  @MaxLength(512)
  token!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  token_type_hint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  client_secret?: string;
}

export class Obv3AuthorizeDecisionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(256)
  client_id!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(2048)
  redirect_uri!: string;

  @IsString()
  @IsIn(["code"])
  response_type!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(1024)
  scope!: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(256)
  code_challenge?: string;

  @IsOptional()
  @IsString()
  @MaxLength(32)
  code_challenge_method?: string;

  @IsBoolean()
  approved!: boolean;
}

export class ListObv3HostCredentialsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100_000)
  offset?: number;

  @IsOptional()
  @IsISO8601({}, { message: "since must be a valid ISO-8601 timestamp." })
  since?: string;
}

export class DeriveSelectiveDisclosureDto {
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @Matches(RFC6901_POINTER_PATTERN, {
    each: true,
    message: "Each selectivePointers entry must be a valid RFC 6901 JSON Pointer.",
  })
  selectivePointers!: string[];
}
