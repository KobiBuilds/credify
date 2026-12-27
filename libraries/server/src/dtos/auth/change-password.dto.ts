import { IsOptional, IsString, Length, MaxLength } from "class-validator";

export class ChangePasswordDto {
  @IsOptional()
  @IsString()
  @MaxLength(256)
  currentPassword?: string;

  @IsString()
  @Length(8, 128)
  newPassword!: string;
}
