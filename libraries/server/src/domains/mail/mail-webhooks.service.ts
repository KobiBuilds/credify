import { X509Certificate, createHmac, createVerify, timingSafeEqual } from "node:crypto";
import { HttpStatus, Injectable, Logger, Optional } from "@nestjs/common";
import {
  EmailSuppressionRepository,
  extractEmailDomainPreview,
} from "../../database/repositories/email-suppression.repository.js";
import { SsrfSafeHttpClient } from "../verifier/ssrf-safe-http.client.js";

const SVIX_MAX_TOLERANCE_SECONDS = 300;
const SNS_SIGNING_CERT_URL_REGEX =
  /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\/[A-Za-z0-9_-]+\.pem$/;
const SNS_SUBSCRIBE_URL_REGEX = /^https:\/\/sns\.[a-z0-9-]+\.amazonaws\.com\//;
const CERT_LRU_MAX_ENTRIES = 32;

export interface MailWebhookResult {
  httpStatus: number;
  body: Record<string, unknown>;
}

interface SnsEnvelope {
  Type?: unknown;
  MessageId?: unknown;
  TopicArn?: unknown;
  Subject?: unknown;
  Message?: unknown;
  Timestamp?: unknown;
  SignatureVersion?: unknown;
  Signature?: unknown;
  SigningCertURL?: unknown;
  SubscribeURL?: unknown;
  Token?: unknown;
}

function readHeaderValue(
  headers: Record<string, string | string[] | undefined>,
  name: string,
): string | undefined {
  const target = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === target) {
      const raw = Array.isArray(value) ? value[0] : value;
      return typeof raw === "string" && raw.trim().length > 0 ? raw.trim() : undefined;
    }
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function extractRecipientList(rawTo: unknown, rawEmail?: unknown): string[] {
  const out: string[] = [];
  if (typeof rawTo === "string" && rawTo.trim()) {
    out.push(rawTo.trim().toLowerCase());
  } else if (Array.isArray(rawTo)) {
    for (const item of rawTo) {
      if (typeof item === "string" && item.trim()) {
        out.push(item.trim().toLowerCase());
      }
    }
  }
  if (typeof rawEmail === "string" && rawEmail.trim()) {
    out.push(rawEmail.trim().toLowerCase());
  }
  return Array.from(new Set(out));
}

export function buildSnsCanonicalStringToSign(envelope: SnsEnvelope): string | null {
  const type = asNonEmptyString(envelope.Type);
  if (!type) {
    return null;
  }

  if (type === "Notification") {
    const message = asNonEmptyString(envelope.Message);
    const messageId = asNonEmptyString(envelope.MessageId);
    const timestamp = asNonEmptyString(envelope.Timestamp);
    const topicArn = asNonEmptyString(envelope.TopicArn);
    if (!message || !messageId || !timestamp || !topicArn) {
      return null;
    }
    const parts: string[] = [`Message\n${message}\n`, `MessageId\n${messageId}\n`];
    if (typeof envelope.Subject === "string") {
      parts.push(`Subject\n${envelope.Subject}\n`);
    }
    parts.push(`Timestamp\n${timestamp}\n`, `TopicArn\n${topicArn}\n`, `Type\n${type}\n`);
    return parts.join("");
  }

  if (type === "SubscriptionConfirmation" || type === "UnsubscribeConfirmation") {
    const message = asNonEmptyString(envelope.Message);
    const messageId = asNonEmptyString(envelope.MessageId);
    const subscribeUrl = asNonEmptyString(envelope.SubscribeURL);
    const timestamp = asNonEmptyString(envelope.Timestamp);
    const token = asNonEmptyString(envelope.Token);
    const topicArn = asNonEmptyString(envelope.TopicArn);
    if (!message || !messageId || !subscribeUrl || !timestamp || !token || !topicArn) {
      return null;
    }
    return [
      `Message\n${message}\n`,
      `MessageId\n${messageId}\n`,
      `SubscribeURL\n${subscribeUrl}\n`,
      `Timestamp\n${timestamp}\n`,
      `Token\n${token}\n`,
      `TopicArn\n${topicArn}\n`,
      `Type\n${type}\n`,
    ].join("");
  }

  return null;
}

@Injectable()
export class MailWebhooksService {
  private readonly logger = new Logger(MailWebhooksService.name);
  private readonly certPemCache = new Map<string, string>();

  constructor(
    private readonly emailSuppressionRepository: EmailSuppressionRepository,
    @Optional() private readonly ssrfHttpClient: SsrfSafeHttpClient = new SsrfSafeHttpClient(),
  ) {}

  clearCertCacheForTesting(): void {
    this.certPemCache.clear();
  }

  async handleResendWebhook(
    rawBody: Buffer | undefined,
    headers: Record<string, string | string[] | undefined>,
    nowMs: number = Date.now(),
  ): Promise<MailWebhookResult> {
    const secret = process.env.RESEND_WEBHOOK_SECRET?.trim();
    if (!secret) {
      return {
        httpStatus: HttpStatus.SERVICE_UNAVAILABLE,
        body: {
          code: "MAIL_WEBHOOK_NOT_CONFIGURED",
          message: "Resend mail webhook secret is not configured.",
        },
      };
    }

    if (!rawBody || rawBody.length === 0) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Missing raw request body for Resend webhook verification.",
        },
      };
    }

    const svixId = readHeaderValue(headers, "svix-id");
    const svixTimestamp = readHeaderValue(headers, "svix-timestamp");
    const svixSignature = readHeaderValue(headers, "svix-signature");

    if (!svixId || !svixTimestamp || !svixSignature) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Missing required Svix webhook signature headers.",
        },
      };
    }

    if (!/^\d+$/.test(svixTimestamp)) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Invalid Svix webhook timestamp.",
        },
      };
    }

    const tsSeconds = Number(svixTimestamp);
    const nowSeconds = Math.floor(nowMs / 1000);
    if (
      !Number.isSafeInteger(tsSeconds) ||
      Math.abs(nowSeconds - tsSeconds) > SVIX_MAX_TOLERANCE_SECONDS
    ) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Svix webhook timestamp is outside the allowed tolerance window.",
        },
      };
    }

    if (!secret.startsWith("whsec_")) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Configured Resend webhook secret has an invalid format.",
        },
      };
    }

    const secretBytes = Buffer.from(secret.slice("whsec_".length), "base64");
    if (secretBytes.length === 0) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Configured Resend webhook secret could not be decoded.",
        },
      };
    }

    const rawText = rawBody.toString("utf8");
    const signedPayload = `${svixId}.${svixTimestamp}.${rawText}`;
    const expectedSig = createHmac("sha256", secretBytes).update(signedPayload, "utf8").digest();

    let signatureMatched = false;
    for (const part of svixSignature.split(/\s+/)) {
      const commaIdx = part.indexOf(",");
      if (commaIdx <= 0) {
        continue;
      }
      const version = part.slice(0, commaIdx);
      const sigB64 = part.slice(commaIdx + 1);
      if (version !== "v1" || !sigB64) {
        continue;
      }
      const candidate = Buffer.from(sigB64, "base64");
      if (candidate.length === expectedSig.length && timingSafeEqual(candidate, expectedSig)) {
        signatureMatched = true;
        break;
      }
    }

    if (!signatureMatched) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Svix webhook signature verification failed.",
        },
      };
    }

    let payload: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: { code: "INVALID_WEBHOOK_PAYLOAD", message: "Webhook body must be a JSON object." },
        };
      }
      payload = parsed as Record<string, unknown>;
    } catch {
      return {
        httpStatus: HttpStatus.BAD_REQUEST,
        body: { code: "INVALID_WEBHOOK_PAYLOAD", message: "Malformed JSON payload." },
      };
    }

    const eventType = typeof payload.type === "string" ? payload.type.trim() : "";
    const data =
      payload.data && typeof payload.data === "object" && !Array.isArray(payload.data)
        ? (payload.data as Record<string, unknown>)
        : {};

    let suppressed = 0;

    if (eventType === "email.bounced") {
      const bounce =
        data.bounce && typeof data.bounce === "object" && !Array.isArray(data.bounce)
          ? (data.bounce as Record<string, unknown>)
          : null;
      const bounceType = typeof bounce?.type === "string" ? bounce.type.trim() : "";

      if (bounceType === "Permanent") {
        const recipients = extractRecipientList(data.to, data.email);
        const diagnostic =
          (typeof bounce?.message === "string" && bounce.message) ||
          (typeof bounce?.subType === "string" && bounce.subType) ||
          null;
        for (const email of recipients) {
          await this.emailSuppressionRepository.upsertSuppression({
            email,
            reason: "HARD_BOUNCE",
            provider: "resend",
            sourceEventId: svixId,
            diagnosticCode: diagnostic,
          });
          this.logSuppressionRecorded("resend", "HARD_BOUNCE", email);
          suppressed += 1;
        }
      }
    } else if (eventType === "email.complained") {
      const recipients = extractRecipientList(data.to, data.email);
      for (const email of recipients) {
        await this.emailSuppressionRepository.upsertSuppression({
          email,
          reason: "COMPLAINT",
          provider: "resend",
          sourceEventId: svixId,
          diagnosticCode: "complaint",
        });
        this.logSuppressionRecorded("resend", "COMPLAINT", email);
        suppressed += 1;
      }
    }

    return {
      httpStatus: HttpStatus.OK,
      body: {
        received: true,
        provider: "resend",
        eventType: eventType || "unknown",
        suppressed,
      },
    };
  }

  async handleSesSnsWebhook(
    rawBody: Buffer | undefined,
    parsedBody?: unknown,
    nowMs: number = Date.now(),
  ): Promise<MailWebhookResult> {
    const expectedTopicArn = process.env.SES_SNS_TOPIC_ARN?.trim();
    if (!expectedTopicArn) {
      return {
        httpStatus: HttpStatus.SERVICE_UNAVAILABLE,
        body: {
          code: "MAIL_WEBHOOK_NOT_CONFIGURED",
          message: "AWS SES SNS topic ARN is not configured.",
        },
      };
    }

    let envelope: SnsEnvelope;
    try {
      let parsed: unknown;
      if (rawBody && rawBody.length > 0) {
        parsed = JSON.parse(rawBody.toString("utf8"));
      } else if (typeof parsedBody === "string" && parsedBody.trim().length > 0) {
        parsed = JSON.parse(parsedBody);
      } else {
        parsed = parsedBody;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: { code: "INVALID_SNS_ENVELOPE", message: "SNS envelope must be a JSON object." },
        };
      }
      envelope = parsed as SnsEnvelope;
    } catch {
      return {
        httpStatus: HttpStatus.BAD_REQUEST,
        body: { code: "INVALID_SNS_ENVELOPE", message: "Malformed SNS JSON payload." },
      };
    }

    const topicArn = asNonEmptyString(envelope.TopicArn);
    if (!topicArn || topicArn !== expectedTopicArn) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "SNS TopicArn does not match configured SES_SNS_TOPIC_ARN.",
        },
      };
    }

    const signatureVersion = asNonEmptyString(envelope.SignatureVersion);
    if (signatureVersion !== "1" && signatureVersion !== "2") {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Unsupported SNS SignatureVersion.",
        },
      };
    }

    const signatureB64 = asNonEmptyString(envelope.Signature);
    const signingCertUrl = asNonEmptyString(envelope.SigningCertURL);
    if (!signatureB64 || !signingCertUrl || !SNS_SIGNING_CERT_URL_REGEX.test(signingCertUrl)) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Invalid or disallowed SNS SigningCertURL.",
        },
      };
    }

    const canonicalString = buildSnsCanonicalStringToSign(envelope);
    if (!canonicalString) {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "SNS envelope is missing required signed fields.",
        },
      };
    }

    let certPem: string;
    try {
      certPem = await this.fetchSigningCertificatePem(signingCertUrl);
    } catch (err) {
      this.logger.warn(
        `Failed to fetch AWS SNS signing certificate: ${err instanceof Error ? err.message : String(err)}`,
      );
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "Unable to fetch AWS SNS signing certificate.",
        },
      };
    }

    try {
      const cert = new X509Certificate(certPem);
      const validFromMs = Date.parse(cert.validFrom);
      const validToMs = Date.parse(cert.validTo);
      if (
        !Number.isFinite(validFromMs) ||
        !Number.isFinite(validToMs) ||
        nowMs < validFromMs ||
        nowMs > validToMs
      ) {
        return {
          httpStatus: HttpStatus.UNAUTHORIZED,
          body: {
            code: "INVALID_WEBHOOK_SIGNATURE",
            message: "SNS signing certificate is expired or not yet valid.",
          },
        };
      }

      const verifyAlg = signatureVersion === "2" ? "RSA-SHA256" : "RSA-SHA1";
      const verifier = createVerify(verifyAlg);
      verifier.update(canonicalString, "utf8");
      verifier.end();
      const verified = verifier.verify(cert.publicKey, Buffer.from(signatureB64, "base64"));
      if (!verified) {
        return {
          httpStatus: HttpStatus.UNAUTHORIZED,
          body: {
            code: "INVALID_WEBHOOK_SIGNATURE",
            message: "SNS RSA signature verification failed.",
          },
        };
      }
    } catch {
      return {
        httpStatus: HttpStatus.UNAUTHORIZED,
        body: {
          code: "INVALID_WEBHOOK_SIGNATURE",
          message: "SNS certificate or signature validation failed.",
        },
      };
    }

    // Strictly AFTER cryptographic verification passes:
    const messageType = envelope.Type as string;
    if (messageType === "SubscriptionConfirmation") {
      const subscribeUrl = asNonEmptyString(envelope.SubscribeURL);
      if (
        !subscribeUrl ||
        !SNS_SUBSCRIBE_URL_REGEX.test(subscribeUrl) ||
        subscribeUrl.includes("..")
      ) {
        return {
          httpStatus: HttpStatus.BAD_REQUEST,
          body: {
            code: "INVALID_SUBSCRIBE_URL",
            message: "SNS SubscribeURL failed strict AWS SNS host validation.",
          },
        };
      }

      let confirmRes: { status: number };
      try {
        confirmRes = await this.ssrfHttpClient.requestText(subscribeUrl, {
          headers: { Accept: "text/xml, application/xml, text/plain, */*" },
          timeoutMs: 5_000,
          maxBytes: 65_536,
        });
      } catch (err) {
        this.logger.warn(
          `AWS SNS SubscriptionConfirmation network error: ${err instanceof Error ? err.message : String(err)}`,
        );
        return {
          httpStatus: HttpStatus.BAD_GATEWAY,
          body: {
            code: "SNS_CONFIRMATION_FAILED",
            message: "Failed to confirm AWS SNS subscription.",
          },
        };
      }
      if (confirmRes.status < 200 || confirmRes.status >= 300) {
        return {
          httpStatus: HttpStatus.BAD_GATEWAY,
          body: {
            code: "SNS_CONFIRMATION_FAILED",
            message: `SNS SubscriptionConfirmation returned HTTP ${confirmRes.status}.`,
          },
        };
      }

      return {
        httpStatus: HttpStatus.OK,
        body: {
          received: true,
          provider: "ses",
          confirmed: true,
          suppressed: 0,
        },
      };
    }

    if (messageType === "Notification") {
      let sesMessage: Record<string, unknown>;
      try {
        const parsedMsg = JSON.parse(envelope.Message as string) as unknown;
        if (!parsedMsg || typeof parsedMsg !== "object" || Array.isArray(parsedMsg)) {
          return {
            httpStatus: HttpStatus.OK,
            body: { received: true, provider: "ses", suppressed: 0 },
          };
        }
        sesMessage = parsedMsg as Record<string, unknown>;
      } catch {
        return {
          httpStatus: HttpStatus.OK,
          body: { received: true, provider: "ses", suppressed: 0 },
        };
      }

      const notificationType =
        (typeof sesMessage.notificationType === "string" && sesMessage.notificationType.trim()) ||
        (typeof sesMessage.eventType === "string" && sesMessage.eventType.trim()) ||
        "";
      const sourceEventId = asNonEmptyString(envelope.MessageId);
      let suppressed = 0;

      if (notificationType === "Bounce") {
        const bounce =
          sesMessage.bounce &&
          typeof sesMessage.bounce === "object" &&
          !Array.isArray(sesMessage.bounce)
            ? (sesMessage.bounce as Record<string, unknown>)
            : null;
        const bounceType = typeof bounce?.bounceType === "string" ? bounce.bounceType.trim() : "";

        if (bounceType === "Permanent" && Array.isArray(bounce?.bouncedRecipients)) {
          const fallbackSubType =
            typeof bounce.bounceSubType === "string" ? bounce.bounceSubType : null;
          for (const rec of bounce.bouncedRecipients) {
            if (!rec || typeof rec !== "object") continue;
            const entry = rec as Record<string, unknown>;
            const emailAddress =
              typeof entry.emailAddress === "string" ? entry.emailAddress.trim() : "";
            if (!emailAddress) continue;
            const diag =
              (typeof entry.diagnosticCode === "string" && entry.diagnosticCode) || fallbackSubType;
            await this.emailSuppressionRepository.upsertSuppression({
              email: emailAddress,
              reason: "HARD_BOUNCE",
              provider: "ses",
              sourceEventId,
              diagnosticCode: diag,
            });
            this.logSuppressionRecorded("ses", "HARD_BOUNCE", emailAddress);
            suppressed += 1;
          }
        }
      } else if (notificationType === "Complaint") {
        const complaint =
          sesMessage.complaint &&
          typeof sesMessage.complaint === "object" &&
          !Array.isArray(sesMessage.complaint)
            ? (sesMessage.complaint as Record<string, unknown>)
            : null;
        if (Array.isArray(complaint?.complainedRecipients)) {
          const feedbackType =
            typeof complaint.complaintFeedbackType === "string"
              ? complaint.complaintFeedbackType
              : "complaint";
          for (const rec of complaint.complainedRecipients) {
            if (!rec || typeof rec !== "object") continue;
            const entry = rec as Record<string, unknown>;
            const emailAddress =
              typeof entry.emailAddress === "string" ? entry.emailAddress.trim() : "";
            if (!emailAddress) continue;
            await this.emailSuppressionRepository.upsertSuppression({
              email: emailAddress,
              reason: "COMPLAINT",
              provider: "ses",
              sourceEventId,
              diagnosticCode: feedbackType,
            });
            this.logSuppressionRecorded("ses", "COMPLAINT", emailAddress);
            suppressed += 1;
          }
        }
      }

      return {
        httpStatus: HttpStatus.OK,
        body: {
          received: true,
          provider: "ses",
          notificationType: notificationType || "unknown",
          suppressed,
        },
      };
    }

    return {
      httpStatus: HttpStatus.OK,
      body: {
        received: true,
        provider: "ses",
        type: messageType,
        suppressed: 0,
      },
    };
  }

  private logSuppressionRecorded(
    provider: "resend" | "ses",
    reason: "HARD_BOUNCE" | "COMPLAINT",
    email: string,
  ): void {
    const rawDomain = extractEmailDomainPreview(email)?.replace(/>+$/, "");
    const domainPreview = rawDomain && /^[a-z0-9.-]+$/.test(rawDomain) ? rawDomain : "unknown";
    this.logger.warn("Recorded email suppression from deliverability webhook.", {
      event: "email.suppressed",
      errorCode: "EMAIL_SUPPRESSED",
      provider,
      reason,
      domainPreview,
    });
  }

  private async fetchSigningCertificatePem(certUrl: string): Promise<string> {
    const cached = this.certPemCache.get(certUrl);
    if (cached) {
      // Refresh LRU recency
      this.certPemCache.delete(certUrl);
      this.certPemCache.set(certUrl, cached);
      return cached;
    }

    const res = await this.ssrfHttpClient.requestText(certUrl, {
      headers: { Accept: "application/x-pem-file, text/plain, */*" },
      timeoutMs: 5_000,
      maxBytes: 65_536,
    });
    if (res.status < 200 || res.status >= 300 || !res.body.includes("BEGIN CERTIFICATE")) {
      throw new Error(`Invalid SNS signing certificate response (HTTP ${res.status}).`);
    }

    if (this.certPemCache.size >= CERT_LRU_MAX_ENTRIES) {
      const oldest = this.certPemCache.keys().next().value;
      if (oldest !== undefined) {
        this.certPemCache.delete(oldest);
      }
    }
    this.certPemCache.set(certUrl, res.body);
    return res.body;
  }
}
