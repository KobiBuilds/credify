import { Injectable, UnauthorizedException } from "@nestjs/common";
import * as openidClient from "openid-client";
import type {
  AuthProvider,
  ExternalUserProfile,
  OAuthAuthorizationRequest,
  OAuthCallbackParams,
} from "./auth-provider.interface.js";
import { normalizeEmail } from "../../domains/auth/auth.crypto.js";

@Injectable()
export class GenericOidcProvider implements AuthProvider {
  readonly id = "generic-oidc" as const;
  readonly kind = "oauth" as const;
  readonly supportsJitProvisioning = true;

  private cachedConfig: openidClient.Configuration | null = null;
  private cachedConfigKey: string | null = null;

  get displayName(): string {
    return process.env.GENERIC_OIDC_DISPLAY_NAME?.trim() || "SSO";
  }

  isEnabled(): boolean {
    if (process.env.GENERIC_OIDC_ENABLED?.trim() !== "true") {
      return false;
    }

    const issuerUrl = process.env.GENERIC_OIDC_ISSUER_URL?.trim();
    const clientId = process.env.GENERIC_OIDC_CLIENT_ID?.trim();
    const clientSecret = process.env.GENERIC_OIDC_CLIENT_SECRET?.trim();
    return Boolean(issuerUrl && clientId && clientSecret);
  }

  private async getConfiguration(): Promise<openidClient.Configuration> {
    const issuerUrl = process.env.GENERIC_OIDC_ISSUER_URL?.trim();
    const clientId = process.env.GENERIC_OIDC_CLIENT_ID?.trim();
    const clientSecret = process.env.GENERIC_OIDC_CLIENT_SECRET?.trim();

    if (!issuerUrl || !clientId || !clientSecret) {
      throw new UnauthorizedException("Generic OIDC provider is not configured.");
    }

    const cacheKey = `${issuerUrl}|${clientId}|${clientSecret}`;
    if (this.cachedConfig && this.cachedConfigKey === cacheKey) {
      return this.cachedConfig;
    }

    const issuer = new URL(issuerUrl);
    const discoveryOptions =
      issuer.protocol === "http:" ? { execute: [openidClient.allowInsecureRequests] } : undefined;

    const config = await openidClient.discovery(
      issuer,
      clientId,
      clientSecret,
      undefined,
      discoveryOptions,
    );
    this.cachedConfig = config;
    this.cachedConfigKey = cacheKey;
    return config;
  }

  async createAuthorizationUrl(req: OAuthAuthorizationRequest): Promise<string> {
    const config = await this.getConfiguration();
    const codeChallenge = await openidClient.calculatePKCECodeChallenge(req.codeVerifier);

    const url = openidClient.buildAuthorizationUrl(config, {
      redirect_uri: req.redirectUri,
      scope: "openid email profile",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state: req.state,
      nonce: req.nonce,
    });

    return url.toString();
  }

  async exchangeCallback(params: OAuthCallbackParams): Promise<ExternalUserProfile> {
    const config = await this.getConfiguration();
    const tokens = await openidClient.authorizationCodeGrant(config, params.callbackUrl, {
      pkceCodeVerifier: params.codeVerifier,
      expectedState: params.expectedState,
      expectedNonce: params.expectedNonce,
    });

    const claims = tokens.claims();
    if (!claims?.sub) {
      throw new UnauthorizedException("OIDC response did not contain a valid subject.");
    }

    let email = typeof claims.email === "string" ? claims.email : undefined;
    let emailVerified = claims.email_verified === true;
    let name =
      typeof claims.name === "string"
        ? claims.name
        : typeof claims.preferred_username === "string"
          ? claims.preferred_username
          : undefined;
    let avatarUrl = typeof claims.picture === "string" ? claims.picture : undefined;

    if ((!email || !name) && tokens.access_token) {
      const userInfo = await openidClient.fetchUserInfo(config, tokens.access_token, claims.sub);
      if (!email && typeof userInfo.email === "string") {
        email = userInfo.email;
      }
      if (!emailVerified && userInfo.email_verified === true) {
        emailVerified = true;
      }
      if (!name && typeof userInfo.name === "string") {
        name = userInfo.name;
      }
      if (!name && typeof userInfo.preferred_username === "string") {
        name = userInfo.preferred_username;
      }
      if (!avatarUrl && typeof userInfo.picture === "string") {
        avatarUrl = userInfo.picture;
      }
    }

    if (!email) {
      throw new UnauthorizedException("OIDC identity did not include an email address.");
    }

    const normalizedEmail = normalizeEmail(email);

    return {
      provider: "generic-oidc",
      providerAccountId: claims.sub,
      email: normalizedEmail,
      emailVerified,
      name: name?.trim() || normalizedEmail.split("@")[0],
      avatarUrl,
    };
  }
}
