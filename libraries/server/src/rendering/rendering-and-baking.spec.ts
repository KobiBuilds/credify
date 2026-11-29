import { BadRequestException } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";
import type { StorageService } from "../providers/storage/storage.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import {
  CredentialRenderService,
  buildDefaultTemplateConfig,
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
      template: buildDefaultTemplateConfig("CERTIFICATE_A4_LANDSCAPE"),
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
  });
});
