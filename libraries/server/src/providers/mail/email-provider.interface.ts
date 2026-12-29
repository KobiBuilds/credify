import type { EmailSuppressionReasonValue } from "@credify/helpers";

export type EmailProviderId = "console" | "nodemailer" | "resend" | "ses";

export interface EmailAttachment {
  filename: string;
  content: Buffer | Uint8Array;
  contentType: string;
}

export interface SendEmailInput {
  to: string | string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  html: string;
  text: string;
  fromName?: string;
  fromAddress?: string;
  replyTo?: string;
  headers?: Record<string, string>;
  attachments?: EmailAttachment[];
}

export interface ResolvedEmailMessage extends SendEmailInput {
  to: string[];
  cc?: string[];
  bcc?: string[];
  fromName: string;
  fromAddress: string;
}

export interface EmailDeliveryResult {
  provider: EmailProviderId;
  messageId: string | null;
  accepted: boolean;
  suppressed?: boolean;
  suppressionReason?: EmailSuppressionReasonValue;
}

export interface EmailProvider {
  readonly id: EmailProviderId;
  send(message: ResolvedEmailMessage): Promise<EmailDeliveryResult>;
}
