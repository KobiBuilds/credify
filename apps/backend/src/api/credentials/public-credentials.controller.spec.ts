import type { Response } from "express";
import { describe, expect, it, vi } from "vitest";
import type {
  AnalyticsService,
  CredentialArtifactService,
  CredentialsService,
  PublicPortalService,
} from "@credify/server";
import { PublicCredentialsController } from "./public-credentials.controller.js";

function createMockResponse() {
  const headers = new Map<string, string>();
  let statusCode = 200;
  let body: unknown = null;

  const res = {
    vary: vi.fn().mockReturnThis(),
    status: vi.fn((code: number) => {
      statusCode = code;
      return res;
    }),
    setHeader: vi.fn((name: string, value: string) => {
      headers.set(name.toLowerCase(), value);
      return res;
    }),
    json: vi.fn((payload: unknown) => {
      body = payload;
      return res;
    }),
    send: vi.fn((payload: unknown) => {
      body = payload;
      return res;
    }),
    end: vi.fn(() => res),
  };

  return {
    res: res as unknown as Response,
    getStatus: () => statusCode,
    getHeader: (name: string) => headers.get(name.toLowerCase()),
    getBody: () => body,
    varyMock: res.vary,
  };
}

describe("PublicCredentialsController JSON-LD download analytics (QA-009)", () => {
  function buildController() {
    const credentialsService = {
      getPublicCredential: vi.fn().mockResolvedValue({
        id: "cred-jsonld-1",
        organizationId: "org-1",
        workspaceId: "ws-1",
        achievementId: "ach-1",
        visibility: "PUBLIC",
        proofFormat: "DATA_INTEGRITY",
        signedPayloadJson: {
          "@context": ["https://www.w3.org/ns/credentials/v2"],
          id: "https://api.example.test/api/public/credentials/cred-jsonld-1",
          type: ["VerifiableCredential", "OpenBadgeCredential"],
        },
      }),
    } as unknown as CredentialsService;

    const artifactService = {
      loadPublicPreviewArtifact: vi.fn().mockResolvedValue({
        body: Buffer.from("webp-bytes"),
        contentType: "image/webp",
        etag: 'W/"pv-w-1234567890abcdef"',
        visibility: "PUBLIC",
        searchEngineIndexing: true,
      }),
    } as unknown as CredentialArtifactService;
    const publicPortalService = {
      resolveEffectivePortalHost: vi.fn().mockReturnValue("app.example.test"),
      resolveHostContext: vi.fn().mockResolvedValue({
        isCustomDomain: false,
        hostname: "app.example.test",
        issuer: null,
        workspaceId: null,
      }),
      resolveCredentialSearchEngineIndexing: vi.fn().mockResolvedValue(true),
    } as unknown as PublicPortalService;
    const analyticsService = {
      recordDownload: vi.fn().mockResolvedValue(undefined),
    } as unknown as AnalyticsService;

    const controller = new PublicCredentialsController(
      credentialsService,
      artifactService,
      publicPortalService,
      analyticsService,
    );

    return { controller, analyticsService, artifactService };
  }

  it("records jsonld download analytics when download=1 is requested on raw JSON-LD", async () => {
    const { controller, analyticsService } = buildController();
    const mock = createMockResponse();

    await controller.getPublicCredential(
      "cred-jsonld-1",
      "application/vc+ld+json",
      "app.example.test",
      undefined,
      undefined,
      "jsonld",
      "1",
      mock.res,
    );

    expect(mock.getStatus()).toBe(200);
    expect(mock.getHeader("content-disposition")).toBe(
      'attachment; filename="credential-cred-jsonld-1.json"',
    );
    expect(analyticsService.recordDownload).toHaveBeenCalledTimes(1);
    expect(analyticsService.recordDownload).toHaveBeenCalledWith("cred-jsonld-1", "jsonld");
  });

  it("does not record download analytics for non-download JSON-LD reads or envelope reads", async () => {
    const { controller, analyticsService } = buildController();
    const readMock = createMockResponse();

    await controller.getPublicCredential(
      "cred-jsonld-1",
      "application/ld+json",
      "app.example.test",
      undefined,
      undefined,
      "jsonld",
      undefined,
      readMock.res,
    );
    expect(readMock.getStatus()).toBe(200);
    expect(readMock.getHeader("content-disposition")).toBeUndefined();
    expect(analyticsService.recordDownload).not.toHaveBeenCalled();

    const envelopeMock = createMockResponse();
    await controller.getPublicCredential(
      "cred-jsonld-1",
      "application/json",
      "app.example.test",
      undefined,
      undefined,
      "envelope",
      "1",
      envelopeMock.res,
    );
    expect(envelopeMock.getStatus()).toBe(200);
    expect(analyticsService.recordDownload).not.toHaveBeenCalled();
  });

  it("keeps JSON-LD download non-fatal if analyticsService.recordDownload rejects", async () => {
    const { controller, analyticsService } = buildController();
    vi.mocked(analyticsService.recordDownload).mockRejectedValueOnce(new Error("analytics down"));
    const mock = createMockResponse();

    await controller.getPublicCredential(
      "cred-jsonld-1",
      "*/*",
      "app.example.test",
      undefined,
      undefined,
      "jsonld",
      "true",
      mock.res,
    );

    expect(mock.getStatus()).toBe(200);
    expect(typeof mock.getBody()).toBe("string");
    expect(analyticsService.recordDownload).toHaveBeenCalledWith("cred-jsonld-1", "jsonld");
  });

  it("negotiates WebP previews via Accept header, sets Vary: Accept + ETag, and returns 304 on matching If-None-Match", async () => {
    const { controller, artifactService } = buildController();
    const webpMock = createMockResponse();

    await controller.getPublicPreview(
      "cred-jsonld-1",
      "certificate",
      "app.example.test",
      undefined,
      undefined,
      "image/avif,image/webp,image/png,*/*;q=0.8",
      undefined,
      webpMock.res,
    );

    expect(artifactService.loadPublicPreviewArtifact).toHaveBeenCalledWith(
      "cred-jsonld-1",
      "certificate",
      "app.example.test",
      { preferWebp: true },
    );
    expect(webpMock.varyMock).toHaveBeenCalledWith("Accept");
    expect(webpMock.getStatus()).toBe(200);
    expect(webpMock.getHeader("content-type")).toBe("image/webp");
    expect(webpMock.getHeader("etag")).toBe('W/"pv-w-1234567890abcdef"');
    expect(webpMock.getHeader("cache-control")).toBe("public, max-age=300");

    const notModifiedMock = createMockResponse();
    await controller.getPublicPreview(
      "cred-jsonld-1",
      "certificate",
      "app.example.test",
      undefined,
      undefined,
      "image/webp",
      'W/"pv-w-1234567890abcdef"',
      notModifiedMock.res,
    );

    expect(notModifiedMock.getStatus()).toBe(304);
    expect(notModifiedMock.getBody()).toBeNull();
  });
});
