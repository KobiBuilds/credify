import { describe, expect, it } from "vitest";
import type { DesignTextElement } from "../contracts/designs.contracts.js";
import {
  fitDesignTextToBox,
  formatRenderDate,
  resolveEffectiveFontWeight,
} from "./design-render.util.js";

describe("design-render.util (F044)", () => {
  describe("resolveEffectiveFontWeight", () => {
    it("clamps single-weight fonts GreatVibes and NotoSansCJK strictly to 400", () => {
      expect(resolveEffectiveFontWeight("GreatVibes", 700)).toBe(400);
      expect(resolveEffectiveFontWeight("GreatVibes", 600)).toBe(400);
      expect(resolveEffectiveFontWeight("NotoSansCJK", 700)).toBe(400);
      expect(resolveEffectiveFontWeight("NotoSansCJK", 400)).toBe(400);
    });

    it("normalizes dual-weight and custom font families (<600 -> 400, >=600 -> 700)", () => {
      expect(resolveEffectiveFontWeight("Cinzel", 400)).toBe(400);
      expect(resolveEffectiveFontWeight("Cinzel", 500)).toBe(400);
      expect(resolveEffectiveFontWeight("Cinzel", 600)).toBe(700);
      expect(resolveEffectiveFontWeight("Cinzel", 700)).toBe(700);
      expect(resolveEffectiveFontWeight("NotoSerif", 700)).toBe(700);
      expect(resolveEffectiveFontWeight("org_font:acme_serif", 700)).toBe(700);
    });
  });

  describe("formatRenderDate", () => {
    it("formats single-digit UTC days with zero-padded iso and unpadded long/short/dmy", () => {
      const sample = new Date("2026-01-05T23:59:59.000Z");
      expect(formatRenderDate(sample)).toBe("2026-01-05");
      expect(formatRenderDate(sample, "iso")).toBe("2026-01-05");
      expect(formatRenderDate(sample, "long")).toBe("January 5, 2026");
      expect(formatRenderDate(sample, "short")).toBe("Jan 5, 2026");
      expect(formatRenderDate(sample, "dmy")).toBe("5 Jan 2026");
    });

    it("handles ISO string dates and null/undefined/invalid inputs safely", () => {
      expect(formatRenderDate("2026-12-29T00:00:00Z", "long")).toBe("December 29, 2026");
      expect(formatRenderDate("2026-12-29T00:00:00Z", "short")).toBe("Dec 29, 2026");
      expect(formatRenderDate("2026-12-29T00:00:00Z", "dmy")).toBe("29 Dec 2026");
      expect(formatRenderDate(null, "long")).toBe("");
      expect(formatRenderDate(undefined, "short")).toBe("");
      expect(formatRenderDate("not-a-date", "dmy")).toBe("");
    });
  });

  describe("fitDesignTextToBox", () => {
    const baseEl: DesignTextElement = {
      id: "title",
      type: "text",
      binding: "{{recipient_name}}",
      x: 100,
      y: 200,
      width: 600,
      height: 100,
      fontFamily: "NotoSerif",
      minFontSize: 20,
      maxFontSize: 60,
      fontWeight: 700,
      color: "#111827",
      align: "center",
      maxLines: 1,
    };

    it("keeps maxFontSize when short text fits comfortably", () => {
      const res = fitDesignTextToBox("Ada Lovelace", baseEl, false);
      expect(res.fittedFontSize).toBe(60);
      expect(res.warning).toBeUndefined();
    });

    it("shrinks long names and reports TEXT_OVERFLOW if even minFontSize overflows", () => {
      const res = fitDesignTextToBox(
        "Professor Maximiliano Alexandrovich Kobiashvili-Tsereteli III Esq.",
        baseEl,
        false,
      );
      expect(res.fittedFontSize).toBe(20);
      expect(res.warning?.reason).toBe("TEXT_OVERFLOW");
    });
  });
});
