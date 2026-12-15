import * as chrono from "chrono-node";
import { trimTrailingChars } from "@credify/helpers";

export interface NormalizedDateResult {
  iso: string | null;
  ambiguous: boolean;
  error: string | null;
}

const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/i;
const NUMERIC_SERIAL_REGEX = /^\d{5}(?:\.\d+)?$/;
const NUMERIC_SLASH_OR_DASH_REGEX = /^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})$/;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day;
}

function toEndOfUtcDayIso(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day, 23, 59, 59, 0)).toISOString();
}

function buildChronoUtcIso(result: chrono.ParsedResult): string | null {
  const start = result.start;
  const year = start.get("year");
  const month = start.get("month");
  const day = start.get("day");
  if (year === null || month === null || day === null) {
    return null;
  }
  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }

  if (start.isCertain("hour")) {
    const dt = start.date();
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  return toEndOfUtcDayIso(year, month, day);
}

interface ChronoParserLike {
  parse(text: string, ref?: Date): chrono.ParsedResult[];
}

function parseWithFullStringCheck(
  parser: ChronoParserLike,
  input: string,
  refDate: Date,
): chrono.ParsedResult | null {
  const results = parser.parse(input, refDate);
  if (results.length !== 1) {
    return null;
  }
  const match = results[0];
  const matchedText = match.text.trim();
  const normalizedInput = trimTrailingChars(input.trim(), ".,");
  const normalizedMatch = trimTrailingChars(matchedText, ".,");
  if (match.index > 0 || normalizedMatch.length < normalizedInput.length) {
    return null;
  }
  return match;
}

export class RosterDateNormalizer {
  normalize(
    rawValue: string | Date | number | null | undefined,
    refDate = new Date(),
  ): NormalizedDateResult {
    if (rawValue === null || rawValue === undefined) {
      return { iso: null, ambiguous: false, error: null };
    }

    if (rawValue instanceof Date) {
      if (Number.isNaN(rawValue.getTime())) {
        return { iso: null, ambiguous: false, error: "Invalid Date value." };
      }
      return { iso: rawValue.toISOString(), ambiguous: false, error: null };
    }

    const trimmed = String(rawValue).trim();
    if (!trimmed) {
      return { iso: null, ambiguous: false, error: null };
    }

    // Tier 1: Strict ISO-8601
    const dateOnlyMatch = trimmed.match(ISO_DATE_ONLY_REGEX);
    if (dateOnlyMatch) {
      const year = Number(dateOnlyMatch[1]);
      const month = Number(dateOnlyMatch[2]);
      const day = Number(dateOnlyMatch[3]);
      if (!isValidCalendarDate(year, month, day)) {
        return { iso: null, ambiguous: false, error: `Invalid calendar date "${trimmed}".` };
      }
      return { iso: toEndOfUtcDayIso(year, month, day), ambiguous: false, error: null };
    }

    if (ISO_DATETIME_REGEX.test(trimmed)) {
      const parsed = new Date(trimmed);
      if (Number.isNaN(parsed.getTime())) {
        return { iso: null, ambiguous: false, error: `Invalid ISO timestamp "${trimmed}".` };
      }
      return { iso: parsed.toISOString(), ambiguous: false, error: null };
    }

    // Tier 2: Excel numeric serial dates (days since 1899-12-30 UTC)
    if (NUMERIC_SERIAL_REGEX.test(trimmed)) {
      const serial = Number(trimmed);
      if (Number.isFinite(serial) && serial >= 20000 && serial <= 80000) {
        const utcMs = Math.round((serial - 25569) * 86_400_000);
        const dt = new Date(utcMs);
        if (!Number.isNaN(dt.getTime())) {
          return {
            iso: toEndOfUtcDayIso(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()),
            ambiguous: false,
            error: null,
          };
        }
      }
    }

    // Check explicit numeric slash/dash dates (MM/DD/YYYY vs DD/MM/YYYY) before chrono
    const numericMatch = trimmed.match(NUMERIC_SLASH_OR_DASH_REGEX);
    if (numericMatch) {
      const p1 = Number(numericMatch[1]);
      const p2 = Number(numericMatch[2]);
      let year = Number(numericMatch[3]);
      if (year < 100) {
        year += year >= 70 ? 1900 : 2000;
      }

      const validUs = isValidCalendarDate(year, p1, p2);
      const validGb = isValidCalendarDate(year, p2, p1);

      if (validUs && validGb && p1 !== p2) {
        return {
          iso: toEndOfUtcDayIso(year, p1, p2),
          ambiguous: true,
          error: null,
        };
      }
      if (validUs) {
        return { iso: toEndOfUtcDayIso(year, p1, p2), ambiguous: false, error: null };
      }
      if (validGb) {
        return { iso: toEndOfUtcDayIso(year, p2, p1), ambiguous: false, error: null };
      }
      return { iso: null, ambiguous: false, error: `Invalid date "${trimmed}".` };
    }

    // Tier 3: Dual-locale chrono-node (en + en.GB) with full-string verification
    const enMatch = parseWithFullStringCheck(chrono.en, trimmed, refDate);
    const gbMatch = parseWithFullStringCheck(chrono.en.GB, trimmed, refDate);

    const enIso = enMatch ? buildChronoUtcIso(enMatch) : null;
    const gbIso = gbMatch ? buildChronoUtcIso(gbMatch) : null;

    if (enIso && gbIso) {
      if (enIso === gbIso) {
        return { iso: enIso, ambiguous: false, error: null };
      }
      return { iso: enIso, ambiguous: true, error: null };
    }

    if (enIso) {
      return { iso: enIso, ambiguous: false, error: null };
    }
    if (gbIso) {
      return { iso: gbIso, ambiguous: false, error: null };
    }

    // Tier 4: Unparseable
    return {
      iso: null,
      ambiguous: false,
      error: `Could not parse date "${trimmed}". Use YYYY-MM-DD or a clear date format.`,
    };
  }
}
