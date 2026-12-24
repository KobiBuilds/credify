import { IsEmail, IsOptional, IsString, Length, MaxLength, MinLength } from "class-validator";

export class RegisterDto {
  @IsEmail({}, { message: "A valid email address is required." })
  email!: string;

  @IsString({ message: "Password must be a string." })
  @Length(8, 128, { message: "Password must be between 8 and 128 characters." })
  password!: string;

  @IsString({ message: "Name must be a string." })
  @MinLength(1, { message: "Name must not be empty." })
  @MaxLength(120, { message: "Name must be at most 120 characters." })
  name!: string;

  @IsOptional()
  @IsString({ message: "inviteToken must be a string." })
  inviteToken?: string;

  @IsOptional()
  @IsString({ message: "captchaToken must be a string." })
  @MaxLength(4096, { message: "captchaToken must be at most 4096 characters." })
  captchaToken?: string;
}
