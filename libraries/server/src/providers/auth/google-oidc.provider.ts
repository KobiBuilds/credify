import { Injectable, UnauthorizedException } from "@nestjs/common";
import * as openidClient from "openid-client";
import type {
  AuthProvider,
  ExternalUserProfile,
  OAuthAuthorizationRequest,
  OAuthCallbackParams,
} from "./auth-provider.interface.js";
import { normalizeEmail } from "../../domains/auth/auth.crypto.js";

const GOOGLE_ISSUER_URL = "https://accounts.google.com";

@Injectable()
export class GoogleOidcProvider implements AuthProvider {
  readonly id = "google" as const;
  readonly displayName = "Google";
  readonly kind = "oauth" as const;
  readonly supportsJitProvisioning = false;

  private cachedConfig: openidClient.Configuration | null = null;
  private cachedClientKey: string | null = null;

  isEnabled(): boolean {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    return Boolean(clientId && clientSecret);
  }

  private async getConfiguration(): Promise<openidClient.Configuration> {
    const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new UnauthorizedException("Google OAuth provider is not configured.");
    }

    const cacheKey = `${clientId}:${clientSecret}`;
    if (this.cachedConfig && this.cachedClientKey === cacheKey) {
      return this.cachedConfig;
    }

    const config = await openidClient.discovery(
      new URL(GOOGLE_ISSUER_URL),
      clientId,
      clientSecret,
    );
    this.cachedConfig = config;
    this.cachedClientKey = cacheKey;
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
      throw new UnauthorizedException("Google OIDC response did not contain a valid subject.");
    }

    let email = typeof claims.email === "string" ? claims.email : undefined;
    let emailVerified = claims.email_verified === true;
    let name = typeof claims.name === "string" ? claims.name : undefined;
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
      if (!avatarUrl && typeof userInfo.picture === "string") {
        avatarUrl = userInfo.picture;
      }
    }

    if (!email) {
      throw new UnauthorizedException("Google OIDC profile did not include an email address.");
    }

    const normalizedEmail = normalizeEmail(email);

    return {
      provider: "google",
      providerAccountId: claims.sub,
      email: normalizedEmail,
      emailVerified,
      name: name?.trim() || normalizedEmail.split("@")[0],
      avatarUrl,
    };
  }
}
