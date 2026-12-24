import { IsEmail, IsOptional, IsString, MaxLength } from "class-validator";

export class ForgotPasswordDto {
  @IsEmail({}, { message: "A valid email address is required." })
  email!: string;

  @IsOptional()
  @IsString({ message: "captchaToken must be a string." })
  @MaxLength(4096, { message: "captchaToken must be at most 4096 characters." })
  captchaToken?: string;
}
