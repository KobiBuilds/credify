import { IsIn, IsNotEmpty, IsString, MaxLength } from "class-validator";
import { ALLOWED_AVATAR_MIME_TYPES, type AllowedAvatarMimeType } from "@credify/helpers";

export class UploadAvatarDto {
  @IsIn(ALLOWED_AVATAR_MIME_TYPES)
  mimeType!: AllowedAvatarMimeType;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4_000_000)
  imageBase64!: string;
}
