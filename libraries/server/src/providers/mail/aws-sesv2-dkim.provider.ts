import { randomUUID } from "node:crypto";
import { SESv2Client, SendEmailCommand } from "@aws-sdk/client-sesv2";
import { Injectable } from "@nestjs/common";
import type {
  EmailDeliveryResult,
  EmailProvider,
  ResolvedEmailMessage,
} from "./email-provider.interface.js";

export interface SesV2ClientLike {
  send(command: SendEmailCommand): Promise<{ MessageId?: string }>;
}

@Injectable()
export class AwsSesV2DkimProvider implements EmailProvider {
  readonly id = "ses" as const;
  private customClient: SesV2ClientLike | null = null;
  private cachedRegion: string | null = null;
  private cachedClient: SESv2Client | null = null;

  setClientForTesting(client: SesV2ClientLike | null): void {
    this.customClient = client;
  }

  async send(
    message: ResolvedEmailMessage,
    options?: { regionOverride?: string },
  ): Promise<EmailDeliveryResult> {
    const client = this.resolveClient(options?.regionOverride);
    const hasAttachments = Boolean(message.attachments && message.attachments.length > 0);
    const hasHeaders = Boolean(message.headers && Object.keys(message.headers).length > 0);
    const escapedFromName = message.fromName.replace(/["\\]/g, "\\$&");
    const fromHeader = `"${escapedFromName}" <${message.fromAddress}>`;

    const destination = {
      ToAddresses: message.to,
      ...(message.cc && message.cc.length > 0 ? { CcAddresses: message.cc } : {}),
      ...(message.bcc && message.bcc.length > 0 ? { BccAddresses: message.bcc } : {}),
    };

    let command: SendEmailCommand;
    if (!hasAttachments && !hasHeaders) {
      command = new SendEmailCommand({
        FromEmailAddress: fromHeader,
        Destination: destination,
        ...(message.replyTo ? { ReplyToAddresses: [message.replyTo] } : {}),
        Content: {
          Simple: {
            Subject: { Data: message.subject, Charset: "UTF-8" },
            Body: {
              Html: { Data: message.html, Charset: "UTF-8" },
              Text: { Data: message.text, Charset: "UTF-8" },
            },
          },
        },
      });
    } else {
      const rawMime = this.buildRawMimeMessage(message, fromHeader);
      command = new SendEmailCommand({
        FromEmailAddress: message.fromAddress,
        Destination: destination,
        Content: {
          Raw: {
            Data: rawMime,
          },
        },
      });
    }

    const result = await client.send(command);
    return {
      provider: this.id,
      messageId: result.MessageId || `ses-${Date.now()}`,
      accepted: true,
    };
  }

  private buildRawMimeMessage(message: ResolvedEmailMessage, fromHeader: string): Buffer {
    const mixedBoundary = `----credify_mixed_${randomUUID().replace(/-/g, "")}`;
    const altBoundary = `----credify_alt_${randomUUID().replace(/-/g, "")}`;

    // Security/privacy invariant (F043 §4.1): emit Cc: when present, NEVER emit Bcc: in raw MIME.
    const lines: string[] = [
      `From: ${fromHeader}`,
      `To: ${message.to.join(", ")}`,
      ...(message.cc && message.cc.length > 0 ? [`Cc: ${message.cc.join(", ")}`] : []),
      `Subject: ${message.subject}`,
      ...(message.replyTo ? [`Reply-To: ${message.replyTo}`] : []),
      "MIME-Version: 1.0",
    ];

    if (message.headers) {
      for (const [headerName, headerVal] of Object.entries(message.headers)) {
        if (headerName.toLowerCase() === "bcc") {
          continue;
        }
        lines.push(`${headerName}: ${headerVal}`);
      }
    }

    const hasAttachments = Boolean(message.attachments && message.attachments.length > 0);
    if (hasAttachments) {
      lines.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`, "");
      lines.push(`--${mixedBoundary}`);
      lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`, "");
    } else {
      lines.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`, "");
    }

    lines.push(
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      this.wrapBase64(Buffer.from(message.text, "utf8").toString("base64")),
      `--${altBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      this.wrapBase64(Buffer.from(message.html, "utf8").toString("base64")),
      `--${altBoundary}--`,
    );

    if (hasAttachments && message.attachments) {
      for (const att of message.attachments) {
        const safeFilename = att.filename.replace(/[\r\n"]/g, "");
        const buf = Buffer.isBuffer(att.content) ? att.content : Buffer.from(att.content);
        lines.push(
          `--${mixedBoundary}`,
          `Content-Type: ${att.contentType}; name="${safeFilename}"`,
          "Content-Transfer-Encoding: base64",
          `Content-Disposition: attachment; filename="${safeFilename}"`,
          "",
          this.wrapBase64(buf.toString("base64")),
        );
      }
      lines.push(`--${mixedBoundary}--`);
    }

    return Buffer.from(lines.join("\r\n"), "utf8");
  }

  private wrapBase64(b64: string): string {
    return b64.replace(/(.{76})/g, "$1\r\n");
  }

  private resolveClient(regionOverride?: string): SesV2ClientLike {
    const region =
      regionOverride?.trim() ||
      process.env.AWS_SES_REGION?.trim() ||
      process.env.AWS_REGION?.trim();
    if (!region && !this.customClient) {
      throw new Error("AWS_SES_REGION or AWS_REGION is required when EMAIL_PROVIDER=ses.");
    }

    if (this.customClient) {
      return this.customClient;
    }

    const effectiveRegion = region as string;
    if (!this.cachedClient || this.cachedRegion !== effectiveRegion) {
      this.cachedClient = new SESv2Client({ region: effectiveRegion });
      this.cachedRegion = effectiveRegion;
    }

    return this.cachedClient;
  }
}
