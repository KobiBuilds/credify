import { Injectable, Logger } from "@nestjs/common";
import type {
  AuthMailerPort,
  OrgInviteEmailInput,
  PasswordResetEmailInput,
} from "./auth-mailer.port.js";

@Injectable()
export class ConsoleAuthMailer implements AuthMailerPort {
  private readonly logger = new Logger(ConsoleAuthMailer.name);

  async sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void> {
    this.logger.log(
      JSON.stringify({
        event: "auth.password_reset_email",
        to: input.to,
        recipientName: input.recipientName,
        resetUrl: input.resetUrl,
        expiresAt: input.expiresAt.toISOString(),
      }),
    );
  }

  async sendOrgInviteEmail(input: OrgInviteEmailInput): Promise<void> {
    this.logger.log(
      JSON.stringify({
        event: "auth.org_invite_email",
        to: input.to,
        organizationName: input.organizationName,
        invitedByName: input.invitedByName,
        roleName: input.roleName,
        inviteUrl: input.inviteUrl,
        expiresAt: input.expiresAt.toISOString(),
      }),
    );
  }
}
