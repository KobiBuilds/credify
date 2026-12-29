import { Transform } from "class-transformer";
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
} from "class-validator";
import { BRAND_HEX_COLOR_REGEX, LINKEDIN_ORG_ID_REGEX } from "@credify/helpers";
import { SLUG_REGEX } from "../organizations/create-org.dto.js";

const BCP47_LOCALE_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

function emptyStringToNull({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  return value;
}

export class UpdateWorkspaceDto {
  @IsOptional()
  @IsString({ message: "Workspace name must be a string." })
  @MinLength(1, { message: "Workspace name must not be empty." })
  @MaxLength(120, { message: "Workspace name must be at most 120 characters." })
  name?: string;

  @IsOptional()
  @IsString({ message: "Workspace slug must be a string." })
  @Matches(SLUG_REGEX, {
    message:
      "Slug must be 3 to 63 lowercase alphanumeric characters or hyphens, starting and ending with an alphanumeric character.",
  })
  slug?: string;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "displayName must be a string or null." })
  @MinLength(1, { message: "displayName must not be empty." })
  @MaxLength(120, { message: "displayName must be at most 120 characters." })
  displayName?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "logoUrl must be a string or null." })
  @MaxLength(2048, { message: "logoUrl must be at most 2048 characters." })
  logoUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "brandPrimaryColor must be a #RRGGBB hex string or null." })
  @Matches(BRAND_HEX_COLOR_REGEX, {
    message: "brandPrimaryColor must be a valid #RRGGBB hex color.",
  })
  brandPrimaryColor?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "faviconUrl must be a string or null." })
  @MaxLength(2048, { message: "faviconUrl must be at most 2048 characters." })
  faviconUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "issuerWebsiteUrl must be a string or null." })
  @MaxLength(2048, { message: "issuerWebsiteUrl must be at most 2048 characters." })
  issuerWebsiteUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsEmail({}, { message: "portalSupportEmail must be a valid email address or null." })
  @MaxLength(320, { message: "portalSupportEmail must be at most 320 characters." })
  portalSupportEmail?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "portalFooterText must be a string or null." })
  @MaxLength(280, { message: "portalFooterText must be at most 280 characters." })
  portalFooterText?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "linkedinOrganizationId must be a numeric string or null." })
  @Matches(LINKEDIN_ORG_ID_REGEX, {
    message: "linkedinOrganizationId must contain 1 to 20 digits.",
  })
  linkedinOrganizationId?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsString({ message: "defaultLocale must be a BCP-47 locale string or null." })
  @MaxLength(35, { message: "defaultLocale must be at most 35 characters." })
  @Matches(BCP47_LOCALE_REGEX, {
    message: "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US, ka).",
  })
  defaultLocale?: string | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsBoolean({ message: "searchEngineIndexing must be a boolean or null." })
  searchEngineIndexing?: boolean | null;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsInt({ message: "monthlyIssuedCap must be an integer or null." })
  @Min(0, { message: "monthlyIssuedCap must be at least 0." })
  monthlyIssuedCap?: number | null;
}
