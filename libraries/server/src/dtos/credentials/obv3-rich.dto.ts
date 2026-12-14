import { BadRequestException } from "@nestjs/common";
import { plainToInstance, Type } from "class-transformer";
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsNumber,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateNested,
  validateSync,
  ValidatorConstraint,
  type ValidationError,
  type ValidatorConstraintInterface,
} from "class-validator";
import {
  OBV3_ACHIEVEMENT_TYPES,
  OBV3_ALIGNMENT_TARGET_TYPES,
  OBV3_EXT_VOCAB_REGEX,
  OBV3_IN_LANGUAGE_REGEX,
  OBV3_RESULT_STATUS_TYPES,
  OBV3_RESULT_TYPES,
  type AchievementMetadataDto,
  type AchievementSubjectMetadataDto,
} from "@credify/helpers";

const ACHIEVEMENT_TYPE_SET = new Set<string>(OBV3_ACHIEVEMENT_TYPES);
const ALIGNMENT_TARGET_TYPE_SET = new Set<string>(OBV3_ALIGNMENT_TARGET_TYPES);
const RESULT_TYPE_SET = new Set<string>(OBV3_RESULT_TYPES);

export function isStrictHttpsUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.hostname.length > 0;
  } catch {
    return false;
  }
}

export function isObv3Uri(value: unknown, allowUrnUuid = true): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith("did:")) {
    return /^did:[a-z0-9]+:[^\s]+$/i.test(trimmed);
  }
  if (allowUrnUuid && trimmed.startsWith("urn:uuid:")) {
    return /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
  }
  return isStrictHttpsUrl(trimmed);
}

@ValidatorConstraint({ name: "isStrictHttpsUrl", async: false })
export class IsStrictHttpsUrlConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isStrictHttpsUrl(value);
  }
  defaultMessage(): string {
    return "URL must be a valid https:// URL.";
  }
}

@ValidatorConstraint({ name: "isObv3Uri", async: false })
export class IsObv3UriConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isObv3Uri(value, true);
  }
  defaultMessage(): string {
    return "URI must use https://, did:, or urn:uuid:.";
  }
}

@ValidatorConstraint({ name: "isRecipientDidUri", async: false })
export class IsRecipientDidUriConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return isObv3Uri(value, false);
  }
  defaultMessage(): string {
    return "recipientDid must be a valid https:// or did: URI.";
  }
}

@ValidatorConstraint({ name: "isObv3AchievementType", async: false })
export class IsObv3AchievementTypeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    return ACHIEVEMENT_TYPE_SET.has(value) || OBV3_EXT_VOCAB_REGEX.test(value);
  }
  defaultMessage(): string {
    return "achievementType must be a standard OB 3.0 AchievementType or ext:<extension>.";
  }
}

@ValidatorConstraint({ name: "isObv3AlignmentTargetType", async: false })
export class IsObv3AlignmentTargetTypeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    return ALIGNMENT_TARGET_TYPE_SET.has(value) || OBV3_EXT_VOCAB_REGEX.test(value);
  }
  defaultMessage(): string {
    return "targetType must be a standard OB 3.0 AlignmentTargetType or ext:<extension>.";
  }
}

@ValidatorConstraint({ name: "isObv3ResultType", async: false })
export class IsObv3ResultTypeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    if (typeof value !== "string") return false;
    return RESULT_TYPE_SET.has(value) || OBV3_EXT_VOCAB_REGEX.test(value);
  }
  defaultMessage(): string {
    return "resultType must be a standard OB 3.0 ResultType or ext:<extension>.";
  }
}

export class Obv3AlignmentInputDto {
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  targetName!: string;

  @IsString()
  @MaxLength(2048)
  @Validate(IsStrictHttpsUrlConstraint)
  targetUrl!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  targetCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  targetDescription?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  targetFramework?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  @Validate(IsObv3AlignmentTargetTypeConstraint)
  targetType?: string;
}

export class Obv3ResultDescriptionInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsObv3UriConstraint)
  id?: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  name!: string;

  @IsString()
  @MaxLength(100)
  @Validate(IsObv3ResultTypeConstraint)
  resultType!: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  valueMin?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  valueMax?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  requiredValue?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsObv3UriConstraint)
  requiredLevel?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  allowedValue?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => Obv3AlignmentInputDto)
  alignment?: Obv3AlignmentInputDto[];
}

export class Obv3ResultInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(100)
  value?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsObv3UriConstraint)
  achievedLevel?: string;

  @IsOptional()
  @IsIn(OBV3_RESULT_STATUS_TYPES)
  status?: (typeof OBV3_RESULT_STATUS_TYPES)[number];

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsObv3UriConstraint)
  resultDescription?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => Obv3AlignmentInputDto)
  alignment?: Obv3AlignmentInputDto[];
}

export class AchievementMetadataInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsStrictHttpsUrlConstraint)
  criteriaUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(2048)
  @Validate(IsStrictHttpsUrlConstraint)
  externalAchievementId?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10000)
  creditsAvailable?: number;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  humanCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  fieldOfStudy?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  specialization?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @IsString({ each: true })
  @MaxLength(100, { each: true })
  tag?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(64)
  version?: string;

  @IsOptional()
  @IsString()
  @Matches(OBV3_IN_LANGUAGE_REGEX, {
    message: "inLanguage must be a valid BCP-47 language tag (e.g. en, en-US, ka-GE).",
  })
  inLanguage?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => Obv3AlignmentInputDto)
  alignment?: Obv3AlignmentInputDto[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => Obv3ResultDescriptionInputDto)
  resultDescription?: Obv3ResultDescriptionInputDto[];
}

export class AchievementSubjectMetadataInputDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  @Validate(IsRecipientDidUriConstraint)
  recipientDid?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10000)
  creditsEarned?: number;

  @IsOptional()
  @IsISO8601()
  activityStartDate?: string;

  @IsOptional()
  @IsISO8601()
  activityEndDate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(128)
  licenseNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  role?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  term?: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  narrative?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(25)
  @ValidateNested({ each: true })
  @Type(() => Obv3ResultInputDto)
  result?: Obv3ResultInputDto[];
}

class Obv3RichEnvelopeValidationDto {
  @IsOptional()
  @IsString()
  @Validate(IsObv3AchievementTypeConstraint)
  achievementType?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementMetadataInputDto)
  achievementMetadata?: AchievementMetadataInputDto;

  @IsOptional()
  @ValidateNested()
  @Type(() => AchievementSubjectMetadataInputDto)
  subjectMetadata?: AchievementSubjectMetadataInputDto;
}

function collectValidationMessages(errors: ValidationError[], prefix = ""): string[] {
  const out: string[] = [];
  for (const err of errors) {
    const path = prefix ? `${prefix}.${err.property}` : err.property;
    if (err.constraints) {
      for (const msg of Object.values(err.constraints)) {
        out.push(`${path}: ${msg}`);
      }
    }
    if (err.children && err.children.length > 0) {
      out.push(...collectValidationMessages(err.children, path));
    }
  }
  return out;
}

/**
 * Shared service-layer validator for OB 3.0 rich inputs (`F027 §4.4.3`), ensuring MCP JSON-RPC
 * tool calls and internal service callers receive identical strict validation to HTTP `ValidationPipe`.
 */
export function validateObv3RichInputs(input: {
  achievementType?: string | null;
  achievementMetadata?: AchievementMetadataDto | null;
  subjectMetadata?: AchievementSubjectMetadataDto | null;
}): void {
  const payload: Record<string, unknown> = {};
  if (input.achievementType !== undefined && input.achievementType !== null) {
    payload.achievementType = input.achievementType;
  }
  if (input.achievementMetadata !== undefined && input.achievementMetadata !== null) {
    if (typeof input.achievementMetadata !== "object" || Array.isArray(input.achievementMetadata)) {
      throw new BadRequestException("achievementMetadata must be a JSON object.");
    }
    payload.achievementMetadata = input.achievementMetadata;
  }
  if (input.subjectMetadata !== undefined && input.subjectMetadata !== null) {
    if (typeof input.subjectMetadata !== "object" || Array.isArray(input.subjectMetadata)) {
      throw new BadRequestException("subjectMetadata must be a JSON object.");
    }
    payload.subjectMetadata = input.subjectMetadata;
  }

  if (Object.keys(payload).length === 0) {
    return;
  }

  const instance = plainToInstance(Obv3RichEnvelopeValidationDto, payload);
  const errors = validateSync(instance, {
    whitelist: true,
    forbidNonWhitelisted: true,
  });
  if (errors.length > 0) {
    const messages = collectValidationMessages(errors);
    throw new BadRequestException(messages.slice(0, 6).join("; "));
  }
}
