import { describe, expect, it } from "vitest";
import {
  ALL_DESIGN_STARTER_CATEGORIES,
  ALL_DESIGN_STARTER_KEYS,
  type DesignStarterKey,
} from "@credify/helpers";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";
import { PROGRAMMATIC_STARTER_SVG_GENERATORS } from "./starter-svg-generators.js";
import {
  StarterAssetService,
  decodePngRgbOrRgba,
  encodePngRgbOrRgba,
  type DecodedPngImage,
} from "./starter-asset.service.js";

const LEGACY_PNG_STARTER_KEYS = new Set<string>([
  "cert_classic_academic",
  "cert_modern_minimal",
  "cert_executive_dark",
  "cert_portrait_diploma",
  "badge_tech_hex",
  "badge_academic_seal",
  "badge_crest_shield",
  "badge_ribbon_medallion",
]);

describe("StarterAssetService (F030 & F044 — 24 Curated Starters & Brand Tinter)", () => {
  const service = new StarterAssetService();
  const decodedOriginals = new Map<DesignStarterKey, DecodedPngImage>();

  function getDecodedOriginal(key: DesignStarterKey): DecodedPngImage {
    const cached = decodedOriginals.get(key);
    if (cached) {
      return cached;
    }
    const decoded = decodePngRgbOrRgba(service.loadRawStarterPng(key));
    decodedOriginals.set(key, decoded);
    return decoded;
  }

  it("exposes all 24 curated starters (16 Certificates + 8 Badges) with valid categories, clean DTOs, and elements", () => {
    const catalog = service.listCatalog();
    expect(catalog).toHaveLength(24);
    expect(catalog.map((s) => s.key).sort()).toEqual([...ALL_DESIGN_STARTER_KEYS].sort());

    const certs = catalog.filter((s) => s.kind === "CERTIFICATE");
    const badges = catalog.filter((s) => s.kind === "BADGE");
    expect(certs).toHaveLength(16);
    expect(badges).toHaveLength(8);

    for (const item of catalog) {
      expect(ALL_DESIGN_STARTER_CATEGORIES).toContain(item.category);
      expect(item).not.toHaveProperty("source");
      expect(item).not.toHaveProperty("renderSvg");
      expect(item).not.toHaveProperty("fileName");
      expect(item).not.toHaveProperty("tintRule");
      expect(item.defaultAccentColorHex.toLowerCase()).not.toBe("#dc2626");
      expect(item.widthPx).toBeGreaterThanOrEqual(512);
      expect(item.heightPx).toBeGreaterThanOrEqual(512);
      expect(item.defaultElements.length).toBeGreaterThan(0);
      expect(item.defaultElements.some((el) => el.type === "logo")).toBe(true);
      if (item.kind === "BADGE") {
        expect(item.transparentBg).toBe(true);
        expect(item.preset).toBe("BADGE_SQUARE");
        expect(item.category).toBe("badge");
      } else {
        expect(item.transparentBg).toBe(false);
        expect(item.category).not.toBe("badge");
      }
    }
  });

  it("validates all 16 programmatic SVG starter generators are safe, text-free, and rasterize bounded <=480px thumbnails", () => {
    const entries = Object.entries(PROGRAMMATIC_STARTER_SVG_GENERATORS);
    expect(entries).toHaveLength(16);
    for (const [key, renderSvg] of entries) {
      const svg = renderSvg("#4338ca");
      expect(() =>
        assertSafeSvgPayload(`starters/${key}.svg`, "image/svg+xml", Buffer.from(svg, "utf8"), {
          blockExternalUris: true,
        }),
      ).not.toThrow();
      expect(svg.toLowerCase()).not.toContain("<text");
      const thumb = service.getStarterThumbnailPngBuffer(key as never, {
        tintMode: "CUSTOM",
        accentColorHex: "#0f766e",
      });
      const decodedThumb = decodePngRgbOrRgba(thumb);
      expect(decodedThumb.width).toBeLessThanOrEqual(480);
      expect(decodedThumb.height).toBeGreaterThan(0);
    }
  }, 20_000);

  it("loads and decodes every bundled starter PNG via pure-Node decoder with expected RGB/RGBA channels", () => {
    for (const key of ALL_DESIGN_STARTER_KEYS) {
      const def = service.getStarterDefinition(key);
      expect(def).not.toBeNull();
      const raw = service.loadRawStarterPng(key);
      const isLegacy = LEGACY_PNG_STARTER_KEYS.has(key);
      expect(raw.byteLength).toBeGreaterThan(isLegacy ? 10_000 : 1_500);
      expect(raw.byteLength).toBeLessThanOrEqual(500 * 1024);

      const decoded = getDecodedOriginal(key);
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
      } else if (isLegacy) {
        expect(decoded.colorType).toBe(2);
        expect(decoded.channels).toBe(3);
      } else {
        // Programmatic SVG starters rasterized via Resvg emit 8-bit RGBA with opaque corners
        expect(decoded.colorType).toBe(6);
        expect(decoded.channels).toBe(4);
        expect(decoded.pixels[3]).toBe(255);
      }
    }
  }, 60_000);

  it("tints all 24 starter PNGs to a target brand color while preserving color types and badge alpha transparency", () => {
    for (const key of ALL_DESIGN_STARTER_KEYS) {
      const def = service.getStarterDefinition(key)!;
      const isLegacy = LEGACY_PNG_STARTER_KEYS.has(key);
      const original = service.getStarterPngBuffer(key, { tintMode: "ORIGINAL" });
      const tinted = service.getStarterPngBuffer(key, {
        tintMode: "ORG_BRAND",
        orgBrandPrimaryColor: "#dc2626",
      });

      expect(tinted.equals(original), `${key} should change when tinted to #dc2626`).toBe(false);

      const origDecoded = getDecodedOriginal(key);
      const tintedDecoded = decodePngRgbOrRgba(tinted);
      expect(tintedDecoded.width).toBe(origDecoded.width);
      expect(tintedDecoded.height).toBe(origDecoded.height);
      const expectedColorType = def.transparentBg || !isLegacy ? 6 : 2;
      expect(tintedDecoded.colorType).toBe(expectedColorType);
      expect(tintedDecoded.channels).toBe(expectedColorType === 6 ? 4 : 3);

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
  }, 60_000);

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

  it("embeds programmatic SVG starters as pure vector data URIs and compresses legacy raster starters via sharp", async () => {
    const svgUri = await service.getStarterBackgroundDataUri("cert_course_swiss_grid", {
      tintMode: "CUSTOM",
      accentColorHex: "#0F766E",
    });
    expect(svgUri.startsWith("data:image/svg+xml;base64,")).toBe(true);
    expect(svgUri.length).toBeLessThan(20_000);

    const legacyCertUri = await service.getStarterBackgroundDataUri("cert_classic_academic", {
      tintMode: "ORG_BRAND",
      orgBrandPrimaryColor: "#0F766E",
    });
    expect(legacyCertUri.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(legacyCertUri.length).toBeLessThan(200_000);

    const legacyBadgeUri = await service.getStarterBackgroundDataUri("badge_tech_hex", {
      tintMode: "ORG_BRAND",
      orgBrandPrimaryColor: "#0F766E",
    });
    expect(legacyBadgeUri.startsWith("data:image/png;base64,")).toBe(true);
  });

  it("downscales legacy PNG starter thumbnails to <=480px WebP with weak ETag and dedupes concurrent requests", async () => {
    const sharpMod = (await import("sharp")).default;
    const [first, second] = await Promise.all([
      service.getStarterPreviewAsset("cert_classic_academic", {
        tintMode: "CUSTOM",
        accentColorHex: "#4F46E5",
        thumb: true,
        preferWebp: true,
      }),
      service.getStarterPreviewAsset("cert_classic_academic", {
        tintMode: "CUSTOM",
        accentColorHex: "#4F46E5",
        thumb: true,
        preferWebp: true,
      }),
    ]);

    expect(first.contentType).toBe("image/webp");
    expect(first.etag.startsWith('W/"st-')).toBe(true);
    expect(first.body.equals(second.body)).toBe(true);
    expect(first.etag).toBe(second.etag);

    const meta = await sharpMod(first.body).metadata();
    expect(meta.format).toBe("webp");
    expect(meta.width ?? 0).toBeLessThanOrEqual(480);
    expect(first.body.byteLength).toBeLessThan(50_000);
  });

  it("keeps legacy PNG ORIGINAL and CUSTOM matching defaultAccentColorHex isolated in preview cache", async () => {
    const def = service.getStarterDefinition("cert_classic_academic")!;
    const original = await service.getStarterPreviewAsset("cert_classic_academic", {
      tintMode: "ORIGINAL",
      thumb: true,
      preferWebp: false,
    });
    const tintedDefault = await service.getStarterPreviewAsset("cert_classic_academic", {
      tintMode: "CUSTOM",
      accentColorHex: def.defaultAccentColorHex,
      thumb: true,
      preferWebp: false,
    });
    expect(original.etag).not.toBe(tintedDefault.etag);
    expect(original.body.equals(tintedDefault.body)).toBe(false);
  });

  it("sets human-readable long dateFormat on every certificate starter issued_at element", () => {
    const certStarters = service.listCatalog().filter((s) => s.kind === "CERTIFICATE");
    expect(certStarters.length).toBeGreaterThanOrEqual(16);
    for (const starter of certStarters) {
      const dateElements = starter.defaultElements.filter(
        (el) => el.type === "text" && el.binding.includes("{{issued_at}}"),
      );
      expect(dateElements.length).toBeGreaterThan(0);
      for (const el of dateElements) {
        expect(el.type === "text" && el.dateFormat).toBe("long");
      }
    }
  });
});
