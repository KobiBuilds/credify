import { Injectable } from "@nestjs/common";
import type {
  AuthMailerPort,
  OrgInviteEmailInput,
  PasswordResetEmailInput,
} from "./auth-mailer.port.js";
import type {
  EmailDeliveryResult,
  ResolvedEmailMessage,
  SendEmailInput,
} from "./email-provider.interface.js";
import { EmailProviderManager } from "./email-provider.manager.js";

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

@Injectable()
export class EmailService implements AuthMailerPort {
  constructor(private readonly providerManager: EmailProviderManager) {}

  async send(input: SendEmailInput): Promise<EmailDeliveryResult> {
    const toList = (Array.isArray(input.to) ? input.to : [input.to])
      .map((addr) => stripHeaderLineBreaks(addr))
      .filter((addr) => addr.length > 0);

    if (toList.length === 0) {
      throw new Error("At least one recipient email address is required.");
    }

    const fromName = stripHeaderLineBreaks(
      input.fromName?.trim() || process.env.EMAIL_FROM_NAME?.trim() || "Credify",
    );
    const fromAddress = stripHeaderLineBreaks(
      input.fromAddress?.trim() ||
        process.env.EMAIL_FROM_ADDRESS?.trim() ||
        "credentials@example.com",
    );
    const subject = stripHeaderLineBreaks(input.subject);

    const sanitizedHeaders = input.headers
      ? Object.fromEntries(
          Object.entries(input.headers).map(([k, v]) => [
            stripHeaderLineBreaks(k).replace(/:/g, ""),
            stripHeaderLineBreaks(v),
          ]),
        )
      : undefined;

    const message: ResolvedEmailMessage = {
      ...input,
      to: toList,
      fromName,
      fromAddress,
      subject,
      ...(input.replyTo ? { replyTo: stripHeaderLineBreaks(input.replyTo) } : {}),
      ...(sanitizedHeaders ? { headers: sanitizedHeaders } : {}),
    };

    return this.providerManager.getActiveProvider().send(message);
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
