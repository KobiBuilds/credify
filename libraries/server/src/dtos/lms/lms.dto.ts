import { Type } from "class-transformer";
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";
import type { LmsIssuanceStatusValue, LmsProviderId } from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class CreateLmsRegistrationDto {
  @IsOptional()
  @IsIn(["lti-1.3"])
  provider?: LmsProviderId;

  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  issuer!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  clientId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  deploymentId?: string | null;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  authLoginUrl!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  authTokenUrl!: string;

  @IsString()
  @MinLength(8)
  @MaxLength(500)
  jwksUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  platformInstanceOrigin?: string | null;
}

export class UpdateLmsRegistrationDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  deploymentId?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  authLoginUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  authTokenUrl?: string;

  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(500)
  jwksUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  platformInstanceOrigin?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreateLmsCourseRuleDto {
  @IsEntityId("lms")
  registrationId!: string;

  @IsEntityId("ach")
  achievementId!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(255)
  contextId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contextTitle?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  resourceLinkId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  minimumScorePct?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  agsLineItemUrl?: string | null;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;
}

export class UpdateLmsCourseRuleDto {
  @IsOptional()
  @IsEntityId("ach")
  achievementId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  contextTitle?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  resourceLinkId?: string | null;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  minimumScorePct?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  agsLineItemUrl?: string | null;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CompleteLtiDeepLinkDto {
  @IsEntityId("ach")
  achievementId!: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  minimumScorePct?: number | null;

  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;
}

export class ListLmsEventsQueryDto {
  @IsOptional()
  @IsEntityId("lmr")
  ruleId?: string;

  @IsOptional()
  @IsIn(["PROCESSING", "ISSUED", "SKIPPED_SCORE", "FAILED"])
  status?: LmsIssuanceStatusValue;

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
}
