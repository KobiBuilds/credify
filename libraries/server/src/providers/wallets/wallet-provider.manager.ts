import { Injectable } from "@nestjs/common";
import type { WalletShareActionDto } from "@credify/helpers";
import { LinkedInDeepLinkProvider } from "./linkedin-deeplink.provider.js";
import type { WalletProvider, WalletShareInput } from "./wallet-provider.interface.js";

@Injectable()
export class WalletProviderManager {
  private readonly providers: WalletProvider[];

  constructor(linkedInProvider: LinkedInDeepLinkProvider) {
    this.providers = [linkedInProvider];
  }

  listProviders(): readonly WalletProvider[] {
    return this.providers;
  }

  async getShareActions(input: WalletShareInput): Promise<WalletShareActionDto[]> {
    const applicable = this.providers.filter((provider) => provider.isApplicable(input));
    return Promise.all(applicable.map((provider) => provider.buildShareAction(input)));
  }
}
