import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { trimTrailingDots, type EmailSuppressionReasonValue } from "@credify/helpers";
import type { EmailDeliveryKind } from "../../database/generated/prisma/client.js";
import { EmailDeliveryRepository } from "../../database/repositories/email-delivery.repository.js";
import {
  EmailSuppressionRepository,
  hashSuppressedEmail,
} from "../../database/repositories/email-suppression.repository.js";
import { OrgEmailConfigRepository } from "../../database/repositories/org-email-config.repository.js";
import { BILLING_EMAIL_PORT, type BillingEmailPort } from "../../domains/billing/billing.tokens.js";
import { buildOrgSmtpAad } from "../../domains/domains/org-email.service.js";
import { EmailVelocityRampService } from "../../domains/mail/email-velocity-ramp.service.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { EncryptionService } from "../encryption/encryption.service.js";
import type {
  AuthMailerPort,
  EmailVerificationEmailInput,
  OrgInviteEmailInput,
  PasswordChangedEmailInput,
  PasswordResetEmailInput,
} from "./auth-mailer.port.js";
import { AwsSesV2DkimProvider } from "./aws-sesv2-dkim.provider.js";
import type {
  EmailDeliveryResult,
  EmailProviderId,
  ResolvedEmailMessage,
  SendEmailInput,
} from "./email-provider.interface.js";
import { EmailProviderManager } from "./email-provider.manager.js";
import { NodemailerSmtpProvider } from "./nodemailer-smtp.provider.js";

export interface EmailDeliveryContext {
  credentialId?: string | null;
  workspaceId?: string | null;
  kind: EmailDeliveryKind;
}

export interface SendForOrganizationOptions {
  quotaMode?: "sync" | "async";
  workspaceId?: string | null;
  velocityRampExcludeEmail?: string | null;
  deliveryContext?: EmailDeliveryContext;
}

function stripHeaderLineBreaks(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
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

function sanitizeAddressList(addresses?: string[]): string[] | undefined {
  if (!addresses || addresses.length === 0) {
    return undefined;
  }
  const cleaned = addresses
    .map((addr) => stripHeaderLineBreaks(addr))
    .filter((addr) => addr.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

function sanitizeDeliveryError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const cleaned = raw.replace(/[\r\n]+/g, " ").trim();
  return cleaned.length > 300 ? `${cleaned.slice(0, 297)}...` : cleaned;
}

@Injectable()
export class EmailService implements AuthMailerPort {
  private readonly logger = new Logger(EmailService.name);

  constructor(
    private readonly providerManager: EmailProviderManager,
    @Optional()
    private readonly orgEmailConfigRepository?: OrgEmailConfigRepository,
    @Optional()
    private readonly encryptionService?: EncryptionService,
    @Optional()
    private readonly nodemailerSmtpProvider?: NodemailerSmtpProvider,
    @Optional()
    private readonly awsSesV2DkimProvider?: AwsSesV2DkimProvider,
    @Optional()
    private readonly metricsService?: MetricsService,
    @Optional()
    @Inject(BILLING_EMAIL_PORT)
    private readonly billingService?: BillingEmailPort,
    @Optional()
    private readonly emailSuppressionRepository?: EmailSuppressionRepository,
    @Optional()
    private readonly emailDeliveryRepository?: EmailDeliveryRepository,
    @Optional()
    private readonly emailVelocityRampService?: EmailVelocityRampService,
  ) {}

  async recordRateLimitedSkipBestEffort(
    organizationId: string,
    recipients: string[],
    deliveryContext: EmailDeliveryContext,
  ): Promise<void> {
    let providerId: EmailProviderId = "console";
    try {
      providerId = this.providerManager.getActiveProvider().id;
    } catch {
      // Fallback to default provider label when providerManager is mocked without getActiveProvider
    }
    await this.recordDeliveriesBestEffort(organizationId, recipients, deliveryContext, {
      provider: providerId,
      status: "FAILED",
      errorSummary: "rate_limited_skip",
    });
  }

  private async filterAllMessageRecipients(
    message: ResolvedEmailMessage,
    providerLabel: string,
  ): Promise<{
    allowedTo: string[];
    allowedCc: string[];
    allowedBcc: string[];
    suppressedTo: string[];
    firstSuppressionReason?: EmailSuppressionReasonValue;
  }> {
    const toList = message.to;
    const ccList = message.cc ?? [];
    const bccList = message.bcc ?? [];

    if (!this.emailSuppressionRepository) {
      return {
        allowedTo: toList,
        allowedCc: ccList,
        allowedBcc: bccList,
        suppressedTo: [],
      };
    }

    const allAddresses = [...toList, ...ccList, ...bccList];
    if (allAddresses.length === 0) {
      return {
        allowedTo: [],
        allowedCc: [],
        allowedBcc: [],
        suppressedTo: [],
      };
    }

    const uniqueHashes = Array.from(new Set(allAddresses.map((addr) => hashSuppressedEmail(addr))));
    const suppressions =
      await this.emailSuppressionRepository.findActiveByEmailHashes(uniqueHashes);
    if (suppressions.length === 0) {
      return {
        allowedTo: toList,
        allowedCc: ccList,
        allowedBcc: bccList,
        suppressedTo: [],
      };
    }

    const byHash = new Map(suppressions.map((row) => [row.emailHash, row]));
    let firstSuppressionReason: EmailSuppressionReasonValue | undefined;

    const filterBucket = (addrs: string[]): { allowed: string[]; suppressed: string[] } => {
      const allowed: string[] = [];
      const suppressed: string[] = [];
      for (const addr of addrs) {
        const match = byHash.get(hashSuppressedEmail(addr));
        if (match) {
          if (!firstSuppressionReason) {
            firstSuppressionReason = match.reason;
          }
          this.metricsService?.recordEmailSuppressed(match.reason, providerLabel);
          this.logger.warn("Suppressed outbound email recipient.", {
            errorCode: "EMAIL_SUPPRESSED",
            reason: match.reason,
            provider: providerLabel,
            domainPreview: match.domainPreview,
          });
          suppressed.push(addr);
        } else {
          allowed.push(addr);
        }
      }
      return { allowed, suppressed };
    };

    const filteredTo = filterBucket(toList);
    const filteredCc = filterBucket(ccList);
    const filteredBcc = filterBucket(bccList);

    return {
      allowedTo: filteredTo.allowed,
      allowedCc: filteredCc.allowed,
      allowedBcc: filteredBcc.allowed,
      suppressedTo: filteredTo.suppressed,
      ...(firstSuppressionReason ? { firstSuppressionReason } : {}),
    };
  }

  private async recordDeliveriesBestEffort(
    organizationId: string,
    recipients: string[],
    deliveryContext: EmailDeliveryContext | undefined,
    entry: {
      provider: string;
      providerMessageId?: string | null;
      status: "SENT" | "SUPPRESSED" | "FAILED";
      errorSummary?: string | null;
      sentAt?: Date | null;
    },
  ): Promise<void> {
    if (!this.emailDeliveryRepository || !deliveryContext || recipients.length === 0) {
      return;
    }
    for (const recipient of recipients) {
      try {
        await this.emailDeliveryRepository.create({
          organizationId,
          workspaceId: deliveryContext.workspaceId ?? null,
          credentialId: deliveryContext.credentialId ?? null,
          recipientEmailHash: hashSuppressedEmail(recipient),
          kind: deliveryContext.kind,
          provider: entry.provider,
          providerMessageId: entry.providerMessageId ?? null,
          status: entry.status,
          errorSummary: entry.errorSummary ?? null,
          sentAt: entry.sentAt ?? null,
        });
      } catch (err) {
        this.logger.warn(
          `Best-effort EmailDelivery ledger write failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private buildResolvedMessage(
    input: SendEmailInput,
    overrides?: { fromName?: string | null; fromAddress?: string | null; replyTo?: string | null },
  ): ResolvedEmailMessage {
    const toList = (Array.isArray(input.to) ? input.to : [input.to])
      .map((addr) => stripHeaderLineBreaks(addr))
      .filter((addr) => addr.length > 0);

    if (toList.length === 0) {
      throw new Error("At least one recipient email address is required.");
    }

    const ccList = sanitizeAddressList(input.cc);
    const bccList = sanitizeAddressList(input.bcc);

    const fromName = stripHeaderLineBreaks(
      overrides?.fromName?.trim() ||
        input.fromName?.trim() ||
        process.env.EMAIL_FROM_NAME?.trim() ||
        "Credify",
    );
    const fromAddress = stripHeaderLineBreaks(
      overrides?.fromAddress?.trim() ||
        input.fromAddress?.trim() ||
        process.env.EMAIL_FROM_ADDRESS?.trim() ||
        "credentials@example.com",
    );
    // Per-email explicit replyTo takes priority over org/workspace default replyTo (F043 §4.1 P0 fix).
    const replyToRaw = input.replyTo?.trim() || overrides?.replyTo?.trim();
    const subject = stripHeaderLineBreaks(input.subject);

    const sanitizedHeaders = input.headers
      ? Object.fromEntries(
          Object.entries(input.headers).map(([k, v]) => [
            stripHeaderLineBreaks(k).replace(/:/g, ""),
            stripHeaderLineBreaks(v),
          ]),
        )
      : undefined;

    return {
      ...input,
      to: toList,
      ...(ccList ? { cc: ccList } : { cc: undefined }),
      ...(bccList ? { bcc: bccList } : { bcc: undefined }),
      fromName,
      fromAddress,
      subject,
      ...(replyToRaw ? { replyTo: stripHeaderLineBreaks(replyToRaw) } : {}),
      ...(sanitizedHeaders ? { headers: sanitizedHeaders } : {}),
    };
  }

  private applyFilteredRecipients(
    message: ResolvedEmailMessage,
    filtered: { allowedTo: string[]; allowedCc: string[]; allowedBcc: string[] },
  ): ResolvedEmailMessage {
    return {
      ...message,
      to: filtered.allowedTo,
      ...(filtered.allowedCc.length > 0 ? { cc: filtered.allowedCc } : { cc: undefined }),
      ...(filtered.allowedBcc.length > 0 ? { bcc: filtered.allowedBcc } : { bcc: undefined }),
    };
  }

  async send(input: SendEmailInput): Promise<EmailDeliveryResult> {
    const message = this.buildResolvedMessage(input);
    const provider = this.providerManager.getActiveProvider();
    const filtered = await this.filterAllMessageRecipients(message, provider.id);
    if (filtered.allowedTo.length === 0) {
      return {
        provider: provider.id,
        messageId: null,
        accepted: false,
        suppressed: true,
        ...(filtered.firstSuppressionReason
          ? { suppressionReason: filtered.firstSuppressionReason }
          : {}),
      };
    }

    const effectiveMessage = this.applyFilteredRecipients(message, filtered);

    try {
      const result = await provider.send(effectiveMessage);
      this.metricsService?.recordEmailDelivery(provider.id, "succeeded");
      return {
        ...result,
        accepted: result.accepted ?? true,
      };
    } catch (err) {
      this.metricsService?.recordEmailDelivery(provider.id, "failed");
      throw err;
    }
  }

  /**
   * Sends an email using workspace-scoped or organization-scoped verified custom sender when active.
   * Resolution order: workspace-scoped active SmtpConfig -> org-level SmtpConfig -> platform default.
   */
  async sendForWorkspace(
    organizationId: string,
    workspaceId: string,
    input: SendEmailInput,
    options?: SendForOrganizationOptions,
  ): Promise<
    EmailDeliveryResult | { provider: "rate_limited_skip"; messageId: string; accepted: false }
  > {
    const deliveryContext = options?.deliveryContext
      ? {
          ...options.deliveryContext,
          workspaceId: options.deliveryContext.workspaceId ?? workspaceId,
        }
      : undefined;
    return this.sendForOrganization(organizationId, input, {
      ...options,
      workspaceId,
      ...(deliveryContext ? { deliveryContext } : {}),
    });
  }

  /**
   * Sends an email using the organization's verified custom sender when active.
   * Once CUSTOM_SMTP or SES_DKIM is active, never silently falls back to platform default
   * on transient delivery errors (throws so Temporal retries on the `email` queue).
   */
  async sendForOrganization(
    organizationId: string,
    input: SendEmailInput,
    options?: SendForOrganizationOptions,
  ): Promise<
    EmailDeliveryResult | { provider: "rate_limited_skip"; messageId: string; accepted: false }
  > {
    return this.sendForScope(
      organizationId,
      options?.workspaceId ?? options?.deliveryContext?.workspaceId ?? null,
      input,
      options,
    );
  }

  private async sendForScope(
    organizationId: string,
    workspaceId: string | null,
    input: SendEmailInput,
    options?: SendForOrganizationOptions,
  ): Promise<
    EmailDeliveryResult | { provider: "rate_limited_skip"; messageId: string; accepted: false }
  > {
    const quotaMode = options?.quotaMode ?? "sync";
    const deliveryContext = options?.deliveryContext;

    let customConfig: Awaited<
      ReturnType<OrgEmailConfigRepository["findInternalByOrganizationId"]>
    > | null = null;
    let customEmailEntitled = true;

    if (this.orgEmailConfigRepository) {
      if (this.billingService) {
        const entitlements = await this.billingService.getEffectiveEntitlements(organizationId);
        customEmailEntitled = Boolean(entitlements.customEmail);
      }
      if (customEmailEntitled) {
        if (
          workspaceId &&
          typeof this.orgEmailConfigRepository.findEffectiveInternalForWorkspace === "function"
        ) {
          customConfig = await this.orgEmailConfigRepository.findEffectiveInternalForWorkspace(
            organizationId,
            workspaceId,
          );
        } else {
          customConfig =
            await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
        }
      }
    }

    const activeCustomConfig =
      customConfig !== null &&
      (customConfig.activeMode === "CUSTOM_SMTP" || customConfig.activeMode === "SES_DKIM")
        ? customConfig
        : null;
    const useCustomMode = activeCustomConfig !== null;

    const providerLabel = activeCustomConfig
      ? activeCustomConfig.activeMode === "CUSTOM_SMTP"
        ? "org_custom_smtp"
        : "org_ses_dkim"
      : this.providerManager.getActiveProvider().id;
    const providerId: EmailProviderId = activeCustomConfig
      ? activeCustomConfig.activeMode === "CUSTOM_SMTP"
        ? "nodemailer"
        : "ses"
      : this.providerManager.getActiveProvider().id;

    const resolvedMessage = activeCustomConfig
      ? this.buildResolvedMessage(input, {
          fromName: activeCustomConfig.fromName,
          fromAddress: activeCustomConfig.fromAddress,
          replyTo: activeCustomConfig.replyTo,
        })
      : this.buildResolvedMessage(input);

    // Single-pass suppression check across to/cc/bcc BEFORE quota/dispatch (F043 §4.1).
    const filtered = await this.filterAllMessageRecipients(resolvedMessage, providerLabel);
    if (filtered.allowedTo.length === 0) {
      await this.recordDeliveriesBestEffort(organizationId, resolvedMessage.to, deliveryContext, {
        provider: providerId,
        status: "SUPPRESSED",
        errorSummary: "recipient_suppressed",
      });
      return {
        provider: providerId,
        messageId: null,
        accepted: false,
        suppressed: true,
        ...(filtered.firstSuppressionReason
          ? { suppressionReason: filtered.firstSuppressionReason }
          : {}),
      };
    }

    const unsuppressedRecipients = [
      ...filtered.allowedTo,
      ...filtered.allowedCc,
      ...filtered.allowedBcc,
    ];
    const unsuppressedCount = Math.max(1, unsuppressedRecipients.length);

    if (
      this.emailVelocityRampService &&
      typeof this.emailVelocityRampService.assertWithinVelocityRamp === "function"
    ) {
      try {
        await this.emailVelocityRampService.assertWithinVelocityRamp(
          organizationId,
          unsuppressedRecipients,
          {
            mode: quotaMode,
            excludeEmail: options?.velocityRampExcludeEmail ?? null,
          },
        );
      } catch (err) {
        await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
          provider: providerId,
          status: "FAILED",
          errorSummary: "rate_limited_skip",
        });
        await this.recordDeliveriesBestEffort(
          organizationId,
          filtered.suppressedTo,
          deliveryContext,
          {
            provider: providerId,
            status: "SUPPRESSED",
            errorSummary: "recipient_suppressed",
          },
        );
        throw err;
      }
    }

    if (this.billingService && typeof this.billingService.consumeEmailDailyQuota === "function") {
      let quota: { allowed: boolean };
      try {
        quota = await this.billingService.consumeEmailDailyQuota(
          organizationId,
          unsuppressedCount,
          quotaMode,
        );
      } catch (err) {
        await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
          provider: providerId,
          status: "FAILED",
          errorSummary: "rate_limited_skip",
        });
        await this.recordDeliveriesBestEffort(
          organizationId,
          filtered.suppressedTo,
          deliveryContext,
          {
            provider: providerId,
            status: "SUPPRESSED",
            errorSummary: "recipient_suppressed",
          },
        );
        throw err;
      }
      if (!quota.allowed) {
        await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
          provider: providerId,
          status: "FAILED",
          errorSummary: "rate_limited_skip",
        });
        await this.recordDeliveriesBestEffort(
          organizationId,
          filtered.suppressedTo,
          deliveryContext,
          {
            provider: providerId,
            status: "SUPPRESSED",
            errorSummary: "recipient_suppressed",
          },
        );
        return {
          provider: "rate_limited_skip",
          messageId: "skipped:emails_per_day",
          accepted: false,
        };
      }
    }

    const effectiveMessage = this.applyFilteredRecipients(resolvedMessage, filtered);

    if (useCustomMode && customConfig) {
      if (customConfig.verificationStatus !== "VERIFIED") {
        this.metricsService?.recordEmailDelivery(customConfig.activeMode.toLowerCase(), "failed");
        const errorMsg = `Organization custom email mode "${customConfig.activeMode}" is not verified and cannot send.`;
        await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
          provider: providerId,
          status: "FAILED",
          errorSummary: errorMsg,
        });
        throw new Error(errorMsg);
      }

      if (customConfig.activeMode === "CUSTOM_SMTP") {
        if (!this.nodemailerSmtpProvider) {
          this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
          const errorMsg = "NodemailerSmtpProvider is not available.";
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "nodemailer",
              status: "FAILED",
              errorSummary: errorMsg,
            },
          );
          throw new Error(errorMsg);
        }
        if (!customConfig.smtpHost || !customConfig.smtpPort) {
          this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
          const errorMsg = "Organization CUSTOM_SMTP configuration is missing host or port.";
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "nodemailer",
              status: "FAILED",
              errorSummary: errorMsg,
            },
          );
          throw new Error(errorMsg);
        }

        try {
          let decryptedPassword: string | null = null;
          if (customConfig.encryptedPassword) {
            if (!this.encryptionService) {
              throw new Error("EncryptionService is not available to decrypt SMTP password.");
            }
            decryptedPassword = await this.encryptionService.decrypt(
              customConfig.encryptedPassword,
              buildOrgSmtpAad(organizationId, customConfig.id),
            );
          }

          const result = await this.nodemailerSmtpProvider.sendWithConfig(effectiveMessage, {
            host: customConfig.smtpHost,
            port: customConfig.smtpPort,
            secure: customConfig.smtpSecure,
            username: customConfig.smtpUsername,
            password: decryptedPassword,
          });
          this.metricsService?.recordEmailDelivery("org_custom_smtp", "succeeded");
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: result.provider,
              providerMessageId: result.messageId,
              status: "SENT",
              sentAt: new Date(),
            },
          );
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.suppressedTo,
            deliveryContext,
            {
              provider: result.provider,
              status: "SUPPRESSED",
              errorSummary: "recipient_suppressed",
            },
          );
          return {
            ...result,
            accepted: result.accepted ?? true,
          };
        } catch (err) {
          this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "nodemailer",
              status: "FAILED",
              errorSummary: sanitizeDeliveryError(err),
            },
          );
          throw err;
        }
      }

      if (customConfig.activeMode === "SES_DKIM") {
        if (!this.awsSesV2DkimProvider) {
          this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
          const errorMsg = "AwsSesV2DkimProvider is not available.";
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "ses",
              status: "FAILED",
              errorSummary: errorMsg,
            },
          );
          throw new Error(errorMsg);
        }
        if (!customConfig.sesDomain) {
          this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
          const errorMsg = "Organization SES_DKIM configuration is missing sesDomain.";
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "ses",
              status: "FAILED",
              errorSummary: errorMsg,
            },
          );
          throw new Error(errorMsg);
        }
        const fromDomain = extractEmailDomain(effectiveMessage.fromAddress);
        if (!fromDomain || !isDomainEqualOrSubdomain(fromDomain, customConfig.sesDomain)) {
          this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
          const errorMsg = `Organization SES_DKIM fromAddress "${effectiveMessage.fromAddress}" does not match verified sesDomain "${customConfig.sesDomain}".`;
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "ses",
              status: "FAILED",
              errorSummary: errorMsg,
            },
          );
          throw new Error(errorMsg);
        }

        try {
          const result = await this.awsSesV2DkimProvider.send(effectiveMessage, {
            ...(customConfig.sesRegion ? { regionOverride: customConfig.sesRegion } : {}),
          });
          this.metricsService?.recordEmailDelivery("org_ses_dkim", "succeeded");
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: result.provider,
              providerMessageId: result.messageId,
              status: "SENT",
              sentAt: new Date(),
            },
          );
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.suppressedTo,
            deliveryContext,
            {
              provider: result.provider,
              status: "SUPPRESSED",
              errorSummary: "recipient_suppressed",
            },
          );
          return {
            ...result,
            accepted: result.accepted ?? true,
          };
        } catch (err) {
          this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
          await this.recordDeliveriesBestEffort(
            organizationId,
            filtered.allowedTo,
            deliveryContext,
            {
              provider: "ses",
              status: "FAILED",
              errorSummary: sanitizeDeliveryError(err),
            },
          );
          throw err;
        }
      }
    }

    const platformProvider = this.providerManager.getActiveProvider();
    try {
      const result = await platformProvider.send(effectiveMessage);
      this.metricsService?.recordEmailDelivery(platformProvider.id, "succeeded");
      await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
        provider: result.provider,
        providerMessageId: result.messageId,
        status: "SENT",
        sentAt: new Date(),
      });
      await this.recordDeliveriesBestEffort(
        organizationId,
        filtered.suppressedTo,
        deliveryContext,
        {
          provider: result.provider,
          status: "SUPPRESSED",
          errorSummary: "recipient_suppressed",
        },
      );
      return {
        ...result,
        accepted: result.accepted ?? true,
      };
    } catch (err) {
      this.metricsService?.recordEmailDelivery(platformProvider.id, "failed");
      await this.recordDeliveriesBestEffort(organizationId, filtered.allowedTo, deliveryContext, {
        provider: platformProvider.id,
        status: "FAILED",
        errorSummary: sanitizeDeliveryError(err),
      });
      throw err;
    }
  }

  async sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void> {
    const safeName = escapeHtml(input.recipientName);
    const safeUrl = escapeHtml(input.resetUrl);
    const expiresIso = input.expiresAt.toISOString();

    await this.send({
      to: input.to,
      subject: "Reset your Credify password",
      html: [
        `<p>Hello ${safeName},</p>`,
        `<p>We received a request to reset your Credify password. Use the link below before ${escapeHtml(expiresIso)}:</p>`,
        `<p><a href="${safeUrl}">Reset Password</a></p>`,
        `<p>If you did not request this change, you can safely ignore this email.</p>`,
      ].join("\n"),
      text: [
        `Hello ${input.recipientName},`,
        "",
        `Reset your Credify password before ${expiresIso}:`,
        input.resetUrl,
        "",
        "If you did not request this change, you can safely ignore this email.",
      ].join("\n"),
    });
  }

  async sendPasswordChangedEmail(input: PasswordChangedEmailInput): Promise<void> {
    const safeName = escapeHtml(input.recipientName);
    const safeUrl = escapeHtml(input.forgotPasswordUrl);
    const occurredIso = input.occurredAt.toISOString();
    const subject =
      input.action === "set"
        ? "A password was added to your Credify account"
        : "Your Credify password was changed";
    const summaryText =
      input.action === "set"
        ? `A password was added to your Credify account on ${occurredIso}.`
        : `Your Credify password was changed on ${occurredIso}, and other active web sessions were signed out.`;

    await this.send({
      to: input.to,
      subject,
      html: [
        `<p>Hello ${safeName},</p>`,
        `<p>${escapeHtml(summaryText)}</p>`,
        `<p>If you did not make this change, reset your password immediately at <a href="${safeUrl}">${safeUrl}</a>.</p>`,
      ].join("\n"),
      text: [
        `Hello ${input.recipientName},`,
        "",
        summaryText,
        "",
        `If you did not make this change, reset your password immediately: ${input.forgotPasswordUrl}`,
      ].join("\n"),
    });
  }

  async sendEmailVerificationEmail(input: EmailVerificationEmailInput): Promise<void> {
    const safeName = escapeHtml(input.name);
    const safeUrl = escapeHtml(input.verifyUrl);
    const hoursLabel = `${input.expiresInHours} hour${input.expiresInHours === 1 ? "" : "s"}`;

    await this.send({
      to: input.to,
      subject: "Verify your Credify email address",
      html: [
        `<p>Hello ${safeName},</p>`,
        `<p>Please verify your email address to unlock live credential emails, team invites, and LIVE API keys on Credify:</p>`,
        `<p><a href="${safeUrl}">Verify Email Address</a></p>`,
        `<p>This verification link expires in ${escapeHtml(hoursLabel)}.</p>`,
      ].join("\n"),
      text: [
        `Hello ${input.name},`,
        "",
        "Verify your Credify email address to unlock live credential emails, team invites, and LIVE API keys:",
        input.verifyUrl,
        "",
        `This verification link expires in ${hoursLabel}.`,
      ].join("\n"),
    });
  }

  async sendOrgInviteEmail(input: OrgInviteEmailInput): Promise<void> {
    if (
      input.organizationId &&
      this.billingService &&
      typeof this.billingService.consumeEmailDailyQuota === "function"
    ) {
      await this.billingService.consumeEmailDailyQuota(input.organizationId, 1, "sync");
    }

    const safeOrg = escapeHtml(input.organizationName);
    const safeInviter = escapeHtml(input.invitedByName);
    const safeRole = escapeHtml(input.roleName);
    const safeUrl = escapeHtml(input.inviteUrl);
    const expiresIso = input.expiresAt.toISOString();

    await this.send({
      to: input.to,
      subject: `You have been invited to ${input.organizationName} on Credify`,
      html: [
        `<p>Hello,</p>`,
        `<p><strong>${safeInviter}</strong> invited you to join <strong>${safeOrg}</strong> as <strong>${safeRole}</strong>.</p>`,
        `<p><a href="${safeUrl}">Accept Invitation</a></p>`,
        `<p>This invitation expires on ${escapeHtml(expiresIso)}.</p>`,
      ].join("\n"),
      text: [
        `${input.invitedByName} invited you to join ${input.organizationName} as ${input.roleName}.`,
        "",
        `Accept invitation: ${input.inviteUrl}`,
        `Expires: ${expiresIso}`,
      ].join("\n"),
    });
  }
}
