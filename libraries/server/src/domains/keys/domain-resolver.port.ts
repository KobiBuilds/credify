export const DOMAIN_RESOLVER_PORT = Symbol("DOMAIN_RESOLVER_PORT");

export interface ResolvedCustomHostOrg {
  organizationId: string;
  organizationSlug: string;
  hostname: string;
  isPrimary: boolean;
}

export interface DomainResolverPort {
  resolveOrganizationSlugByHost(host: string): Promise<string | null>;
  resolveOrganizationByHost(host: string): Promise<ResolvedCustomHostOrg | null>;
  resolvePrimaryDomainByOrganizationId(organizationId: string): Promise<string | null>;
  invalidateDomainCache?(organizationId: string, hostnames?: string[]): Promise<void>;
}
