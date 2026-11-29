import { Injectable } from "@nestjs/common";
import type { DomainProviderId } from "@credify/helpers";
import type { DomainProvider } from "./domain-provider.interface.js";
import { CaddyOnDemandProvider } from "./caddy-on-demand.provider.js";
import { CloudflareSaasProvider } from "./cloudflare-saas.provider.js";

@Injectable()
export class DomainProviderManager {
  private readonly providers: Map<DomainProviderId, DomainProvider>;

  constructor(caddyProvider: CaddyOnDemandProvider, cloudflareProvider: CloudflareSaasProvider) {
    this.providers = new Map<DomainProviderId, DomainProvider>([
      [caddyProvider.id, caddyProvider],
      [cloudflareProvider.id, cloudflareProvider],
    ]);
  }

  getActiveProviderId(): DomainProviderId {
    const raw = process.env.DOMAIN_PROVIDER?.trim().toLowerCase() || "caddy";
    if (raw === "caddy" || raw === "cloudflare") {
      return raw;
    }
    throw new Error(`Unsupported DOMAIN_PROVIDER="${raw}". Allowed values: caddy, cloudflare.`);
  }

  getActiveProvider(): DomainProvider {
    return this.getProvider(this.getActiveProviderId());
  }

  getProvider(id: DomainProviderId): DomainProvider {
    const provider = this.providers.get(id);
    if (!provider) {
      throw new Error(`Domain provider "${id}" is not registered.`);
    }
    return provider;
  }
}
