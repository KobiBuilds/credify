export interface CursorPaginatedResponseDto<T> {
  data: T[];
  nextCursor: string | null;
  hasMore: boolean;
}

export interface RosterRowsCursorPaginatedResponseDto<T> extends CursorPaginatedResponseDto<T> {
  preflightId: string;
}
