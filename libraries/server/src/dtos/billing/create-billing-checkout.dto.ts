import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PLAN_KEY_REGEX } from "@credify/helpers";

export class CreateBillingCheckoutDto {
  @IsString()
  @Matches(PLAN_KEY_REGEX, {
    message: "planKey must be a valid lowercase plan slug.",
  })
  planKey!: string;

  @IsOptional()
  @IsString()
  @Matches(PLAN_KEY_REGEX, {
    message: "priceKey must be a valid lowercase price slug.",
  })
  priceKey?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  successPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cancelPath?: string;
}
