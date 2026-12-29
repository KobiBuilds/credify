import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from "@nestjs/common";
import {
  computeEffectiveCredentialStatus,
  type CredentialStatusKey,
  type CredentialVisibility,
} from "@credify/helpers";
import { AppleWalletRegistrationRepository } from "../../database/repositories/apple-wallet-registration.repository.js";
import { IssuedCredentialRepository } from "../../database/repositories/issued-credential.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import { WorkspaceRepository } from "../../database/repositories/workspace.repository.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import { StorageService } from "../../providers/storage/storage.service.js";
import { ApplePassKitProvider } from "../../providers/wallets/apple-passkit.provider.js";
import { GoogleWalletProvider } from "../../providers/wallets/google-wallet.provider.js";
import type { WalletPassRenderInput } from "../../providers/wallets/wallet-provider.interface.js";
import { AnalyticsService } from "../analytics/analytics.service.js";
import { BillingService } from "../billing/billing.service.js";
import { PortalQuarantinedException } from "../billing/suspension.exceptions.js";
import { redactPublicCredentialFields } from "../credentials/public-credential-redaction.util.js";
import { RuntimeFlagsService } from "../runtime/runtime-flags.service.js";
import { resolveEffectiveBranding } from "./effective-branding.util.js";
import { PortalUrlService } from "./portal-url.service.js";
import { PublicPortalService } from "./public-portal.service.js";

function getConfiguredApiBaseUrl(): string {
  const raw = process.env.API_BASE_URL?.trim() || "http://localhost:4000/api";
  return raw.replace(/\/+$/, "");
}

function parsePassesUpdatedSince(raw: string | undefined): Date | null {
  if (!raw || raw.trim().length === 0) {
    return null;
  }
  const trimmed = raw.trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (!Number.isFinite(num) || num < 0) {
      throw new BadRequestException("Invalid passesUpdatedSince tag.");
    }
    // Support both epoch-ms (>= 1e12) and epoch-s (< 1e12)
    const ms = num >= 1e12 ? num : num * 1000;
    const dt = new Date(ms);
    if (Number.isNaN(dt.getTime())) {
      throw new BadRequestException("Invalid passesUpdatedSince tag.");
    }
    return dt;
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException("Invalid passesUpdatedSince tag.");
  }
  return parsed;
}

function extractApplePassToken(authHeader: string | undefined): string | null {
  if (!authHeader) {
    return null;
  }
  const trimmed = authHeader.trim();
  if (trimmed.length < 10 || trimmed.slice(0, 9).toLowerCase() !== "applepass") {
    return null;
  }
  const rest = trimmed.slice(9);
  if (!/^\s/.test(rest)) {
    return null;
  }
  const token = rest.trim();
  return token.length > 0 ? token : null;
}

export interface ApplePassDownloadResult {
  buffer: Buffer;
  updatedAt: Date;
  filename: string;
  visibility: CredentialVisibility;
  searchEngineIndexing: boolean;
}

export type ApplePassRefreshResult =
  { notModified: true; updatedAt: Date } | { notModified: false; buffer: Buffer; updatedAt: Date };

@Injectable()
export class WalletPassService {
  private readonly logger = new Logger(WalletPassService.name);

  constructor(
    private readonly issuedCredentialRepository: IssuedCredentialRepository,
    private readonly organizationRepository: OrganizationRepository,
    private readonly appleWalletRegistrationRepository: AppleWalletRegistrationRepository,
    private readonly publicPortalService: PublicPortalService,
    private readonly portalUrlService: PortalUrlService,
    private readonly applePassKitProvider: ApplePassKitProvider,
    private readonly googleWalletProvider: GoogleWalletProvider,
    private readonly encryptionService: EncryptionService,
    private readonly analyticsService: AnalyticsService,
    @Optional() private readonly runtimeFlagsService?: RuntimeFlagsService,
    @Optional() private readonly storageService?: StorageService,
    @Optional() private readonly billingService?: BillingService,
    @Optional() private readonly workspaceRepository?: WorkspaceRepository,
  ) {}

  private async loadOptionalBadgeBuffer(badgePngKey: string | null): Promise<Buffer | null> {
    if (!badgePngKey || !this.storageService) {
      return null;
    }
    try {
      const obj = await this.storageService.get(badgePngKey);
      return obj.body;
    } catch {
      return null;
    }
  }

  private assertApplePassTypeMatch(passTypeIdentifier: string): void {
    const config = this.applePassKitProvider.getConfig();
    if (!config || config.passTypeIdentifier !== passTypeIdentifier) {
      throw new NotFoundException("Unknown Apple Wallet pass type identifier.");
    }
  }

  private assertApplePassAuthorization(
    serialNumber: string,
    authorizationHeader: string | undefined,
  ): void {
    const token = extractApplePassToken(authorizationHeader);
    if (!token || !this.applePassKitProvider.verifyPassAuthToken(serialNumber, token)) {
      throw new UnauthorizedException("Invalid ApplePass authentication token.");
    }
  }

  private async loadAndValidatePortalPassContext(
    credentialId: string,
    hostHeader: string | undefined,
    forwardedPortalHostHeader: string | undefined,
    portalSecretHeader?: string | undefined,
  ): Promise<{
    renderInput: WalletPassRenderInput;
    updatedAt: Date;
    visibility: CredentialVisibility;
    searchEngineIndexing: boolean;
  }> {
    const effectiveHost = this.publicPortalService.resolveEffectivePortalHost(
      hostHeader,
      forwardedPortalHostHeader,
      portalSecretHeader,
    );
    const row = await this.issuedCredentialRepository.findPublicByIdOrCode(credentialId);
    if (!row) {
      throw new NotFoundException("Credential not found.");
    }

    const hostContext = await this.publicPortalService.assertHostAccessForCredential(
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
        message: "This credential requires owner verification to access wallet passes.",
      });
    }

    if (row.erasedAt) {
      throw new ConflictException({
        code: "CREDENTIAL_ERASED",
        message: "Credential has been erased under GDPR and cannot generate wallet passes.",
      });
    }

    if (this.billingService) {
      const entitlements = await this.billingService.getEffectiveEntitlements(row.organizationId);
      if (!entitlements.walletPasses) {
        throw new ForbiddenException({
          code: "WALLET_PASSES_UNAVAILABLE",
          message: "Digital wallet passes are not available for this credential.",
        });
      }
    }

    if (row.isTest) {
      throw new BadRequestException({
        code: "TEST_CREDENTIAL_WALLET_UNSUPPORTED",
        message: "Test credentials cannot be added to Apple Wallet or Google Wallet.",
      });
    }

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: row.status as CredentialStatusKey,
      validFrom: row.validFrom,
      expiresAt: row.expiresAt,
    });

    if (effectiveStatus === "REVOKED") {
      throw new ConflictException({
        code: "CREDENTIAL_REVOKED",
        message: "Revoked credentials cannot be added to digital wallets.",
      });
    }

    if (effectiveStatus === "SUSPENDED") {
      throw new ConflictException({
        code: "CREDENTIAL_SUSPENDED",
        message: "Suspended credentials cannot be added to digital wallets.",
      });
    }

    if (effectiveStatus === "NOT_YET_VALID") {
      throw new ConflictException({
        code: "CREDENTIAL_NOT_YET_VALID",
        message: "Credentials cannot be added to digital wallets before their validFrom date.",
      });
    }

    if (effectiveStatus === "EXPIRED") {
      throw new ConflictException({
        code: "CREDENTIAL_EXPIRED",
        message: "Expired credentials cannot be added to digital wallets.",
      });
    }

    const workspace = this.workspaceRepository
      ? await this.workspaceRepository.findActiveByIdInOrg(row.organizationId, row.workspaceId)
      : null;
    const effective = resolveEffectiveBranding(org, workspace);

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

    const apiBaseUrl = getConfiguredApiBaseUrl();
    const badgeImageUrl = row.badgePngKey
      ? `${apiBaseUrl}/public/credentials/${encodeURIComponent(row.id)}/preview?artifact=badge&v=${row.revision}`
      : null;
    const badgeImageBuffer = await this.loadOptionalBadgeBuffer(row.badgePngKey);

    const searchEngineIndexing =
      typeof this.publicPortalService.resolveCredentialSearchEngineIndexing === "function"
        ? await this.publicPortalService.resolveCredentialSearchEngineIndexing({
            organizationId: row.organizationId,
            workspaceId: row.workspaceId,
            achievementId: row.achievementId,
            visibility,
          })
        : visibility === "PUBLIC"
          ? effective.searchEngineIndexing
          : false;

    const redacted = redactPublicCredentialFields(row);
    return {
      updatedAt: row.updatedAt,
      visibility,
      searchEngineIndexing,
      renderInput: {
        organizationId: org.id,
        credentialId: row.id,
        recipientName: redacted.recipientName,
        achievementName: row.achievementName,
        achievementDescription: redacted.achievementDescription,
        issuerName: effective.displayName,
        brandPrimaryColor: effective.brandPrimaryColor,
        issuerLogoUrl: effective.logoUrl,
        badgeImageUrl,
        badgeImageBuffer,
        apiBaseUrl,
        canonicalPortalUrl,
        status: row.status as CredentialStatusKey,
        effectiveStatus,
        issuedAt: row.issuedAt,
        validFrom: row.validFrom,
        expiresAt: row.expiresAt,
        revokedAt: row.revokedAt,
        revocationReason: row.revocationReason,
        suspendedAt: row.suspendedAt,
        suspensionReason: row.suspensionReason,
      },
    };
  }

  async downloadApplePass(
    credentialId: string,
    hostHeader: string | undefined,
    forwardedPortalHostHeader: string | undefined,
    portalSecretHeader?: string,
  ): Promise<ApplePassDownloadResult> {
    await this.runtimeFlagsService?.assertFeatureEnabled("wallet_passes_enabled");

    const { renderInput, updatedAt, visibility, searchEngineIndexing } =
      await this.loadAndValidatePortalPassContext(
        credentialId,
        hostHeader,
        forwardedPortalHostHeader,
        portalSecretHeader,
      );

    if (!this.applePassKitProvider.isConfigured()) {
      throw new NotFoundException("Apple Wallet passes are not enabled on this deployment.");
    }

    const buffer = await this.applePassKitProvider.generatePkpassBuffer(renderInput);

    // Authoritative server-side analytics recording strictly after generation succeeds (F017 §4.3, F031 §4.2)
    await this.analyticsService
      .recordShare(renderInput.credentialId, "apple_wallet")
      .catch(() => undefined);

    return {
      buffer,
      updatedAt,
      filename: `credential-${renderInput.credentialId}.pkpass`,
      visibility,
      searchEngineIndexing,
    };
  }

  async buildGoogleWalletRedirect(
    credentialId: string,
    hostHeader: string | undefined,
    forwardedPortalHostHeader: string | undefined,
    portalSecretHeader?: string,
  ): Promise<{
    redirectUrl: string;
    visibility: CredentialVisibility;
    searchEngineIndexing: boolean;
  }> {
    await this.runtimeFlagsService?.assertFeatureEnabled("wallet_passes_enabled");

    const { renderInput, visibility, searchEngineIndexing } =
      await this.loadAndValidatePortalPassContext(
        credentialId,
        hostHeader,
        forwardedPortalHostHeader,
        portalSecretHeader,
      );

    if (!this.googleWalletProvider.isConfigured()) {
      throw new NotFoundException("Google Wallet passes are not enabled on this deployment.");
    }

    const redirectUrl = await this.googleWalletProvider.buildSaveToWalletUrl(renderInput);

    // Authoritative server-side analytics recording strictly after JWT generation succeeds (F017 §4.3, F031 §4.2)
    await this.analyticsService
      .recordShare(renderInput.credentialId, "google_wallet")
      .catch(() => undefined);

    return { redirectUrl, visibility, searchEngineIndexing };
  }

  async registerAppleDevice(input: {
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    serialNumber: string;
    authorizationHeader: string | undefined;
    pushToken: string;
  }): Promise<{ created: boolean }> {
    this.assertApplePassTypeMatch(input.passTypeIdentifier);
    this.assertApplePassAuthorization(input.serialNumber, input.authorizationHeader);

    const deviceId = input.deviceLibraryIdentifier.trim();
    if (deviceId.length < 1 || deviceId.length > 128) {
      throw new BadRequestException(
        "deviceLibraryIdentifier must be between 1 and 128 characters.",
      );
    }

    const row = await this.issuedCredentialRepository.findPublicById(input.serialNumber);
    if (!row || row.isTest || row.erasedAt !== null) {
      throw new NotFoundException("Credential pass not found.");
    }

    const encryptedPushToken = await this.encryptionService.encrypt(
      input.pushToken,
      `apple-wallet:${row.id}`,
    );

    const { created } = await this.appleWalletRegistrationRepository.upsertRegistration({
      credentialId: row.id,
      deviceLibraryIdentifier: deviceId,
      passTypeIdentifier: input.passTypeIdentifier,
      encryptedPushToken,
    });

    return { created };
  }

  async unregisterAppleDevice(input: {
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    serialNumber: string;
    authorizationHeader: string | undefined;
  }): Promise<void> {
    this.assertApplePassTypeMatch(input.passTypeIdentifier);
    this.assertApplePassAuthorization(input.serialNumber, input.authorizationHeader);

    const deleted = await this.appleWalletRegistrationRepository.deleteRegistration({
      deviceLibraryIdentifier: input.deviceLibraryIdentifier.trim(),
      passTypeIdentifier: input.passTypeIdentifier,
      credentialId: input.serialNumber,
    });

    if (!deleted) {
      throw new NotFoundException("Device registration not found.");
    }
  }

  async listUpdatedApplePasses(input: {
    deviceLibraryIdentifier: string;
    passTypeIdentifier: string;
    passesUpdatedSince?: string;
  }): Promise<{ serialNumbers: string[]; lastUpdated: string } | null> {
    this.assertApplePassTypeMatch(input.passTypeIdentifier);

    const updatedAfter = parsePassesUpdatedSince(input.passesUpdatedSince);
    const updatedPasses = await this.appleWalletRegistrationRepository.findUpdatedPassesForDevice({
      deviceLibraryIdentifier: input.deviceLibraryIdentifier.trim(),
      passTypeIdentifier: input.passTypeIdentifier,
      updatedAfter,
    });

    if (updatedPasses.length === 0) {
      return null;
    }

    let maxUpdatedAt = updatedPasses[0]!.updatedAt;
    for (const entry of updatedPasses) {
      if (entry.updatedAt.getTime() > maxUpdatedAt.getTime()) {
        maxUpdatedAt = entry.updatedAt;
      }
    }

    return {
      serialNumbers: updatedPasses.map((entry) => entry.credentialId),
      lastUpdated: maxUpdatedAt.toISOString(),
    };
  }

  async getLatestApplePass(input: {
    passTypeIdentifier: string;
    serialNumber: string;
    authorizationHeader: string | undefined;
    ifModifiedSinceHeader?: string;
  }): Promise<ApplePassRefreshResult> {
    this.assertApplePassTypeMatch(input.passTypeIdentifier);
    this.assertApplePassAuthorization(input.serialNumber, input.authorizationHeader);

    const row = await this.issuedCredentialRepository.findPublicById(input.serialNumber);
    if (!row || row.isTest || row.erasedAt !== null) {
      throw new NotFoundException("Credential pass not found.");
    }

    // Whole-second comparison per RFC 7231 / F017 §4.3 to prevent millisecond truncation loops
    if (input.ifModifiedSinceHeader) {
      const imsDate = new Date(input.ifModifiedSinceHeader);
      if (!Number.isNaN(imsDate.getTime())) {
        const updatedWholeSec = Math.floor(row.updatedAt.getTime() / 1000);
        const imsWholeSec = Math.floor(imsDate.getTime() / 1000);
        if (updatedWholeSec <= imsWholeSec) {
          return { notModified: true, updatedAt: row.updatedAt };
        }
      }
    }

    const [org, workspace] = await Promise.all([
      this.organizationRepository.findPortalProfileById(row.organizationId),
      this.workspaceRepository
        ? this.workspaceRepository.findActiveByIdInOrg(row.organizationId, row.workspaceId)
        : Promise.resolve(null),
    ]);
    if (!org) {
      throw new NotFoundException("Credential pass not found.");
    }

    const effective = resolveEffectiveBranding(org, workspace);
    const portalOrigin = await this.portalUrlService.resolvePortalOrigin(
      org.id,
      null,
      row.workspaceId,
    );
    const canonicalPortalUrl = this.portalUrlService.formatCredentialPortalUrl(
      portalOrigin,
      row.publicCode,
    );

    const effectiveStatus = computeEffectiveCredentialStatus({
      status: row.status as CredentialStatusKey,
      validFrom: row.validFrom,
      expiresAt: row.expiresAt,
    });
    const isContained =
      effectiveStatus === "REVOKED" ||
      effectiveStatus === "SUSPENDED" ||
      effectiveStatus === "NOT_YET_VALID";

    const apiBaseUrl = getConfiguredApiBaseUrl();
    const badgeImageUrl =
      !isContained && row.badgePngKey
        ? `${apiBaseUrl}/public/credentials/${encodeURIComponent(row.id)}/preview?artifact=badge&v=${row.revision}`
        : null;
    const badgeImageBuffer = !isContained
      ? await this.loadOptionalBadgeBuffer(row.badgePngKey)
      : null;

    const redacted = redactPublicCredentialFields(row);
    const buffer = await this.applePassKitProvider.generatePkpassBuffer({
      organizationId: org.id,
      credentialId: row.id,
      recipientName: redacted.recipientName,
      achievementName: row.achievementName,
      achievementDescription: redacted.achievementDescription,
      issuerName: effective.displayName,
      brandPrimaryColor: effective.brandPrimaryColor,
      issuerLogoUrl: effective.logoUrl,
      badgeImageUrl,
      badgeImageBuffer,
      apiBaseUrl,
      canonicalPortalUrl,
      status: row.status as CredentialStatusKey,
      effectiveStatus,
      issuedAt: row.issuedAt,
      validFrom: row.validFrom,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      revocationReason: row.revocationReason,
      suspendedAt: row.suspendedAt,
      suspensionReason: row.suspensionReason,
    });

    return {
      notModified: false,
      buffer,
      updatedAt: row.updatedAt,
    };
  }

  recordAppleWalletDiagnostics(logs?: string[]): void {
    const count = Array.isArray(logs) ? logs.length : 0;
    this.logger.log(`Received Apple PassKit Web Service diagnostic batch (count=${count}).`);
  }
}
