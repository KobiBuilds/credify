import { describe, expect, it } from "vitest";
import { ALL_DESIGN_STARTER_KEYS } from "@credify/helpers";
import {
  StarterAssetService,
  decodePngRgbOrRgba,
  encodePngRgbOrRgba,
} from "./starter-asset.service.js";

describe("StarterAssetService (F030 Curated Starter Gallery & Pure-Node PNG Tinter)", () => {
  const service = new StarterAssetService();

  it("exposes all 8 curated starters (4 Certificates + 4 Badges) with valid metadata and elements", () => {
    const catalog = service.listCatalog();
    expect(catalog).toHaveLength(8);
    expect(catalog.map((s) => s.key).sort()).toEqual([...ALL_DESIGN_STARTER_KEYS].sort());

    const certs = catalog.filter((s) => s.kind === "CERTIFICATE");
    const badges = catalog.filter((s) => s.kind === "BADGE");
    expect(certs).toHaveLength(4);
    expect(badges).toHaveLength(4);

    for (const item of catalog) {
      expect(item.widthPx).toBeGreaterThanOrEqual(512);
      expect(item.heightPx).toBeGreaterThanOrEqual(512);
      expect(item.defaultElements.length).toBeGreaterThan(0);
      expect(item.defaultElements.some((el) => el.type === "logo")).toBe(true);
      if (item.kind === "BADGE") {
        expect(item.transparentBg).toBe(true);
        expect(item.preset).toBe("BADGE_SQUARE");
      } else {
        expect(item.transparentBg).toBe(false);
      }
    }
  });

  it("loads and decodes every bundled starter PNG via pure-Node decoder with expected RGB/RGBA channels", () => {
    for (const key of ALL_DESIGN_STARTER_KEYS) {
      const def = service.getStarterDefinition(key);
      expect(def).not.toBeNull();
      const raw = service.loadRawStarterPng(key);
      expect(raw.byteLength).toBeGreaterThan(10_000);
      expect(raw.byteLength).toBeLessThanOrEqual(500 * 1024);

      const decoded = decodePngRgbOrRgba(raw);
      expect(decoded.width).toBeGreaterThanOrEqual(512);
      expect(decoded.height).toBeGreaterThanOrEqual(512);

      if (def!.kind === "BADGE") {
        expect(decoded.colorType).toBe(6);
        expect(decoded.channels).toBe(4);
        // Corner pixel (0, 0) must be fully transparent on every curated badge starter
        expect(decoded.pixels[3]).toBe(0);
        // Center pixel must be opaque
        const cx = Math.floor(decoded.width / 2);
        const cy = Math.floor(decoded.height / 2);
        const centerAlpha = decoded.pixels[(cy * decoded.width + cx) * 4 + 3];
        expect(centerAlpha).toBeGreaterThan(200);
      } else {
        expect(decoded.colorType).toBe(2);
        expect(decoded.channels).toBe(3);
      }
    }
  });

  it("selectively tints all 8 bundled starter PNGs to a target brand color while preserving color types and badge alpha transparency", () => {
    for (const key of ALL_DESIGN_STARTER_KEYS) {
      const def = service.getStarterDefinition(key)!;
      const original = service.getStarterPngBuffer(key, { tintMode: "ORIGINAL" });
      const tinted = service.getStarterPngBuffer(key, {
        tintMode: "ORG_BRAND",
        orgBrandPrimaryColor: "#dc2626",
      });

      expect(tinted.equals(original), `${key} should change when tinted to #dc2626`).toBe(false);

      const origDecoded = decodePngRgbOrRgba(original);
      const tintedDecoded = decodePngRgbOrRgba(tinted);
      expect(tintedDecoded.width).toBe(origDecoded.width);
      expect(tintedDecoded.height).toBe(origDecoded.height);
      expect(tintedDecoded.colorType).toBe(def.transparentBg ? 6 : 2);
      expect(tintedDecoded.channels).toBe(def.transparentBg ? 4 : 3);

      let transparentCount = 0;
      let brokenAlphaCount = 0;
      let shiftedRgbCount = 0;
      const step = origDecoded.channels;
      for (let i = 0; i < origDecoded.pixels.length; i += step) {
        if (step === 4 && origDecoded.pixels[i + 3] === 0) {
          transparentCount += 1;
          if (tintedDecoded.pixels[i + 3] !== 0) {
            brokenAlphaCount += 1;
          }
        } else if (
          origDecoded.pixels[i] !== tintedDecoded.pixels[i] ||
          origDecoded.pixels[i + 1] !== tintedDecoded.pixels[i + 1] ||
          origDecoded.pixels[i + 2] !== tintedDecoded.pixels[i + 2]
        ) {
          shiftedRgbCount += 1;
        }
      }

      expect(brokenAlphaCount, `${key} broke transparent alpha pixels`).toBe(0);
      if (def.transparentBg) {
        expect(transparentCount, `${key} should retain transparent corners`).toBeGreaterThan(
          10_000,
        );
      }
      expect(shiftedRgbCount, `${key} should tint accent pixels`).toBeGreaterThan(1_000);
    }

    // Subsequent identical lookup hits cache and returns identical buffer
    const tintedBrand = service.getStarterPngBuffer("badge_tech_hex", {
      tintMode: "ORG_BRAND",
      orgBrandPrimaryColor: "#dc2626",
    });
    const tintedCustom = service.getStarterPngBuffer("badge_tech_hex", {
      tintMode: "CUSTOM",
      accentColorHex: "#DC2626",
    });
    expect(tintedCustom.equals(tintedBrand)).toBe(true);
  }, 30_000);

  it("round-trips RGB and RGBA buffers cleanly through encodePngRgbOrRgba / decodePngRgbOrRgba", () => {
    const rgbaPixels = new Uint8Array([
      255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 255, 255, 255, 255,
    ]);
    const encoded = encodePngRgbOrRgba({
      width: 2,
      height: 2,
      colorType: 6,
      channels: 4,
      pixels: rgbaPixels,
    });
    const decoded = decodePngRgbOrRgba(encoded);
    expect(decoded.width).toBe(2);
    expect(decoded.height).toBe(2);
    expect(decoded.colorType).toBe(6);
    expect(Array.from(decoded.pixels)).toEqual(Array.from(rgbaPixels));
  });

  it("throws NotFoundException for unknown starter keys", () => {
    expect(service.getStarterDefinition("does_not_exist")).toBeNull();
    expect(() => service.assertValidStarterKey("does_not_exist")).toThrow(/Unknown starter/i);
  });
});
