import {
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
  ValidateIf,
} from "class-validator";
import {
  ALL_DESIGN_PRESETS,
  ALL_DESIGN_STARTER_KEYS,
  ALL_DESIGN_TINT_MODES,
  BRAND_HEX_COLOR_REGEX,
  type DesignOverlayElement,
  type DesignPresetValue,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/helpers";

/**
 * Note: `kind` is intentionally omitted (immutable after creation; rejected by forbidNonWhitelisted).
 */
export class UpdateDesignDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @IsOptional()
  @IsIn(ALL_DESIGN_PRESETS)
  preset?: DesignPresetValue;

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
  @IsBoolean()
  transparentBg?: boolean;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsIn(ALL_DESIGN_STARTER_KEYS)
  starterKey?: DesignStarterKey | null;

  @IsOptional()
  @IsIn(ALL_DESIGN_TINT_MODES)
  tintMode?: DesignTintModeValue;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @Matches(BRAND_HEX_COLOR_REGEX, {
    message: "accentColorHex must be a valid #RRGGBB hex color.",
  })
  accentColorHex?: string | null;

  @IsOptional()
  @IsString()
  backgroundSvg?: string;

  @IsOptional()
  @IsString()
  backgroundPngBase64?: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(512)
  backgroundStorageKey?: string | null;

  @IsOptional()
  @IsArray()
  elements?: DesignOverlayElement[];
}
