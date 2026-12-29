import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from "@nestjs/common";
import {
  AUDIT_ACTIONS,
  generatePrefixedId,
  trimTrailingDots,
  type DnsInstructionRecord,
  type OrgEmailConfigDto,
  type TestOrgSmtpResponseDto,
} from "@credify/helpers";
import {
  OrgEmailConfigRepository,
  type SafeOrgEmailConfigRecord,
} from "../../database/repositories/org-email-config.repository.js";
import { EmailDeliveryRepository } from "../../database/repositories/email-delivery.repository.js";
import { hashSuppressedEmail } from "../../database/repositories/email-suppression.repository.js";
import { OrganizationRepository } from "../../database/repositories/organization.repository.js";
import type {
  InitOrgSesDkimDto,
  RevertOrgEmailDto,
  TestOrgSmtpDto,
  UpsertOrgSmtpConfigDto,
} from "../../dtos/domains/org-email.dto.js";
import { EncryptionService } from "../../providers/encryption/encryption.service.js";
import {
  EMAIL_IDENTITY_PROVIDER,
  type EmailIdentityProvider,
} from "../../providers/mail/email-identity-provider.interface.js";
import { NodemailerSmtpProvider } from "../../providers/mail/nodemailer-smtp.provider.js";
import { BILLING_EMAIL_PORT, type BillingEmailPort } from "../billing/billing.tokens.js";
import { AuditLogService } from "../governance/audit-log.service.js";
import { normalizeAndValidateCustomDomainHostname } from "./hostname.util.js";

export function buildOrgSmtpAad(organizationId: string, configId: string): string {
  return `org:${organizationId}:smtp:${configId}`;
}

function stripHeaderLineBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function extractEmailDomain(email: string): string | null {
  const atIndex = email.lastIndexOf("@");
  if (atIndex <= 0 || atIndex === email.length - 1) {
    return null;
  }
  return trimTrailingDots(
    email
      .slice(atIndex + 1)
      .trim()
      .toLowerCase(),
  );
}

function isDomainEqualOrSubdomain(candidate: string, parent: string): boolean {
  return candidate === parent || candidate.endsWith(`.${parent}`);
}

function domainsOverlap(a: string, b: string): boolean {
  return isDomainEqualOrSubdomain(a, b) || isDomainEqualOrSubdomain(b, a);
}

function sanitizeErrorMessage(err: unknown, secretToRedact?: string | null): string {
  let msg = err instanceof Error ? err.message : String(err);
  if (secretToRedact && secretToRedact.length > 0) {
    msg = msg.split(secretToRedact).join("[REDACTED]");
  }
  msg = msg.replace(/[\r\n]+/g, " ").trim();
  return msg.length > 300 ? `${msg.slice(0, 297)}...` : msg;
}

function isUniqueConstraintError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === "P2002"
  );
}

@Injectable()
export class OrgEmailService {
  constructor(
    private readonly orgEmailConfigRepository: OrgEmailConfigRepository,
    private readonly encryptionService: EncryptionService,
    private readonly nodemailerSmtpProvider: NodemailerSmtpProvider,
    @Inject(EMAIL_IDENTITY_PROVIDER)
    private readonly emailIdentityProvider: EmailIdentityProvider,
    @Optional() private readonly auditLogService?: AuditLogService,
    @Optional() @Inject(BILLING_EMAIL_PORT) private readonly billingEmailPort?: BillingEmailPort,
    @Optional() private readonly organizationRepository?: OrganizationRepository,
    @Optional() private readonly emailDeliveryRepository?: EmailDeliveryRepository,
  ) {}

  private toDto(
    organizationId: string,
    record: SafeOrgEmailConfigRecord | null,
  ): OrgEmailConfigDto {
    const sesDkimAvailable = this.emailIdentityProvider.isAvailable();
    if (!record) {
      return {
        id: null,
        organizationId,
        workspaceId: null,
        activeMode: "PLATFORM_DEFAULT",
        configuredMode: "PLATFORM_DEFAULT",
        verificationStatus: "UNVERIFIED",
        fromName: null,
        fromAddress: null,
        replyTo: null,
        smtpHost: null,
        smtpPort: null,
        smtpSecure: false,
        smtpUsername: null,
        hasSmtpPassword: false,
        sesDomain: null,
        sesRegion: null,
        dkimRecords: [],
        sesDkimAvailable,
        verifiedAt: null,
        lastTestedAt: null,
        lastError: null,
        updatedAt: null,
      };
    }

    const dkimRecords = Array.isArray(record.sesDkimRecordsJson)
      ? (record.sesDkimRecordsJson as unknown as DnsInstructionRecord[])
      : [];

    return {
      id: record.id,
      organizationId: record.organizationId,
      workspaceId: record.workspaceId ?? null,
      activeMode: record.activeMode,
      configuredMode: record.configuredMode,
      verificationStatus: record.verificationStatus,
      fromName: record.fromName,
      fromAddress: record.fromAddress,
      replyTo: record.replyTo,
      smtpHost: record.smtpHost,
      smtpPort: record.smtpPort,
      smtpSecure: record.smtpSecure,
      smtpUsername: record.smtpUsername,
      hasSmtpPassword: record.hasSmtpPassword,
      sesDomain: record.sesDomain,
      sesRegion: record.sesRegion,
      dkimRecords,
      sesDkimAvailable,
      verifiedAt: record.verifiedAt ? record.verifiedAt.toISOString() : null,
      lastTestedAt: record.lastTestedAt ? record.lastTestedAt.toISOString() : null,
      lastError: record.lastError,
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async getConfig(organizationId: string): Promise<{ config: OrgEmailConfigDto }> {
    const record = await this.orgEmailConfigRepository.findSafeByOrganizationId(organizationId);
    return { config: this.toDto(organizationId, record) };
  }

  async upsertSmtpConfig(
    organizationId: string,
    dto: UpsertOrgSmtpConfigDto,
  ): Promise<{ config: OrgEmailConfigDto }> {
    const normalizedHost = trimTrailingDots(dto.smtpHost.trim().toLowerCase());
    const fromName = stripHeaderLineBreaks(dto.fromName);
    const fromAddress = stripHeaderLineBreaks(dto.fromAddress).toLowerCase();
    const replyTo = dto.replyTo ? stripHeaderLineBreaks(dto.replyTo).toLowerCase() : null;
    const smtpUsername = dto.smtpUsername?.trim() ? dto.smtpUsername.trim() : null;
    const providedPassword =
      typeof dto.smtpPassword === "string" && dto.smtpPassword.length > 0 ? dto.smtpPassword : null;

    if (!fromName) {
      throw new BadRequestException("fromName is required.");
    }

    // SSRF pre-validation before saving
    try {
      await this.nodemailerSmtpProvider.resolveAndPinSmtpHost(normalizedHost);
    } catch (err) {
      throw new BadRequestException(
        err instanceof Error ? err.message : "Invalid or restricted SMTP host.",
      );
    }

    const existing =
      await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    const configId = existing?.id ?? generatePrefixedId("smt");

    // Anti-exfiltration rule: only allow preserving stored encryptedPassword if
    // host, port, secure, and username are 100% identical to the stored values.
    const connectionUnchanged =
      existing !== null &&
      existing.smtpHost === normalizedHost &&
      existing.smtpPort === dto.smtpPort &&
      existing.smtpSecure === dto.smtpSecure &&
      existing.smtpUsername === smtpUsername;

    let encryptedPassword: string | null;
    if (dto.clearSmtpPassword === true) {
      encryptedPassword = null;
    } else if (providedPassword !== null) {
      encryptedPassword = await this.encryptionService.encrypt(
        providedPassword,
        buildOrgSmtpAad(organizationId, configId),
      );
    } else if (connectionUnchanged && existing?.encryptedPassword) {
      encryptedPassword = existing.encryptedPassword;
    } else {
      encryptedPassword = null;
    }

    // Enforce paired credentials: username <-> password
    if (smtpUsername && !encryptedPassword) {
      throw new BadRequestException(
        "smtpPassword is required when smtpUsername is provided or when SMTP host/port/TLS/username changes.",
      );
    }
    if (!smtpUsername && (providedPassword !== null || encryptedPassword !== null)) {
      throw new BadRequestException("smtpUsername is required when smtpPassword is provided.");
    }

    const saved = await this.orgEmailConfigRepository.upsertSmtpConfig({
      id: configId,
      organizationId,
      fromName,
      fromAddress,
      replyTo,
      smtpHost: normalizedHost,
      smtpPort: dto.smtpPort,
      smtpSecure: dto.smtpSecure,
      smtpUsername,
      encryptedPassword,
    });

    await this.organizationRepository?.recomputeVerifiedDomain?.(organizationId);

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.EMAIL_CONFIG_UPDATED,
      resourceType: "org_email_config",
      resourceId: saved.id,
      metadata: {
        mode: "CUSTOM_SMTP",
        smtpHost: normalizedHost,
        smtpPort: dto.smtpPort,
        smtpSecure: dto.smtpSecure,
        hasSmtpPassword: saved.hasSmtpPassword,
      },
    });

    return { config: this.toDto(organizationId, saved) };
  }

  async testSmtpConfig(
    organizationId: string,
    dto: TestOrgSmtpDto,
  ): Promise<TestOrgSmtpResponseDto> {
    const config = await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    if (
      !config ||
      config.configuredMode !== "CUSTOM_SMTP" ||
      !config.smtpHost ||
      !config.smtpPort ||
      !config.fromAddress
    ) {
      throw new BadRequestException(
        "Save a Custom SMTP configuration before running a test delivery.",
      );
    }

    let decryptedPassword: string | null = null;
    if (config.encryptedPassword) {
      decryptedPassword = await this.encryptionService.decrypt(
        config.encryptedPassword,
        buildOrgSmtpAad(organizationId, config.id),
      );
    }

    const recipient = stripHeaderLineBreaks(dto.testRecipientEmail).toLowerCase();
    if (
      this.billingEmailPort &&
      typeof this.billingEmailPort.consumeEmailDailyQuota === "function"
    ) {
      await this.billingEmailPort.consumeEmailDailyQuota(organizationId, 1, "sync");
    }

    try {
      const delivery = await this.nodemailerSmtpProvider.sendWithConfig(
        {
          to: [recipient],
          fromName: config.fromName || "Credify",
          fromAddress: config.fromAddress,
          ...(config.replyTo ? { replyTo: config.replyTo } : {}),
          subject: "Credify Custom SMTP Verification Test",
          html: "<p>This is a verification email confirming your custom SMTP configuration in Credify.</p>",
          text: "This is a verification email confirming your custom SMTP configuration in Credify.",
        },
        {
          host: config.smtpHost,
          port: config.smtpPort,
          secure: config.smtpSecure,
          username: config.smtpUsername,
          password: decryptedPassword,
        },
      );

      const updated = await this.orgEmailConfigRepository.markSmtpTestSuccess(
        organizationId,
        dto.activateOnSuccess !== false,
      );

      await this.emailDeliveryRepository
        ?.create({
          organizationId,
          workspaceId: config.workspaceId ?? null,
          credentialId: null,
          recipientEmailHash: hashSuppressedEmail(recipient),
          kind: "TEST",
          provider: delivery.provider,
          providerMessageId: delivery.messageId,
          status: "SENT",
          sentAt: new Date(),
        })
        .catch(() => undefined);

      return {
        ok: true,
        messageId: delivery.messageId,
        config: this.toDto(organizationId, updated),
      };
    } catch (err) {
      const safeError = sanitizeErrorMessage(err, decryptedPassword);
      await this.orgEmailConfigRepository.markTestOrVerifyFailure(organizationId, safeError);
      await this.emailDeliveryRepository
        ?.create({
          organizationId,
          workspaceId: config.workspaceId ?? null,
          credentialId: null,
          recipientEmailHash: hashSuppressedEmail(recipient),
          kind: "TEST",
          provider: "nodemailer",
          status: "FAILED",
          errorSummary: safeError,
        })
        .catch(() => undefined);
      throw new UnprocessableEntityException({
        code: "SMTP_TEST_FAILED",
        message: `SMTP test delivery failed: ${safeError}`,
      });
    }
  }

  async initSesDkim(
    organizationId: string,
    dto: InitOrgSesDkimDto,
  ): Promise<{ config: OrgEmailConfigDto }> {
    if (!this.emailIdentityProvider.isAvailable()) {
      throw new ServiceUnavailableException({
        code: "SES_NOT_CONFIGURED",
        message: "AWS SESv2 Easy DKIM is not configured on this server (missing AWS_SES_REGION).",
      });
    }

    const sesDomain = normalizeAndValidateCustomDomainHostname(dto.sesDomain, {
      rejectPlatformHosts: false,
    });
    const fromName = stripHeaderLineBreaks(dto.fromName);
    const fromAddress = stripHeaderLineBreaks(dto.fromAddress).toLowerCase();
    const replyTo = dto.replyTo ? stripHeaderLineBreaks(dto.replyTo).toLowerCase() : null;

    if (!fromName) {
      throw new BadRequestException("fromName is required.");
    }

    const fromDomain = extractEmailDomain(fromAddress);
    if (!fromDomain || !isDomainEqualOrSubdomain(fromDomain, sesDomain)) {
      throw new BadRequestException(
        `fromAddress domain must match "${sesDomain}" or a subdomain of "${sesDomain}".`,
      );
    }

    const platformEmailDomain = extractEmailDomain(
      process.env.EMAIL_FROM_ADDRESS?.trim().toLowerCase() ?? "",
    );
    if (platformEmailDomain && domainsOverlap(sesDomain, platformEmailDomain)) {
      throw new ConflictException({
        code: "SES_DOMAIN_RESERVED",
        message: `Sender domain "${sesDomain}" overlaps the platform default sender domain and cannot be claimed.`,
      });
    }

    // Cross-org exclusivity guard (exact, parent, or subdomain overlap across active orgs)
    const otherClaims =
      await this.orgEmailConfigRepository.listActiveOrgSesDomainsExcludingOrg(organizationId);
    for (const claim of otherClaims) {
      if (domainsOverlap(sesDomain, claim.sesDomain)) {
        throw new ConflictException({
          code: "SES_DOMAIN_ALREADY_CLAIMED",
          message: `Sender domain "${sesDomain}" conflicts with an existing claimed SES domain.`,
        });
      }
    }

    const existing =
      await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    const configId = existing?.id ?? generatePrefixedId("smt");
    const isSameOrgReinit = existing?.sesDomain === sesDomain;
    const sesOwnershipToken = `credify-email-verify=${randomBytes(16).toString("hex")}`;

    const provisioned = await this.emailIdentityProvider.createDomainIdentity(
      sesDomain,
      sesOwnershipToken,
      isSameOrgReinit,
    );

    try {
      const saved = await this.orgEmailConfigRepository.upsertSesInitConfig({
        id: configId,
        organizationId,
        fromName,
        fromAddress,
        replyTo,
        sesDomain,
        sesOwnershipToken,
        sesRegion: provisioned.region,
        sesDkimTokens: provisioned.dkimTokens,
        sesDkimRecords: provisioned.dnsRecords,
      });

      await this.organizationRepository?.recomputeVerifiedDomain?.(organizationId);

      await this.auditLogService?.recordBestEffort({
        organizationId,
        workspaceId: null,
        action: AUDIT_ACTIONS.EMAIL_CONFIG_UPDATED,
        resourceType: "org_email_config",
        resourceId: saved.id,
        metadata: {
          mode: "SES_DKIM",
          sesDomain,
          step: "init",
        },
      });

      return { config: this.toDto(organizationId, saved) };
    } catch (err) {
      if (isUniqueConstraintError(err)) {
        throw new ConflictException({
          code: "SES_DOMAIN_ALREADY_CLAIMED",
          message: `Sender domain "${sesDomain}" is already claimed by another organization.`,
        });
      }
      throw err;
    }
  }

  async verifySesDkim(organizationId: string): Promise<{ config: OrgEmailConfigDto }> {
    if (!this.emailIdentityProvider.isAvailable()) {
      throw new ServiceUnavailableException({
        code: "SES_NOT_CONFIGURED",
        message: "AWS SESv2 Easy DKIM is not configured on this server (missing AWS_SES_REGION).",
      });
    }

    const config = await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    if (
      !config ||
      config.configuredMode !== "SES_DKIM" ||
      !config.sesDomain ||
      !config.sesOwnershipToken
    ) {
      throw new BadRequestException(
        "Initialize an AWS SESv2 Easy DKIM sender domain before verifying.",
      );
    }

    const check = await this.emailIdentityProvider.checkDomainIdentity(
      config.sesDomain,
      config.sesOwnershipToken,
    );

    const updated = await this.orgEmailConfigRepository.updateSesVerificationResult({
      organizationId,
      status: check.status,
      sesDkimTokens: check.dkimTokens,
      sesDkimRecords: check.dnsRecords,
      lastError: check.errorMessage,
    });

    if (
      updated.verificationStatus === "VERIFIED" &&
      config.sesDomain &&
      this.organizationRepository &&
      typeof this.organizationRepository.setVerifiedDomainIfUnset === "function"
    ) {
      await this.organizationRepository.setVerifiedDomainIfUnset(
        organizationId,
        config.sesDomain,
        "ses_dkim",
        updated.verifiedAt ?? new Date(),
      );
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.EMAIL_CONFIG_UPDATED,
      resourceType: "org_email_config",
      resourceId: updated.id,
      metadata: {
        mode: "SES_DKIM",
        sesDomain: config.sesDomain,
        verificationStatus: updated.verificationStatus,
      },
    });

    return { config: this.toDto(organizationId, updated) };
  }

  async revertToDefault(
    organizationId: string,
    dto: RevertOrgEmailDto,
  ): Promise<{ config: OrgEmailConfigDto }> {
    const clearSavedConfig = dto.clearSavedConfig === true;
    const existing =
      await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    const previousSesDomain = existing?.sesDomain ?? null;
    const provedOwnership =
      existing?.configuredMode === "SES_DKIM" && existing.verificationStatus === "VERIFIED";

    const updated = await this.orgEmailConfigRepository.revertToDefault(
      organizationId,
      clearSavedConfig,
    );

    if (
      this.organizationRepository &&
      typeof this.organizationRepository.recomputeVerifiedDomain === "function"
    ) {
      await this.organizationRepository.recomputeVerifiedDomain(organizationId);
    }

    const platformEmailDomain = extractEmailDomain(
      process.env.EMAIL_FROM_ADDRESS?.trim().toLowerCase() ?? "",
    );
    const overlapsPlatform = Boolean(
      previousSesDomain &&
      platformEmailDomain &&
      domainsOverlap(previousSesDomain, platformEmailDomain),
    );

    if (clearSavedConfig && previousSesDomain && provedOwnership && !overlapsPlatform) {
      const otherOwners = await this.orgEmailConfigRepository.countOtherActiveOrgsUsingSesDomain(
        previousSesDomain,
        organizationId,
      );
      if (otherOwners === 0) {
        await this.emailIdentityProvider
          .deleteDomainIdentity(previousSesDomain)
          .catch(() => undefined);
      }
    }

    await this.auditLogService?.recordBestEffort({
      organizationId,
      workspaceId: null,
      action: AUDIT_ACTIONS.EMAIL_CONFIG_UPDATED,
      resourceType: "org_email_config",
      resourceId: updated?.id ?? organizationId,
      metadata: {
        mode: "PLATFORM_DEFAULT",
        clearSavedConfig,
      },
    });

    return { config: this.toDto(organizationId, updated) };
  }
}
