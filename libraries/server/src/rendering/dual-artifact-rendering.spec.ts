import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import type { DesignTemplateRepository } from "../database/repositories/design-template.repository.js";
import type { IssuedCredentialRepository } from "../database/repositories/issued-credential.repository.js";
import type { OrganizationRepository } from "../database/repositories/organization.repository.js";
import type { DidService } from "../domains/keys/did.service.js";
import type { StorageService } from "../providers/storage/storage.service.js";
import { CredentialArtifactService } from "./credential-artifact.service.js";
import { CredentialBakingService } from "./credential-baking.service.js";
import { CredentialRenderService, type RenderDesignConfig } from "./credential-render.service.js";
import { FontRegistryService } from "./font-registry.service.js";
import { StarterAssetService, encodePngRgbOrRgba } from "./starter-asset.service.js";

function makeTinyPng(): Buffer {
  return encodePngRgbOrRgba({
    width: 4,
    height: 4,
    colorType: 6,
    channels: 4,
    pixels: new Uint8Array(4 * 4 * 4).fill(255),
  });
}

describe("F030 Dual-Artifact Rendering, Org Logo Slots & Download Semantics", () => {
  const fontRegistry = new FontRegistryService();
  const bakingService = new CredentialBakingService();
  const starterAssets = new StarterAssetService();
  const tinyLogoPng = makeTinyPng();

  const storedObjects = new Map<string, { body: Buffer; contentType: string }>();
  storedObjects.set("public/orgs/org-1/logo-abc.png", {
    body: tinyLogoPng,
    contentType: "image/png",
  });

  const storageStub = {
    get: vi.fn(async (key: string) => {
      const hit = storedObjects.get(key);
      if (!hit) throw new Error(`Missing storage key: ${key}`);
      return hit;
    }),
    upload: vi.fn(async (input: { key: string; body: Buffer; contentType: string }) => {
      storedObjects.set(input.key, { body: input.body, contentType: input.contentType });
      return { key: input.key };
    }),
  } as unknown as StorageService;

  const renderService = new CredentialRenderService(
    fontRegistry,
    storageStub,
    bakingService,
    starterAssets,
  );

  it("renders starter-backed Certificate + transparent Badge with brand tinting and dynamic org logo", async () => {
    const certStarter = starterAssets.getStarterDefinition("cert_classic_academic")!;
    const badgeStarter = starterAssets.getStarterDefinition("badge_tech_hex")!;

    const certDesign: RenderDesignConfig = {
      kind: "CERTIFICATE",
      preset: certStarter.preset,
      widthPx: certStarter.widthPx,
      heightPx: certStarter.heightPx,
      transparentBg: false,
      starterKey: certStarter.key,
      tintMode: "ORG_BRAND",
      accentColorHex: null,
      elements: certStarter.defaultElements,
    };

    const badgeDesign: RenderDesignConfig = {
      kind: "BADGE",
      preset: badgeStarter.preset,
      widthPx: badgeStarter.widthPx,
      heightPx: badgeStarter.heightPx,
      transparentBg: true,
      starterKey: badgeStarter.key,
      tintMode: "ORG_BRAND",
      accentColorHex: null,
      elements: badgeStarter.defaultElements,
    };

    const sampleVc: Record<string, unknown> = {
      "@context": [
        "https://www.w3.org/ns/credentials/v2",
        "https://purl.imsglobal.org/spec/ob/v3p0/context-3.0.3.json",
      ],
      id: "https://credify.example/api/public/credentials/cred-dual-1",
      type: ["VerifiableCredential", "OpenBadgeCredential"],
      issuer: { id: "did:web:credify.example:orgs:acme", name: "Acme Academy" },
      credentialSubject: {
        name: "Ada Lovelace",
        achievement: { name: "Rust Systems Honors", description: "Mastery of async Rust." },
      },
    };

    const renderData = {
      credentialId: "cred-dual-1",
      recipientName: "Ada Lovelace",
      achievementName: "Rust Systems Honors",
      achievementDescription: "Mastery of async Rust.",
      issuerName: "Acme Academy",
      issuedAt: new Date("2026-12-22T00:00:00.000Z"),
      verificationUrl: "https://credify.example/c/cred-dual-1",
    };

    const orgBranding = {
      brandPrimaryColor: "#0f766e",
      logoStorageKey: "public/orgs/org-1/logo-abc.png",
      logoUrl: "/api/public/orgs/org-1/logo?v=abc",
    };

    const [certOut, badgeOut, emblemPng] = await Promise.all([
      renderService.renderCertificateArtifacts({
        organizationId: "org-1",
        design: certDesign,
        orgBranding,
        data: renderData,
        signedPayloadJson: sampleVc,
      }),
      renderService.renderBadgeArtifacts({
        organizationId: "org-1",
        design: badgeDesign,
        orgBranding,
        data: renderData,
        signedPayloadJson: sampleVc,
      }),
      renderService.renderStaticBadgeEmblemPng({
        organizationId: "org-1",
        design: badgeDesign,
        orgBranding,
        issuerName: "Acme Academy",
        achievementName: "Rust Systems Honors",
      }),
    ]);

    // Certificate has baked PDF + PNG + SVG with sharp compression keeping payloads lean
    expect(certOut.pdf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(certOut.pdf.byteLength).toBeLessThan(400_000);
    expect(certOut.png.byteLength).toBeLessThan(750_000);
    expect(Buffer.byteLength(certOut.svg, "utf8")).toBeLessThan(250_000);
    expect((await bakingService.extractFromBuffer(certOut.pdf, "application/pdf")).payload).toEqual(
      sampleVc,
    );
    expect((await bakingService.extractFromBuffer(certOut.png, "image/png")).payload).toEqual(
      sampleVc,
    );

    // Badge has baked transparent PNG + SVG (and corner pixel stays transparent!)
    expect(badgeOut.png.byteLength).toBeLessThan(250_000);
    const badgeMeta = await sharp(badgeOut.png).metadata();
    expect(badgeMeta.hasAlpha).toBe(true);
    const badgeRaw = await sharp(badgeOut.png).ensureAlpha().raw().toBuffer();
    expect(badgeRaw[3]).toBe(0);
    expect((await bakingService.extractFromBuffer(badgeOut.png, "image/png")).payload).toEqual(
      sampleVc,
    );
    expect(
      (await bakingService.extractFromBuffer(Buffer.from(badgeOut.svg, "utf8"), "image/svg+xml"))
        .payload,
    ).toEqual(sampleVc);

    // Static badge emblem PNG is transparent and valid
    const emblemMeta = await sharp(emblemPng).metadata();
    expect(emblemMeta.hasAlpha).toBe(true);
    const emblemRaw = await sharp(emblemPng).ensureAlpha().raw().toBuffer();
    expect(emblemRaw[3]).toBe(0);

    // OG social card composes badge thumbnail into 1200x630 PNG
    const ogPng = await renderService.renderOpenGraphPng(renderData, {
      badgePng: badgeOut.png,
      brandPrimaryColor: "#0f766e",
    });
    expect(ogPng.readUInt32BE(16)).toBe(1200);
    expect(ogPng.readUInt32BE(20)).toBe(630);
  }, 25_000);

  it("enforces exact HTTP 400/404/409 download & preview semantics on Badge-only vs Revoked credentials", async () => {
    const badgeOnlyCredential = {
      id: "cred-badge-only",
      organizationId: "org-1",
      workspaceId: "ws-1",
      achievementId: "ach-1",
      certificateDesignId: null,
      badgeDesignId: "design-badge-1",
      status: "ACTIVE",
      revision: 1,
      recipientName: "Ada Lovelace",
      achievementName: "Cloud Badge",
      achievementDescription: "Badge only",
      signedPayloadJson: {},
      certificatePdfKey: null,
      certificatePngKey: null,
      certificateSvgKey: null,
      badgePngKey: "private/credentials/org-1/cred-badge-only/v1/badge.png",
      badgeSvgKey: "private/credentials/org-1/cred-badge-only/v1/badge.svg",
      ogImageKey: "private/credentials/org-1/cred-badge-only/v1/og.png",
    };
    storedObjects.set("private/credentials/org-1/cred-badge-only/v1/badge.png", {
      body: tinyLogoPng,
      contentType: "image/png",
    });

    const revokedBadgeCredential = {
      ...badgeOnlyCredential,
      id: "cred-revoked",
      status: "REVOKED",
    };

    const findCred = vi.fn(async (id: string) => {
      if (id === "cred-badge-only") return badgeOnlyCredential;
      if (id === "cred-revoked") return revokedBadgeCredential;
      return null;
    });
    const credRepo = {
      findPublicById: findCred,
      findPublicByIdOrCode: findCred,
    } as unknown as IssuedCredentialRepository;

    const artifactService = new CredentialArtifactService(
      {} as OrganizationRepository,
      credRepo,
      {} as DesignTemplateRepository,
      { getConfiguredBaseOrigin: () => "https://credify.example" } as unknown as DidService,
      renderService,
      storageStub,
    );

    // 1. Explicit artifact=badge&format=pdf -> 400 BadRequestException; omitted artifact + format=pdf on badge-only -> 404 NotFoundException (F030 AC-5)
    await expect(
      artifactService.loadPublicDownloadArtifact("cred-badge-only", {
        artifact: "badge",
        format: "pdf",
      }),
    ).rejects.toBeInstanceOf(BadRequestException);

    await expect(
      artifactService.loadPublicDownloadArtifact("cred-badge-only", {
        format: "pdf",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    // 2. Requesting artifact=certificate on a badge-only credential -> 404 NotFoundException
    await expect(
      artifactService.loadPublicDownloadArtifact("cred-badge-only", {
        artifact: "certificate",
        format: "png",
      }),
    ).rejects.toBeInstanceOf(NotFoundException);

    await expect(
      artifactService.loadPublicPreviewArtifact("cred-badge-only", "certificate"),
    ).rejects.toBeInstanceOf(NotFoundException);

    // 3. Requesting badge preview/download on badge-only credential succeeds (default artifact auto-resolves to badge!)
    const preview = await artifactService.loadPublicPreviewArtifact("cred-badge-only");
    expect(preview.contentType).toBe("image/png");
    expect(preview.etag.startsWith('W/"pv-p-')).toBe(true);
    expect(preview.body.equals(tinyLogoPng)).toBe(true);

    // 3b. Requesting WebP preview negotiates image/webp with weak ETag and serves cache hits without re-reading storage
    const storageGetSpy = vi.spyOn(storageStub, "get");
    storageGetSpy.mockClear();
    const webpFirst = await artifactService.loadPublicPreviewArtifact(
      "cred-badge-only",
      "badge",
      undefined,
      { preferWebp: true },
    );
    expect(webpFirst.contentType).toBe("image/webp");
    expect(webpFirst.etag.startsWith('W/"pv-w-')).toBe(true);
    expect(storageGetSpy).toHaveBeenCalledTimes(1);

    const webpSecond = await artifactService.loadPublicPreviewArtifact(
      "cred-badge-only",
      "badge",
      undefined,
      { preferWebp: true },
    );
    expect(webpSecond.etag).toBe(webpFirst.etag);
    expect(webpSecond.body.equals(webpFirst.body)).toBe(true);
    expect(storageGetSpy).toHaveBeenCalledTimes(1);

    const download = await artifactService.loadPublicDownloadArtifact("cred-badge-only", {
      artifact: "badge",
      format: "png",
    });
    expect(download.fileName).toBe("badge-cred-badge-only.png");
    expect(download.contentType).toBe("image/png");

    // 4. Requesting download/preview on a REVOKED credential -> 409 ConflictException
    await expect(
      artifactService.loadPublicDownloadArtifact("cred-revoked", {
        artifact: "badge",
        format: "png",
      }),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      artifactService.loadPublicPreviewArtifact("cred-revoked", "badge"),
    ).rejects.toBeInstanceOf(ConflictException);
  });
});
