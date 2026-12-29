export const DOMAIN_RESOLVER_PORT = Symbol("DOMAIN_RESOLVER_PORT");

export interface ResolvedCustomHostOrg {
  organizationId: string;
  workspaceId: string | null;
  organizationSlug: string;
  hostname: string;
  isPrimary: boolean;
}

export interface DomainResolverPort {
  resolveOrganizationSlugByHost(host: string): Promise<string | null>;
  resolveOrganizationByHost(host: string): Promise<ResolvedCustomHostOrg | null>;
  resolvePrimaryDomainByOrganizationId(
    organizationId: string,
    workspaceId?: string | null,
  ): Promise<string | null>;
  invalidateDomainCache?(
    organizationId: string,
    hostnames?: string[],
    workspaceScope?: string | null | readonly string[],
  ): Promise<void>;
}
