import { BadRequestException, Injectable } from "@nestjs/common";
import type { CredentialStandardKey } from "@credify/helpers";
import type {
  CredentialPayloadInput,
  CredentialStandardProvider,
} from "./credential-standard-provider.interface.js";
import { OpenBadgesV3Provider } from "./open-badges-v3.provider.js";

@Injectable()
export class CredentialStandardManager {
  private readonly providers = new Map<CredentialStandardKey, CredentialStandardProvider>();

  constructor(private readonly openBadgesV3Provider: OpenBadgesV3Provider) {
    this.register(this.openBadgesV3Provider);
  }

  register(provider: CredentialStandardProvider): void {
    this.providers.set(provider.id, provider);
  }

  getProvider(id: CredentialStandardKey = "OBV3"): CredentialStandardProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new BadRequestException(`Unsupported credential standard "${id}".`);
    }
    return provider;
  }

  detectProvider(payload: CredentialPayloadInput): CredentialStandardProvider | null {
    for (const provider of this.providers.values()) {
      if (provider.supportsPayload(payload)) {
        return provider;
      }
    }
    return null;
  }

  listStandards(): Array<{ id: CredentialStandardKey; displayName: string }> {
    return Array.from(this.providers.values()).map((provider) => ({
      id: provider.id,
      displayName: provider.displayName,
    }));
  }
}
