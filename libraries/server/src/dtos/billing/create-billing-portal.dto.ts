import { IsOptional, IsString, MaxLength } from "class-validator";

export class CreateBillingPortalDto {
  @IsOptional()
  @IsString()
  @MaxLength(512)
  returnPath?: string;
}
