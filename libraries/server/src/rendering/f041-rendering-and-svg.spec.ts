import { describe, expect, it } from "vitest";
import type { StorageService } from "../providers/storage/storage.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import { CredentialRenderService, type RenderDesignConfig } from "./credential-render.service.js";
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

describe("F041 Design Studio Fonts, Bindings & Paired SVG Placeholder Stripping", () => {
  const fontRegistry = new FontRegistryService();
  const bakingService = new CredentialBakingService();
  const renderService = new CredentialRenderService(
    fontRegistry,
    createStubStorage(),
    bakingService,
  );
  const svgImporter = new SvgTemplateImporter();

  it("loads bundled SIL OFL-1.1 NotoSerif and DancingScript fonts (weights 400 and 700)", () => {
    const fonts = fontRegistry.getFonts();
    const serifWeights = fonts.filter((f) => f.name === "NotoSerif").map((f) => f.weight);
    const scriptWeights = fonts.filter((f) => f.name === "DancingScript").map((f) => f.weight);
    expect(serifWeights.sort()).toEqual([400, 700]);
    expect(scriptWeights.sort()).toEqual([400, 700]);
  });

  it("strips BOTH self-closing and paired placeholder <rect> tags in SvgTemplateImporter while preserving background geometry", () => {
    const inputSvg = [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 848" width="1200" height="848">`,
      `  <rect id="bg_frame" x="0" y="0" width="1200" height="848" fill="#fafaf9" />`,
      `  <rect id="field:recipient_name" x="150" y="280" width="900" height="80" fill="#e2e8f0"></rect>`,
      `  <rect id="logo" x="520" y="60" width="160" height="120" fill="#cbd5e1"><title>Org Logo Placeholder</title></rect>`,
      `  <rect id="qr" x="980" y="660" width="140" height="140" fill="#94a3b8" />`,
      `</svg>`,
    ].join("\n");

    const imported = svgImporter.importSvg(Buffer.from(inputSvg, "utf8"));
    expect(imported.extractedElements).toHaveLength(3);
    expect(imported.extractedElements.map((e) => e.type).sort()).toEqual(["logo", "qr", "text"]);
    expect(imported.cleanedSvg).toContain('id="bg_frame"');
    expect(imported.cleanedSvg).not.toContain('id="field:recipient_name"');
    expect(imported.cleanedSvg).not.toContain('id="logo"');
    expect(imported.cleanedSvg).not.toContain('id="qr"');
    expect(imported.cleanedSvg).not.toContain("Org Logo Placeholder");
  });

  it("renders NotoSerif, DancingScript, and {{valid_from}}/{{expires_at}}/{{public_code}} bindings cleanly", async () => {
    const design: RenderDesignConfig = {
      kind: "CERTIFICATE",
      preset: "A4_LANDSCAPE",
      widthPx: 1200,
      heightPx: 848,
      transparentBg: false,
      elements: [
        {
          id: "t_recipient",
          type: "text",
          binding: "{{recipient_name}}",
          x: 100,
          y: 200,
          width: 1000,
          height: 90,
          fontFamily: "NotoSerif",
          minFontSize: 20,
          maxFontSize: 56,
          fontWeight: 700,
          color: "#0F172A",
          align: "center",
          maxLines: 1,
        },
        {
          id: "t_signature",
          type: "text",
          binding: "Signed by {{issuer_name}}",
          x: 100,
          y: 340,
          width: 1000,
          height: 70,
          fontFamily: "DancingScript",
          minFontSize: 18,
          maxFontSize: 44,
          fontWeight: 400,
          color: "#1E293B",
          align: "center",
          maxLines: 1,
        },
        {
          id: "t_dates",
          type: "text",
          binding: "Code {{public_code}} · Valid {{valid_from}} · Expires {{expires_at}}",
          x: 100,
          y: 460,
          width: 1000,
          height: 50,
          fontFamily: "NotoSans",
          minFontSize: 14,
          maxFontSize: 24,
          fontWeight: 400,
          color: "#475569",
          align: "center",
          maxLines: 1,
        },
      ],
    };

    const preview = await renderService.renderPreview({
      design,
      data: {
        credentialId: "crd_test_1",
        publicCode: "ABCD1234",
        recipientName: "Ada Lovelace",
        achievementName: "Diploma in Computation",
        achievementDescription: "Verified excellence",
        issuerName: "Veritas Academy",
        issuedAt: new Date("2026-12-01T00:00:00.000Z"),
        validFrom: "2026-12-01T10:00:00.000Z",
        expiresAt: "2028-12-01T10:00:00.000Z",
        verificationUrl: "https://credify.example/c/ABCD1234",
      },
      format: "png",
    });

    expect(preview.contentType).toBe("image/png");
    expect(preview.dataUrl.startsWith("data:image/png;base64,")).toBe(true);
    expect(preview.rawBuffer.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  });
});
