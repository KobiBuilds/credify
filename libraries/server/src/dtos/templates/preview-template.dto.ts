import { IsBoolean, IsIn, IsObject, IsOptional } from "class-validator";

export class PreviewTemplateDto {
  @IsOptional()
  @IsObject()
  sampleData?: Record<string, unknown>;

  @IsOptional()
  @IsIn(["png", "svg", "pdf"])
  format?: "png" | "svg" | "pdf";

  @IsOptional()
  @IsBoolean()
  isTest?: boolean;
}
