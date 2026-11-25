import { IsIn, IsOptional, IsString, MaxLength } from "class-validator";

export class CreateBillingCheckoutDto {
  @IsIn(["STARTER", "GROWTH", "SCALE"])
  planTier!: "STARTER" | "GROWTH" | "SCALE";

  @IsOptional()
  @IsString()
  @MaxLength(512)
  successPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(512)
  cancelPath?: string;
}
