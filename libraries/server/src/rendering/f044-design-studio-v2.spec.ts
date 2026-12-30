import { BadRequestException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { DesignsService } from "../domains/designs/designs.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import { CredentialRenderService, resolveTemplateBinding } from "./credential-render.service.js";
import { FontRegistryService } from "./font-registry.service.js";
import { StarterAssetService } from "./starter-asset.service.js";

describe("F044 — Static OFL Fonts (Cinzel/GreatVibes), UTC dateFormat & Sample Preview Validation", () => {
  const fontRegistry = new FontRegistryService();
  const starterAssets = new StarterAssetService();
  const baking = new CredentialBakingService();
  const storageStub = {
    getObject: vi.fn(),
    putObject: vi.fn(),
    getUrl: vi.fn(),
  };
  const renderService = new CredentialRenderService(
    fontRegistry,
    storageStub as never,
    baking,
    starterAssets,
  );

  const sampleData = {
    credentialId: "crd_f044_test",
    publicCode: "F044-TEST",
    recipientName: "Ada Lovelace",
    achievementName: "Distributed Systems Honors",
    achievementDescription: "Mastery of verifiable credentials.",
    issuerName: "Veritas Institute",
    issuedAt: new Date("2026-01-05T14:30:00.000Z"),
    validFrom: new Date("2026-01-05T14:30:00.000Z"),
    expiresAt: new Date("2028-01-05T14:30:00.000Z"),
    verificationUrl: "https://verify.example.edu/c/crd_f044_test",
  };

  it("loads static Cinzel (400/700) and GreatVibes (400) fonts and renders Satori PNG cleanly with weight clamping", async () => {
    const fonts = fontRegistry.getFonts();
    expect(fonts.some((f) => f.name === "Cinzel" && f.weight === 400)).toBe(true);
    expect(fonts.some((f) => f.name === "Cinzel" && f.weight === 700)).toBe(true);
    expect(fonts.some((f) => f.name === "GreatVibes" && f.weight === 400)).toBe(true);

    const preview = await renderService.renderPreview({
      organizationId: "org_f044",
      design: {
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1684,
        heightPx: 1191,
        transparentBg: false,
        starterKey: "cert_certification_guilloche",
        tintMode: "CUSTOM",
        accentColorHex: "#4338ca",
        elements: [
          {
            id: "heading",
            type: "text",
            binding: "CERTIFICATE OF EXCELLENCE",
            x: 200,
            y: 180,
            width: 1284,
            height: 80,
            fontFamily: "Cinzel",
            minFontSize: 28,
            maxFontSize: 48,
            fontWeight: 700,
            color: "#1e293b",
            align: "center",
          },
          {
            id: "sig",
            type: "text",
            binding: "Dr. Elena Vance",
            x: 300,
            y: 820,
            width: 500,
            height: 110,
            fontFamily: "GreatVibes",
            minFontSize: 32,
            maxFontSize: 64,
            // Requesting 700 on single-weight GreatVibes must clamp cleanly to 400
            fontWeight: 700,
            color: "#0f172a",
            align: "center",
          },
          {
            id: "cjk-in-cinzel",
            type: "text",
            binding: "東京大学 認定証",
            x: 200,
            y: 520,
            width: 1284,
            height: 90,
            // CJK script inside Cinzel detects NotoSansCJK and must clamp 700 -> 400
            fontFamily: "Cinzel",
            minFontSize: 20,
            maxFontSize: 40,
            fontWeight: 700,
            color: "#0f172a",
            align: "center",
          },
          {
            id: "issued-long",
            type: "text",
            binding: "Awarded on {{issued_at}}",
            x: 200,
            y: 680,
            width: 1284,
            height: 60,
            fontFamily: "NotoSans",
            minFontSize: 16,
            maxFontSize: 28,
            fontWeight: 400,
            color: "#334155",
            align: "center",
            dateFormat: "long",
          },
        ],
      },
      data: sampleData,
      format: "png",
      maxWidthPx: 800,
    });

    expect(preview.rawBuffer.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(
      true,
    );
    expect(preview.rawBuffer.byteLength).toBeGreaterThan(2_000);
  }, 20_000);

  it("applies dateFormat in both resolveTemplateBinding and evaluateLayoutWarnings (preflight parity)", () => {
    expect(resolveTemplateBinding("{{issued_at}}", sampleData)).toBe("2026-01-05");
    expect(resolveTemplateBinding("{{issued_at}}", sampleData, "long")).toBe("January 5, 2026");
    expect(resolveTemplateBinding("{{valid_from}}", sampleData, "short")).toBe("Jan 5, 2026");
    expect(resolveTemplateBinding("{{expires_at}}", sampleData, "dmy")).toBe("5 Jan 2028");

    // Narrow box fits "2026-01-05" (10 chars) at 24px, but overflows on "January 5, 2026" (15 chars)
    const warningsIso = renderService.evaluateLayoutWarnings(
      {
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1684,
        heightPx: 1191,
        transparentBg: false,
        elements: [
          {
            id: "dt",
            type: "text",
            binding: "{{issued_at}}",
            x: 100,
            y: 100,
            width: 150,
            height: 40,
            fontFamily: "NotoSans",
            minFontSize: 24,
            maxFontSize: 24,
            fontWeight: 400,
            color: "#0f172a",
            align: "left",
            maxLines: 1,
            dateFormat: "iso",
          },
        ],
      },
      sampleData,
    );
    const warningsLong = renderService.evaluateLayoutWarnings(
      {
        kind: "CERTIFICATE",
        preset: "A4_LANDSCAPE",
        widthPx: 1684,
        heightPx: 1191,
        transparentBg: false,
        elements: [
          {
            id: "dt",
            type: "text",
            binding: "{{issued_at}}",
            x: 100,
            y: 100,
            width: 150,
            height: 40,
            fontFamily: "NotoSans",
            minFontSize: 24,
            maxFontSize: 24,
            fontWeight: 400,
            color: "#0f172a",
            align: "left",
            maxLines: 1,
            dateFormat: "long",
          },
        ],
      },
      sampleData,
    );
    expect(warningsIso).toHaveLength(0);
    expect(warningsLong).toHaveLength(1);
    expect(warningsLong[0]?.reason).toBe("TEXT_OVERFLOW");
  });

  it("rejects invalid dateFormat with 400 INVALID_DESIGN_DATE_FORMAT and strictly validates preview sampleData dates", async () => {
    const designRow = {
      id: "dsn_f044_1",
      organizationId: "org_1",
      workspaceId: "ws_1",
      name: "Cert",
      description: null,
      kind: "CERTIFICATE",
      preset: "A4_LANDSCAPE",
      widthPx: 1684,
      heightPx: 1191,
      transparentBg: false,
      starterKey: "cert_classic_academic",
      tintMode: "ORG_BRAND",
      accentColorHex: null,
      backgroundStorageKey: null,
      backgroundContentType: null,
      elementsJson: [],
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const renderPreviewSpy = vi.fn(async () => ({
      format: "png" as const,
      contentType: "image/png",
      dataUrl: "data:image/png;base64,AA==",
      rawBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
      widthPx: 800,
      heightPx: 566,
      warnings: [],
    }));
    const designsService = new DesignsService(
      {} as never,
      {
        findPortalProfileById: vi.fn(async () => ({
          id: "org_1",
          name: "Veritas",
          brandPrimaryColor: "#4338ca",
          logoStorageKey: null,
          logoUrl: null,
        })),
      } as never,
      { findActiveByIdInWorkspace: vi.fn(async () => designRow) } as never,
      { getUrl: vi.fn(async () => null) } as never,
      {} as never,
      {} as never,
      { renderPreview: renderPreviewSpy } as never,
      starterAssets,
      { getConfiguredBaseOrigin: () => "https://verify.example.edu" } as never,
    );

    // Invalid dateFormat -> 400 INVALID_DESIGN_DATE_FORMAT
    await expect(
      designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
        format: "png",
        draft: {
          elements: [
            {
              id: "t1",
              type: "text",
              binding: "{{issued_at}}",
              x: 100,
              y: 100,
              width: 300,
              height: 50,
              fontFamily: "NotoSans",
              minFontSize: 16,
              maxFontSize: 28,
              fontWeight: 400,
              color: "#0f172a",
              align: "center",
              dateFormat: "us_slash" as never,
            },
          ],
        },
      }),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: "INVALID_DESIGN_DATE_FORMAT" }),
    });

    // Calendar rollover "2026-02-30" & "2026-02-30T00:00:00Z" -> 400 BadRequestException
    await expect(
      designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
        format: "png",
        sampleData: { issuedAt: "2026-02-30" },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
        format: "png",
        sampleData: { issuedAt: "2026-02-30T00:00:00Z" },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Valid ISO timestamp with non-UTC offset crossing UTC midnight succeeds cleanly
    await designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
      format: "png",
      sampleData: { issuedAt: "2026-01-05T23:30:00-05:00" },
    });
    expect(renderPreviewSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issuedAt: new Date("2026-01-06T04:30:00.000Z"),
        }),
      }),
    );

    // Non-string sampleData.validFrom -> 400 BadRequestException
    await expect(
      designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
        format: "png",
        sampleData: { validFrom: 12345 as never },
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    // Blank/null strings fall back cleanly and valid issuedAt is forwarded
    await designsService.previewDesign("org_1", "ws_1", "dsn_f044_1", {
      format: "png",
      sampleData: { issuedAt: "2026-01-05", validFrom: "   ", expiresAt: "" },
    });
    expect(renderPreviewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issuedAt: new Date("2026-01-05T00:00:00.000Z"),
        }),
      }),
    );
  });
});
