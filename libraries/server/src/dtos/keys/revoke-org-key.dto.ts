import { IsString, MaxLength, MinLength } from "class-validator";

export class RevokeOrgKeyDto {
  @IsString({ message: "reason must be a string." })
  @MinLength(1, { message: "reason must not be empty." })
  @MaxLength(500, { message: "reason must be at most 500 characters." })
  reason!: string;
}
