import {
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  type OnModuleInit,
} from "@nestjs/common";
import { isPrefixedId } from "@credify/helpers";
import type { Prisma } from "../../database/generated/prisma/client.js";
import {
  OrganizationRepository,
  type OrganizationRecord,
} from "../../database/repositories/organization.repository.js";
import { OrganizationKeyRepository } from "../../database/repositories/organization-key.repository.js";
import {
  W3C_DID_V1_CONTEXT_URL,
  W3C_MULTIKEY_V1_CONTEXT_URL,
} from "../../providers/credentials/offline-context-loader.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "./domain-resolver.port.js";

export interface DidVerificationMethodDocument {
  id: string;
  type: "Multikey";
  controller: string;
  publicKeyMultibase: string;
  revoked?: string;
}

export interface DidDocument {
  "@context": string[];
  id: string;
  verificationMethod: DidVerificationMethodDocument[];
  assertionMethod: string[];
}

export interface ValidatedDidHost {
  hostAuthority: string;
  customOrgId: string | null;
  customOrgSlug: string | null;
}

const VALID_HOST_AUTHORITY_REGEX =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;

function normalizeAuthority(raw: string): string {
  return raw.trim().toLowerCase();
}

function isLocalhostAuthority(authority: string): boolean {
  const withoutPort = authority.startsWith("[")
    ? authority.replace(/:\d+$/, "")
    : authority.split(":")[0];
  return withoutPort === "localhost" || withoutPort === "127.0.0.1" || withoutPort === "[::1]";
}

@Injectable()
export class DidService implements OnModuleInit {
  private readonly logger = new Logger(DidService.name);

  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly organizationKeyRepository: OrganizationKeyRepository,
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
  ) {}

  onModuleInit(): void {
    const defaultOrgId = process.env.DEFAULT_ISSUER_ORG_ID?.trim();
    const defaultSlug = process.env.DEFAULT_ISSUER_ORG_SLUG?.trim();
    if (!defaultOrgId && defaultSlug) {
      this.logger.warn(
        "DEFAULT_ISSUER_ORG_SLUG is deprecated and will be removed in a future release. Set DEFAULT_ISSUER_ORG_ID to an immutable org_... identifier instead.",
      );
    }
  }

  getConfiguredBaseOrigin(): string {
    const explicit = process.env.ISSUER_DID_BASE_URL?.trim();
    if (explicit) {
      return new URL(explicit).origin;
    }

    const apiBase = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
    return new URL(apiBase).origin;
  }

  getConfiguredHostAuthority(): string {
    return normalizeAuthority(new URL(this.getConfiguredBaseOrigin()).host);
  }

  isHttpDidWebAllowed(): boolean {
    return process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";
  }

  buildDidWebForHostAndPath(baseUrl: string, pathSegments?: string[]): string {
    const parsed = new URL(baseUrl);
    const encodedHost = encodeURIComponent(parsed.host.toLowerCase());
    if (!pathSegments || pathSegments.length === 0) {
      return `did:web:${encodedHost}`;
    }
    const encodedPath = pathSegments
      .map((seg) => encodeURIComponent(seg.trim()))
      .filter((seg) => seg.length > 0)
      .join(":");
    return encodedPath ? `did:web:${encodedHost}:${encodedPath}` : `did:web:${encodedHost}`;
  }

  buildDidWebFromAuthority(hostAuthority: string, pathSegments?: string[]): string {
    const encodedHost = encodeURIComponent(normalizeAuthority(hostAuthority));
    if (!pathSegments || pathSegments.length === 0) {
      return `did:web:${encodedHost}`;
    }
    const encodedPath = pathSegments
      .map((seg) => encodeURIComponent(seg.trim()))
      .filter((seg) => seg.length > 0)
      .join(":");
    return encodedPath ? `did:web:${encodedHost}:${encodedPath}` : `did:web:${encodedHost}`;
  }

  async validateRequestHost(rawHostHeader?: string): Promise<ValidatedDidHost> {
    const configuredAuthority = this.getConfiguredHostAuthority();

    if (!rawHostHeader || rawHostHeader.trim().length === 0) {
      return {
        hostAuthority: configuredAuthority,
        customOrgId: null,
        customOrgSlug: null,
      };
    }

    const candidate = normalizeAuthority(rawHostHeader);
    if (!VALID_HOST_AUTHORITY_REGEX.test(candidate)) {
      throw new NotFoundException("Unrecognized DID host.");
    }

    if (this.domainResolver) {
      if (typeof this.domainResolver.resolveOrganizationByHost === "function") {
        const resolved = await this.domainResolver.resolveOrganizationByHost(candidate);
        if (resolved) {
          return {
            hostAuthority: resolved.hostname,
            customOrgId: resolved.organizationId,
            customOrgSlug: resolved.organizationSlug,
          };
        }
      } else {
        const customOrgSlug = await this.domainResolver.resolveOrganizationSlugByHost(candidate);
        if (customOrgSlug) {
          const hostWithoutPort = candidate.startsWith("[")
            ? candidate.replace(/:\d+$/, "")
            : candidate.split(":")[0];
          return { hostAuthority: hostWithoutPort, customOrgId: null, customOrgSlug };
        }
      }
    }

    if (candidate === configuredAuthority) {
      return { hostAuthority: candidate, customOrgId: null, customOrgSlug: null };
    }

    const apiBaseAuthority = process.env.API_BASE_URL?.trim()
      ? normalizeAuthority(new URL(process.env.API_BASE_URL.trim()).host)
      : null;
    if (apiBaseAuthority && candidate === apiBaseAuthority) {
      return { hostAuthority: candidate, customOrgId: null, customOrgSlug: null };
    }

    if (this.isHttpDidWebAllowed() && isLocalhostAuthority(candidate)) {
      return { hostAuthority: candidate, customOrgId: null, customOrgSlug: null };
    }

    throw new NotFoundException("Unrecognized DID host.");
  }

  async resolveRootDidDocument(rawHostHeader?: string): Promise<DidDocument> {
    const { hostAuthority, customOrgId, customOrgSlug } =
      await this.validateRequestHost(rawHostHeader);

    let org: OrganizationRecord | null = null;
    if (customOrgId) {
      org = await this.organizationRepository.findActiveById(customOrgId);
    } else if (customOrgSlug) {
      org = await this.organizationRepository.findActiveBySlug(customOrgSlug);
    } else {
      const defaultOrgId = process.env.DEFAULT_ISSUER_ORG_ID?.trim();
      const defaultSlug = process.env.DEFAULT_ISSUER_ORG_SLUG?.trim();
      if (defaultOrgId) {
        org = await this.organizationRepository.findActiveById(defaultOrgId);
      } else if (defaultSlug) {
        org = await this.organizationRepository.findActiveBySlug(defaultSlug);
      }
    }

    if (!org) {
      throw new NotFoundException(
        "Root DID document could not be resolved for this host. Use /orgs/<orgId>/did.json or configure DEFAULT_ISSUER_ORG_ID.",
      );
    }

    const didUri = this.buildDidWebFromAuthority(hostAuthority);
    return this.buildDidDocument(org.id, didUri);
  }

  async resolveOrgPathDidDocument(orgId: string, rawHostHeader?: string): Promise<DidDocument> {
    if (!isPrefixedId(orgId, "org")) {
      throw new NotFoundException(`Organization "${orgId}" not found.`);
    }
    const { hostAuthority, customOrgId } = await this.validateRequestHost(rawHostHeader);
    if (customOrgId && customOrgId !== orgId) {
      throw new NotFoundException(`Organization "${orgId}" not found.`);
    }
    const org = await this.organizationRepository.findActiveById(orgId);
    if (!org) {
      throw new NotFoundException(`Organization "${orgId}" not found.`);
    }

    const didUri = this.buildDidWebFromAuthority(hostAuthority, ["orgs", org.id]);
    return this.buildDidDocument(org.id, didUri);
  }

  async isRootDidActiveForOrganization(org: OrganizationRecord): Promise<boolean> {
    const defaultOrgId = process.env.DEFAULT_ISSUER_ORG_ID?.trim();
    if (defaultOrgId) {
      return defaultOrgId === org.id;
    }
    const defaultSlug = process.env.DEFAULT_ISSUER_ORG_SLUG?.trim();
    if (defaultSlug) {
      return defaultSlug === org.slug;
    }
    return false;
  }

  async resolvePlatformIssuerDid(
    organizationId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<string> {
    const org = await this.organizationRepository.findActiveById(organizationId, tx);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    const baseOrigin = this.getConfiguredBaseOrigin();
    const useRoot = await this.isRootDidActiveForOrganization(org);
    return useRoot
      ? this.buildDidWebForHostAndPath(baseOrigin)
      : this.buildDidWebForHostAndPath(baseOrigin, ["orgs", org.id]);
  }

  async isIssuerDidOwnedByOrganization(
    organizationId: string,
    issuerDid: string,
    tx?: Prisma.TransactionClient,
  ): Promise<boolean> {
    const normalized = issuerDid.trim();
    if (!normalized.startsWith("did:web:")) {
      return false;
    }

    const org = await this.organizationRepository.findActiveById(organizationId, tx);
    if (!org) {
      return false;
    }

    const baseOrigin = this.getConfiguredBaseOrigin();
    const pathPlatformDid = this.buildDidWebForHostAndPath(baseOrigin, ["orgs", org.id]);
    if (normalized === pathPlatformDid) {
      return true;
    }

    if (await this.isRootDidActiveForOrganization(org)) {
      const rootPlatformDid = this.buildDidWebForHostAndPath(baseOrigin);
      if (normalized === rootPlatformDid) {
        return true;
      }
    }

    const remainder = normalized.slice("did:web:".length);
    const segments = remainder.split(":");
    if (segments.length === 1 && segments[0] && this.domainResolver) {
      let decodedAuthority: string;
      try {
        decodedAuthority = normalizeAuthority(decodeURIComponent(segments[0]));
      } catch {
        return false;
      }
      if (typeof this.domainResolver.resolveOrganizationByHost === "function") {
        const resolved = await this.domainResolver.resolveOrganizationByHost(decodedAuthority);
        return resolved !== null && resolved.organizationId === org.id;
      }
      const resolvedSlug =
        await this.domainResolver.resolveOrganizationSlugByHost(decodedAuthority);
      return resolvedSlug !== null && resolvedSlug === org.slug;
    }

    return false;
  }

  async resolveActiveIssuerDid(
    organizationId: string,
    requestHost?: string,
    tx?: Prisma.TransactionClient,
    workspaceId?: string | null,
  ): Promise<string> {
    const org = await this.organizationRepository.findActiveById(organizationId, tx);
    if (!org) {
      throw new NotFoundException("Organization not found.");
    }

    if (requestHost && this.domainResolver) {
      const normalizedHost = normalizeAuthority(requestHost);
      if (typeof this.domainResolver.resolveOrganizationByHost === "function") {
        const resolved = await this.domainResolver.resolveOrganizationByHost(normalizedHost);
        const workspaceMatches =
          resolved !== null &&
          (resolved.workspaceId === null ||
            resolved.workspaceId === undefined ||
            (workspaceId != null && resolved.workspaceId === workspaceId));
        if (resolved && resolved.organizationId === org.id && workspaceMatches) {
          return this.buildDidWebFromAuthority(resolved.hostname);
        }
      } else {
        const mappedSlug = await this.domainResolver.resolveOrganizationSlugByHost(normalizedHost);
        if (mappedSlug && mappedSlug === org.slug) {
          const hostWithoutPort = normalizedHost.startsWith("[")
            ? normalizedHost.replace(/:\d+$/, "")
            : normalizedHost.split(":")[0];
          return this.buildDidWebFromAuthority(hostWithoutPort);
        }
      }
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
        return this.buildDidWebFromAuthority(primaryDomain);
      }
    }

    const baseOrigin = this.getConfiguredBaseOrigin();
    const useRoot = await this.isRootDidActiveForOrganization(org);
    return useRoot
      ? this.buildDidWebForHostAndPath(baseOrigin)
      : this.buildDidWebForHostAndPath(baseOrigin, ["orgs", org.id]);
  }

  async resolveLocalDidDocumentByDidUri(didUri: string): Promise<DidDocument | null> {
    if (!didUri.startsWith("did:web:")) {
      return null;
    }

    const remainder = didUri.slice("did:web:".length);
    const segments = remainder.split(":");
    if (segments.length === 0 || !segments[0]) {
      return null;
    }

    let decodedAuthority: string;
    try {
      decodedAuthority = decodeURIComponent(segments[0]);
    } catch {
      return null;
    }

    const authority = normalizeAuthority(decodedAuthority);
    try {
      await this.validateRequestHost(authority);
    } catch {
      return null;
    }

    if (segments.length === 1) {
      try {
        return await this.resolveRootDidDocument(authority);
      } catch {
        return null;
      }
    }

    if (segments.length === 3 && segments[1] === "orgs" && segments[2]) {
      let orgId: string;
      try {
        orgId = decodeURIComponent(segments[2]);
      } catch {
        return null;
      }
      try {
        return await this.resolveOrgPathDidDocument(orgId, authority);
      } catch {
        return null;
      }
    }

    return null;
  }

  async buildDidDocument(organizationId: string, didUri: string): Promise<DidDocument> {
    const keys = await this.organizationKeyRepository.listByOrganization(
      organizationId,
      undefined,
      "ASSERTION",
    );

    const verificationMethod: DidVerificationMethodDocument[] = [];
    const assertionMethod: string[] = [];

    for (const key of keys) {
      if (key.keyUsage && key.keyUsage !== "ASSERTION") {
        continue;
      }
      const vmId = `${didUri}#${key.keyFragment}`;
      const entry: DidVerificationMethodDocument = {
        id: vmId,
        type: "Multikey",
        controller: didUri,
        publicKeyMultibase: key.publicKeyMultibase,
      };

      if (key.status === "REVOKED") {
        entry.revoked = (key.revokedAt ?? key.updatedAt).toISOString();
      } else {
        assertionMethod.push(vmId);
      }

      verificationMethod.push(entry);
    }

    return {
      "@context": [W3C_DID_V1_CONTEXT_URL, W3C_MULTIKEY_V1_CONTEXT_URL],
      id: didUri,
      verificationMethod,
      assertionMethod,
    };
  }
}
