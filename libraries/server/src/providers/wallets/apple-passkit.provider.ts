import { createHash, hkdfSync, timingSafeEqual } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
import {
  BRAND_HEX_COLOR_REGEX,
  trimTrailingSlashes,
  type WalletShareActionDto,
} from "@credify/helpers";
import { FontRegistryService } from "../../rendering/font-registry.service.js";
import { createDetachedPkcs7Signature } from "./pkcs7-detached-signer.js";
import type {
  WalletPassRenderInput,
  WalletProvider,
  WalletShareInput,
} from "./wallet-provider.interface.js";
import { buildZipArchive } from "./zip-archive.util.js";

const DEFAULT_BRAND_HEX = "#0f172a";
const PASS_AUTH_HKDF_INFO = "credify-apple-pass-auth-v1";

interface AppleWalletConfig {
  passTypeIdentifier: string;
  teamIdentifier: string;
  signerCertPem: string;
  signerKeyPem: string;
  wwdrCertPem: string;
}

function parseHexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function relativeLuminance(r: number, g: number, b: number): number {
  const toLinear = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function formatPassColors(brandHex: string | null | undefined): {
  hex: string;
  backgroundColor: string;
  foregroundColor: string;
  labelColor: string;
  fgHex: string;
} {
  const validHex =
    brandHex && BRAND_HEX_COLOR_REGEX.test(brandHex.trim()) ? brandHex.trim() : DEFAULT_BRAND_HEX;
  const { r, g, b } = parseHexToRgb(validHex);
  const lum = relativeLuminance(r, g, b);
  const isDarkBg = lum < 0.4;

  return {
    hex: validHex,
    backgroundColor: `rgb(${r}, ${g}, ${b})`,
    foregroundColor: isDarkBg ? "rgb(255, 255, 255)" : "rgb(15, 23, 42)",
    labelColor: isDarkBg ? "rgb(203, 213, 225)" : "rgb(71, 85, 105)",
    fgHex: isDarkBg ? "#ffffff" : "#0f172a",
  };
}

function issuerMonogram(issuerName: string): string {
  const parts = issuerName
    .trim()
    .split(/\s+/)
    .filter((p) => p.length > 0);
  if (parts.length === 0) {
    return "CR";
  }
  if (parts.length === 1) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
}

function formatUtcDateShort(date: Date): string {
  return date.toISOString().slice(0, 10);
}

@Injectable()
export class ApplePassKitProvider implements WalletProvider {
  readonly id = "apple_wallet" as const;

  constructor(private readonly fontRegistry: FontRegistryService) {}

  getConfig(): AppleWalletConfig | null {
    const passTypeIdentifier = process.env.APPLE_WALLET_PASS_TYPE_ID?.trim();
    const teamIdentifier = process.env.APPLE_WALLET_TEAM_ID?.trim();
    const signerCertPem = process.env.APPLE_WALLET_SIGNER_CERT_PEM?.trim();
    const signerKeyPem = process.env.APPLE_WALLET_SIGNER_KEY_PEM?.trim();
    const wwdrCertPem = process.env.APPLE_WALLET_WWDR_CERT_PEM?.trim();

    if (!passTypeIdentifier || !teamIdentifier || !signerCertPem || !signerKeyPem || !wwdrCertPem) {
      return null;
    }

    return {
      passTypeIdentifier,
      teamIdentifier,
      signerCertPem,
      signerKeyPem,
      wwdrCertPem,
    };
  }

  isConfigured(): boolean {
    return this.getConfig() !== null;
  }

  /**
   * Law #3: Never gated behind BILLING_ENABLED.
   * Returns true iff effectively ACTIVE, non-test, non-expired, and all 5 APPLE_WALLET_* vars are configured.
   */
  isApplicable(input: WalletShareInput): boolean {
    if (input.walletPassesEnabled === false) {
      return false;
    }
    if (!this.isConfigured()) {
      return false;
    }
    if (input.isTest) {
      return false;
    }
    if (input.effectiveStatus !== undefined) {
      if (input.effectiveStatus !== "ACTIVE") {
        return false;
      }
    } else if (input.status !== "ACTIVE") {
      return false;
    }
    const now = Date.now();
    if (input.validFrom && input.validFrom.getTime() > now) {
      return false;
    }
    if (input.expiresAt !== null && input.expiresAt.getTime() <= now) {
      return false;
    }
    return true;
  }

  async buildShareAction(input: WalletShareInput): Promise<WalletShareActionDto> {
    const apiBase = trimTrailingSlashes(input.apiBaseUrl);
    return {
      provider: this.id,
      label: "Add to Apple Wallet",
      kind: "pass_download",
      url: `${apiBase}/public/credentials/${encodeURIComponent(input.credentialId)}/wallet/apple`,
    };
  }

  /**
   * Deterministically derives a 64-char hex Apple PassKit `authenticationToken`
   * from `JWT_SECRET` + immutable `credentialId` (independent of `identitySalt` so
   * post-issuance PATCH edits to recipientEmail never break saved iPhone passes).
   */
  derivePassAuthToken(credentialId: string): string {
    const jwtSecret = process.env.JWT_SECRET?.trim();
    if (!jwtSecret) {
      throw new Error("JWT_SECRET is required to derive Apple PassKit authentication tokens.");
    }
    const derived = hkdfSync(
      "sha256",
      Buffer.from(jwtSecret, "utf8"),
      Buffer.from(credentialId, "utf8"),
      Buffer.from(PASS_AUTH_HKDF_INFO, "utf8"),
      32,
    );
    return Buffer.from(derived).toString("hex");
  }

  verifyPassAuthToken(credentialId: string, providedToken: string): boolean {
    const trimmed = providedToken.trim();
    if (!trimmed) {
      return false;
    }
    const expected = this.derivePassAuthToken(credentialId);
    const expectedBuf = Buffer.from(expected, "utf8");
    const providedBuf = Buffer.from(trimmed, "utf8");
    if (expectedBuf.length !== providedBuf.length) {
      return false;
    }
    return timingSafeEqual(expectedBuf, providedBuf);
  }

  private async renderPngAsset(
    width: number,
    height: number,
    element: Record<string, unknown>,
  ): Promise<Buffer> {
    const passFontFamilies = new Set([
      "NotoSans",
      "NotoSansGeorgian",
      "NotoSansArabic",
      "NotoSansCJK",
    ]);
    const fonts = this.fontRegistry.getFonts().filter((f) => passFontFamilies.has(f.name));
    const svg = await satori(element as unknown as Parameters<typeof satori>[0], {
      width,
      height,
      fonts: fonts.map((f) => ({
        name: f.name,
        data: f.data,
        weight: f.weight,
        style: f.style,
      })),
    });
    const resvg = new Resvg(svg, {
      fitTo: { mode: "width", value: width },
      font: { loadSystemFonts: false },
    });
    return Buffer.from(resvg.render().asPng());
  }

  private async renderPassImages(
    issuerName: string,
    bgHex: string,
    fgHex: string,
  ): Promise<{
    icon1x: Buffer;
    icon2x: Buffer;
    logo1x: Buffer;
    logo2x: Buffer;
  }> {
    const mono = issuerMonogram(issuerName);
    const trimmedIssuer =
      issuerName.trim().length > 22 ? `${issuerName.trim().slice(0, 21)}…` : issuerName.trim();

    const makeIconNode = (size: number) => ({
      type: "div",
      props: {
        style: {
          width: `${size}px`,
          height: `${size}px`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: bgHex,
          color: fgHex,
          borderRadius: `${Math.round(size * 0.22)}px`,
          fontFamily: "NotoSans",
          fontWeight: 700,
          fontSize: `${Math.round(size * 0.44)}px`,
        },
        children: mono,
      },
    });

    const makeLogoNode = (width: number, height: number) => ({
      type: "div",
      props: {
        style: {
          width: `${width}px`,
          height: `${height}px`,
          display: "flex",
          alignItems: "center",
          justifyContent: "flex-start",
          paddingLeft: `${Math.round(height * 0.16)}px`,
          backgroundColor: "transparent",
          color: fgHex,
          fontFamily: "NotoSans",
          fontWeight: 700,
          fontSize: `${Math.round(height * 0.36)}px`,
        },
        children: trimmedIssuer || "Credify",
      },
    });

    const [icon1x, icon2x, logo1x, logo2x] = await Promise.all([
      this.renderPngAsset(29, 29, makeIconNode(29)),
      this.renderPngAsset(58, 58, makeIconNode(58)),
      this.renderPngAsset(160, 50, makeLogoNode(160, 50)),
      this.renderPngAsset(320, 100, makeLogoNode(320, 100)),
    ]);

    return { icon1x, icon2x, logo1x, logo2x };
  }

  async generatePkpassBuffer(passInput: WalletPassRenderInput): Promise<Buffer> {
    const config = this.getConfig();
    if (!config) {
      throw new Error("Apple Wallet signing credentials are not configured.");
    }

    const colors = formatPassColors(passInput.brandPrimaryColor);
    const apiBase = trimTrailingSlashes(passInput.apiBaseUrl);
    const authenticationToken = this.derivePassAuthToken(passInput.credentialId);
    const isVoided =
      passInput.status === "REVOKED" ||
      passInput.status === "SUSPENDED" ||
      passInput.effectiveStatus === "REVOKED" ||
      passInput.effectiveStatus === "SUSPENDED" ||
      passInput.effectiveStatus === "EXPIRED";

    const backFields: Array<{ key: string; label: string; value: string }> = [
      {
        key: "credentialId",
        label: "CREDENTIAL ID",
        value: passInput.credentialId,
      },
      {
        key: "verifyUrl",
        label: "VERIFICATION URL",
        value: passInput.canonicalPortalUrl,
      },
      {
        key: "description",
        label: "DESCRIPTION",
        value: passInput.achievementDescription || passInput.achievementName,
      },
    ];

    if (passInput.status === "REVOKED" || passInput.effectiveStatus === "REVOKED") {
      backFields.unshift({
        key: "revocationReason",
        label: "REVOCATION REASON",
        value: passInput.revocationReason?.trim() || "Credential revoked by issuer.",
      });
    } else if (passInput.status === "SUSPENDED" || passInput.effectiveStatus === "SUSPENDED") {
      backFields.unshift({
        key: "suspensionReason",
        label: "SUSPENSION REASON",
        value: passInput.suspensionReason?.trim() || "Credential temporarily suspended by issuer.",
      });
    }

    const passJsonPayload: Record<string, unknown> = {
      formatVersion: 1,
      passTypeIdentifier: config.passTypeIdentifier,
      teamIdentifier: config.teamIdentifier,
      serialNumber: passInput.credentialId,
      organizationName: passInput.issuerName,
      description: passInput.achievementName,
      webServiceURL: `${apiBase}/public/wallet/apple`,
      authenticationToken,
      ...(passInput.expiresAt ? { expirationDate: passInput.expiresAt.toISOString() } : {}),
      voided: isVoided,
      backgroundColor: colors.backgroundColor,
      foregroundColor: colors.foregroundColor,
      labelColor: colors.labelColor,
      barcodes: [
        {
          format: "PKBarcodeFormatQR",
          message: passInput.canonicalPortalUrl,
          messageEncoding: "iso-8859-1",
          altText: "Scan to verify credential",
        },
      ],
      barcode: {
        format: "PKBarcodeFormatQR",
        message: passInput.canonicalPortalUrl,
        messageEncoding: "iso-8859-1",
        altText: "Scan to verify credential",
      },
      generic: {
        primaryFields: [
          {
            key: "achievement",
            label: "CREDENTIAL",
            value: passInput.achievementName,
          },
        ],
        secondaryFields: [
          {
            key: "recipient",
            label: "RECIPIENT",
            value: passInput.recipientName,
          },
          {
            key: "status",
            label: "STATUS",
            value: passInput.status === "REVOKED" ? "REVOKED" : passInput.effectiveStatus,
          },
        ],
        auxiliaryFields: [
          {
            key: "issuer",
            label: "ISSUER",
            value: passInput.issuerName,
          },
          {
            key: "issued",
            label: "ISSUED",
            value: formatUtcDateShort(passInput.issuedAt),
          },
        ],
        backFields,
      },
    };

    const images = await this.renderPassImages(passInput.issuerName, colors.hex, colors.fgHex);
    const passJsonBuf = Buffer.from(JSON.stringify(passJsonPayload, null, 2), "utf8");

    const rawFiles: Array<{ name: string; data: Buffer }> = [
      { name: "icon.png", data: images.icon1x },
      { name: "icon@2x.png", data: images.icon2x },
      { name: "logo.png", data: images.logo1x },
      { name: "logo@2x.png", data: images.logo2x },
      { name: "pass.json", data: passJsonBuf },
    ];

    if (passInput.badgeImageBuffer && passInput.badgeImageBuffer.length > 0) {
      const badgeDataUri = `data:image/png;base64,${passInput.badgeImageBuffer.toString("base64")}`;
      const makeThumbNode = (size: number) => ({
        type: "div",
        props: {
          style: {
            width: `${size}px`,
            height: `${size}px`,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: "transparent",
          },
          children: [
            {
              type: "img",
              props: {
                src: badgeDataUri,
                width: size,
                height: size,
                style: { width: `${size}px`, height: `${size}px`, objectFit: "contain" },
              },
            },
          ],
        },
      });
      const [thumb1x, thumb2x] = await Promise.all([
        this.renderPngAsset(90, 90, makeThumbNode(90)),
        this.renderPngAsset(180, 180, makeThumbNode(180)),
      ]);
      rawFiles.push(
        { name: "thumbnail.png", data: thumb1x },
        { name: "thumbnail@2x.png", data: thumb2x },
      );
    }

    const manifestObj: Record<string, string> = {};
    for (const file of [...rawFiles].sort((a, b) => a.name.localeCompare(b.name))) {
      // Apple PassKit Package Format Reference requires lowercase SHA-1 hex digests in manifest.json
      manifestObj[file.name] = createHash("sha1").update(file.data).digest("hex");
    }
    const manifestBuf = Buffer.from(JSON.stringify(manifestObj, null, 2), "utf8");

    const signatureBuf = createDetachedPkcs7Signature({
      manifestBytes: manifestBuf,
      signerCertPem: config.signerCertPem,
      signerKeyPem: config.signerKeyPem,
      wwdrCertPem: config.wwdrCertPem,
    });

    return buildZipArchive([
      ...rawFiles,
      { name: "manifest.json", data: manifestBuf },
      { name: "signature", data: signatureBuf },
    ]);
  }
}
