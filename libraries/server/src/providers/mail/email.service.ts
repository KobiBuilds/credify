import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { trimTrailingDots, type EmailSuppressionReasonValue } from "@credify/helpers";
import {
  EmailSuppressionRepository,
  hashSuppressedEmail,
} from "../../database/repositories/email-suppression.repository.js";
import { OrgEmailConfigRepository } from "../../database/repositories/org-email-config.repository.js";
import { BILLING_EMAIL_PORT, type BillingEmailPort } from "../../domains/billing/billing.tokens.js";
import { buildOrgSmtpAad } from "../../domains/domains/org-email.service.js";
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
  ResolvedEmailMessage,
  SendEmailInput,
} from "./email-provider.interface.js";
import { EmailProviderManager } from "./email-provider.manager.js";
import { NodemailerSmtpProvider } from "./nodemailer-smtp.provider.js";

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
  ) {}

  private async filterSuppressedRecipients(
    recipients: string[],
    providerLabel: string,
  ): Promise<{
    allowed: string[];
    firstSuppressionReason?: EmailSuppressionReasonValue;
  }> {
    if (!this.emailSuppressionRepository || recipients.length === 0) {
      return { allowed: recipients };
    }

    const recipientHashes = recipients.map((addr) => hashSuppressedEmail(addr));
    const suppressions =
      await this.emailSuppressionRepository.findActiveByEmailHashes(recipientHashes);
    if (suppressions.length === 0) {
      return { allowed: recipients };
    }

    const byHash = new Map(suppressions.map((row) => [row.emailHash, row]));
    const allowed: string[] = [];
    let firstSuppressionReason: EmailSuppressionReasonValue | undefined;

    for (let i = 0; i < recipients.length; i += 1) {
      const addr = recipients[i]!;
      const hash = recipientHashes[i]!;
      const match = byHash.get(hash);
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
      } else {
        allowed.push(addr);
      }
    }

    return {
      allowed,
      ...(firstSuppressionReason ? { firstSuppressionReason } : {}),
    };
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
    const replyToRaw = overrides?.replyTo?.trim() || input.replyTo?.trim();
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
      fromName,
      fromAddress,
      subject,
      ...(replyToRaw ? { replyTo: stripHeaderLineBreaks(replyToRaw) } : {}),
      ...(sanitizedHeaders ? { headers: sanitizedHeaders } : {}),
    };
  }

  async send(input: SendEmailInput): Promise<EmailDeliveryResult> {
    const message = this.buildResolvedMessage(input);
    const provider = this.providerManager.getActiveProvider();
    const filtered = await this.filterSuppressedRecipients(message.to, provider.id);
    if (filtered.allowed.length === 0) {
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

    const effectiveMessage: ResolvedEmailMessage =
      filtered.allowed.length === message.to.length
        ? message
        : { ...message, to: filtered.allowed };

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
   * Sends an email using the organization's verified custom sender when active.
   * Once CUSTOM_SMTP or SES_DKIM is active, never silently falls back to platform default
   * on transient delivery errors (throws so Temporal retries on the `email` queue).
   */
  async sendForOrganization(
    organizationId: string,
    input: SendEmailInput,
    options?: { quotaMode?: "sync" | "async" },
  ): Promise<
    EmailDeliveryResult | { provider: "rate_limited_skip"; messageId: string; accepted: false }
  > {
    const quotaMode = options?.quotaMode ?? "sync";
    const recipientCount = Array.isArray(input.to) ? Math.max(1, input.to.length) : 1;
    if (this.billingService && typeof this.billingService.consumeEmailDailyQuota === "function") {
      const quota = await this.billingService.consumeEmailDailyQuota(
        organizationId,
        recipientCount,
        quotaMode,
      );
      if (!quota.allowed) {
        return {
          provider: "rate_limited_skip",
          messageId: "skipped:emails_per_day",
          accepted: false,
        };
      }
    }

    if (!this.orgEmailConfigRepository) {
      return this.send(input);
    }

    if (this.billingService) {
      const entitlements = await this.billingService.getEffectiveEntitlements(organizationId);
      if (!entitlements.customEmail) {
        return this.send(input);
      }
    }

    const config = await this.orgEmailConfigRepository.findInternalByOrganizationId(organizationId);
    if (!config || config.activeMode === "PLATFORM_DEFAULT") {
      return this.send(input);
    }

    if (config.verificationStatus !== "VERIFIED") {
      this.metricsService?.recordEmailDelivery(config.activeMode.toLowerCase(), "failed");
      throw new Error(
        `Organization custom email mode "${config.activeMode}" is not verified and cannot send.`,
      );
    }

    const message = this.buildResolvedMessage(input, {
      fromName: config.fromName,
      fromAddress: config.fromAddress,
      replyTo: config.replyTo,
    });

    if (config.activeMode === "CUSTOM_SMTP") {
      const filtered = await this.filterSuppressedRecipients(message.to, "org_custom_smtp");
      if (filtered.allowed.length === 0) {
        return {
          provider: "nodemailer",
          messageId: null,
          accepted: false,
          suppressed: true,
          ...(filtered.firstSuppressionReason
            ? { suppressionReason: filtered.firstSuppressionReason }
            : {}),
        };
      }
      const effectiveMessage: ResolvedEmailMessage =
        filtered.allowed.length === message.to.length
          ? message
          : { ...message, to: filtered.allowed };

      if (!this.nodemailerSmtpProvider) {
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
        throw new Error("NodemailerSmtpProvider is not available.");
      }
      if (!config.smtpHost || !config.smtpPort) {
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
        throw new Error("Organization CUSTOM_SMTP configuration is missing host or port.");
      }

      try {
        let decryptedPassword: string | null = null;
        if (config.encryptedPassword) {
          if (!this.encryptionService) {
            throw new Error("EncryptionService is not available to decrypt SMTP password.");
          }
          decryptedPassword = await this.encryptionService.decrypt(
            config.encryptedPassword,
            buildOrgSmtpAad(organizationId, config.id),
          );
        }

        const result = await this.nodemailerSmtpProvider.sendWithConfig(effectiveMessage, {
          host: config.smtpHost,
          port: config.smtpPort,
          secure: config.smtpSecure,
          username: config.smtpUsername,
          password: decryptedPassword,
        });
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "succeeded");
        return {
          ...result,
          accepted: result.accepted ?? true,
        };
      } catch (err) {
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
        throw err;
      }
    }

    if (config.activeMode === "SES_DKIM") {
      const filtered = await this.filterSuppressedRecipients(message.to, "org_ses_dkim");
      if (filtered.allowed.length === 0) {
        return {
          provider: "ses",
          messageId: null,
          accepted: false,
          suppressed: true,
          ...(filtered.firstSuppressionReason
            ? { suppressionReason: filtered.firstSuppressionReason }
            : {}),
        };
      }
      const effectiveMessage: ResolvedEmailMessage =
        filtered.allowed.length === message.to.length
          ? message
          : { ...message, to: filtered.allowed };

      if (!this.awsSesV2DkimProvider) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error("AwsSesV2DkimProvider is not available.");
      }
      if (!config.sesDomain) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error("Organization SES_DKIM configuration is missing sesDomain.");
      }
      const fromDomain = extractEmailDomain(effectiveMessage.fromAddress);
      if (!fromDomain || !isDomainEqualOrSubdomain(fromDomain, config.sesDomain)) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error(
          `Organization SES_DKIM fromAddress "${effectiveMessage.fromAddress}" does not match verified sesDomain "${config.sesDomain}".`,
        );
      }

      try {
        const result = await this.awsSesV2DkimProvider.send(effectiveMessage, {
          ...(config.sesRegion ? { regionOverride: config.sesRegion } : {}),
        });
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "succeeded");
        return {
          ...result,
          accepted: result.accepted ?? true,
        };
      } catch (err) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw err;
      }
    }

    return this.send(input);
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
