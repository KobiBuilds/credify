export const AUTH_MAILER_PORT = Symbol("AUTH_MAILER_PORT");

export interface PasswordResetEmailInput {
  to: string;
  recipientName: string;
  resetUrl: string;
  expiresAt: Date;
}

export interface OrgInviteEmailInput {
  to: string;
  organizationName: string;
  invitedByName: string;
  roleName: string;
  inviteUrl: string;
  expiresAt: Date;
}

export interface AuthMailerPort {
  sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void>;
  sendOrgInviteEmail(input: OrgInviteEmailInput): Promise<void>;
}
