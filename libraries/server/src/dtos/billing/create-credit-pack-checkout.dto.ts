import { IsOptional, IsString, Matches, MaxLength } from "class-validator";
import { PLAN_KEY_REGEX } from "@credify/helpers";

export class CreateCreditPackCheckoutDto {
  @IsString()
  @Matches(PLAN_KEY_REGEX, {
    message: "creditPackKey must be a valid lowercase credit pack slug.",
  })
  creditPackKey!: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  successPath?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  cancelPath?: string;
}
