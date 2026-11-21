import { Injectable, UnauthorizedException } from "@nestjs/common";
import type {
  AuthProvider,
  ExternalUserProfile,
  OAuthAuthorizationRequest,
  OAuthCallbackParams,
} from "./auth-provider.interface.js";
import { computePkceChallenge, normalizeEmail } from "../../domains/auth/auth.crypto.js";

const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_API_URL = "https://api.github.com/user";
const GITHUB_USER_EMAILS_API_URL = "https://api.github.com/user/emails";

interface GitHubTokenResponse {
  access_token?: string;
  error?: string;
  error_description?: string;
}

interface GitHubUserResponse {
  id: number;
  login: string;
  name: string | null;
  avatar_url?: string;
  email?: string | null;
}

interface GitHubEmailResponse {
  email: string;
  primary: boolean;
  verified: boolean;
}

@Injectable()
export class GitHubOAuthProvider implements AuthProvider {
  readonly id = "github" as const;
  readonly displayName = "GitHub";
  readonly kind = "oauth" as const;
  readonly supportsJitProvisioning = false;

  isEnabled(): boolean {
    const clientId = process.env.GITHUB_CLIENT_ID?.trim();
    const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
    return Boolean(clientId && clientSecret);
  }

  async createAuthorizationUrl(req: OAuthAuthorizationRequest): Promise<string> {
    const clientId = process.env.GITHUB_CLIENT_ID?.trim();
    if (!clientId) {
      throw new UnauthorizedException("GitHub OAuth provider is not configured.");
    }

    const url = new URL(GITHUB_AUTHORIZE_URL);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("redirect_uri", req.redirectUri);
    url.searchParams.set("scope", "read:user user:email");
    url.searchParams.set("state", req.state);
    url.searchParams.set("code_challenge", computePkceChallenge(req.codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");

    return url.toString();
  }

  async exchangeCallback(params: OAuthCallbackParams): Promise<ExternalUserProfile> {
    const clientId = process.env.GITHUB_CLIENT_ID?.trim();
    const clientSecret = process.env.GITHUB_CLIENT_SECRET?.trim();
    if (!clientId || !clientSecret) {
      throw new UnauthorizedException("GitHub OAuth provider is not configured.");
    }

    const returnedState = params.callbackUrl.searchParams.get("state");
    const code = params.callbackUrl.searchParams.get("code");
    if (!returnedState || returnedState !== params.expectedState) {
      throw new UnauthorizedException("Invalid GitHub OAuth state.");
    }
    if (!code) {
      throw new UnauthorizedException("Missing GitHub OAuth authorization code.");
    }

    const tokenRes = await fetch(GITHUB_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        client_id: clientId,
        client_secret: clientSecret,
        code,
        redirect_uri: params.redirectUri,
        code_verifier: params.codeVerifier,
      }),
    });

    if (!tokenRes.ok) {
      throw new UnauthorizedException("Failed to exchange GitHub OAuth code.");
    }

    const tokenJson = (await tokenRes.json()) as GitHubTokenResponse;
    if (!tokenJson.access_token) {
      throw new UnauthorizedException(
        tokenJson.error_description || "GitHub OAuth did not return an access token.",
      );
    }

    const authHeaders = {
      Authorization: `Bearer ${tokenJson.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "Credify",
    };

    const [userRes, emailsRes] = await Promise.all([
      fetch(GITHUB_USER_API_URL, { headers: authHeaders }),
      fetch(GITHUB_USER_EMAILS_API_URL, { headers: authHeaders }),
    ]);

    if (!userRes.ok) {
      throw new UnauthorizedException("Failed to fetch GitHub user profile.");
    }

    const user = (await userRes.json()) as GitHubUserResponse;
    let verifiedPrimaryEmail: string | undefined;
    let emailVerified = false;

    if (emailsRes.ok) {
      const emails = (await emailsRes.json()) as GitHubEmailResponse[];
      const primaryVerified = emails.find((entry) => entry.primary && entry.verified);
      if (primaryVerified) {
        verifiedPrimaryEmail = primaryVerified.email;
        emailVerified = true;
      }
    }

    const fallbackEmail = !verifiedPrimaryEmail && user.email ? user.email : undefined;
    const chosenEmail = verifiedPrimaryEmail ?? fallbackEmail;
    if (!chosenEmail) {
      throw new UnauthorizedException("GitHub account does not have an accessible email address.");
    }

    const normalizedEmail = normalizeEmail(chosenEmail);

    return {
      provider: "github",
      providerAccountId: String(user.id),
      email: normalizedEmail,
      emailVerified,
      name: user.name?.trim() || user.login || normalizedEmail.split("@")[0],
      avatarUrl: user.avatar_url,
    };
  }
}
