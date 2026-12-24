import { BadRequestException } from "@nestjs/common";
import {
  InvalidCursorError,
  decodeKeysetCursor,
  decodeRowIndexCursor,
  encodeKeysetCursor,
  type CursorPaginatedResponseDto,
  type DecodedKeysetCursor,
  type DecodedRowIndexCursor,
  type EntityIdPrefix,
} from "@credify/helpers";

export const DEFAULT_V1_CURSOR_LIMIT = 25;
export const DEFAULT_V1_ROSTER_ROWS_CURSOR_LIMIT = 50;
export const DEFAULT_MCP_CURSOR_LIMIT = 20;
export const MAX_CURSOR_LIMIT = 100;

export function normalizeCursorLimit(
  limit: number | undefined,
  defaultLimit = DEFAULT_V1_CURSOR_LIMIT,
): number {
  if (limit === undefined || !Number.isFinite(limit)) {
    return defaultLimit;
  }
  return Math.min(MAX_CURSOR_LIMIT, Math.max(1, Math.floor(limit)));
}

export function parseKeysetCursorOrThrow(
  raw: string | undefined,
  expectedPrefix: EntityIdPrefix,
): DecodedKeysetCursor | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    return decodeKeysetCursor(raw, expectedPrefix);
  } catch (err) {
    if (err instanceof InvalidCursorError) {
      throw new BadRequestException({
        code: "INVALID_CURSOR",
        message: err.message,
      });
    }
    throw err;
  }
}

export function parseRowIndexCursorOrThrow(
  raw: string | undefined,
): DecodedRowIndexCursor | undefined {
  if (raw === undefined) {
    return undefined;
  }
  try {
    return decodeRowIndexCursor(raw);
  } catch (err) {
    if (err instanceof InvalidCursorError) {
      throw new BadRequestException({
        code: "INVALID_CURSOR",
        message: err.message,
      });
    }
    throw err;
  }
}

export function buildDescendingKeysetWhere(cursor: DecodedKeysetCursor): {
  OR: [{ createdAt: { lt: Date } }, { createdAt: Date; id: { lt: string } }];
} {
  return {
    OR: [
      { createdAt: { lt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { lt: cursor.id } },
    ],
  };
}

export function finalizeKeysetPage<TRow extends { createdAt: Date; id: string }, TDto>(
  rows: TRow[],
  limit: number,
  mapRow: (row: TRow) => TDto,
): CursorPaginatedResponseDto<TDto> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.length > 0 ? pageRows[pageRows.length - 1] : undefined;
  const nextCursor = hasMore && last ? encodeKeysetCursor(last.createdAt, last.id) : null;

  return {
    data: pageRows.map(mapRow),
    nextCursor,
    hasMore,
  };
}

export async function finalizeKeysetPageAsync<TRow extends { createdAt: Date; id: string }, TDto>(
  rows: TRow[],
  limit: number,
  mapRows: (pageRows: TRow[]) => Promise<TDto[]>,
): Promise<CursorPaginatedResponseDto<TDto>> {
  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows.length > 0 ? pageRows[pageRows.length - 1] : undefined;
  const nextCursor = hasMore && last ? encodeKeysetCursor(last.createdAt, last.id) : null;

  return {
    data: await mapRows(pageRows),
    nextCursor,
    hasMore,
  };
}
