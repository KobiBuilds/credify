import { createPrivateKey } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { SignJWT } from "jose";
import {
  BRAND_HEX_COLOR_REGEX,
  trimTrailingSlashes,
  type WalletShareActionDto,
} from "@credify/helpers";
import { normalizePemEnvValue } from "./pkcs7-detached-signer.js";
import type {
  WalletPassRenderInput,
  WalletProvider,
  WalletShareInput,
} from "./wallet-provider.interface.js";

const DEFAULT_BRAND_HEX = "#0f172a";

interface GoogleWalletConfig {
  issuerId: string;
  serviceAccountEmail: string;
  privateKeyPem: string;
}

function sanitizeGoogleIdSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 64);
}

@Injectable()
export class GoogleWalletProvider implements WalletProvider {
  readonly id = "google_wallet" as const;

  getConfig(): GoogleWalletConfig | null {
    const issuerId = process.env.GOOGLE_WALLET_ISSUER_ID?.trim();
    const serviceAccountEmail = process.env.GOOGLE_WALLET_SERVICE_ACCOUNT_EMAIL?.trim();
    const privateKeyPem = process.env.GOOGLE_WALLET_PRIVATE_KEY_PEM?.trim();

    if (!issuerId || !serviceAccountEmail || !privateKeyPem) {
      return null;
    }

    return {
      issuerId,
      serviceAccountEmail,
      privateKeyPem,
    };
  }

  isConfigured(): boolean {
    return this.getConfig() !== null;
  }

  /**
   * Law #3: Never gated behind BILLING_ENABLED.
   * Returns true iff effectively ACTIVE, non-test, non-expired, and all 3 GOOGLE_WALLET_* vars are configured.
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
      label: "Add to Google Wallet",
      kind: "redirect_url",
      url: `${apiBase}/public/credentials/${encodeURIComponent(input.credentialId)}/wallet/google`,
    };
  }

  async buildSaveToWalletUrl(passInput: WalletPassRenderInput): Promise<string> {
    const config = this.getConfig();
    if (!config) {
      throw new Error("Google Wallet signing credentials are not configured.");
    }

    const portalOrigin = new URL(passInput.canonicalPortalUrl).origin;
    const hexBg =
      passInput.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(passInput.brandPrimaryColor.trim())
        ? passInput.brandPrimaryColor.trim()
        : DEFAULT_BRAND_HEX;

    const classId = `${config.issuerId}.credify_${sanitizeGoogleIdSegment(passInput.organizationId)}`;
    const objectId = `${config.issuerId}.cred_${sanitizeGoogleIdSegment(passInput.credentialId)}`;

    const safeBadgeImg =
      passInput.badgeImageUrl && /^https:\/\//i.test(passInput.badgeImageUrl.trim())
        ? passInput.badgeImageUrl.trim()
        : null;
    const safeIssuerLogo =
      passInput.issuerLogoUrl && /^https:\/\//i.test(passInput.issuerLogoUrl.trim())
        ? passInput.issuerLogoUrl.trim()
        : null;
    const passLogoUri = safeBadgeImg ?? safeIssuerLogo;

    const genericObject: Record<string, unknown> = {
      id: objectId,
      classId,
      state: "ACTIVE",
      hexBackgroundColor: hexBg,
      ...(passLogoUri
        ? {
            logo: {
              sourceUri: { uri: passLogoUri },
              contentDescription: {
                defaultValue: {
                  language: "en-US",
                  value: `${passInput.achievementName.slice(0, 60)} badge`,
                },
              },
            },
          }
        : {}),
      cardTitle: {
        defaultValue: {
          language: "en-US",
          value: passInput.issuerName.slice(0, 60),
        },
      },
      header: {
        defaultValue: {
          language: "en-US",
          value: passInput.achievementName.slice(0, 80),
        },
      },
      subheader: {
        defaultValue: {
          language: "en-US",
          value: passInput.recipientName.slice(0, 80),
        },
      },
      barcode: {
        type: "QR_CODE",
        value: passInput.canonicalPortalUrl,
      },
      ...(passInput.expiresAt
        ? {
            validTimeInterval: {
              start: { date: passInput.issuedAt.toISOString() },
              end: { date: passInput.expiresAt.toISOString() },
            },
          }
        : {}),
      linksModuleData: {
        uris: [
          {
            uri: passInput.canonicalPortalUrl,
            description: "Verify Credential",
          },
        ],
      },
    };

    const privateKey = createPrivateKey(normalizePemEnvValue(config.privateKeyPem));
    const jwt = await new SignJWT({
      iss: config.serviceAccountEmail,
      aud: "google",
      typ: "savetowallet",
      origins: [portalOrigin],
      payload: {
        genericClasses: [{ id: classId }],
        genericObjects: [genericObject],
      },
    })
      .setProtectedHeader({ alg: "RS256", typ: "JWT" })
      .setIssuedAt()
      .sign(privateKey);

    return `https://pay.google.com/gp/v/save/${jwt}`;
  }
}
