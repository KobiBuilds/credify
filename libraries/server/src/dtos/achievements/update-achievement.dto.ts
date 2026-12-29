import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import {
  ALL_CREDENTIAL_STATUS_MODES,
  ALL_CREDENTIAL_VISIBILITIES,
  BCP47_LOCALE_REGEX,
  type CredentialCryptosuiteKey,
  type CredentialStatusMode,
  type CredentialVisibility,
} from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";
import {
  AchievementMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "../credentials/obv3-rich.dto.js";
import { RFC6901_POINTER_PATTERN } from "./create-achievement.dto.js";

export class UpdateAchievementDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(4000)
  criteriaNarrative?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsEntityId("dsn")
  certificateDesignId?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsEntityId("dsn")
  badgeDesignId?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto | null;

  @IsOptional()
  @IsIn(["eddsa-rdfc-2022", "ecdsa-sd-2023"])
  defaultCryptosuite?: CredentialCryptosuiteKey;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Matches(RFC6901_POINTER_PATTERN, {
    each: true,
    message: "Each defaultMandatoryPointers entry must be a valid RFC 6901 JSON Pointer.",
  })
  defaultMandatoryPointers?: string[] | null;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_STATUS_MODES)
  defaultStatusMode?: CredentialStatusMode;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsInt()
  @Min(1)
  @Max(36500)
  defaultExpiresInDays?: number | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(200)
  emailSubjectTemplate?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(1000)
  emailIntroText?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(35)
  @Matches(BCP47_LOCALE_REGEX, {
    message: "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US, ka).",
  })
  defaultLocale?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsBoolean()
  searchEngineIndexing?: boolean | null;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_VISIBILITIES)
  defaultVisibility?: CredentialVisibility;

  @IsOptional()
  @IsBoolean()
  preventDuplicateRecipientEmail?: boolean;

  @IsOptional()
  @IsBoolean()
  isPublicCatalog?: boolean;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(512)
  enrollUrl?: string | null;
}
