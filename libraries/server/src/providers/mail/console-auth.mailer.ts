import { Injectable, Logger } from "@nestjs/common";
import type {
  AuthMailerPort,
  EmailVerificationEmailInput,
  OrgInviteEmailInput,
  PasswordChangedEmailInput,
  PasswordResetEmailInput,
} from "./auth-mailer.port.js";

@Injectable()
export class ConsoleAuthMailer implements AuthMailerPort {
  private readonly logger = new Logger(ConsoleAuthMailer.name);

  async sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void> {
    const isProd = process.env.NODE_ENV === "production";
    this.logger.log(
      JSON.stringify({
        event: "auth.password_reset_email",
        to: input.to,
        recipientName: input.recipientName,
        ...(isProd ? { resetUrlRedacted: true } : { resetUrl: input.resetUrl }),
        expiresAt: input.expiresAt.toISOString(),
      }),
    );
  }

  async sendPasswordChangedEmail(input: PasswordChangedEmailInput): Promise<void> {
    this.logger.log(
      JSON.stringify({
        event: "auth.password_changed_email",
        to: input.to,
        recipientName: input.recipientName,
        action: input.action,
        occurredAt: input.occurredAt.toISOString(),
      }),
    );
  }

  async sendOrgInviteEmail(input: OrgInviteEmailInput): Promise<void> {
    const isProd = process.env.NODE_ENV === "production";
    this.logger.log(
      JSON.stringify({
        event: "auth.org_invite_email",
        to: input.to,
        organizationName: input.organizationName,
        invitedByName: input.invitedByName,
        roleName: input.roleName,
        ...(isProd ? { inviteUrlRedacted: true } : { inviteUrl: input.inviteUrl }),
        expiresAt: input.expiresAt.toISOString(),
      }),
    );
  }

  async sendEmailVerificationEmail(input: EmailVerificationEmailInput): Promise<void> {
    const isProd = process.env.NODE_ENV === "production";
    this.logger.log(
      JSON.stringify({
        event: "auth.email_verification_email",
        to: input.to,
        name: input.name,
        ...(isProd ? { verifyUrlRedacted: true } : { verifyUrl: input.verifyUrl }),
        expiresInHours: input.expiresInHours,
      }),
    );
  }
}
