import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

function emptyStringToNull({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  return value;
}

export class RequestLearnerMagicLinkDto {
  @IsEmail({}, { message: "email must be a valid email address." })
  @MaxLength(320, { message: "email must be at most 320 characters." })
  email!: string;

  @IsOptional()
  @IsEntityId("crd")
  credentialId?: string;

  @IsOptional()
  @IsString({ message: "oauthClientId must be a string." })
  @MaxLength(256, { message: "oauthClientId must be at most 256 characters." })
  oauthClientId?: string;

  @IsOptional()
  @IsString({ message: "returnTo must be a string." })
  @MaxLength(2048, { message: "returnTo must be at most 2048 characters." })
  returnTo?: string;

  @IsOptional()
  @IsString({ message: "captchaToken must be a string." })
  @MaxLength(4096, { message: "captchaToken must be at most 4096 characters." })
  captchaToken?: string;
}

export class VerifyLearnerMagicLinkDto {
  @IsString({ message: "token is required." })
  @MinLength(16, { message: "token is invalid." })
  @MaxLength(256, { message: "token is invalid." })
  token!: string;
}

export class UpdateLearnerProfileDto {
  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "username must be a string or null." })
  @MaxLength(63, { message: "username must be at most 63 characters." })
  username?: string | null;

  @IsOptional()
  @IsString({ message: "displayName must be a string." })
  @MinLength(1, { message: "displayName must not be empty." })
  @MaxLength(120, { message: "displayName must be at most 120 characters." })
  displayName?: string;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "headline must be a string or null." })
  @MaxLength(160, { message: "headline must be at most 160 characters." })
  headline?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "bio must be a string or null." })
  @MaxLength(500, { message: "bio must be at most 500 characters." })
  bio?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "avatarUrl must be a string or null." })
  @MaxLength(2048, { message: "avatarUrl must be at most 2048 characters." })
  avatarUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "linkedinUrl must be a string or null." })
  @MaxLength(2048, { message: "linkedinUrl must be at most 2048 characters." })
  linkedinUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "websiteUrl must be a string or null." })
  @MaxLength(2048, { message: "websiteUrl must be at most 2048 characters." })
  websiteUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "learnerDid must be a string or null." })
  @MaxLength(512, { message: "learnerDid must be at most 512 characters." })
  learnerDid?: string | null;

  @IsOptional()
  @IsBoolean({ message: "isPublic must be a boolean." })
  isPublic?: boolean;
}

export class SetLearnerCredentialVisibilityDto {
  @IsBoolean({ message: "isVisible must be a boolean." })
  isVisible!: boolean;

  @IsOptional()
  @IsInt({ message: "sortOrder must be an integer." })
  @Min(0, { message: "sortOrder must be at least 0." })
  @Max(10000, { message: "sortOrder must be at most 10000." })
  sortOrder?: number;
}
