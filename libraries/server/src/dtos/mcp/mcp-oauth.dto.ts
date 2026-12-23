import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import {
  ALL_API_KEY_SCOPES,
  type ApiKeyModeValue,
  type ApiKeyScope,
  type McpTokenEndpointAuthMethod,
} from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class RegisterMcpOAuthClientDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  client_name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  client_uri?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  logo_uri?: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  @IsString({ each: true })
  redirect_uris!: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  grant_types?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  response_types?: string[];

  @IsOptional()
  @IsIn(["none", "client_secret_post", "client_secret_basic"])
  token_endpoint_auth_method?: McpTokenEndpointAuthMethod;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  scope?: string;
}

export class AuthorizeDecisionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(128)
  clientId!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2048)
  redirectUri!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  state?: string;

  @IsString()
  @Matches(/^[A-Za-z0-9_-]{43,128}$/, {
    message: "codeChallenge must be a valid RFC 7636 BASE64URL string (43–128 chars).",
  })
  codeChallenge!: string;

  @IsIn(["S256"])
  codeChallengeMethod!: "S256";

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  resource?: string;

  @IsIn(["approve", "deny"])
  decision!: "approve" | "deny";

  @IsOptional()
  @IsEntityId("org")
  organizationId?: string;

  @IsOptional()
  @IsEntityId("ws")
  workspaceId?: string;

  @IsOptional()
  @IsIn(["TEST", "LIVE"])
  mode?: ApiKeyModeValue;

  @IsOptional()
  @IsArray()
  @IsIn([...ALL_API_KEY_SCOPES], { each: true })
  scopes?: ApiKeyScope[];
}

export class OAuthTokenRequestDto {
  @IsString()
  @IsNotEmpty()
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
  @MaxLength(128)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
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
  @MaxLength(2048)
  resource?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1024)
  scope?: string;
}

export class OAuthRevokeRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(512)
  token!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  token_type_hint?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  client_id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  client_secret?: string;
}
