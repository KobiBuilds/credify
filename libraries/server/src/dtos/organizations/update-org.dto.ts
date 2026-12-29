import {
  IsBoolean,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
} from "class-validator";
import { SLUG_REGEX } from "./create-org.dto.js";

const BCP47_LOCALE_REGEX = /^[a-zA-Z]{2,3}(-[a-zA-Z0-9]{2,8})*$/;

export class UpdateOrganizationDto {
  @IsOptional()
  @IsString({ message: "Organization name must be a string." })
  @MinLength(1, { message: "Organization name must not be empty." })
  @MaxLength(120, { message: "Organization name must be at most 120 characters." })
  name?: string;

  @IsOptional()
  @IsString({ message: "Organization slug must be a string." })
  @Matches(SLUG_REGEX, {
    message:
      "Slug must be 3 to 63 lowercase alphanumeric characters or hyphens, starting and ending with an alphanumeric character.",
  })
  slug?: string;

  @IsOptional()
  @IsUrl(
    { protocols: ["http", "https"], require_protocol: true, require_tld: false },
    { message: "logoUrl must be a valid http:// or https:// URL." },
  )
  logoUrl?: string;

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
