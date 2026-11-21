import { Injectable, NotFoundException } from "@nestjs/common";
import type {
  AuthProvider,
  AuthProviderId,
  PublicAuthProviderInfo,
} from "./auth-provider.interface.js";
import { LocalScryptProvider } from "./local-scrypt.provider.js";
import { GoogleOidcProvider } from "./google-oidc.provider.js";
import { GitHubOAuthProvider } from "./github-oauth.provider.js";
import { GenericOidcProvider } from "./generic-oidc.provider.js";

@Injectable()
export class AuthProviderManager {
  private readonly providers: Map<AuthProviderId, AuthProvider>;

  constructor(
    private readonly localProvider: LocalScryptProvider,
    googleProvider: GoogleOidcProvider,
    githubProvider: GitHubOAuthProvider,
    genericOidcProvider: GenericOidcProvider,
  ) {
    this.providers = new Map<AuthProviderId, AuthProvider>([
      [localProvider.id, localProvider],
      [googleProvider.id, googleProvider],
      [githubProvider.id, githubProvider],
      [genericOidcProvider.id, genericOidcProvider],
    ]);
  }

  listEnabledProviders(): PublicAuthProviderInfo[] {
    const enabled: PublicAuthProviderInfo[] = [];
    for (const provider of this.providers.values()) {
      if (provider.isEnabled()) {
        enabled.push({
          id: provider.id,
          kind: provider.kind,
          displayName: provider.displayName,
        });
      }
    }
    return enabled;
  }

  getProvider(id: string): AuthProvider {
    const provider = this.providers.get(id as AuthProviderId);
    if (!provider || !provider.isEnabled()) {
      throw new NotFoundException(`Authentication provider "${id}" is not available.`);
    }
    return provider;
  }

  getOAuthProvider(id: string): Required<
    Pick<AuthProvider, "createAuthorizationUrl" | "exchangeCallback">
  > &
    AuthProvider {
    const provider = this.getProvider(id);
    if (
      provider.kind !== "oauth" ||
      !provider.createAuthorizationUrl ||
      !provider.exchangeCallback
    ) {
      throw new NotFoundException(`OAuth provider "${id}" is not available.`);
    }
    return provider as Required<
      Pick<AuthProvider, "createAuthorizationUrl" | "exchangeCallback">
    > &
      AuthProvider;
  }

  getLocalProvider(): LocalScryptProvider {
    return this.localProvider;
  }
}
