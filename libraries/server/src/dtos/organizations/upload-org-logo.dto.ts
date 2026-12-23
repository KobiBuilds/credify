import { IsOptional, IsString } from "class-validator";

export class UploadOrgLogoDto {
  @IsOptional()
  @IsString({ message: "pngBase64 must be a base64-encoded PNG string." })
  pngBase64?: string;

  @IsOptional()
  @IsString({ message: "svg must be an SVG XML string." })
  svg?: string;
}
