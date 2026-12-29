import { IsIn, IsOptional, IsString, Matches, MaxLength } from "class-validator";
import type {
  AnalyticsClientDownloadFormat,
  AnalyticsEventType,
  AnalyticsShareChannel,
} from "@credify/helpers";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

const DATE_YYYY_MM_DD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export class RecordAnalyticsEventDto {
  @IsEntityId("crd")
  credentialId!: string;

  @IsIn(["VIEW", "CLAIM", "DOWNLOAD", "SHARE", "VERIFY", "CTA_CLICK"], {
    message:
      'eventType must be one of "VIEW", "CLAIM", "DOWNLOAD", "SHARE", "VERIFY", "CTA_CLICK".',
  })
  eventType!: AnalyticsEventType;

  @IsOptional()
  @IsString({ message: "format must be a string." })
  format?: AnalyticsClientDownloadFormat | string;

  @IsOptional()
  @IsIn(
    [
      "linkedin",
      "linkedin_profile",
      "linkedin_feed",
      "copy_link",
      "embed_badge",
      "x",
      "email",
      "apple_wallet",
      "google_wallet",
      "other",
    ],
    {
      message:
        'channel must be one of "linkedin", "linkedin_profile", "linkedin_feed", "copy_link", "embed_badge", "x", "email", "apple_wallet", "google_wallet", "other".',
    },
  )
  channel?: AnalyticsShareChannel;

  @IsOptional()
  @IsString({ message: "claimToken must be a string." })
  @MaxLength(256, { message: "claimToken must be at most 256 characters." })
  claimToken?: string;
}

export class AnalyticsDateRangeQueryDto {
  @IsOptional()
  @IsString()
  @Matches(DATE_YYYY_MM_DD_REGEX, { message: "from must be formatted as YYYY-MM-DD." })
  from?: string;

  @IsOptional()
  @IsString()
  @Matches(DATE_YYYY_MM_DD_REGEX, { message: "to must be formatted as YYYY-MM-DD." })
  to?: string;

  @IsOptional()
  @IsEntityId("ach")
  achievementId?: string;
}
