import { IsArray, IsNotEmpty, IsOptional, IsString, MaxLength } from "class-validator";

export class RegisterAppleWalletDeviceDto {
  @IsString({ message: "pushToken must be a string." })
  @IsNotEmpty({ message: "pushToken is required." })
  @MaxLength(512, { message: "pushToken must be at most 512 characters." })
  pushToken!: string;
}

export class AppleWalletLogDto {
  @IsOptional()
  @IsArray({ message: "logs must be an array of strings." })
  @IsString({ each: true, message: "Each log entry must be a string." })
  @MaxLength(1000, { each: true, message: "Each log entry must be at most 1000 characters." })
  logs?: string[];
}
