import { Inject, Injectable, Optional } from "@nestjs/common";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";

@Injectable()
export class PortalUrlService {
  constructor(
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
  ) {}

  getPlatformFrontendOrigin(): string {
    const raw =
      process.env.FRONTEND_URL?.trim() || process.env.MAIN_URL?.trim() || "http://localhost:3000";
    return raw.replace(/\/+$/, "");
  }

  private getCustomDomainScheme(): "https" | "http" {
    return process.env.ALLOW_HTTP_DID_WEB?.trim() === "true" ? "http" : "https";
  }

  /**
   * Resolves the canonical portal origin for an organization.
   * Call once per list request to avoid N+1 Redis/DB lookups (F011 §4.2, AC-8).
   */
  async resolvePortalOrigin(
    organizationId: string,
    verifiedCustomHost?: string | null,
  ): Promise<string> {
    if (verifiedCustomHost && verifiedCustomHost.trim().length > 0) {
      return `${this.getCustomDomainScheme()}://${verifiedCustomHost.trim().toLowerCase()}`;
    }

    if (
      this.domainResolver &&
      typeof this.domainResolver.resolvePrimaryDomainByOrganizationId === "function"
    ) {
      const primaryDomain =
        await this.domainResolver.resolvePrimaryDomainByOrganizationId(organizationId);
      if (primaryDomain) {
        return `${this.getCustomDomainScheme()}://${primaryDomain.toLowerCase()}`;
      }
    }

    return this.getPlatformFrontendOrigin();
  }

  formatCredentialPortalUrl(origin: string, credentialId: string): string {
    const normalizedOrigin = origin.replace(/\/+$/, "");
    return `${normalizedOrigin}/c/${encodeURIComponent(credentialId)}`;
  }

  async buildCredentialPortalUrl(
    organizationId: string,
    credentialId: string,
    verifiedCustomHost?: string | null,
  ): Promise<string> {
    const origin = await this.resolvePortalOrigin(organizationId, verifiedCustomHost);
    return this.formatCredentialPortalUrl(origin, credentialId);
  }
}
