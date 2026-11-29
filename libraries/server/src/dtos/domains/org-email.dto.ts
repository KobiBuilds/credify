import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from "class-validator";

export class UpsertOrgSmtpConfigDto {
  @IsString({ message: "smtpHost must be a string." })
  @MinLength(1, { message: "smtpHost is required." })
  @MaxLength(253, { message: "smtpHost must be at most 253 characters." })
  smtpHost!: string;

  @IsInt({ message: "smtpPort must be an integer." })
  @Min(1, { message: "smtpPort must be between 1 and 65535." })
  @Max(65535, { message: "smtpPort must be between 1 and 65535." })
  smtpPort!: number;

  @IsBoolean({ message: "smtpSecure must be a boolean." })
  smtpSecure!: boolean;

  @IsOptional()
  @IsString({ message: "smtpUsername must be a string." })
  @MaxLength(320, { message: "smtpUsername must be at most 320 characters." })
  smtpUsername?: string | null;

  @IsOptional()
  @IsString({ message: "smtpPassword must be a string." })
  @MaxLength(512, { message: "smtpPassword must be at most 512 characters." })
  smtpPassword?: string | null;

  @IsOptional()
  @IsBoolean({ message: "clearSmtpPassword must be a boolean." })
  clearSmtpPassword?: boolean;

  @IsString({ message: "fromName must be a string." })
  @MinLength(1, { message: "fromName is required." })
  @MaxLength(120, { message: "fromName must be at most 120 characters." })
  fromName!: string;

  @IsEmail({}, { message: "fromAddress must be a valid email address." })
  @MaxLength(320, { message: "fromAddress must be at most 320 characters." })
  fromAddress!: string;

  @IsOptional()
  @IsEmail({}, { message: "replyTo must be a valid email address." })
  @MaxLength(320, { message: "replyTo must be at most 320 characters." })
  replyTo?: string | null;
}

export class TestOrgSmtpDto {
  @IsEmail({}, { message: "testRecipientEmail must be a valid email address." })
  @MaxLength(320, { message: "testRecipientEmail must be at most 320 characters." })
  testRecipientEmail!: string;

  @IsOptional()
  @IsBoolean({ message: "activateOnSuccess must be a boolean." })
  activateOnSuccess?: boolean;
}

export class InitOrgSesDkimDto {
  @IsString({ message: "sesDomain must be a string." })
  @MinLength(3, { message: "sesDomain must be at least 3 characters." })
  @MaxLength(253, { message: "sesDomain must be at most 253 characters." })
  sesDomain!: string;

  @IsString({ message: "fromName must be a string." })
  @MinLength(1, { message: "fromName is required." })
  @MaxLength(120, { message: "fromName must be at most 120 characters." })
  fromName!: string;

  @IsEmail({}, { message: "fromAddress must be a valid email address." })
  @MaxLength(320, { message: "fromAddress must be at most 320 characters." })
  fromAddress!: string;

  @IsOptional()
  @IsEmail({}, { message: "replyTo must be a valid email address." })
  @MaxLength(320, { message: "replyTo must be at most 320 characters." })
  replyTo?: string | null;
}

export class RevertOrgEmailDto {
  @IsOptional()
  @IsBoolean({ message: "clearSavedConfig must be a boolean." })
  clearSavedConfig?: boolean;
}
