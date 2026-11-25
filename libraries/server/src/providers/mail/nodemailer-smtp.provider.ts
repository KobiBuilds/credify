import { Injectable } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import type {
  EmailDeliveryResult,
  EmailProvider,
  ResolvedEmailMessage,
} from "./email-provider.interface.js";

export type NodemailerTransportFactory = (
  options: SMTPTransport.Options,
) => Pick<Transporter, "sendMail">;

@Injectable()
export class NodemailerSmtpProvider implements EmailProvider {
  readonly id = "nodemailer" as const;
  private customFactory: NodemailerTransportFactory | null = null;

  setTransportFactoryForTesting(factory: NodemailerTransportFactory | null): void {
    this.customFactory = factory;
  }

  async send(message: ResolvedEmailMessage): Promise<EmailDeliveryResult> {
    const host = process.env.SMTP_HOST?.trim();
    if (!host) {
      throw new Error("SMTP_HOST is required when EMAIL_PROVIDER=nodemailer.");
    }

    const port = Number(process.env.SMTP_PORT?.trim() || "587");
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("SMTP_PORT must be a valid TCP port (1-65535).");
    }

    const secure = process.env.SMTP_SECURE?.trim() === "true";
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();

    const factory =
      this.customFactory ??
      ((opts: SMTPTransport.Options) => nodemailer.createTransport(opts));

    const transporter = factory({
      host,
      port,
      secure,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });

    const info = (await transporter.sendMail({
      from: `"${message.fromName.replace(/"/g, '\\"')}" <${message.fromAddress}>`,
      to: message.to,
      subject: message.subject,
      html: message.html,
      text: message.text,
      ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      ...(message.headers ? { headers: message.headers } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments.map((att) => ({
              filename: att.filename,
              content: Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content),
              contentType: att.contentType,
            })),
          }
        : {}),
    })) as { messageId?: string };

    return {
      provider: this.id,
      messageId: info.messageId || `smtp-${Date.now()}`,
    };
  }
}
