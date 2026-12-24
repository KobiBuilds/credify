import { IsIn, IsOptional } from "class-validator";
import type { ReRenderDesignSource } from "@credify/helpers";

export class ReRenderCredentialDto {
  @IsOptional()
  @IsIn(["live", "snapshot"], {
    message: 'designSource must be either "live" or "snapshot".',
  })
  designSource?: ReRenderDesignSource;
}
