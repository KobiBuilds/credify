import { describe, expect, it } from "vitest";
import {
  buildDrawnSignatureSvg,
  buildNormalizedDirtySnapshot,
  clampElementsToCanvas,
  findNonOverlappingPosition,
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

  it("places newly added elements in non-overlapping safe-margin slots", () => {
    const canvas = { widthPx: 1684, heightPx: 1191 };
    const preferred = { x: 236, y: 500, width: 1212, height: 140 };

    // Empty canvas uses preferred position directly
    const first = findNonOverlappingPosition([], preferred, canvas);
    expect(first).toEqual({ x: 236, y: 500 });

    // Existing element occupying preferred forces a clean non-intersecting vertical shift
    const existing = [
      {
        id: "t1",
        type: "text" as const,
        binding: "Existing",
        x: first.x,
        y: first.y,
        width: preferred.width,
        height: preferred.height,
        fontFamily: "NotoSans" as const,
        minFontSize: 16,
        maxFontSize: 32,
        fontWeight: 700 as const,
        color: "#0f172a",
        align: "center" as const,
      },
    ];
    const second = findNonOverlappingPosition(existing, preferred, canvas);
    const overlapsY =
      Math.min(second.y + preferred.height, first.y + preferred.height) -
      Math.max(second.y, first.y);
    expect(overlapsY).toBeLessThanOrEqual(0);
    expect(second.x).toBeGreaterThanOrEqual(0);
    expect(second.y).toBeGreaterThanOrEqual(0);
    expect(second.x + preferred.width).toBeLessThanOrEqual(canvas.widthPx);
    expect(second.y + preferred.height).toBeLessThanOrEqual(canvas.heightPx);

    // Second QR code shifts cleanly away from existing bottom-right QR
    const qrPreferred = { x: 1424, y: 931, width: 180, height: 180 };
    const secondQr = findNonOverlappingPosition(
      [{ id: "q1", type: "qr", x: 1424, y: 931, size: 180 }],
      qrPreferred,
      canvas,
    );
    const qrOverlapX = Math.min(secondQr.x + 180, 1424 + 180) - Math.max(secondQr.x, 1424);
    const qrOverlapY = Math.min(secondQr.y + 180, 931 + 180) - Math.max(secondQr.y, 931);
    expect(qrOverlapX <= 0 || qrOverlapY <= 0).toBe(true);
  });

  it("enforces symmetric gapPx on left, right, top, and bottom edges of existing elements", () => {
    const canvas = { widthPx: 1000, heightPx: 1000, marginPx: 20, gapPx: 20 };
    const existing = [{ id: "q1", type: "qr" as const, x: 400, y: 400, size: 100 }];

    // 10px to the left of existing (violates 20px gap) must move away
    const tooCloseLeft = findNonOverlappingPosition(
      existing,
      { x: 290, y: 400, width: 100, height: 100 },
      canvas,
    );
    expect(tooCloseLeft).not.toEqual({ x: 290, y: 400 });

    // 10px above existing (violates 20px gap) must move away
    const tooCloseTop = findNonOverlappingPosition(
      existing,
      { x: 400, y: 290, width: 100, height: 100 },
      canvas,
    );
    expect(tooCloseTop).not.toEqual({ x: 400, y: 290 });

    // 10px to the right / below existing (violates 20px gap) must also move away
    const tooCloseRight = findNonOverlappingPosition(
      existing,
      { x: 510, y: 400, width: 100, height: 100 },
      canvas,
    );
    expect(tooCloseRight).not.toEqual({ x: 510, y: 400 });
    const tooCloseBottom = findNonOverlappingPosition(
      existing,
      { x: 400, y: 510, width: 100, height: 100 },
      canvas,
    );
    expect(tooCloseBottom).not.toEqual({ x: 400, y: 510 });

    // 25px away on the left satisfies symmetric 20px gap and stays put
    const safeLeft = findNonOverlappingPosition(
      existing,
      { x: 275, y: 400, width: 100, height: 100 },
      canvas,
    );
    expect(safeLeft).toEqual({ x: 275, y: 400 });
  });

  it("staggers repeated inserts on a fully packed canvas and clamps tiny/negative/oversized edge cases", () => {
    const canvas = { widthPx: 1684, heightPx: 1191 };
    const fullOverlay = {
      id: "bg1",
      type: "logo" as const,
      x: 0,
      y: 0,
      width: 1684,
      height: 1191,
      objectFit: "contain" as const,
    };
    const bottomRightQr = { x: 1456, y: 963, width: 180, height: 180 };
    const firstPacked = findNonOverlappingPosition([fullOverlay], bottomRightQr, canvas);
    const secondPacked = findNonOverlappingPosition(
      [fullOverlay, { ...fullOverlay, id: "bg2" }],
      bottomRightQr,
      canvas,
    );
    expect(firstPacked).not.toEqual(secondPacked);
    expect(firstPacked.x).toBeGreaterThanOrEqual(0);
    expect(firstPacked.y).toBeGreaterThanOrEqual(0);
    expect(firstPacked.x + bottomRightQr.width).toBeLessThanOrEqual(canvas.widthPx);
    expect(firstPacked.y + bottomRightQr.height).toBeLessThanOrEqual(canvas.heightPx);

    // Tiny badge canvas + negative preferred coordinates clamp safely
    const tinyClamped = findNonOverlappingPosition(
      [],
      { x: -50, y: -30, width: 120, height: 80 },
      { widthPx: 300, heightPx: 300 },
    );
    expect(tinyClamped.x).toBeGreaterThanOrEqual(0);
    expect(tinyClamped.y).toBeGreaterThanOrEqual(0);
    expect(tinyClamped.x + 120).toBeLessThanOrEqual(300);
    expect(tinyClamped.y + 80).toBeLessThanOrEqual(300);

    // Oversized element wider than canvas safely resolves to origin without NaN or negative values
    const oversized = findNonOverlappingPosition(
      [],
      { x: 100, y: 100, width: 600, height: 600 },
      { widthPx: 500, heightPx: 500 },
    );
    expect(oversized).toEqual({ x: 0, y: 0 });
  });
});
