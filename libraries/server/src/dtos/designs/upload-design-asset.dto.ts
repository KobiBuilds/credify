import { IsIn, IsOptional, IsString, MaxLength, MinLength } from "class-validator";

export const ALLOWED_DESIGN_ASSET_MIMES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/svg+xml",
] as const;

export type DesignAssetMimeType = (typeof ALLOWED_DESIGN_ASSET_MIMES)[number];

export class UploadDesignAssetDto {
  @IsOptional()
  @IsString()
  @MaxLength(200)
  fileName?: string;

  @IsString()
  @IsIn(ALLOWED_DESIGN_ASSET_MIMES, {
    message: 'mimeType must be one of "image/png", "image/jpeg", "image/webp", or "image/svg+xml".',
  })
  mimeType!: DesignAssetMimeType;

  @IsString()
  @MinLength(1)
  @MaxLength(4_500_000)
  dataBase64!: string;
}
