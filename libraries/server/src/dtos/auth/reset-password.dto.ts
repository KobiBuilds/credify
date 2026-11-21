import { IsNotEmpty, IsString, Length } from "class-validator";

export class ResetPasswordDto {
  @IsString({ message: "Reset token must be a string." })
  @IsNotEmpty({ message: "Reset token is required." })
  token!: string;

  @IsString({ message: "newPassword must be a string." })
  @Length(8, 128, { message: "newPassword must be between 8 and 128 characters." })
  newPassword!: string;
}
