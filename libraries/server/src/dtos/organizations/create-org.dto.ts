import { IsOptional, IsString, IsUrl, Matches, MaxLength, MinLength } from "class-validator";
import { BRAND_HEX_COLOR_REGEX, SLUG_REGEX } from "@credify/helpers";

export { SLUG_REGEX };

export class CreateOrganizationDto {
  @IsString({ message: "Organization name must be a string." })
  @MinLength(1, { message: "Organization name must not be empty." })
  @MaxLength(120, { message: "Organization name must be at most 120 characters." })
  name!: string;

  @IsString({ message: "Organization slug must be a string." })
  @Matches(SLUG_REGEX, {
    message:
      "Slug must be 3 to 63 lowercase alphanumeric characters or hyphens, starting and ending with an alphanumeric character.",
  })
  slug!: string;

  @IsOptional()
  @IsUrl(
    { protocols: ["http", "https"], require_protocol: true, require_tld: false },
    { message: "logoUrl must be a valid http:// or https:// URL." },
  )
  logoUrl?: string;

  @IsOptional()
  @IsString({ message: "brandPrimaryColor must be a string." })
  @Matches(BRAND_HEX_COLOR_REGEX, {
    message: "brandPrimaryColor must be a valid #RRGGBB hex color.",
  })
  brandPrimaryColor?: string;
}
