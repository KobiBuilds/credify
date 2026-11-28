import {
  ArrayMinSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  ALL_API_KEY_SCOPES,
  SUPPORTED_CREDIFY_API_VERSIONS,
  type ApiKeyModeValue,
  type ApiKeyScope,
} from "@credify/helpers";

export class CreateApiKeyDto {
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsOptional()
  @IsIn(["LIVE", "TEST"])
  mode?: ApiKeyModeValue;

  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ALL_API_KEY_SCOPES, { each: true })
  scopes!: ApiKeyScope[];

  @IsOptional()
  @IsIn(SUPPORTED_CREDIFY_API_VERSIONS)
  apiVersion?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;
}
