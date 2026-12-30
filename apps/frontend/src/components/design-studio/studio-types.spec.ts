import { describe, expect, it } from "vitest";
import {
  buildDrawnSignatureSvg,
  buildNormalizedDirtySnapshot,
  clampElementsToCanvas,
  hasDateBinding,
  resolvePreviewBindingText,
  DEFAULT_STUDIO_SAMPLE_DATA,
} from "./studio-types";

describe("Design Studio v2 pure helpers (F044)", () => {
  it("serializes drawn signatures into pure-<path> presentation-attribute SVGs with dot-tap support", () => {
    const svg = buildDrawnSignatureSvg(
      [
        [{ x: 12, y: 18 }],
        [
          { x: 20, y: 50 },
          { x: 60, y: 30 },
          { x: 100, y: 55 },
        ],
      ],
      248,
      110,
      "#1E293B",
    );
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="248" height="110"');
    expect(svg).toContain('d="M12 18 L12.5 18.5"');
    expect(svg).toContain('d="M20 50 L60 30 L100 55"');
    expect(svg).toContain('stroke="#1e293b"');
    expect(svg).not.toContain("style=");
    expect(svg).not.toContain("<style");
    expect(svg).not.toContain("<text");
  });

  it("normalizes accentColorHex only when tintMode is CUSTOM in dirty snapshot", () => {
    const base = {
      name: "Cert",
      description: "",
      preset: "A4_LANDSCAPE" as const,
      widthPx: 1684,
      heightPx: 1191,
      transparentBg: false,
      starterKey: "cert_classic_academic" as const,
      tintMode: "ORG_BRAND" as const,
      accentColorHex: "#0f766e",
      elements: [],
    };
    const same = { ...base, accentColorHex: null };
    expect(buildNormalizedDirtySnapshot(base)).toBe(buildNormalizedDirtySnapshot(same));

    const customLower = { ...base, tintMode: "CUSTOM" as const, accentColorHex: " #4338ca " };
    const customUpper = { ...base, tintMode: "CUSTOM" as const, accentColorHex: "#4338CA" };
    expect(buildNormalizedDirtySnapshot(customLower)).toBe(
      buildNormalizedDirtySnapshot(customUpper),
    );
  });

  it("clamps overlay element coordinates and dimensions cleanly when switching canvas presets", () => {
    const clamped = clampElementsToCanvas(
      [
        {
          id: "t1",
          type: "text",
          binding: "{{recipient_name}}",
          x: 1500,
          y: 1100,
          width: 1400,
          height: 120,
          fontFamily: "NotoSerif",
          minFontSize: 20,
          maxFontSize: 48,
          fontWeight: 700,
          color: "#0f172a",
          align: "center",
        },
        { id: "q1", type: "qr", x: 1500, y: 1000, size: 200 },
      ],
      1191,
      1684,
    );
    const t = clamped[0]!;
    const q = clamped[1]!;
    expect(t.type === "text" && t.x + t.width <= 1191).toBe(true);
    expect(q.type === "qr" && q.x + q.size <= 1191).toBe(true);
  });

  it("detects date bindings and resolves UTC formatted preview text", () => {
    expect(hasDateBinding("Awarded on {{issued_at}}")).toBe(true);
    expect(hasDateBinding("{{recipient_name}}")).toBe(false);
    expect(
      resolvePreviewBindingText("Awarded on {{issued_at}}", "long", {
        ...DEFAULT_STUDIO_SAMPLE_DATA,
        issuedAt: "2026-01-05",
      }),
    ).toBe("Awarded on January 5, 2026");
  });
});
