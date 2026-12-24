import { Type } from "class-transformer";
import { IsInt, IsOptional, IsString, Max, Min } from "class-validator";

/**
 * Base query DTO for all F033 cursor-paginated `/v1/*` endpoints.
 * Intentionally omits `page` so NestJS ValidationPipe (`forbidNonWhitelisted: true`)
 * rejects deprecated offset `page` query parameters with HTTP 400.
 * Cursor length (> 256) and structural validation are enforced by `decodeKeysetCursor` /
 * `decodeRowIndexCursor` so oversized or malformed cursors consistently return `400 INVALID_CURSOR`.
 */
export class CursorQueryDto {
  @IsOptional()
  @IsString()
  cursor?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}
