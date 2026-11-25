import { Injectable } from "@nestjs/common";
import type { EmailProvider, EmailProviderId } from "./email-provider.interface.js";
import { ConsoleEmailProvider } from "./console-email.provider.js";
import { NodemailerSmtpProvider } from "./nodemailer-smtp.provider.js";
import { ResendEmailProvider } from "./resend-email.provider.js";
import { AwsSesV2DkimProvider } from "./aws-sesv2-dkim.provider.js";

@Injectable()
export class EmailProviderManager {
  private readonly providers: Map<EmailProviderId, EmailProvider>;

  constructor(
    consoleProvider: ConsoleEmailProvider,
    nodemailerProvider: NodemailerSmtpProvider,
    resendProvider: ResendEmailProvider,
    sesProvider: AwsSesV2DkimProvider,
  ) {
    this.providers = new Map<EmailProviderId, EmailProvider>([
      [consoleProvider.id, consoleProvider],
      [nodemailerProvider.id, nodemailerProvider],
      [resendProvider.id, resendProvider],
      [sesProvider.id, sesProvider],
    ]);
  }

  getActiveProvider(): EmailProvider {
    const configured = (process.env.EMAIL_PROVIDER?.trim() || "console") as EmailProviderId;
    const provider = this.providers.get(configured);
    if (!provider) {
      throw new Error(`Unsupported EMAIL_PROVIDER="${configured}".`);
    }
    return provider;
  }
}
