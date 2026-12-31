import { createHash, timingSafeEqual } from "node:crypto";
import {
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import {
  BRAND_HEX_COLOR_REGEX,
  isInternalApiHost,
  isPlatformHost,
  normalizePortalHost,
  type CredentialEvidenceItem,
  type CredentialStatusKey,
  type CredentialVisibility,
  type PlatformHostEnv,
  type PortalHostContextDto,
  type PublicIssuerProfileDto,
  type PublicPortalCredentialDto,
} from "@credify/helpers";
import { AchievementRepository } from "../../database/repositories/achievement.repository.js";
import { DesignTemplateRepository } from "../../database/repositories/design-template.repository.js";
import {
  IssuedCredentialArtifactRepository,
  toIssuedCredentialArtifactDto,
} from "../../database/repositories/issued-credential-artifact.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import {
  OrganizationRepository,
  type OrganizationPortalRecord,
} from "../../database/repositories/organization.repository.js";
import {
  WorkspaceRepository,
  type WorkspaceRecord,
} from "../../database/repositories/workspace.repository.js";
import { WalletProviderManager } from "../../providers/wallets/wallet-provider.manager.js";
import { BillingService } from "../billing/billing.service.js";
import { PortalQuarantinedException } from "../billing/suspension.exceptions.js";
import { CredentialsService } from "../credentials/credentials.service.js";
import { resolvePublicSignedPayloadOrThrow } from "../credentials/public-credential-redaction.util.js";
import { DOMAIN_RESOLVER_PORT, type DomainResolverPort } from "../keys/domain-resolver.port.js";
import { DidService } from "../keys/did.service.js";
import { VerifierService } from "../verifier/verifier.service.js";
import {
  resolveEffectiveBranding,
  resolveEffectiveSearchEngineIndexing,
} from "./effective-branding.util.js";
import { PortalUrlService } from "./portal-url.service.js";

function sha256Buffer(raw: string): Buffer {
  return createHash("sha256").update(raw, "utf8").digest();
}

function readPlatformHostEnv(): PlatformHostEnv {
  return {
    mainUrl: process.env.MAIN_URL,
    frontendUrl: process.env.FRONTEND_URL,
    apiBaseUrl: process.env.API_BASE_URL,
    internalApiUrl: process.env.INTERNAL_API_URL,
    allowHttpDidWeb: process.env.ALLOW_HTTP_DID_WEB,
    nodeEnv: process.env.NODE_ENV,
  };
}

function getConfiguredApiBaseUrl(): string {
  const raw = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
  return raw.replace(/\/+$/, "");
}

function escapeHtmlAttr(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function sanitizePublicHref(raw: string | null | undefined): string | null {
  if (!raw || !raw.trim()) {
    return null;
  }
  const trimmed = raw.trim();
  const allowHttp = process.env.ALLOW_HTTP_DID_WEB?.trim() === "true";

  // Allow relative API storage & provider-agnostic org logo paths
  if (trimmed.startsWith("/api/storage/public/") || trimmed.startsWith("/api/public/orgs/")) {
    return trimmed;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "https:") {
      return parsed.toString();
    }
    if (allowHttp && parsed.protocol === "http:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

@Injectable()
export class PublicPortalService {
  constructor(
    private readonly organizationRepository: OrganizationRepository,
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly credentialsService: CredentialsService,
    private readonly didService: DidService,
    private readonly verifierService: VerifierService,
    private readonly portalUrlService: PortalUrlService,
    private readonly walletProviderManager: WalletProviderManager,
    @Optional()
    @Inject(DOMAIN_RESOLVER_PORT)
    private readonly domainResolver?: DomainResolverPort,
    @Optional()
    private readonly billingService?: BillingService,
    @Optional()
    private readonly workspaceRepository?: WorkspaceRepository,
    @Optional()
    private readonly achievementRepository?: AchievementRepository,
    @Optional()
    private readonly issuedCredentialArtifactRepository?: IssuedCredentialArtifactRepository,
    @Optional()
    private readonly designTemplateRepository?: DesignTemplateRepository,
  ) {}

  /**
   * Trusted Host Resolution Rule (F011 §4.2, SEC-M9):
   * Honor `x-credify-portal-host` ONLY when:
   * 1. Incoming HTTP `Host` is strictly an internal/loopback SSR hop (`INTERNAL_API_URL`,
   *    loopback, or Docker internal hostname — never public `API_BASE_URL`/`MAIN_URL`/`FRONTEND_URL`).
   * 2. If `INTERNAL_PORTAL_SECRET` is configured, `x-credify-portal-secret` matches via
   *    `timingSafeEqual`.
   * If HTTP `Host` is a custom domain or public platform domain, `Host` strictly wins and any
   * spoofed `x-credify-portal-host` header is ignored.
   */
  resolveEffectivePortalHost(
    reqHostHeader: string | undefined,
    forwardedPortalHostHeader: string | undefined,
    providedPortalSecretHeader?: string | undefined,
  ): string | null {
    const env = readPlatformHostEnv();
    const normalizedReqHost = normalizePortalHost(reqHostHeader);
    if (!normalizedReqHost) {
      return null;
    }

    if (!isInternalApiHost(normalizedReqHost, env)) {
      return normalizedReqHost;
    }

    const expectedSecret = process.env.INTERNAL_PORTAL_SECRET?.trim();
    if (expectedSecret) {
      const provided = providedPortalSecretHeader?.trim() ?? "";
      if (!provided || !timingSafeEqual(sha256Buffer(expectedSecret), sha256Buffer(provided))) {
        return normalizedReqHost;
      }
    }

    const normalizedForwarded = normalizePortalHost(forwardedPortalHostHeader);
    if (normalizedForwarded) {
      return normalizedForwarded;
    }

    return normalizedReqHost;
  }

  private async toPublicIssuerProfile(
    org: OrganizationPortalRecord,
    requestHost?: string | null,
    workspace?: WorkspaceRecord | null,
  ): Promise<PublicIssuerProfileDto> {
    const effective = resolveEffectiveBranding(org, workspace);
    const activeDidUri = await this.didService.resolveActiveIssuerDid(
      org.id,
      requestHost ?? undefined,
      undefined,
      workspace?.id ?? null,
    );

    const entitlements = this.billingService
      ? await this.billingService.getEffectiveEntitlements(org.id)
      : { hideCredifyBranding: true };
    const effectiveHideCredifyBranding =
      effective.hideCredifyBranding && entitlements.hideCredifyBranding;

    const safeColor =
      effective.brandPrimaryColor && BRAND_HEX_COLOR_REGEX.test(effective.brandPrimaryColor.trim())
        ? effective.brandPrimaryColor.trim()
        : null;

    return {
      id: org.id,
      name: effective.displayName,
      slug: org.slug,
      logoUrl: sanitizePublicHref(effective.logoUrl),
      brandPrimaryColor: safeColor,
      faviconUrl: sanitizePublicHref(effective.faviconUrl),
      hideCredifyBranding: effectiveHideCredifyBranding,
      issuerWebsiteUrl: sanitizePublicHref(effective.issuerWebsiteUrl),
      portalSupportEmail: effective.portalSupportEmail,
      portalFooterText: effective.portalFooterText,
      linkedinOrganizationId: effective.linkedinOrganizationId,
      activeDidUri,
      isDomainVerified: Boolean(org.verifiedDomain),
      verifiedDomain: org.verifiedDomain ?? null,
    };
  }

  async resolveHostContext(
    effectiveHost: string | null,
    options?: { enforceQuarantine?: boolean },
  ): Promise<PortalHostContextDto> {
    const env = readPlatformHostEnv();
    const normalized = normalizePortalHost(effectiveHost);

    if (!normalized || isPlatformHost(normalized, env)) {
      const fallbackHost =
        normalized ??
        normalizePortalHost(new URL(this.portalUrlService.getPlatformFrontendOrigin()).host) ??
        "localhost";
      return {
        isCustomDomain: false,
        hostname: fallbackHost,
        workspaceId: null,
        issuer: null,
      };
    }

    const matched =
      this.domainResolver && typeof this.domainResolver.resolveOrganizationByHost === "function"
        ? await this.domainResolver.resolveOrganizationByHost(normalized)
        : null;

    if (!matched) {
      throw new NotFoundException("Unrecognized custom domain.");
    }

    const org = await this.organizationRepository.findPortalProfileById(matched.organizationId);
    if (!org) {
      throw new NotFoundException("Unrecognized custom domain.");
    }
    if (options?.enforceQuarantine && org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    let boundWorkspace: WorkspaceRecord | null = null;
    if (matched.workspaceId && this.workspaceRepository) {
      boundWorkspace = await this.workspaceRepository.findActiveByIdInOrg(
        matched.organizationId,
        matched.workspaceId,
      );
      if (!boundWorkspace) {
        throw new NotFoundException("Unrecognized custom domain.");
      }
    }

    const issuer = await this.toPublicIssuerProfile(org, matched.hostname, boundWorkspace);
    return {
      isCustomDomain: true,
      hostname: matched.hostname,
      workspaceId: matched.workspaceId ?? null,
      issuer,
    };
  }

  /**
   * Uniform custom-domain tenant & workspace isolation guard (F011 §4.2, F043 §4.4).
   * Throws 404 when a credential from Org B (or sibling Workspace B on a Workspace A domain)
   * is requested via a custom domain.
   */
  async assertHostAccessForCredential(
    credentialOrgId: string,
    workspaceId: string | null | undefined,
    effectiveHost?: string | null,
  ): Promise<PortalHostContextDto> {
    const hostContext = await this.resolveHostContext(effectiveHost ?? null);
    if (hostContext.isCustomDomain) {
      if (hostContext.issuer?.id !== credentialOrgId) {
        throw new NotFoundException("Credential not found.");
      }
      if (hostContext.workspaceId && hostContext.workspaceId !== workspaceId) {
        throw new NotFoundException("Credential not found.");
      }
    }
    return hostContext;
  }

  /**
   * Resolves effective search engine indexing flag for public credential HTTP endpoints (F043 §4.5).
   */
  async resolveCredentialSearchEngineIndexing(input: {
    organizationId: string;
    workspaceId: string;
    achievementId: string | null;
    visibility: CredentialVisibility;
  }): Promise<boolean> {
    if (input.visibility !== "PUBLIC") {
      return false;
    }
    const [org, workspace, achievement] = await Promise.all([
      this.organizationRepository.findPortalProfileById(input.organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(input.organizationId, input.workspaceId)
        : Promise.resolve(null),
      input.achievementId && this.achievementRepository
        ? this.achievementRepository.findByIdInWorkspaceIncludingDeleted(
            input.organizationId,
            input.workspaceId,
            input.achievementId,
          )
        : Promise.resolve(null),
    ]);
    return resolveEffectiveSearchEngineIndexing(
      input.visibility,
      org?.searchEngineIndexing,
      workspace?.searchEngineIndexing,
      achievement?.searchEngineIndexing,
    );
  }

  async getPortalCredential(
    credentialIdOrCode: string,
    effectiveHost: string | null,
  ): Promise<PublicPortalCredentialDto> {
    const row = await this.issuedCredentialRepository.findPublicByIdOrCode(credentialIdOrCode);
    if (!row) {
      throw new NotFoundException("Credential not found.");
    }

    const hostContext = await this.assertHostAccessForCredential(
      row.organizationId,
      row.workspaceId,
      effectiveHost,
    );

    const org = await this.organizationRepository.findPortalProfileById(row.organizationId);
    if (!org) {
      throw new NotFoundException("Credential not found.");
    }
    if (org.quarantinePublicPortal) {
      throw new PortalQuarantinedException();
    }

    const visibility = (row.visibility ?? "PUBLIC") as CredentialVisibility;
    if (visibility === "OWNER_OTP_ONLY") {
      throw new ForbiddenException({
        code: "CREDENTIAL_OWNER_ACCESS_REQUIRED",
        message: "This credential requires owner verification to view.",
      });
    }

    const designIdsToLookup = [row.certificateDesignId, row.badgeDesignId].filter(
      (id): id is string => typeof id === "string" && id.trim().length > 0,
    );

    const [workspace, achievement, artifactRows, designDimensions] = await Promise.all([
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(row.organizationId, row.workspaceId)
        : Promise.resolve(null),
      row.achievementId && this.achievementRepository
        ? this.achievementRepository.findByIdInWorkspaceIncludingDeleted(
            row.organizationId,
            row.workspaceId,
            row.achievementId,
          )
        : Promise.resolve(null),
      this.issuedCredentialArtifactRepository
        ? this.issuedCredentialArtifactRepository.listByCredentialId(row.organizationId, row.id, {
            workspaceId: row.workspaceId,
            excludeOwnerOnly: true,
          })
        : Promise.resolve([]),
      designIdsToLookup.length > 0 && this.designTemplateRepository
        ? this.designTemplateRepository.findDimensionsByIdsInWorkspace(
            row.organizationId,
            row.workspaceId,
            designIdsToLookup,
          )
        : Promise.resolve([]),
    ]);
    const designDimById = new Map(designDimensions.map((d) => [d.id, d]));
    const certDims = row.certificateDesignId
      ? designDimById.get(row.certificateDesignId)
      : undefined;
    const badgeDims = row.badgeDesignId ? designDimById.get(row.badgeDesignId) : undefined;

    const verifiedCustomHost = hostContext.isCustomDomain ? hostContext.hostname : null;
    const portalOrigin = await this.portalUrlService.resolvePortalOrigin(
      org.id,
      verifiedCustomHost,
      row.workspaceId,
    );
    const canonicalPortalUrl = this.portalUrlService.formatCredentialPortalUrl(
      portalOrigin,
      row.publicCode,
    );

    // Always resolve effective branding against row.workspaceId so org-level custom domains
    // still honor workspace-level branding overrides (F043 §4.4).
    const issuer = await this.toPublicIssuerProfile(org, verifiedCustomHost, workspace);
    const publicCredential = this.credentialsService.toPublicDto(row, portalOrigin);
    publicCredential.visibility = visibility;
    publicCredential.artifacts = artifactRows.map(toIssuedCredentialArtifactDto);

    // Sanitize evidence link URLs server-side (F011 §4.2 & §5)
    if (Array.isArray(publicCredential.evidence)) {
      publicCredential.evidence = publicCredential.evidence.map((item: CredentialEvidenceItem) => ({
        ...item,
        id: item.id ? (sanitizePublicHref(item.id) ?? undefined) : undefined,
      }));
    }

    const publicSignedPayload = resolvePublicSignedPayloadOrThrow(row);
    const verificationPayload = publicSignedPayload ?? row.signedPayloadCompact ?? {};
    const verification = await this.verifierService.verifyJsonCredential(verificationPayload, {
      skipRefresh: true,
    });

    const effectiveStatus = publicCredential.effectiveStatus;
    const isContained =
      effectiveStatus === "REVOKED" ||
      effectiveStatus === "SUSPENDED" ||
      effectiveStatus === "NOT_YET_VALID";
    const apiBase = getConfiguredApiBaseUrl();
    const encodedId = encodeURIComponent(row.id);

    const hasCertificate = Boolean(row.certificatePngKey || row.certificatePdfKey);
    const hasBadge = Boolean(row.badgePngKey);

    const certificatePreviewUrl =
      !isContained && row.certificatePngKey
        ? `${apiBase}/public/credentials/${encodedId}/preview?artifact=certificate&v=${row.revision}`
        : null;
    const badgePreviewUrl =
      !isContained && row.badgePngKey
        ? `${apiBase}/public/credentials/${encodedId}/preview?artifact=badge&v=${row.revision}`
        : null;
    const previewImageUrl = certificatePreviewUrl ?? badgePreviewUrl;
    const ogImageUrl =
      !isContained && row.ogImageKey
        ? `${apiBase}/public/credentials/${encodedId}/og-image?v=${row.revision}`
        : null;

    const badgeEmbedSrc = `${apiBase}/public/credentials/${encodedId}/preview?artifact=badge`;
    const badgeEmbedHtml =
      !isContained && hasBadge
        ? `<a href="${escapeHtmlAttr(canonicalPortalUrl)}" target="_blank" rel="noopener noreferrer"><img src="${escapeHtmlAttr(badgeEmbedSrc)}" alt="${escapeHtmlAttr(`${row.achievementName} — Verified Digital Badge by ${issuer.name}`)}" width="160" height="160" style="border:0;display:inline-block;" /></a>`
        : null;

    const deliverables = {
      hasCertificate,
      hasBadge,
      defaultView: (hasCertificate ? "certificate" : "badge") as "certificate" | "badge",
      certificatePreviewUrl,
      badgePreviewUrl,
      badgeEmbedHtml,
      ...(certDims
        ? { certificateWidthPx: certDims.widthPx, certificateHeightPx: certDims.heightPx }
        : {}),
      ...(badgeDims ? { badgeWidthPx: badgeDims.widthPx, badgeHeightPx: badgeDims.heightPx } : {}),
    };

    const downloads = {
      enabled: !isContained,
      certificatePdfUrl:
        !isContained && row.certificatePdfKey
          ? `${apiBase}/public/credentials/${encodedId}/download?artifact=certificate&format=pdf`
          : null,
      certificatePngUrl:
        !isContained && row.certificatePngKey
          ? `${apiBase}/public/credentials/${encodedId}/download?artifact=certificate&format=png`
          : null,
      certificateSvgUrl:
        !isContained && row.certificateSvgKey
          ? `${apiBase}/public/credentials/${encodedId}/download?artifact=certificate&format=svg`
          : null,
      badgePngUrl:
        !isContained && row.badgePngKey
          ? `${apiBase}/public/credentials/${encodedId}/download?artifact=badge&format=png`
          : null,
      badgeSvgUrl:
        !isContained && row.badgeSvgKey
          ? `${apiBase}/public/credentials/${encodedId}/download?artifact=badge&format=svg`
          : null,
      jsonLdUrl: `${apiBase}/public/credentials/${encodedId}?format=jsonld&download=1`,
    };

    const entitlements = this.billingService
      ? await this.billingService.getEffectiveEntitlements(org.id)
      : { walletPasses: true };

    const shareActions = await this.walletProviderManager.getShareActions({
      organizationId: org.id,
      credentialId: row.id,
      recipientName: publicCredential.recipientName,
      achievementName: publicCredential.achievementName,
      issuerName: issuer.name,
      linkedinOrganizationId: issuer.linkedinOrganizationId,
      brandPrimaryColor: issuer.brandPrimaryColor,
      issuerLogoUrl: issuer.logoUrl,
      badgeImageUrl: badgePreviewUrl,
      apiBaseUrl: apiBase,
      status: row.status as CredentialStatusKey,
      effectiveStatus,
      isTest: row.isTest,
      issuedAt: row.issuedAt,
      validFrom: row.validFrom,
      expiresAt: row.expiresAt,
      suspendedAt: row.suspendedAt,
      suspensionReason: row.suspensionReason,
      portalUrl: canonicalPortalUrl,
      walletPassesEnabled: entitlements.walletPasses,
    });

    const searchEngineIndexing = resolveEffectiveSearchEngineIndexing(
      visibility,
      org.searchEngineIndexing,
      workspace?.searchEngineIndexing,
      achievement?.searchEngineIndexing,
    );

    return {
      credential: publicCredential,
      issuer,
      verification,
      canonicalPortalUrl,
      previewImageUrl,
      ogImageUrl,
      deliverables,
      downloads,
      shareActions,
      isCustomDomain: hostContext.isCustomDomain,
      searchEngineIndexing,
    };
  }
}
