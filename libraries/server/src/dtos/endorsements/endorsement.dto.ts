import { Type } from "class-transformer";
import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from "class-validator";

export const MAX_ATTACHED_ENDORSEMENT_BYTES = 32_768; // 32 KB

export function isValidEndorsedTargetUri(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith("did:")) {
    return /^did:[a-z0-9]+:[^\s]+$/i.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:" && parsed.hostname.length > 0) {
      return true;
    }
    if (
      parsed.protocol === "http:" &&
      process.env.ALLOW_HTTP_DID_WEB?.trim() === "true" &&
      (parsed.hostname === "localhost" ||
        parsed.hostname === "127.0.0.1" ||
        parsed.hostname === "[::1]" ||
        parsed.hostname === "::1")
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

@ValidatorConstraint({ name: "isEndorsedTargetUri", async: false })
export class IsEndorsedTargetUriConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isValidEndorsedTargetUri(value);
  }
  defaultMessage(): string {
    return "endorsedTargetId must be a valid https:// or did: URI.";
  }
}

@ValidatorConstraint({ name: "isEndorsementPayload", async: false })
export class IsEndorsementPayloadConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value === "string") {
      const trimmed = value.trim();
      return (
        trimmed.length > 0 && Buffer.byteLength(trimmed, "utf8") <= MAX_ATTACHED_ENDORSEMENT_BYTES
      );
    }
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      try {
        return Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_ATTACHED_ENDORSEMENT_BYTES;
      } catch {
        return false;
      }
    }
    return false;
  }
  defaultMessage(): string {
    return `endorsement must be a signed EndorsementCredential JSON object or Compact JWS string (<= ${MAX_ATTACHED_ENDORSEMENT_BYTES} bytes).`;
  }
}

export class CreateEndorsementDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @MaxLength(2048)
  @Validate(IsEndorsedTargetUriConstraint)
  endorsedTargetId!: string;

  @IsIn(["PROFILE", "ACHIEVEMENT", "CREDENTIAL"])
  endorsedTargetType!: "PROFILE" | "ACHIEVEMENT" | "CREDENTIAL";

  @IsOptional()
  @IsString()
  @MaxLength(2000)
  endorsementComment?: string;

  @IsOptional()
  @IsISO8601()
  expiresAt?: string;

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;

  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  externalId?: string;
}

export class AttachEndorsementDto {
  @IsDefined({ message: "endorsement is required." })
  @Validate(IsEndorsementPayloadConstraint)
  endorsement!: Record<string, unknown> | string;
}

export class ListEndorsementsQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @IsOptional()
  @IsIn(["ACTIVE", "REVOKED", "EXPIRED"])
  status?: "ACTIVE" | "REVOKED" | "EXPIRED";

  @IsOptional()
  @IsIn(["true", "false"])
  isTest?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(200)
  q?: string;
}
