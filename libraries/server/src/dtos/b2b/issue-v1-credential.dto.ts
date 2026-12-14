import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
  Validate,
  ValidateNested,
} from "class-validator";
import type { CredentialEvidenceItem, CredentialStandardKey } from "@credify/helpers";
import {
  AchievementMetadataInputDto,
  AchievementSubjectMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "../credentials/obv3-rich.dto.js";

export class IssueV1CredentialDto {
  @IsOptional()
  @IsIn(["OBV3"])
  standardType?: CredentialStandardKey;

  @IsOptional()
  @IsUUID()
  templateId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsEmail()
  @MaxLength(320)
  recipientEmail!: string;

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
  @IsISO8601()
  issuedAt?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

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
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;
}
