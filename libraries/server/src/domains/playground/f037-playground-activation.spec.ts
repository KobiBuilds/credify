import { NotFoundException, ServiceUnavailableException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import { StarterAssetService, encodePngRgbOrRgba } from "../../rendering/starter-asset.service.js";
import { PlanLimitExceededException } from "../billing/plan-limit-exceeded.exception.js";
import { WorkspaceActivationService } from "../workspaces/workspace-activation.service.js";
import {
  MAX_CONCURRENT_PLAYGROUND_RENDERS,
  PLAYGROUND_PREVIEW_MAX_WIDTH_PX,
  PLAYGROUND_WATERMARK_TEXT,
  PlaygroundService,
} from "./playground.service.js";

describe("F037 Server Unit Suite — PlaygroundService, StarterAssetService Cache Isolation & WorkspaceActivationService", () => {
  it("isolates playgroundTintedCache (capped at 32) from tenant tintedCache in StarterAssetService", () => {
    const starterService = new StarterAssetService();
    const tinyPng = encodePngRgbOrRgba({
      width: 2,
      height: 2,
      colorType: 6,
      channels: 4,
      pixels: new Uint8Array([29, 45, 78, 255, 29, 45, 78, 255, 29, 45, 78, 255, 0, 0, 0, 0]),
    });
    vi.spyOn(starterService, "loadRawStarterPng").mockReturnValue(tinyPng);

    // Prime tenant tint cache with 1 color
    starterService.getStarterPngBuffer("badge_tech_hex", {
      tintMode: "CUSTOM",
      accentColorHex: "#112233",
    });
    expect(starterService.getTintCacheSizes()).toEqual({ tenant: 1, playground: 0 });

    // Flood playground cache with 35 distinct colors — capped at 32, tenant cache untouched!
    for (let i = 0; i < 35; i += 1) {
      const hex = `#${i.toString(16).padStart(2, "0")}4488`;
      starterService.getStarterPngBuffer("badge_tech_hex", {
        tintMode: "CUSTOM",
        accentColorHex: hex,
        usePlaygroundCache: true,
      });
    }
    expect(starterService.getTintCacheSizes()).toEqual({ tenant: 1, playground: 32 });
  });

  it("lists 24 starters with thumbnail URLs, serves PNG thumbnails (legacy + SVG), and enforces 3-slot render concurrency semaphore", async () => {
    const starterService = new StarterAssetService();
    const pendingResolvers: Array<() => void> = [];
    const renderPreviewMock = vi.fn(async (input: Record<string, unknown>) => {
      await new Promise<void>((resolve) => {
        pendingResolvers.push(resolve);
      });
      return {
        format: "png" as const,
        contentType: "image/png",
        dataUrl: "data:image/png;base64,AA==",
        rawBuffer: Buffer.from([0x89, 0x50, 0x4e, 0x47]),
        widthPx: 800,
        heightPx: 566,
        warnings: [],
        _input: input,
      };
    });

    const service = new PlaygroundService(starterService, {
      renderPreview: renderPreviewMock,
    } as never);

    const starters = service.listStarters();
    expect(starters).toHaveLength(24);
    expect(starters[0]?.thumbnailUrl).toBe(
      `/api/public/playground/starters/${starters[0]?.key}/thumbnail`,
    );

    const rawThumb = service.getStarterThumbnail("cert_classic_academic");
    expect(rawThumb.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    const svgThumb = service.getStarterThumbnail("cert_certification_guilloche");
    expect(svgThumb.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(() => service.getStarterThumbnail("nonexistent_starter")).toThrow(NotFoundException);

    // Start 3 concurrent renders (fills MAX_CONCURRENT_PLAYGROUND_RENDERS = 3)
    const dto = {
      starterKey: "cert_classic_academic" as const,
      accentColorHex: "#4F46E5",
      issuerName: "Acme Academy",
      achievementName: "Cloud Architect",
      achievementDescription: "Mastered cloud security.",
      recipientName: "Ada Lovelace",
    };

    const p1 = service.renderPreviewPng(dto);
    const p2 = service.renderPreviewPng(dto);
    const p3 = service.renderPreviewPng(dto);
    expect(service.getActiveRenderCount()).toBe(MAX_CONCURRENT_PLAYGROUND_RENDERS);

    // 4th concurrent render rejects immediately with 503 PLAYGROUND_BUSY
    await expect(service.renderPreviewPng(dto)).rejects.toBeInstanceOf(ServiceUnavailableException);

    // Release all 3 in-flight renders
    for (const resolve of pendingResolvers) {
      resolve();
    }
    const [b1] = await Promise.all([p1, p2, p3]);
    expect(b1.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    expect(service.getActiveRenderCount()).toBe(0);

    // Verify watermark, width cap, isolated cache, and safe /try verification URL
    expect(renderPreviewMock).toHaveBeenCalledWith(
      expect.objectContaining({
        format: "png",
        maxWidthPx: PLAYGROUND_PREVIEW_MAX_WIDTH_PX,
        watermarkText: PLAYGROUND_WATERMARK_TEXT,
        usePlaygroundCache: true,
        isTest: false,
        data: expect.objectContaining({
          verificationUrl: expect.stringMatching(/\/try$/),
        }),
      }),
    );
  });

  it("computes workspace activation status and handles quickIssueSelf with reuse, auto-create, and quota fallback", async () => {
    const prismaMock = {
      designTemplate: {
        count: vi.fn(async () => 1),
        findFirst: vi.fn(async () => null),
      },
      achievement: {
        count: vi.fn(async () => 0),
        findFirst: vi.fn(async () => null),
      },
      issuedCredential: {
        count: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
          where.firstViewedAt ? 1 : 2,
        ),
        findFirst: vi.fn(async () => ({ publicCode: "pub_abc12345" })),
      },
      credentialAnalyticsDaily: {
        count: vi.fn(async () => 0),
      },
    };

    const orgRepo = {
      findBrandingById: vi.fn(async () => ({
        logoUrl: null,
        brandPrimaryColor: "#0F766E",
      })),
    };
    const starterService = new StarterAssetService();
    const createDesign = vi.fn(async () => {
      throw new PlanLimitExceededException({
        metric: "designs",
        planKey: "free",
        currentUsage: 5,
        requestedDelta: 1,
        effectiveLimit: 5,
      });
    });
    const createAchievement = vi.fn(async () => {
      throw new PlanLimitExceededException({
        metric: "achievements",
        planKey: "free",
        currentUsage: 10,
        requestedDelta: 1,
        effectiveLimit: 10,
      });
    });
    const issueCredentialV1 = vi.fn(async () => ({
      id: "crd_0196f8a2b3c47abc8def012345",
      publicCode: "pub_quick_self_1",
    }));

    const service = new WorkspaceActivationService(
      prismaMock as never,
      orgRepo as never,
      starterService,
      { createDesign } as never,
      { createAchievement } as never,
      { issueCredentialV1 } as never,
      { getConfiguredBaseOrigin: () => "https://credify.test" } as never,
      {
        buildCredentialPortalUrl: vi.fn(async () => "https://credify.test/c/pub_quick_self_1"),
      } as never,
    );

    const status = await service.getActivationStatus("org_1", "ws_1");
    expect(status).toEqual({
      hasBranding: true,
      hasDesign: true,
      hasAchievement: false,
      hasIssuedCredential: true,
      hasViewedPortal: true,
      firstCredentialPublicCode: "pub_abc12345",
      completedSteps: 4,
      totalSteps: 4,
    });

    // When both designs and achievements quotas are full, quickIssueSelf falls back cleanly to headless ad-hoc issuance!
    const actor = {
      id: "usr_1",
      email: "founder@acme.edu",
      name: "Ada Founder",
      emailVerifiedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    const issued = await service.quickIssueSelf("org_1", "ws_1", actor as never);
    expect(issued).toEqual({
      credentialId: "crd_0196f8a2b3c47abc8def012345",
      publicCode: "pub_quick_self_1",
      portalUrl: "https://credify.test/c/pub_quick_self_1",
    });
    expect(createDesign).toHaveBeenCalledTimes(1);
    expect(createAchievement).toHaveBeenCalledTimes(1);
    expect(issueCredentialV1).toHaveBeenCalledWith(
      "org_1",
      "ws_1",
      expect.objectContaining({
        achievementName: "Verified Member Credential",
        recipientEmail: "founder@acme.edu",
        recipientName: "Ada Founder",
        isTest: false,
        sendRecipientEmail: true,
      }),
      undefined,
      { actorUser: actor },
    );
  });
});
