import { Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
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
  ValidateNested,
} from "class-validator";
import type {
  CredentialCryptosuiteKey,
  TemplateFormatValue,
  TemplateOverlayElement,
} from "@credify/helpers";
import {
  AchievementMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "../credentials/obv3-rich.dto.js";
import { ALLOWED_TEMPLATE_FORMATS, RFC6901_POINTER_PATTERN } from "./create-template.dto.js";

export class UpdateTemplateDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @IsOptional()
  @IsIn(ALLOWED_TEMPLATE_FORMATS)
  format?: TemplateFormatValue;

  @IsOptional()
  @IsInt()
  @Min(256)
  @Max(4096)
  widthPx?: number;

  @IsOptional()
  @IsInt()
  @Min(256)
  @Max(4096)
  heightPx?: number;

  @IsOptional()
  @IsString()
  backgroundSvg?: string;

  @IsOptional()
  @IsString()
  backgroundPngBase64?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  backgroundStorageKey?: string | null;

  @IsOptional()
  @IsArray()
  elements?: TemplateOverlayElement[];

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  defaultAchievementName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  defaultAchievementDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  defaultCriteriaNarrative?: string | null;

  @IsOptional()
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto | null;

  @IsOptional()
  @IsIn(["eddsa-rdfc-2022", "ecdsa-sd-2023"])
  defaultCryptosuite?: CredentialCryptosuiteKey;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(30)
  @IsString({ each: true })
  @Matches(RFC6901_POINTER_PATTERN, {
    each: true,
    message: "Each defaultMandatoryPointers entry must be a valid RFC 6901 JSON Pointer.",
  })
  defaultMandatoryPointers?: string[] | null;
}
