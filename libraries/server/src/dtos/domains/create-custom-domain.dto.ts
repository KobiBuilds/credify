import { IsOptional, IsString, MaxLength, MinLength, ValidateIf } from "class-validator";
import { IsEntityId } from "../common/is-entity-id.decorator.js";

export class CreateCustomDomainDto {
  @IsString({ message: "hostname must be a string." })
  @MinLength(3, { message: "hostname must be at least 3 characters." })
  @MaxLength(253, { message: "hostname must be at most 253 characters." })
  hostname!: string;

  @IsOptional()
  @ValidateIf((_obj, value) => value !== null && value !== undefined)
  @IsEntityId("ws")
  workspaceId?: string | null;
}
