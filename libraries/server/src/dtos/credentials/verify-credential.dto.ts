import {
  IsBoolean,
  IsDefined,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Validate,
  ValidatorConstraint,
  type ValidatorConstraintInterface,
} from "class-validator";
import { MAX_VC_JWT_BYTES } from "../../providers/credentials/vc-jwt.util.js";

@ValidatorConstraint({ name: "isCredentialPayload", async: false })
export class IsCredentialPayloadConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value === "string") {
      const trimmed = value.trim();
      return trimmed.length > 0 && Buffer.byteLength(trimmed, "utf8") <= MAX_VC_JWT_BYTES;
    }
    return typeof value === "object" && value !== null && !Array.isArray(value);
  }

  defaultMessage(): string {
    return `credential must be a JSON object or a non-empty Compact JWS string (<= ${MAX_VC_JWT_BYTES} bytes).`;
  }
}

export class VerifyCredentialDto {
  @IsDefined({ message: "credential is required." })
  @Validate(IsCredentialPayloadConstraint)
  credential!: Record<string, unknown> | string;

  @IsOptional()
  @IsBoolean()
  skipRefresh?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(320)
  recipientIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  recipientIdentifierType?: string;
}

export class VerifyFileBodyDto {
  @IsOptional()
  @IsIn(["true", "false"])
  skipRefresh?: "true" | "false";

  @IsOptional()
  @IsString()
  @MaxLength(320)
  recipientIdentifier?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  recipientIdentifierType?: string;
}
