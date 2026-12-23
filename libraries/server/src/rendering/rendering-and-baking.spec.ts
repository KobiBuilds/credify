import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";
import type { StorageService } from "../providers/storage/storage.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import {
  CredentialRenderService,
  buildDefaultDesignConfig,
  fitTextToBox,
} from "./credential-render.service.js";
import { FontRegistryService } from "./font-registry.service.js";
import { SvgTemplateImporter } from "./svg-template-importer.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createStubStorage(): StorageService {
  return {
    get: async () => {
      throw new Error("not used in unit render");
    },
  } as unknown as StorageService;
}

describe("F007 Zero-Chromium Renderer, SVG Importer & 3-Format OBv3 Baking", () => {
  const fontRegistry = new FontRegistryService();
  const bakingService = new CredentialBakingService();
  const renderService = new CredentialRenderService(
    fontRegistry,
    createStubStorage(),
    bakingService,
  );
  const svgImporter = new SvgTemplateImporter();

  it("loads bundled SIL OFL Noto Sans fonts for Latin/Cyrillic, Georgian, Arabic, and CJK", () => {
    const fonts = fontRegistry.getFonts();
    const families = new Set(fonts.map((f) => f.name));
    expect(families.has("NotoSans")).toBe(true);
    expect(families.has("NotoSansGeorgian")).toBe(true);
    expect(families.has("NotoSansArabic")).toBe(true);
    expect(families.has("NotoSansCJK")).toBe(true);
    expect(fonts.every((f) => f.data.byteLength > 10_000)).toBe(true);
  });

  it("renders multilingual certificates (Latin, Cyrillic, Georgian, Arabic RTL, CJK) into baked PNG, SVG, PDF & 1200x630 OG PNG", async () => {
    const sampleVc: Record<string, unknown> = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "https://credify.example/api/public/credentials/cred-i18n-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      issuer: { id: "did:web:credify.example:org:veritas", name: "Veritas Academy" },
      credentialSubject: {
        name: "გამარჯობა · مرحبا بالعالم · 张伟 · Привет",
        achievement: {
          name: "Global Distributed Systems Honors",
          description: "Test payload with literal onfoo=bar attribute-like text",
        },
      },
    };

    const rendered = await renderService.renderArtifacts({
      design: buildDefaultDesignConfig("CERTIFICATE", "A4_LANDSCAPE"),
      data: {
        credentialId: "cred-i18n-1",
        recipientName: "გამარჯობა · مرحبا بالعالم · 张伟 · Привет",
        achievementName: "Global Distributed Systems Honors",
        achievementDescription: "Multilingual certificate render check",
        issuerName: "Veritas Academy",
        issuedAt: new Date("2026-11-28T00:00:00.000Z"),
        verificationUrl: "https://credify.example/verify?id=cred-i18n-1",
      },
      signedPayloadJson: sampleVc,
    });

    // Verify all 4 formats generated with valid headers
    expect(rendered.svg).toContain("<svg");
    expect(rendered.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(rendered.ogPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
    expect(rendered.pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    // Verify OG PNG dimensions are exactly 1200x630 (IHDR width/height at offsets 16..24)
    expect(rendered.ogPng.readUInt32BE(16)).toBe(1200);
    expect(rendered.ogPng.readUInt32BE(20)).toBe(630);

    // Verify baked SVG passes strict StorageService zero-mutation SVG XSS validator even with `onfoo=bar` inside JSON
    expect(() =>
      assertSafeSvgPayload("baked.svg", "image/svg+xml", Buffer.from(rendered.svg, "utf8")),
    ).not.toThrow();

    // Round-trip extraction across all 3 formats (PNG, SVG, PDF)
    const fromPng = await bakingService.extractFromBuffer(rendered.png, "image/png");
    expect(fromPng.format).toBe("png");
    expect(fromPng.payload).toEqual(sampleVc);

    const fromSvg = await bakingService.extractFromBuffer(
      Buffer.from(rendered.svg, "utf8"),
      "image/svg+xml",
    );
    expect(fromSvg.format).toBe("svg");
    expect(fromSvg.payload).toEqual(sampleVc);

    const fromPdf = await bakingService.extractFromBuffer(rendered.pdf, "application/pdf");
    expect(fromPdf.format).toBe("pdf");
    expect(fromPdf.payload).toEqual(sampleVc);
  }, 15_000);

  it("shrinks long 65+ character recipient names deterministically and emits RenderWarningDto when hitting minFontSize", () => {
    const shortFit = fitTextToBox(
      "Ada Lovelace",
      {
        id: "name-box",
        type: "text",
        binding: "{{recipient_name}}",
        x: 100,
        y: 300,
        width: 500,
        height: 80,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 64,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        maxLines: 1,
      },
      false,
    );
    expect(shortFit.fittedFontSize).toBe(64);
    expect(shortFit.warning).toBeUndefined();

    const longName = "Maximilian Alexander Bartholomew-Montgomery-Featherstonehaugh III";
    const longFit = fitTextToBox(
      longName,
      {
        id: "name-box",
        type: "text",
        binding: "{{recipient_name}}",
        x: 100,
        y: 300,
        width: 500,
        height: 60,
        fontFamily: "NotoSans",
        minFontSize: 16,
        maxFontSize: 64,
        fontWeight: 700,
        color: "#0f172a",
        align: "center",
        maxLines: 1,
      },
      false,
    );
    expect(longFit.fittedFontSize).toBeLessThan(shortFit.fittedFontSize);
    expect(longFit.fittedFontSize).toBe(16);
    expect(longFit.warning).toBeDefined();
    expect(longFit.warning?.elementId).toBe("name-box");
  });

  it("rejects malicious SVG imports containing <script>, <foreignObject>, or event handlers and extracts Figma merge tags", () => {
    const xssSvgs = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><script>alert(1)</script></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><foreignObject><div>hi</div></foreignObject></svg>`,
      `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600"><rect onload="alert(1)" width="10" height="10"/></svg>`,
    ];
    for (const bad of xssSvgs) {
      expect(() => svgImporter.importSvg(Buffer.from(bad, "utf8"))).toThrow(BadRequestException);
    }

    const figmaSvg = `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800">
        <rect x="0" y="0" width="1200" height="800" fill="#ffffff" />
        <text x="600" y="360" font-size="48" text-anchor="middle" fill="#1e293b">{{recipient_name}}</text>
        <rect id="qr" x="960" y="560" width="160" height="160" fill="#e2e8f0" />
        <rect id="logo" x="520" y="80" width="160" height="80" fill="#e2e8f0" />
      </svg>
    `;
    const imported = svgImporter.importSvg(Buffer.from(figmaSvg, "utf8"));
    expect(imported.widthPx).toBe(1200);
    expect(imported.heightPx).toBe(800);
    expect(imported.cleanedSvg).not.toContain("{{recipient_name}}");
    expect(
      imported.extractedElements.some(
        (el) => el.type === "text" && el.binding === "{{recipient_name}}",
      ),
    ).toBe(true);
    expect(imported.extractedElements.some((el) => el.type === "qr")).toBe(true);
    expect(imported.extractedElements.some((el) => el.type === "logo")).toBe(true);
  });

  it("enforces OB 3.0 §5.3.1 PNG openbadgecredential iTXt keyword, single-chunk deduplication, legacy openbadges fallback, and bounds checks (F025 AC-1)", async () => {
    const baseRendered = await renderService.renderBadgeArtifacts({
      design: buildDefaultDesignConfig("BADGE", "BADGE_SQUARE"),
      data: {
        credentialId: "cred-png-ob3",
        recipientName: "Ada Lovelace",
        achievementName: "OB3 Badge",
        achievementDescription: "Spec-compliant PNG badge.",
        issuerName: "Acme",
        issuedAt: new Date("2026-12-01T00:00:00.000Z"),
        verificationUrl: "https://acme.example/c/cred-png-ob3",
      },
      signedPayloadJson: { id: "https://acme.example/c/1", type: ["OpenBadgeCredential"] },
    });

    // Helper to list all iTXt keywords in a PNG buffer
    const readItxtKeywords = (buf: Buffer): string[] => {
      const keywords: string[] = [];
      let offset = 8;
      while (offset + 12 <= buf.length) {
        const len = buf.readUInt32BE(offset);
        const type = buf.subarray(offset + 4, offset + 8).toString("ascii");
        if (type === "iTXt") {
          const data = buf.subarray(offset + 8, offset + 8 + len);
          const kwEnd = data.indexOf(0x00);
          if (kwEnd > 0) keywords.push(data.subarray(0, kwEnd).toString("latin1"));
        }
        offset += 12 + len;
      }
      return keywords;
    };

    expect(readItxtKeywords(baseRendered.png)).toEqual(["openbadgecredential"]);

    // Construct a PNG containing an earlier legacy "openbadges" chunk AND a later "openbadgecredential" chunk
    const makeRawItxtChunk = (keyword: string, text: string, truncated = false): Buffer => {
      const data = truncated
        ? Buffer.concat([Buffer.from(keyword, "latin1"), Buffer.from([0x00, 0x00])])
        : Buffer.concat([
            Buffer.from(keyword, "latin1"),
            Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00]),
            Buffer.from(text, "utf8"),
          ]);
      const lenBuf = Buffer.alloc(4);
      lenBuf.writeUInt32BE(data.length, 0);
      return Buffer.concat([lenBuf, Buffer.from("iTXt", "ascii"), data, Buffer.alloc(4)]);
    };

    // Strip existing iTXt and inject legacy before IEND
    const iendOffset = baseRendered.png.indexOf(Buffer.from("IEND", "ascii")) - 4;
    const prefix = baseRendered.png.subarray(0, iendOffset);
    const iend = baseRendered.png.subarray(iendOffset);

    // Legacy-only PNG should extract cleanly via fallback
    const legacyOnlyPng = Buffer.concat([
      baseRendered.png.subarray(0, 8),
      makeRawItxtChunk("openbadges", JSON.stringify({ id: "legacy-only" })),
      iend,
    ]);
    expect(bakingService.extractFromPng(legacyOnlyPng)).toEqual({ id: "legacy-only" });

    // Earlier legacy chunk must NOT shadow subsequent openbadgecredential chunk
    const dualChunkPng = Buffer.concat([
      baseRendered.png.subarray(0, 8),
      makeRawItxtChunk("openbadges", JSON.stringify({ id: "old-legacy" })),
      makeRawItxtChunk("openbadgecredential", JSON.stringify({ id: "new-ob3" })),
      iend,
    ]);
    expect(bakingService.extractFromPng(dualChunkPng)).toEqual({ id: "new-ob3" });

    // Re-baking dual-chunk PNG strips both legacy and previous OB3 chunks leaving exactly one openbadgecredential chunk
    const rebaked = bakingService.bakePng(dualChunkPng, { id: "rebaked-final" });
    expect(readItxtKeywords(rebaked)).toEqual(["openbadgecredential"]);
    expect(bakingService.extractFromPng(rebaked)).toEqual({ id: "rebaked-final" });

    // Malformed truncated iTXt chunk fails closed with BadRequestException
    const malformedPng = Buffer.concat([
      prefix.subarray(0, 8),
      makeRawItxtChunk("openbadgecredential", "", true),
      iend,
    ]);
    expect(() => bakingService.extractFromPng(malformedPng)).toThrow(BadRequestException);
  });

  it("enforces OB 3.0 §5.3.2 SVG CDATA baking, normative namespace, XSS containment, self-closing rejection, and legacy XML fallback (F025 AC-2)", () => {
    const adversarialPayload: Record<string, unknown> = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "https://acme.example/api/public/credentials/xss-test",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      credentialSubject: {
        name: "]]><script>alert(1)</script> onload=1 url(javascript:alert(1))",
        achievement: {
          name: "Security & Defense > All <script>",
        },
      },
    };

    const baseSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:openbadges="https://purl.imsglobal.org/spec/ob/v3p0" viewBox="0 0 400 400"><metadata><openbadges:credential>{"old":1}</openbadges:credential></metadata><rect width="400" height="400" fill="#fff"/></svg>';
    const baked = bakingService.bakeSvg(baseSvg, adversarialPayload);

    expect(baked).toContain('xmlns:openbadges="https://purl.imsglobal.org/ob/v3p0"');
    expect(baked).not.toContain('xmlns:openbadges="https://purl.imsglobal.org/spec/ob/v3p0"');
    expect(baked).not.toContain("<metadata>");
    expect(baked).toContain("<openbadges:credential><![CDATA[");
    expect(baked.match(/<openbadges:credential\b/gi)).toHaveLength(1);
    expect(() =>
      assertSafeSvgPayload("baked-adversarial.svg", "image/svg+xml", Buffer.from(baked, "utf8")),
    ).not.toThrow();

    // Round-trip preserves exact adversarial payload string
    expect(bakingService.extractFromSvg(Buffer.from(baked, "utf8"))).toEqual(adversarialPayload);

    // Self-closing <svg .../> is rejected cleanly
    expect(() =>
      bakingService.bakeSvg('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"/>', {
        id: "x",
      }),
    ).toThrow(BadRequestException);

    // Backward-compatible extraction of legacy XML-escaped <metadata><openbadges:credential> SVGs
    const legacySvg =
      '<svg xmlns="http://www.w3.org/2000/svg"><metadata><openbadges:credential xmlns:openbadges="https://purl.imsglobal.org/spec/ob/v3p0">{&quot;id&quot;:&quot;legacy-svg&quot;,&quot;note&quot;:&quot;a&#61;b&quot;}</openbadges:credential></metadata></svg>';
    expect(bakingService.extractFromSvg(Buffer.from(legacySvg, "utf8"))).toEqual({
      id: "legacy-svg",
      note: "a=b",
    });
  });
});
