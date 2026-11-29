import {
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  IsUUID,
  MaxLength,
  MinLength,
} from "class-validator";
import type { CredentialEvidenceItem, CredentialStandardKey } from "@credify/helpers";

export class IssueV1CredentialDto {
  @IsOptional()
  @IsIn(["OBV3"])
  standardType?: CredentialStandardKey;

  @IsOptional()
  @IsUUID()
  templateId?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName!: string;

  @IsEmail()
  @MaxLength(320)
  recipientEmail!: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  achievementName?: string;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  achievementDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  achievementCriteriaNarrative?: string;

  @IsOptional()
  @IsUrl({ require_protocol: true })
  @MaxLength(2048)
  achievementImageUrl?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, string | number | boolean>;

  @IsOptional()
  @IsArray()
  evidence?: CredentialEvidenceItem[];

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsBoolean()
  sendRecipientEmail?: boolean;
}
