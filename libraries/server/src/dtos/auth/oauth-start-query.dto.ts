import { IsOptional, IsString } from "class-validator";

export class OAuthStartQueryDto {
  @IsOptional()
  @IsString({ message: "inviteToken must be a string." })
  inviteToken?: string;

  @IsOptional()
  @IsString({ message: "returnTo must be a string." })
  returnTo?: string;
}
