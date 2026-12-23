import { IsBoolean, IsIn, IsObject, IsOptional } from "class-validator";

export class PreviewDesignDto {
  @IsOptional()
  @IsObject()
  sampleData?: {
    recipientName?: string;
    achievementName?: string;
    achievementDescription?: string;
    issuerName?: string;
    customFields?: Record<string, string | number | boolean>;
  };

  @IsOptional()
  @IsIn(["png", "svg", "pdf"])
  format?: "png" | "svg" | "pdf";

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;
}
