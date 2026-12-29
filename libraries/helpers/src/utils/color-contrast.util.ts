const HEX_COLOR_6_REGEX = /^#([0-9a-fA-F]{6})$/;
const HEX_COLOR_3_REGEX = /^#([0-9a-fA-F]{3})$/;

function linearizeChannel(channel255: number): number {
  const s = channel255 / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
}

function parseHexRgb(hexColor: string): [number, number, number] | null {
  const trimmed = hexColor.trim();
  const match6 = HEX_COLOR_6_REGEX.exec(trimmed);
  if (match6) {
    const hex = match6[1]!;
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  }
  const match3 = HEX_COLOR_3_REGEX.exec(trimmed);
  if (match3) {
    const hex = match3[1]!;
    return [
      Number.parseInt(hex[0]! + hex[0]!, 16),
      Number.parseInt(hex[1]! + hex[1]!, 16),
      Number.parseInt(hex[2]! + hex[2]!, 16),
    ];
  }
  return null;
}

function relativeLuminance(r: number, g: number, b: number): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

const SLATE_900_LUMINANCE = relativeLuminance(0x0f, 0x17, 0x2a);
const WHITE_LUMINANCE = 1.0;

/**
 * Computes the WCAG 2.1 contrast ratio (`1..21`) between two hex colors (`#RRGGBB` or `#RGB`).
 * Returns `0` when either input is not a valid hex color.
 */
export function computeContrastRatio(fgHex: string, bgHex: string): number {
  const fgRgb = parseHexRgb(fgHex);
  const bgRgb = parseHexRgb(bgHex);
  if (!fgRgb || !bgRgb) {
    return 0;
  }
  const fgLum = relativeLuminance(fgRgb[0], fgRgb[1], fgRgb[2]);
  const bgLum = relativeLuminance(bgRgb[0], bgRgb[1], bgRgb[2]);
  const lighter = Math.max(fgLum, bgLum);
  const darker = Math.min(fgLum, bgLum);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * Returns a WCAG 2.1 contrast-maximizing foreground text color (`#0f172a` or `#ffffff`)
 * for a given hex background color (F041 §4.3). Falls back to `#ffffff` for empty/invalid values.
 */
export function getContrastingTextColor(hexColor?: string | null): "#0f172a" | "#ffffff" {
  if (!hexColor) {
    return "#ffffff";
  }
  const rgb = parseHexRgb(hexColor);
  if (!rgb) {
    return "#ffffff";
  }
  const bgLum = relativeLuminance(rgb[0], rgb[1], rgb[2]);
  const whiteContrast = (WHITE_LUMINANCE + 0.05) / (bgLum + 0.05);
  const darkContrast =
    (Math.max(bgLum, SLATE_900_LUMINANCE) + 0.05) / (Math.min(bgLum, SLATE_900_LUMINANCE) + 0.05);
  return darkContrast > whiteContrast ? "#0f172a" : "#ffffff";
}
