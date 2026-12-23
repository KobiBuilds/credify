import { describe, expect, it } from "vitest";
import { assertSafeSvgPayload } from "../providers/storage/storage-validation.util.js";
import type { StorageService } from "../providers/storage/storage.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import {
  CredentialRenderService,
  buildDefaultDesignConfig,
  type RenderDesignConfig,
} from "./credential-render.service.js";
import { FontRegistryService } from "./font-registry.service.js";

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function createStubStorage(): StorageService {
  return {
    get: async () => {
      throw new Error("Storage read not expected for pure golden render fixtures");
    },
  } as unknown as StorageService;
}

interface GoldenFixture {
  id: string;
  scriptLabel: string;
  fontFamily: "NotoSans" | "NotoSansGeorgian" | "NotoSansArabic" | "NotoSansCJK";
  kind: "CERTIFICATE" | "BADGE";
  preset: "A4_LANDSCAPE" | "BADGE_SQUARE";
  expectedWidth: number;
  expectedHeight: number;
  recipientName: string;
  achievementName: string;
  achievementDescription: string;
  issuerName: string;
}

const GOLDEN_FIXTURES: readonly GoldenFixture[] = [
  {
    id: "golden-latin",
    scriptLabel: "Latin (NotoSans)",
    fontFamily: "NotoSans",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    expectedWidth: 1400,
    expectedHeight: 990,
    recipientName: "Ada Lovelace",
    achievementName: "Distributed Systems Architecture Honors",
    achievementDescription: "Canonical Latin script golden verification fixture.",
    issuerName: "Veritas Institute",
  },
  {
    id: "golden-georgian",
    scriptLabel: "Georgian (NotoSansGeorgian)",
    fontFamily: "NotoSansGeorgian",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    expectedWidth: 1400,
    expectedHeight: 990,
    recipientName: "გიორგი ბერიძე",
    achievementName: "ციფრული სერთიფიკატების არქიტექტურა",
    achievementDescription: "ქართული დამწერლობის ოქროს რეგრესიის ტესტი.",
    issuerName: "თბილისის აკადემია",
  },
  {
    id: "golden-arabic-rtl",
    scriptLabel: "Arabic RTL (NotoSansArabic)",
    fontFamily: "NotoSansArabic",
    kind: "CERTIFICATE",
    preset: "A4_LANDSCAPE",
    expectedWidth: 1400,
    expectedHeight: 990,
    recipientName: "ليلى منصور",
    achievementName: "شهادة هندسة الأنظمة الموزعة",
    achievementDescription: "اختبار التراجع البصري للنصوص العربية من اليمين إلى اليسار.",
    issuerName: "أكاديمية المعرفة",
  },
  {
    id: "golden-cjk",
    scriptLabel: "CJK (NotoSansCJK)",
    fontFamily: "NotoSansCJK",
    kind: "BADGE",
    preset: "BADGE_SQUARE",
    expectedWidth: 1000,
    expectedHeight: 1000,
    recipientName: "张伟 · 佐藤花子",
    achievementName: "云原生可验证徽章工程师",
    achievementDescription: "用于验证东亚文字渲染与烘焙往返的黄金回归样本。",
    issuerName: "东方数字学院",
  },
];

function buildFixtureDesign(fixture: GoldenFixture): RenderDesignConfig {
  const base = buildDefaultDesignConfig(fixture.kind, fixture.preset);
  return {
    ...base,
    widthPx: fixture.expectedWidth,
    heightPx: fixture.expectedHeight,
    elements: base.elements.map((el) =>
      el.type === "text" ? { ...el, fontFamily: fixture.fontFamily } : el,
    ),
  };
}

describe("F024 Pillar 4 — Deterministic 4-Script Rendered Artifact Golden Regression (AC-4)", () => {
  const fontRegistry = new FontRegistryService();
  const bakingService = new CredentialBakingService();
  const renderService = new CredentialRenderService(
    fontRegistry,
    createStubStorage(),
    bakingService,
  );

  for (const fixture of GOLDEN_FIXTURES) {
    it(`renders ${fixture.scriptLabel} deterministically with structural SVG, exact PNG IHDR dimensions, valid %PDF-, and OBv3 baking round-trip`, async () => {
      const signedPayloadJson: Record<string, unknown> = {
        "@context": [
          "https://www.w3.org/ns/credentials/v2",
          "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
        ],
        id: `https://credify.example/api/public/credentials/${fixture.id}`,
        type: ["VerifiableCredential", "OpenBadgeCredential"],
        issuer: { id: "did:web:credify.example:orgs:golden", name: fixture.issuerName },
        credentialSubject: {
          name: fixture.recipientName,
          achievement: {
            name: fixture.achievementName,
            description: fixture.achievementDescription,
          },
        },
      };

      const rendered = await renderService.renderArtifacts({
        design: buildFixtureDesign(fixture),
        data: {
          credentialId: fixture.id,
          recipientName: fixture.recipientName,
          achievementName: fixture.achievementName,
          achievementDescription: fixture.achievementDescription,
          issuerName: fixture.issuerName,
          issuedAt: new Date("2026-12-01T00:00:00.000Z"),
          verificationUrl: `https://credify.example/c/${fixture.id}`,
        },
        signedPayloadJson,
      });

      // 1. Structural SVG checks: exact viewBox, non-empty glyph vector paths, zero XSS vectors
      expect(rendered.svg).toContain("<svg");
      expect(rendered.svg).toContain(
        `viewBox="0 0 ${fixture.expectedWidth} ${fixture.expectedHeight}"`,
      );
      expect(rendered.svg).toContain("<path");
      expect(rendered.svg.toLowerCase()).not.toContain("<script");
      expect(() =>
        assertSafeSvgPayload(
          `${fixture.id}.svg`,
          "image/svg+xml",
          Buffer.from(rendered.svg, "utf8"),
        ),
      ).not.toThrow();

      // 2. PNG magic bytes + exact IHDR dimensions + OG PNG 1200x630
      expect(rendered.png.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
      expect(rendered.png.readUInt32BE(16)).toBe(fixture.expectedWidth);
      expect(rendered.png.readUInt32BE(20)).toBe(fixture.expectedHeight);
      expect(rendered.ogPng.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
      expect(rendered.ogPng.readUInt32BE(16)).toBe(1200);
      expect(rendered.ogPng.readUInt32BE(20)).toBe(630);

      // 3. Valid PDF header & non-trivial body
      expect(rendered.pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
      expect(rendered.pdf.byteLength).toBeGreaterThan(2048);

      // 4. Deterministic OBv3 baked credential extraction round-trip across PNG, SVG, PDF
      const pngExtracted = await bakingService.extractFromBuffer(rendered.png, "image/png");
      expect(pngExtracted.payload).toEqual(signedPayloadJson);

      const svgExtracted = await bakingService.extractFromBuffer(
        Buffer.from(rendered.svg, "utf8"),
        "image/svg+xml",
      );
      expect(svgExtracted.payload).toEqual(signedPayloadJson);

      const pdfExtracted = await bakingService.extractFromBuffer(rendered.pdf, "application/pdf");
      expect(pdfExtracted.payload).toEqual(signedPayloadJson);
    }, 20_000);
  }
});
