import { Transform } from "class-transformer";
import { IsBoolean, IsEmail, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { BCP47_LOCALE_REGEX, BRAND_HEX_COLOR_REGEX, LINKEDIN_ORG_ID_REGEX } from "@credify/helpers";

function emptyStringToNull({ value }: { value: unknown }): unknown {
  if (typeof value === "string" && value.trim() === "") {
    return null;
  }
  return value;
}

export class UpdateOrgBrandingDto {
  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "logoUrl must be a string or null." })
  @MaxLength(2048, { message: "logoUrl must be at most 2048 characters." })
  logoUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "brandPrimaryColor must be a #RRGGBB hex string or null." })
  @Matches(BRAND_HEX_COLOR_REGEX, {
    message: "brandPrimaryColor must be a valid #RRGGBB hex color.",
  })
  brandPrimaryColor?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "faviconUrl must be a string or null." })
  @MaxLength(2048, { message: "faviconUrl must be at most 2048 characters." })
  faviconUrl?: string | null;

  @IsOptional()
  @IsBoolean({ message: "hideCredifyBranding must be a boolean." })
  hideCredifyBranding?: boolean;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "issuerWebsiteUrl must be a string or null." })
  @MaxLength(2048, { message: "issuerWebsiteUrl must be at most 2048 characters." })
  issuerWebsiteUrl?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsEmail({}, { message: "portalSupportEmail must be a valid email address or null." })
  @MaxLength(320, { message: "portalSupportEmail must be at most 320 characters." })
  portalSupportEmail?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "portalFooterText must be a string or null." })
  @MaxLength(280, { message: "portalFooterText must be at most 280 characters." })
  portalFooterText?: string | null;

  @IsOptional()
  @Transform(emptyStringToNull)
  @IsString({ message: "linkedinOrganizationId must be a numeric string or null." })
  @Matches(LINKEDIN_ORG_ID_REGEX, {
    message: "linkedinOrganizationId must contain 1 to 20 digits.",
  })
  linkedinOrganizationId?: string | null;

  @IsOptional()
  @IsString({ message: "defaultLocale must be a BCP-47 locale string." })
  @MaxLength(35, { message: "defaultLocale must be at most 35 characters." })
  @Matches(BCP47_LOCALE_REGEX, {
    message: "defaultLocale must be a valid BCP-47 locale tag (e.g. en, en-US, ka).",
  })
  defaultLocale?: string;

  @IsOptional()
  @IsBoolean({ message: "searchEngineIndexing must be a boolean." })
  searchEngineIndexing?: boolean;
}
