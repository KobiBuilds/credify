import { Type } from "class-transformer";
import {
  IsArray,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  Validate,
  ValidateNested,
} from "class-validator";
import type { CredentialStandardKey } from "@credify/helpers";
import {
  AchievementMetadataInputDto,
  AchievementSubjectMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "./obv3-rich.dto.js";

export class CredentialEvidenceItemDto {
  @IsOptional()
  @IsUrl(
    { protocols: ["http", "https"], require_protocol: true, require_tld: false },
    { message: "Evidence id must be a valid http:// or https:// URL." },
  )
  id?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  narrative?: string;
}

export class CreateCredentialDto {
  @IsOptional()
  @IsIn(["OBV3"], { message: 'standardType must be "OBV3".' })
  standardType?: CredentialStandardKey;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsEmail({}, { message: "recipientEmail must be a valid email address." })
  @MaxLength(320)
  recipientEmail!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  achievementName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  achievementDescription!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  achievementCriteriaNarrative?: string;

  @IsOptional()
  @IsUrl(
    { protocols: ["http", "https"], require_protocol: true, require_tld: false },
    { message: "achievementImageUrl must be a valid http:// or https:// URL." },
  )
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
  @IsISO8601({}, { message: "expiresAt must be a valid ISO-8601 timestamp." })
  expiresAt?: string;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, string | number | boolean>;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialEvidenceItemDto)
  evidence?: CredentialEvidenceItemDto[];
}
