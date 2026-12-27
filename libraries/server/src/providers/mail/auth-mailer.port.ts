export const AUTH_MAILER_PORT = Symbol("AUTH_MAILER_PORT");

export interface PasswordResetEmailInput {
  to: string;
  recipientName: string;
  resetUrl: string;
  expiresAt: Date;
}

export interface OrgInviteEmailInput {
  organizationId?: string;
  to: string;
  organizationName: string;
  invitedByName: string;
  roleName: string;
  inviteUrl: string;
  expiresAt: Date;
}

export interface EmailVerificationEmailInput {
  to: string;
  name: string;
  verifyUrl: string;
  expiresInHours: number;
}

export interface PasswordChangedEmailInput {
  to: string;
  recipientName: string;
  action: "changed" | "set";
  forgotPasswordUrl: string;
  occurredAt: Date;
}

export interface AuthMailerPort {
  sendPasswordResetEmail(input: PasswordResetEmailInput): Promise<void>;
  sendPasswordChangedEmail?(input: PasswordChangedEmailInput): Promise<void>;
  sendOrgInviteEmail(input: OrgInviteEmailInput): Promise<void>;
  sendEmailVerificationEmail(input: EmailVerificationEmailInput): Promise<void>;
}
