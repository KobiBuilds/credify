import { Type } from "class-transformer";
import {
  ArrayMaxSize,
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
  type CredentialStandardKey,
  type CredentialStatusMode,
  type CredentialVisibility,
} from "@credify/helpers";
import { RFC6901_POINTER_PATTERN } from "../achievements/create-achievement.dto.js";
import { IsEntityId } from "../common/is-entity-id.decorator.js";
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

  @IsOptional()
  @IsIn(["eddsa-rdfc-2022", "ecdsa-sd-2023"], {
    message: 'cryptosuite must be "eddsa-rdfc-2022" or "ecdsa-sd-2023".',
  })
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
  @IsEntityId("ach")
  achievementId?: string;

  @IsOptional()
  @IsEntityId("dsn")
  certificateDesignId?: string;

  @IsOptional()
  @IsEntityId("dsn")
  badgeDesignId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsEmail({}, { message: "recipientEmail must be a valid email address." })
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
  @IsIn(ALL_CREDENTIAL_STATUS_MODES, {
    message:
      'statusMode must be "REVOCATION_ONLY", "SUSPENSION_ONLY", or "REVOCATION_AND_SUSPENSION".',
  })
  statusMode?: CredentialStatusMode;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_VISIBILITIES, {
    message: 'visibility must be "PUBLIC", "UNLISTED_NOINDEX", or "OWNER_OTP_ONLY".',
  })
  visibility?: CredentialVisibility;

  @IsOptional()
  @IsISO8601({}, { message: "validFrom must be a valid ISO-8601 timestamp." })
  validFrom?: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsISO8601({}, { message: "expiresAt must be a valid ISO-8601 timestamp." })
  expiresAt?: string | null;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  externalId?: string;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, string | number | boolean>;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialEvidenceItemDto)
  evidence?: CredentialEvidenceItemDto[];
}
