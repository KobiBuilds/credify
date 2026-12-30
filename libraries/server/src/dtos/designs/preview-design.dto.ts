import { Type } from "class-transformer";
import {
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from "class-validator";
import {
  ALL_DESIGN_STARTER_KEYS,
  ALL_DESIGN_TINT_MODES,
  BRAND_HEX_COLOR_REGEX,
  type DesignOverlayElement,
  type DesignStarterKey,
  type DesignTintModeValue,
} from "@credify/helpers";

export class PreviewDesignDraftDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(160)
  name?: string;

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
  @IsArray()
  elements?: DesignOverlayElement[];
}

export class PreviewDesignDto {
  @IsOptional()
  @IsObject()
  sampleData?: {
    recipientName?: string;
    achievementName?: string;
    achievementDescription?: string;
    issuerName?: string;
    publicCode?: string;
    issuedAt?: string;
    validFrom?: string;
    expiresAt?: string;
    customFields?: Record<string, string | number | boolean>;
  };

  @IsOptional()
  @IsIn(["png", "svg", "pdf"])
  format?: "png" | "svg" | "pdf";

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @ValidateNested()
  @Type(() => PreviewDesignDraftDto)
  draft?: PreviewDesignDraftDto;
}
