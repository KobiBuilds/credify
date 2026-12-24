import { IsIn, IsOptional, IsString, Matches, MaxLength, MinLength } from "class-validator";
import {
  ALL_DESIGN_STARTER_KEYS,
  BRAND_HEX_COLOR_REGEX,
  type DesignStarterKey,
} from "@credify/helpers";

export class PlaygroundPreviewDto {
  @IsString({ message: "starterKey must be a string." })
  @IsIn([...ALL_DESIGN_STARTER_KEYS], {
    message: "starterKey must be a supported built-in starter key.",
  })
  starterKey!: DesignStarterKey;

  @IsOptional()
  @IsString({ message: "accentColorHex must be a string." })
  @Matches(BRAND_HEX_COLOR_REGEX, {
    message: "accentColorHex must be a valid #RRGGBB hex color.",
  })
  accentColorHex?: string;

  @IsString({ message: "issuerName must be a string." })
  @MinLength(1, { message: "issuerName must not be empty." })
  @MaxLength(80, { message: "issuerName must be at most 80 characters." })
  issuerName!: string;

  @IsString({ message: "achievementName must be a string." })
  @MinLength(1, { message: "achievementName must not be empty." })
  @MaxLength(100, { message: "achievementName must be at most 100 characters." })
  achievementName!: string;

  @IsOptional()
  @IsString({ message: "achievementDescription must be a string." })
  @MaxLength(240, { message: "achievementDescription must be at most 240 characters." })
  achievementDescription?: string;

  @IsString({ message: "recipientName must be a string." })
  @MinLength(1, { message: "recipientName must not be empty." })
  @MaxLength(80, { message: "recipientName must be at most 80 characters." })
  recipientName!: string;
}
