import { describe, expect, it } from "vitest";
import { computeContrastRatio, getContrastingTextColor } from "./color-contrast.util.js";

describe("computeContrastRatio (F043 WCAG 2.1 contrast ratio)", () => {
  it("computes exact contrast ratios for black/white, defaults, and low-contrast pairs", () => {
    expect(computeContrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(computeContrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(computeContrastRatio("#0f172a", "#ffffff")).toBeGreaterThan(17);
    expect(computeContrastRatio("#ffffff", "#ffffff")).toBeCloseTo(1, 5);
    expect(computeContrastRatio("#cccccc", "#ffffff")).toBeLessThan(4.5);
    expect(computeContrastRatio("#000", "#fff")).toBeCloseTo(21, 5);
  });

  it("returns 0 for invalid hex strings", () => {
    expect(computeContrastRatio("invalid", "#ffffff")).toBe(0);
    expect(computeContrastRatio("#0f172a", "#12345")).toBe(0);
  });
});

describe("getContrastingTextColor (WCAG 2.1 luminance)", () => {
  it("returns dark slate (#0f172a) on light brand backgrounds", () => {
    expect(getContrastingTextColor("#FFFFFF")).toBe("#0f172a");
    expect(getContrastingTextColor("#FFF")).toBe("#0f172a");
    expect(getContrastingTextColor("#FACC15")).toBe("#0f172a");
    expect(getContrastingTextColor("#A3E635")).toBe("#0f172a");
    expect(getContrastingTextColor("#E2E8F0")).toBe("#0f172a");
  });

  it("returns crisp white (#ffffff) on dark brand backgrounds", () => {
    expect(getContrastingTextColor("#000000")).toBe("#ffffff");
    expect(getContrastingTextColor("#000")).toBe("#ffffff");
    expect(getContrastingTextColor("#4338CA")).toBe("#ffffff");
    expect(getContrastingTextColor("#0F766E")).toBe("#ffffff");
    expect(getContrastingTextColor("#1E293B")).toBe("#ffffff");
  });

  it("falls back safely to #ffffff on null, undefined, or invalid color strings", () => {
    expect(getContrastingTextColor(null)).toBe("#ffffff");
    expect(getContrastingTextColor(undefined)).toBe("#ffffff");
    expect(getContrastingTextColor("")).toBe("#ffffff");
    expect(getContrastingTextColor("not-a-hex")).toBe("#ffffff");
    expect(getContrastingTextColor("#12345")).toBe("#ffffff");
  });
});
