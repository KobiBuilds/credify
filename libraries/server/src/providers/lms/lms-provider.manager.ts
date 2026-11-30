import { BadRequestException, Injectable } from "@nestjs/common";
import type { LmsProviderId } from "@credify/helpers";
import type { LmsProvider } from "./lms-provider.interface.js";
import { Lti13Provider } from "./lti13.provider.js";

@Injectable()
export class LmsProviderManager {
  private readonly providers = new Map<LmsProviderId, LmsProvider>();

  constructor(lti13Provider: Lti13Provider) {
    this.providers.set(lti13Provider.id, lti13Provider);
  }

  getProvider(id: string = "lti-1.3"): LmsProvider {
    const provider = this.providers.get(id as LmsProviderId);
    if (!provider) {
      throw new BadRequestException(`Unsupported LMS provider "${id}".`);
    }
    return provider;
  }

  listProviders(): LmsProviderId[] {
    return Array.from(this.providers.keys());
  }
}
