import type {
  DesignDateFormat,
  DesignFontFamily,
  DesignTextElement,
  RenderWarningDto,
} from "../contracts/designs.contracts.js";

const UTC_MONTHS_LONG = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

const UTC_MONTHS_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

/**
 * Normalizes a requested overlay font weight to an actual bundled weight
 * so Satori server rendering and browser WYSIWYG previews match identically
 * without faux-bold synthesis (F044 §4.1).
 */
export function resolveEffectiveFontWeight(
  fontFamily: DesignFontFamily,
  requestedWeight: number,
): 400 | 700 {
  if (fontFamily === "GreatVibes" || fontFamily === "NotoSansCJK") {
    return 400;
  }
  return requestedWeight >= 600 ? 700 : 400;
}

/**
 * Deterministic UTC date formatter shared across Satori rendering, batch
 * preflight checks, and Design Studio WYSIWYG previews (F044 §4.2).
 * Never relies on host timezone or OS ICU locale data.
 */
export function formatRenderDate(
  value: Date | string | null | undefined,
  format: DesignDateFormat = "iso",
): string {
  if (value === null || value === undefined) {
    return "";
  }
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const year = date.getUTCFullYear();
  const monthIdx = date.getUTCMonth();
  const day = date.getUTCDate();

  switch (format) {
    case "long":
      return `${UTC_MONTHS_LONG[monthIdx]!} ${day}, ${year}`;
    case "short":
      return `${UTC_MONTHS_SHORT[monthIdx]!} ${day}, ${year}`;
    case "dmy":
      return `${day} ${UTC_MONTHS_SHORT[monthIdx]!} ${year}`;
    case "iso":
    default: {
      const mm = String(monthIdx + 1).padStart(2, "0");
      const dd = String(day).padStart(2, "0");
      return `${year}-${mm}-${dd}`;
    }
  }
}

/**
 * Deterministic <AutoShrinkText> binary-search bounding-box fitter shared by
 * CredentialRenderService and Design Studio v2 WYSIWYG canvas (F007 §4.3, F044 §4.2).
 */
export function fitDesignTextToBox(
  text: string,
  element: DesignTextElement,
  isWideScript: boolean,
): { fittedFontSize: number; warning?: RenderWarningDto } {
  const minSize = Math.max(8, Math.round(element.minFontSize));
  const maxSize = Math.max(minSize, Math.round(element.maxFontSize));
  const maxLines = Math.max(1, element.maxLines ?? 2);
  const lineHeightFactor = 1.25;
  const charWidthFactor = isWideScript ? 1.02 : 0.6;

  const fits = (fontSize: number): boolean => {
    const lineHeight = fontSize * lineHeightFactor;
    const maxLinesByHeight = Math.max(1, Math.floor(element.height / lineHeight));
    const allowedLines = Math.min(maxLines, maxLinesByHeight);
    const avgCharWidth = Math.max(1, fontSize * charWidthFactor);
    const charsPerLine = Math.max(1, Math.floor(element.width / avgCharWidth));

    const words = text.split(/\s+/).filter((w) => w.length > 0);
    if (words.length === 0) return true;

    let linesUsed = 1;
    let currentLineLen = 0;

    for (const word of words) {
      if (word.length > charsPerLine) {
        if (currentLineLen > 0) {
          linesUsed += 1;
        }
        const needed = Math.ceil(word.length / charsPerLine);
        linesUsed += needed - 1;
        currentLineLen = word.length % charsPerLine || charsPerLine;
      } else if (currentLineLen === 0) {
        currentLineLen = word.length;
      } else if (currentLineLen + 1 + word.length <= charsPerLine) {
        currentLineLen += 1 + word.length;
      } else {
        linesUsed += 1;
        currentLineLen = word.length;
      }
    }

    return linesUsed <= allowedLines && linesUsed * lineHeight <= element.height + 2;
  };

  if (fits(maxSize)) {
    return { fittedFontSize: maxSize };
  }

  let lo = minSize;
  let hi = maxSize;
  let best = minSize;

  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (!fits(minSize)) {
    return {
      fittedFontSize: minSize,
      warning: {
        elementId: element.id,
        binding: element.binding,
        reason: "TEXT_OVERFLOW",
        fittedFontSize: minSize,
      },
    };
  }

  if (best === minSize && minSize < maxSize) {
    return {
      fittedFontSize: minSize,
      warning: {
        elementId: element.id,
        binding: element.binding,
        reason: "MIN_FONT_REACHED",
        fittedFontSize: minSize,
      },
    };
  }

  return { fittedFontSize: best };
}
