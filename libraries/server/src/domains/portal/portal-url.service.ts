import { Inject, Injectable, Optional } from "@nestjs/common";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase();
  return (
    normalized === "localhost" ||
    normalized === "127.0.0.1" ||
    normalized === "[::1]" ||
    normalized === "::1"
  );
}

export function sanitizeIssuerProfileUrl(
  rawUrl?: string | null,
  options?: { allowHttpForVerifiedHost?: boolean },
): string | undefined {
  if (typeof rawUrl !== "string") {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return undefined;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }
  if (parsed.username || parsed.password) {
    return undefined;
  }
  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  const protocolOk =
    parsed.protocol === "https:" ||
    (parsed.protocol === "http:" &&
      allowHttp &&
      (isLoopbackHostname(parsed.hostname) || options?.allowHttpForVerifiedHost === true));
  if (!protocolOk) {
    return undefined;
  }
  if (parsed.pathname === "/" && !parsed.search && !parsed.hash) {
    return parsed.origin;
  }
  return parsed.toString();
}

function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 0x2f /* '/' */) {
    end -= 1;
  }
  return value.slice(0, end);
}

export function resolveAbsoluteCredentialAssetUrl(
  rawUrl: string | null | undefined,
  baseOrigin: string,
): string | undefined {
  if (typeof rawUrl !== "string") {
    return undefined;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return undefined;
  }
  if (trimmed.startsWith("/api/storage/public/")) {
    const candidate = `${stripTrailingSlashes(baseOrigin)}${trimmed}`;
    return sanitizeIssuerProfileUrl(candidate, { allowHttpForVerifiedHost: true });
  }
  return sanitizeIssuerProfileUrl(trimmed);
}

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
    return stripTrailingSlashes(raw);
  }

  private getCustomDomainScheme(): "https" | "http" {
    return process.env.ALLOW_HTTP_DID_WEB?.trim() === "true" ? "http" : "https";
  }

  /**
   * Resolves a publicly reachable issuer profile URL (OB-30 §B.1.14 / F025 §4.1).
   * Precedence: org.issuerWebsiteUrl -> verified primary custom domain -> FRONTEND_URL/MAIN_URL -> undefined.
   * Never falls back to API_BASE_URL or DidService.getConfiguredBaseOrigin().
   */
  async resolveIssuerProfileUrl(
    organizationId: string,
    issuerWebsiteUrl?: string | null,
    workspaceId?: string | null,
  ): Promise<string | undefined> {
    const explicit = sanitizeIssuerProfileUrl(issuerWebsiteUrl);
    if (explicit) {
      return explicit;
    }

    if (
      this.domainResolver &&
      typeof this.domainResolver.resolvePrimaryDomainByOrganizationId === "function"
    ) {
      const primaryDomain = await this.domainResolver.resolvePrimaryDomainByOrganizationId(
        organizationId,
        workspaceId,
      );
      if (primaryDomain) {
        const candidate = `${this.getCustomDomainScheme()}://${primaryDomain.toLowerCase()}`;
        const sanitizedCustom = sanitizeIssuerProfileUrl(candidate, {
          allowHttpForVerifiedHost: true,
        });
        if (sanitizedCustom) {
          return sanitizedCustom;
        }
      }
    }

    return sanitizeIssuerProfileUrl(this.getPlatformFrontendOrigin());
  }

  /**
   * Resolves the canonical portal origin for an organization (or workspace custom domain override).
   * Call once per list request to avoid N+1 Redis/DB lookups (F011 §4.2, F043 §4.4).
   */
  async resolvePortalOrigin(
    organizationId: string,
    verifiedCustomHost?: string | null,
    workspaceId?: string | null,
  ): Promise<string> {
    if (verifiedCustomHost && verifiedCustomHost.trim().length > 0) {
      return `${this.getCustomDomainScheme()}://${verifiedCustomHost.trim().toLowerCase()}`;
    }

    if (
      this.domainResolver &&
      typeof this.domainResolver.resolvePrimaryDomainByOrganizationId === "function"
    ) {
      const primaryDomain = await this.domainResolver.resolvePrimaryDomainByOrganizationId(
        organizationId,
        workspaceId,
      );
      if (primaryDomain) {
        return `${this.getCustomDomainScheme()}://${primaryDomain.toLowerCase()}`;
      }
    }

    return this.getPlatformFrontendOrigin();
  }

  formatCredentialPortalUrl(origin: string, credentialId: string): string {
    const normalizedOrigin = stripTrailingSlashes(origin);
    return `${normalizedOrigin}/c/${encodeURIComponent(credentialId)}`;
  }

  async buildCredentialPortalUrl(
    organizationId: string,
    credentialId: string,
    verifiedCustomHost?: string | null,
    workspaceId?: string | null,
  ): Promise<string> {
    const origin = await this.resolvePortalOrigin(organizationId, verifiedCustomHost, workspaceId);
    return this.formatCredentialPortalUrl(origin, credentialId);
  }
}
