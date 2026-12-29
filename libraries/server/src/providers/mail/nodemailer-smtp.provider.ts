import { isIP } from "node:net";
import { Inject, Injectable, Optional } from "@nestjs/common";
import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";
import { trimTrailingDots } from "@credify/helpers";
import { isPrivateOrReservedIp } from "../../domains/verifier/ssrf-safe-http.client.js";
import {
  DNS_LOOKUP_PORT,
  NodeDnsLookupAdapter,
  type DnsLookupPort,
} from "../domains/dns-lookup.port.js";
import type {
  EmailDeliveryResult,
  EmailProvider,
  ResolvedEmailMessage,
} from "./email-provider.interface.js";

export interface CustomSmtpTransportOptions {
  host: string;
  port: number;
  secure: boolean;
  username?: string | null;
  password?: string | null;
}

export type NodemailerTransportFactory = (
  options: SMTPTransport.Options,
) => Pick<Transporter, "sendMail"> & Partial<Pick<Transporter, "verify" | "close">>;

const SMTP_CONNECTION_TIMEOUT_MS = 10_000;
const SMTP_GREETING_TIMEOUT_MS = 10_000;
const SMTP_SOCKET_TIMEOUT_MS = 15_000;

export function formatFromHeader(fromName: string, fromAddress: string): string {
  const cleanName = fromName.replace(/[\r\n\0]+/g, " ").trim();
  const cleanAddress = fromAddress.replace(/[\r\n\0<>]+/g, "").trim();
  const escapedName = cleanName.replace(/["\\]/g, "\\$&");
  return `"${escapedName}" <${cleanAddress}>`;
}

function isLoopbackSmtpHost(host: string): boolean {
  const bare = host
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  return (
    bare === "localhost" || bare.endsWith(".localhost") || bare === "127.0.0.1" || bare === "::1"
  );
}

@Injectable()
export class NodemailerSmtpProvider implements EmailProvider {
  readonly id = "nodemailer" as const;
  private customFactory: NodemailerTransportFactory | null = null;

  constructor(
    @Optional()
    @Inject(DNS_LOOKUP_PORT)
    private readonly dnsLookup: DnsLookupPort = new NodeDnsLookupAdapter(),
  ) {}

  setTransportFactoryForTesting(factory: NodemailerTransportFactory | null): void {
    this.customFactory = factory;
  }

  async resolveAndPinSmtpHost(rawHost: string): Promise<{
    originalHost: string;
    pinnedAddress: string;
  }> {
    const originalHost = trimTrailingDots(rawHost.trim().toLowerCase());
    if (!originalHost || /[\s/\\@:]/.test(originalHost.replace(/^\[|\]$/g, ""))) {
      if (isIP(originalHost.replace(/^\[|\]$/g, "")) === 0) {
        throw new Error("Invalid SMTP hostname.");
      }
    }

    const allowPrivate = process.env.ALLOW_PRIVATE_SMTP_TARGETS?.trim() === "true";
    const bareIp = originalHost.replace(/^\[|\]$/g, "");
    if (isIP(bareIp) !== 0) {
      if (!allowPrivate && isPrivateOrReservedIp(bareIp)) {
        throw new Error("SMTP host resolves to a private or reserved IP address.");
      }
      return { originalHost: bareIp, pinnedAddress: bareIp };
    }

    if (!allowPrivate && (originalHost === "localhost" || originalHost.endsWith(".localhost"))) {
      throw new Error("SMTP host resolves to a private or reserved IP address.");
    }

    const addresses = await this.dnsLookup.lookupAll(originalHost);
    if (addresses.length === 0) {
      throw new Error(`SMTP host "${originalHost}" could not be resolved.`);
    }

    if (!allowPrivate) {
      for (const entry of addresses) {
        if (isPrivateOrReservedIp(entry.address)) {
          throw new Error(
            `SMTP host "${originalHost}" resolves to a private or reserved IP address.`,
          );
        }
      }
    }

    return {
      originalHost,
      pinnedAddress: addresses[0].address,
    };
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
    const explicitRequireTls = process.env.SMTP_REQUIRE_TLS?.trim();
    const requireTLS =
      !secure &&
      (explicitRequireTls === "true" ||
        (explicitRequireTls !== "false" &&
          !(process.env.NODE_ENV !== "production" && isLoopbackSmtpHost(host))));
    const user = process.env.SMTP_USER?.trim();
    const pass = process.env.SMTP_PASS?.trim();

    const factory =
      this.customFactory ?? ((opts: SMTPTransport.Options) => nodemailer.createTransport(opts));

    const transporter = factory({
      host,
      port,
      secure,
      requireTLS,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      ...(user && pass ? { auth: { user, pass } } : {}),
    });

    try {
      return await this.deliverWithTransporter(transporter, message);
    } finally {
      transporter.close?.();
    }
  }

  async sendWithConfig(
    message: ResolvedEmailMessage,
    config: CustomSmtpTransportOptions,
  ): Promise<EmailDeliveryResult> {
    const transporter = await this.createPinnedTransport(config);
    try {
      return await this.deliverWithTransporter(transporter, message);
    } finally {
      transporter.close?.();
    }
  }

  async verifyConnection(config: CustomSmtpTransportOptions): Promise<void> {
    const transporter = await this.createPinnedTransport(config);
    try {
      if (transporter.verify) {
        await transporter.verify();
      }
    } finally {
      transporter.close?.();
    }
  }

  private async createPinnedTransport(
    config: CustomSmtpTransportOptions,
  ): Promise<ReturnType<NodemailerTransportFactory>> {
    if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
      throw new Error("SMTP port must be a valid TCP port (1-65535).");
    }

    const { originalHost, pinnedAddress } = await this.resolveAndPinSmtpHost(config.host);

    const factory =
      this.customFactory ?? ((opts: SMTPTransport.Options) => nodemailer.createTransport(opts));

    const hasAuth = Boolean(config.username && config.password);
    const requireTLS = !config.secure && !isPrivateOrReservedIp(pinnedAddress);
    const transportOpts: SMTPTransport.Options = {
      host: pinnedAddress,
      port: config.port,
      secure: config.secure,
      requireTLS,
      disableFileAccess: true,
      disableUrlAccess: true,
      connectionTimeout: SMTP_CONNECTION_TIMEOUT_MS,
      greetingTimeout: SMTP_GREETING_TIMEOUT_MS,
      socketTimeout: SMTP_SOCKET_TIMEOUT_MS,
      ...(isIP(originalHost) === 0
        ? {
            tls: {
              servername: originalHost,
            },
          }
        : {}),
      ...(hasAuth
        ? {
            auth: {
              user: config.username as string,
              pass: config.password as string,
            },
          }
        : {}),
    };

    return factory(transportOpts);
  }

  private async deliverWithTransporter(
    transporter: ReturnType<NodemailerTransportFactory>,
    message: ResolvedEmailMessage,
  ): Promise<EmailDeliveryResult> {
    const info = (await transporter.sendMail({
      from: formatFromHeader(message.fromName, message.fromAddress),
      to: message.to,
      ...(message.cc && message.cc.length > 0 ? { cc: message.cc } : {}),
      ...(message.bcc && message.bcc.length > 0 ? { bcc: message.bcc } : {}),
      subject: message.subject,
      html: message.html,
      text: message.text,
      disableFileAccess: true,
      disableUrlAccess: true,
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
      accepted: true,
    };
  }
}
