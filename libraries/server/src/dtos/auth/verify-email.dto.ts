import { IsString, MaxLength, MinLength } from "class-validator";

export class VerifyEmailDto {
  @IsString({ message: "Verification token must be a string." })
  @MinLength(16, { message: "Verification token is invalid." })
  @MaxLength(256, { message: "Verification token is invalid." })
  token!: string;
}
