import { IsOptional, IsString, MaxLength } from "class-validator";

export class SuspendCredentialDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}
