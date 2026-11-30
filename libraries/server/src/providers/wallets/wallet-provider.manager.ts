import { Injectable, Optional } from "@nestjs/common";
import type { WalletShareActionDto } from "@credify/helpers";
import { ApplePassKitProvider } from "./apple-passkit.provider.js";
import { GoogleWalletProvider } from "./google-wallet.provider.js";
import { LinkedInDeepLinkProvider } from "./linkedin-deeplink.provider.js";
import type { WalletProvider, WalletShareInput } from "./wallet-provider.interface.js";

@Injectable()
export class WalletProviderManager {
  private readonly providers: WalletProvider[];

  constructor(
    linkedInProvider: LinkedInDeepLinkProvider,
    @Optional() applePassKitProvider?: ApplePassKitProvider,
    @Optional() googleWalletProvider?: GoogleWalletProvider,
  ) {
    const candidates: Array<WalletProvider | undefined> = [
      linkedInProvider,
      applePassKitProvider,
      googleWalletProvider,
    ];
    this.providers = candidates.filter((provider): provider is WalletProvider => Boolean(provider));
  }

  listProviders(): readonly WalletProvider[] {
    return this.providers;
  }

  async getShareActions(input: WalletShareInput): Promise<WalletShareActionDto[]> {
    const applicable = this.providers.filter((provider) => provider.isApplicable(input));
    return Promise.all(applicable.map((provider) => provider.buildShareAction(input)));
  }
}
