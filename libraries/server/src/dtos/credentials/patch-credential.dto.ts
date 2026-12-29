import { Type } from "class-transformer";
import {
  IsArray,
  IsEmail,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  MinLength,
  Validate,
  ValidateNested,
} from "class-validator";
import {
  ALL_CREDENTIAL_VISIBILITIES,
  type CredentialVisibility,
  type ReRenderDesignSource,
} from "@credify/helpers";
import { CredentialEvidenceItemDto } from "./create-credential.dto.js";
import {
  AchievementMetadataInputDto,
  AchievementSubjectMetadataInputDto,
  IsObv3AchievementTypeConstraint,
} from "./obv3-rich.dto.js";

export class PatchCredentialDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  recipientName?: string;

  @IsOptional()
  @IsEmail({}, { message: "recipientEmail must be a valid email address." })
  @MaxLength(320)
  recipientEmail?: string;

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
  achievementCriteriaNarrative?: string | null;

  @IsOptional()
  @IsUrl(
    { protocols: ["http", "https"], require_protocol: true, require_tld: false },
    { message: "achievementImageUrl must be a valid http:// or https:// URL." },
  )
  achievementImageUrl?: string | null;

  @IsOptional()
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto | null;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementSubjectMetadataInputDto)
  subjectMetadata?: AchievementSubjectMetadataInputDto | null;

  @IsOptional()
  @IsISO8601({}, { message: "validFrom must be a valid ISO-8601 timestamp." })
  validFrom?: string;

  @IsOptional()
  @IsISO8601({}, { message: "expiresAt must be a valid ISO-8601 timestamp." })
  expiresAt?: string | null;

  @IsOptional()
  @IsObject()
  customFields?: Record<string, string | number | boolean> | null;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CredentialEvidenceItemDto)
  evidence?: CredentialEvidenceItemDto[] | null;

  @IsOptional()
  @IsIn(ALL_CREDENTIAL_VISIBILITIES, {
    message: 'visibility must be "PUBLIC", "UNLISTED_NOINDEX", or "OWNER_OTP_ONLY".',
  })
  visibility?: CredentialVisibility;

  @IsOptional()
  @IsIn(["snapshot", "live"], {
    message: 'reRenderDesignSource must be either "snapshot" or "live".',
  })
  reRenderDesignSource?: ReRenderDesignSource;
}
