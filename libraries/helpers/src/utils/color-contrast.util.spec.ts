import { describe, expect, it } from "vitest";
import { getContrastingTextColor } from "./color-contrast.util.js";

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
