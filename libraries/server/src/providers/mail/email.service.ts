import { Inject, Injectable, Optional } from "@nestjs/common";
import { trimTrailingDots } from "@credify/helpers";
import { OrgEmailConfigRepository } from "../../database/repositories/org-email-config.repository.js";
import { BILLING_EMAIL_PORT, type BillingEmailPort } from "../../domains/billing/billing.tokens.js";
import { buildOrgSmtpAad } from "../../domains/domains/org-email.service.js";
import { MetricsService } from "../../observability/metrics.service.js";
import { EncryptionService } from "../encryption/encryption.service.js";
import type {
  AuthMailerPort,
  OrgInviteEmailInput,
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
  ) {}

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
    try {
      const result = await provider.send(message);
      this.metricsService?.recordEmailDelivery(provider.id, "succeeded");
      return result;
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
  ): Promise<EmailDeliveryResult | { provider: "rate_limited_skip"; messageId: string }> {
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

        const result = await this.nodemailerSmtpProvider.sendWithConfig(message, {
          host: config.smtpHost,
          port: config.smtpPort,
          secure: config.smtpSecure,
          username: config.smtpUsername,
          password: decryptedPassword,
        });
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "succeeded");
        return result;
      } catch (err) {
        this.metricsService?.recordEmailDelivery("org_custom_smtp", "failed");
        throw err;
      }
    }

    if (config.activeMode === "SES_DKIM") {
      if (!this.awsSesV2DkimProvider) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error("AwsSesV2DkimProvider is not available.");
      }
      if (!config.sesDomain) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error("Organization SES_DKIM configuration is missing sesDomain.");
      }
      const fromDomain = extractEmailDomain(message.fromAddress);
      if (!fromDomain || !isDomainEqualOrSubdomain(fromDomain, config.sesDomain)) {
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "failed");
        throw new Error(
          `Organization SES_DKIM fromAddress "${message.fromAddress}" does not match verified sesDomain "${config.sesDomain}".`,
        );
      }

      try {
        const result = await this.awsSesV2DkimProvider.send(message, {
          ...(config.sesRegion ? { regionOverride: config.sesRegion } : {}),
        });
        this.metricsService?.recordEmailDelivery("org_ses_dkim", "succeeded");
        return result;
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
