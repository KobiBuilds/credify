import { Type } from "class-transformer";
import {
  IsArray,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateNested,
} from "class-validator";
import type { TemplateFormatValue, TemplateOverlayElement } from "@credify/helpers";
import {
  AchievementMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "../credentials/obv3-rich.dto.js";

export const ALLOWED_TEMPLATE_FORMATS: readonly TemplateFormatValue[] = [
  "CERTIFICATE_A4_LANDSCAPE",
  "CERTIFICATE_LETTER_LANDSCAPE",
  "BADGE_SQUARE",
  "CUSTOM_SVG",
  "CUSTOM_PNG",
];

export class CreateTemplateDto {
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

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
  backgroundStorageKey?: string;

  @IsOptional()
  @IsArray()
  elements?: TemplateOverlayElement[];

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  defaultAchievementName!: string;

  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  defaultAchievementDescription!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  defaultCriteriaNarrative?: string;

  @IsOptional()
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto;
}
