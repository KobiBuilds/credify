export const DOMAIN_RESOLVER_PORT = Symbol("DOMAIN_RESOLVER_PORT");

export interface DomainResolverPort {
  resolveOrganizationSlugByHost(host: string): Promise<string | null>;
}
