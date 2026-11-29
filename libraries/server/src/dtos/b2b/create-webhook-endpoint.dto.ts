import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from "class-validator";
import { ALL_WEBHOOK_EVENTS, type WebhookEventType } from "@credify/helpers";

export class CreateWebhookEndpointDto {
  @IsString()
  @MinLength(8)
  @MaxLength(2048)
  url!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsArray()
  @ArrayMinSize(1)
  @IsIn(ALL_WEBHOOK_EVENTS, { each: true })
  events!: WebhookEventType[];

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}
