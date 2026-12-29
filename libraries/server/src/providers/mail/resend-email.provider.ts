import { Injectable } from "@nestjs/common";
import type {
  EmailDeliveryResult,
  EmailProvider,
  ResolvedEmailMessage,
} from "./email-provider.interface.js";

const RESEND_ENDPOINT = "https://api.resend.com/emails";
const RESEND_TIMEOUT_MS = 10_000;

@Injectable()
export class ResendEmailProvider implements EmailProvider {
  readonly id = "resend" as const;

  async send(message: ResolvedEmailMessage): Promise<EmailDeliveryResult> {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
      throw new Error("RESEND_API_KEY is required when EMAIL_PROVIDER=resend.");
    }

    const payload: Record<string, unknown> = {
      from: `${message.fromName} <${message.fromAddress}>`,
      to: message.to,
      ...(message.cc && message.cc.length > 0 ? { cc: message.cc } : {}),
      ...(message.bcc && message.bcc.length > 0 ? { bcc: message.bcc } : {}),
      subject: message.subject,
      html: message.html,
      text: message.text,
      ...(message.replyTo ? { reply_to: message.replyTo } : {}),
      ...(message.headers ? { headers: message.headers } : {}),
      ...(message.attachments && message.attachments.length > 0
        ? {
            attachments: message.attachments.map((att) => ({
              filename: att.filename,
              content: (Buffer.isBuffer(att.content)
                ? att.content
                : Buffer.from(att.content)
              ).toString("base64"),
              content_type: att.contentType,
            })),
          }
        : {}),
    };

    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });

    const responseText = await response.text();
    if (!response.ok) {
      const sanitizedDetail = responseText.replaceAll(apiKey, "[REDACTED]").slice(0, 300);
      throw new Error(
        `Resend API request failed with status ${response.status}: ${sanitizedDetail || response.statusText}`,
      );
    }

    let messageId = `resend-${Date.now()}`;
    if (responseText) {
      try {
        const parsed = JSON.parse(responseText) as { id?: string };
        if (typeof parsed.id === "string" && parsed.id.length > 0) {
          messageId = parsed.id;
        }
      } catch {
        // Fallback to generated ID if response body is non-JSON
      }
    }

    return {
      provider: this.id,
      messageId,
      accepted: true,
    };
  }
}
