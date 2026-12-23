import type { IssuanceBatchDto } from "./b2b.contracts.js";
import type { RenderWarningDto } from "./designs.contracts.js";

export const ROSTER_MAX_ROWS = 5000;
export const ROSTER_MAX_FILE_BYTES = 10 * 1024 * 1024;
export const ROSTER_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
export const ROSTER_MAX_COLUMNS = 100;
export const ROSTER_MAX_CELL_CHARS = 4096;

export type RosterPreflightStatusValue = "STAGED" | "DISPATCHED" | "EXPIRED";

export type RosterFileFormatValue = "csv" | "xlsx";

export type RosterTargetField =
  | "recipientName"
  | "recipientEmail"
  | "achievementName"
  | "achievementDescription"
  | "achievementCriteriaNarrative"
  | "achievementImageUrl"
  | "expiresAt"
  | "sendRecipientEmail"
  | `customFields.${string}`
  | null;

export type RosterColumnMatchSource = "exact" | "synonym" | "fuzzy" | "manual" | "unmapped";

export interface RosterColumnMappingDto {
  columnIndex: number;
  sourceHeader: string;
  targetField: RosterTargetField;
  confidence: number;
  matchSource: RosterColumnMatchSource;
  sampleValues: string[];
}

export type RosterRowSeverity = "valid" | "warning" | "error";

export type RosterRowIssueCode =
  | "MISSING_RECIPIENT_NAME"
  | "INVALID_EMAIL"
  | "MISSING_ACHIEVEMENT_NAME"
  | "MISSING_ACHIEVEMENT_DESCRIPTION"
  | "INVALID_DATE"
  | "AMBIGUOUS_DATE"
  | "INVALID_URL"
  | "INVALID_BOOLEAN"
  | "DUPLICATE_EMAIL"
  | "TEXT_OVERFLOW"
  | "MIN_FONT_REACHED"
  | "VALUE_TOO_LONG";

export interface RosterRowIssueDto {
  code: RosterRowIssueCode;
  severity: "warning" | "error";
  field: string;
  message: string;
  rawValue?: string;
}

export interface RosterRowOverrideInput {
  recipientName?: string;
  recipientEmail?: string;
  achievementName?: string;
  achievementDescription?: string;
  achievementCriteriaNarrative?: string | null;
  achievementImageUrl?: string | null;
  expiresAt?: string | null;
  sendRecipientEmail?: boolean | null;
  customFields?: Record<string, string | number | boolean> | null;
}

export interface RosterNormalizedRowDto {
  rowIndex: number;
  severity: RosterRowSeverity;
  recipientName: string;
  recipientEmail: string;
  achievementName: string;
  achievementDescription: string;
  achievementCriteriaNarrative?: string;
  achievementImageUrl?: string;
  expiresAt?: string;
  rawExpiresAt?: string;
  sendRecipientEmail?: boolean;
  customFields?: Record<string, string | number | boolean>;
  issues: RosterRowIssueDto[];
  renderWarnings: RenderWarningDto[];
  hasInlineOverride: boolean;
}

export interface RosterOverflowPreviewDto {
  rowIndex: number;
  recipientName: string;
  achievementName: string;
  warnings: RenderWarningDto[];
  contentType: string;
  previewDataUrl: string;
}

export interface RosterPreflightSummaryDto {
  totalRows: number;
  validCount: number;
  warningCount: number;
  errorCount: number;
  duplicateEmailCount: number;
  overflowRowCount: number;
}

export interface RosterPreflightDto {
  id: string;
  organizationId: string;
  workspaceId: string;
  achievementId: string | null;
  status: RosterPreflightStatusValue;
  isTest: boolean;
  fileName: string;
  fileFormat: RosterFileFormatValue;
  sheetName: string | null;
  availableSheets: string[] | null;
  headers: string[];
  mappings: RosterColumnMappingDto[];
  summary: RosterPreflightSummaryDto;
  overflowPreviews: RosterOverflowPreviewDto[];
  dispatchedBatchId: string | null;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedRosterRowsDto {
  preflightId: string;
  items: RosterNormalizedRowDto[];
  total: number;
  page: number;
  limit: number;
}

export interface DispatchRosterResponseDto {
  preflightId: string;
  batchId: string;
  status: "QUEUED";
  totalCount: number;
  skippedErrorCount: number;
  skippedDuplicateCount: number;
  isTest: boolean;
}

export interface PaginatedBatchesDto {
  items: IssuanceBatchDto[];
  total: number;
  page: number;
  limit: number;
}
