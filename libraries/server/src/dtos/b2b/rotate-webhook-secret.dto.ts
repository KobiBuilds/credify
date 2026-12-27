import { Type } from "class-transformer";
import { IsInt, IsOptional, Max, Min } from "class-validator";

export class RotateWebhookSecretDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(168)
  gracePeriodHours?: number;
}
