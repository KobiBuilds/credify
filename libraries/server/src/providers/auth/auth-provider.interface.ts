export type AuthProviderId = "local" | "google" | "github" | "generic-oidc";

export interface OAuthAuthorizationRequest {
  state: string;
  codeVerifier: string;
  nonce: string;
  redirectUri: string;
}

export interface OAuthCallbackParams {
  callbackUrl: URL;
  expectedState: string;
  codeVerifier: string;
  expectedNonce: string;
  redirectUri: string;
}

export interface ExternalUserProfile {
  provider: Exclude<AuthProviderId, "local">;
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  name: string;
  avatarUrl?: string;
}

export interface AuthProvider {
  readonly id: AuthProviderId;
  readonly displayName: string;
  readonly kind: "credentials" | "oauth";
  readonly supportsJitProvisioning?: boolean;
  isEnabled(): boolean;
  createAuthorizationUrl?(req: OAuthAuthorizationRequest): Promise<string>;
  exchangeCallback?(params: OAuthCallbackParams): Promise<ExternalUserProfile>;
}

export interface PublicAuthProviderInfo {
  id: AuthProviderId;
  kind: "credentials" | "oauth";
  displayName: string;
}
