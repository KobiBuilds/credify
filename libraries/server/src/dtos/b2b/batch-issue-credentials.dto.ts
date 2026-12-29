import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  Validate,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import {
  ALL_CREDENTIAL_STATUS_MODES,
  ALL_CREDENTIAL_VISIBILITIES,
  type CredentialCryptosuiteKey,
  type CredentialEvidenceItem,
  type CredentialStatusMode,
  type CredentialVisibility,
} from "@credify/helpers";
import { RFC6901_POINTER_PATTERN } from "../achievements/create-achievement.dto.js";
import { IsEntityId } from "../common/is-entity-id.decorator.js";
import {
  AchievementMetadataInputDto,
  AchievementSubjectMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "../credentials/obv3-rich.dto.js";

export class BatchCredentialItemDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsEmail()
  @MaxLength(320)
  recipientEmail!: string;

  @IsOptional()
  @IsIn(["eddsa-rdfc-2022", "ecdsa-sd-2023"])
  cryptosuite?: CredentialCryptosuiteKey;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Matches(RFC6901_POINTER_PATTERN, {
    each: true,
    message: "Each mandatoryPointers entry must be a valid RFC 6901 JSON Pointer.",
  })
  mandatoryPointers?: string[];

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  achievementName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  achievementDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  achievementCriteriaNarrative?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(2048)
  achievementImageUrl?: string;

  @IsOptional()
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementSubjectMetadataInputDto)
  subjectMetadata?: AchievementSubjectMetadataInputDto;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_STATUS_MODES)
  statusMode?: CredentialStatusMode;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_VISIBILITIES)
  visibility?: CredentialVisibility;

  @IsOptional()
  @IsISO8601()
  issuedAt?: string;

  @IsOptional()
  @IsISO8601()
  validFrom?: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsISO8601()
  expiresAt?: string | null;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  externalId?: string;

  @IsOptional()
  @IsISO8601()
  revokedAt?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  revocationReason?: string;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, string | number | boolean>;

  @IsOptional()
  @IsArray()
  evidence?: CredentialEvidenceItem[];

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;
}

export class BatchIssueCredentialsDto {
  @IsOptional()
  @IsEntityId("ach")
  achievementId?: string;

  @IsOptional()
  @IsEntityId("dsn")
  certificateDesignId?: string;

  @IsOptional()
  @IsEntityId("dsn")
  badgeDesignId?: string;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(500)
  @ValidateNested({ each: true })
  @Type(() => BatchCredentialItemDto)
  items!: BatchCredentialItemDto[];
}
