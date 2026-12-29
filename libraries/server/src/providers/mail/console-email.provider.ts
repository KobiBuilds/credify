import { randomUUID } from "node:crypto";
import { Injectable, Logger } from "@nestjs/common";
import type {
  EmailDeliveryResult,
  EmailProvider,
  ResolvedEmailMessage,
} from "./email-provider.interface.js";

@Injectable()
export class ConsoleEmailProvider implements EmailProvider {
  readonly id = "console" as const;
  private readonly logger = new Logger(ConsoleEmailProvider.name);

  async send(message: ResolvedEmailMessage): Promise<EmailDeliveryResult> {
    const messageId = `console-${randomUUID()}`;
    const from = `${message.fromName} <${message.fromAddress}>`;
    const isProd = process.env.NODE_ENV === "production";
    const textPreview = message.text.slice(0, 240);

    this.logger.log(
      JSON.stringify({
        event: "email.sent",
        provider: this.id,
        messageId,
        to: message.to,
        ...(message.cc && message.cc.length > 0 ? { cc: message.cc } : {}),
        ...(message.bcc && message.bcc.length > 0 ? { bcc: message.bcc } : {}),
        from,
        subject: message.subject,
        ...(isProd ? { textPreviewRedacted: true } : { textPreview }),
        attachmentCount: message.attachments?.length ?? 0,
      }),
    );

    return {
      provider: this.id,
      messageId,
      accepted: true,
    };
  }
}
