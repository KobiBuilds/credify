import { createHmac, createSign, generateKeyPairSync, type KeyObject } from "node:crypto";
import { BadRequestException, ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";
import {
  EMAIL_DELIVERY_STATUS_RANK,
  EmailDeliveryRepository,
  type EmailDeliveryRecord,
} from "../database/repositories/email-delivery.repository.js";
import { AwsSesV2DkimProvider } from "../providers/mail/aws-sesv2-dkim.provider.js";
import { EmailService } from "../providers/mail/email.service.js";
import { hashSuppressedEmail } from "../database/repositories/email-suppression.repository.js";
import { FontRegistryService } from "../rendering/font-registry.service.js";
import { AnalyticsService } from "./analytics/analytics.service.js";
import { JwtTokenService } from "./auth/jwt.service.js";
import { DesignsService } from "./designs/designs.service.js";
import {
  MailWebhooksService,
  buildSnsCanonicalStringToSign,
} from "./mail/mail-webhooks.service.js";
import { EmailVelocityRampExceededError } from "./mail/email-velocity-ramp.service.js";
import { MaintenanceCleanupService } from "./maintenance/maintenance-cleanup.service.js";
import { resolveEffectiveBranding } from "./portal/effective-branding.util.js";
import { SYSTEM_ROLES } from "./rbac/rbac.constants.js";
import { RolesService } from "./rbac/roles.service.js";

function derTag(tag: number, content: Buffer): Buffer {
  const len = content.length;
  let lenBytes: Buffer;
  if (len < 128) {
    lenBytes = Buffer.from([len]);
  } else if (len < 256) {
    lenBytes = Buffer.from([0x81, len]);
  } else {
    lenBytes = Buffer.from([0x82, (len >> 8) & 0xff, len & 0xff]);
  }
  return Buffer.concat([Buffer.from([tag]), lenBytes, content]);
}

function derSequence(items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derInteger(value: Buffer): Buffer {
  const needsZeroPad = value.length > 0 && (value[0]! & 0x80) !== 0;
  return derTag(0x02, needsZeroPad ? Buffer.concat([Buffer.from([0x00]), value]) : value);
}

function derOid(oid: string): Buffer {
  const parts = oid.split(".").map((n) => Number.parseInt(n, 10));
  const out: number[] = [parts[0]! * 40 + parts[1]!];
  for (let i = 2; i < parts.length; i++) {
    const val = parts[i]!;
    if (val < 128) {
      out.push(val);
    } else {
      const encoded: number[] = [];
      let v = val;
      encoded.unshift(v & 0x7f);
      v >>= 7;
      while (v > 0) {
        encoded.unshift((v & 0x7f) | 0x80);
        v >>= 7;
      }
      out.push(...encoded);
    }
  }
  return derTag(0x06, Buffer.from(out));
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const yy = pad(date.getUTCFullYear() % 100);
  const mm = pad(date.getUTCMonth() + 1);
  const dd = pad(date.getUTCDate());
  const hh = pad(date.getUTCHours());
  const mi = pad(date.getUTCMinutes());
  const ss = pad(date.getUTCSeconds());
  return derTag(0x17, Buffer.from(`${yy}${mm}${dd}${hh}${mi}${ss}Z`, "ascii"));
}

function derBitString(bytes: Buffer): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([0x00]), bytes]));
}

function createSelfSignedSnsCert(): { privateKey: KeyObject; certPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const algId = derSequence([derOid("1.2.840.113549.1.1.11"), Buffer.from([0x05, 0x00])]);
  const dn = derSequence([
    derSet([
      derSequence([
        derOid("2.5.4.3"),
        derTag(0x0c, Buffer.from("sns.us-east-1.amazonaws.com", "utf8")),
      ]),
    ]),
  ]);
  const now = Date.now();
  const tbs = derSequence([
    derTag(0xa0, derInteger(Buffer.from([0x02]))),
    derInteger(Buffer.from([0x01, 0x02, 0x03, 0x04])),
    algId,
    dn,
    derSequence([derUtcTime(new Date(now - 60_000)), derUtcTime(new Date(now + 3_600_000))]),
    dn,
    spkiDer,
  ]);
  const signer = createSign("RSA-SHA256");
  signer.update(tbs);
  const sig = signer.sign(privateKey);
  const certDer = derSequence([tbs, algId, derBitString(sig)]);
  const b64 = certDer.toString("base64").replace(/(.{64})/g, "$1\n");
  return {
    privateKey,
    certPem: `-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`,
  };
}

function signSvix(secret: string, rawBody: string, svixId: string): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000);
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const sig = createHmac("sha256", key)
    .update(`${svixId}.${ts}.${rawBody}`, "utf8")
    .digest("base64");
  return {
    "svix-id": svixId,
    "svix-timestamp": String(ts),
    "svix-signature": `v1,${sig}`,
  };
}

describe("F043 Pre-Launch Core Extensibility Seams Unit Suite", () => {
  describe("AC-2: EmailService replyTo precedence, cc/bcc suppression & SESv2 MIME privacy", () => {
    it("gives explicit input.replyTo precedence over SmtpConfig.replyTo, filters suppressed cc/bcc, and suppresses whole send when all to recipients are suppressed", async () => {
      const sentMessages: Array<{
        to: string[];
        cc?: string[];
        bcc?: string[];
        replyTo?: string;
      }> = [];
      const createdDeliveries: Array<Record<string, unknown>> = [];

      const smtpSend = vi.fn(async (msg) => {
        sentMessages.push({
          to: msg.to,
          cc: msg.cc,
          bcc: msg.bcc,
          replyTo: msg.replyTo,
        });
        return { provider: "nodemailer", messageId: "smtp-msg-1", accepted: true };
      });
      const consumeEmailDailyQuota = vi.fn(async () => ({ allowed: true }));

      const suppressedHashes = new Set([
        hashSuppressedEmail("suppressed-cc@example.com"),
        hashSuppressedEmail("suppressed-to@example.com"),
      ]);
      const suppressionRepo = {
        findActiveByEmailHashes: vi.fn(async (hashes: string[]) =>
          hashes
            .filter((h) => suppressedHashes.has(h))
            .map((h) => ({
              emailHash: h,
              reason: "HARD_BOUNCE",
            })),
        ),
      };

      const orgEmailConfigRepo = {
        findEffectiveInternalForWorkspace: vi.fn(async () => ({
          id: "smtp_1",
          organizationId: "org_1",
          workspaceId: "ws_1",
          activeMode: "CUSTOM_SMTP",
          verificationStatus: "VERIFIED",
          fromName: "Acme Academy",
          fromAddress: "certs@acme.edu",
          replyTo: "org-default@acme.edu",
          smtpHost: "smtp.acme.edu",
          smtpPort: 587,
          smtpSecure: false,
          smtpUsername: "mailer",
          encryptedPassword: null,
        })),
      };

      const emailDeliveryRepo = {
        create: vi.fn(async (input: Record<string, unknown>) => {
          createdDeliveries.push(input);
          return { id: "emd_1", ...input };
        }),
      };

      const service = new EmailService(
        { getActiveProvider: vi.fn() } as never,
        orgEmailConfigRepo as never,
        undefined,
        { sendWithConfig: smtpSend } as never,
        undefined,
        undefined,
        {
          getEffectiveEntitlements: vi.fn(async () => ({ customEmail: true })),
          consumeEmailDailyQuota,
        } as never,
        suppressionRepo as never,
        emailDeliveryRepo as never,
      );

      // 1. Explicit input.replyTo overrides SmtpConfig.replyTo; suppressed cc stripped; unsuppressed count = 3 (1 to + 1 cc + 1 bcc)
      const res1 = await service.sendForWorkspace(
        "org_1",
        "ws_1",
        {
          to: "ada@example.com",
          cc: ["manager@example.com", "suppressed-cc@example.com"],
          bcc: ["audit@example.com"],
          replyTo: "override@acme.edu",
          subject: "Your Credential",
          html: "<p>Hello</p>",
          text: "Hello",
        },
        {
          quotaMode: "async",
          deliveryContext: {
            workspaceId: "ws_1",
            credentialId: "crd_1",
            kind: "INITIAL_CLAIM",
          },
        },
      );

      expect(res1.accepted).toBe(true);
      expect(consumeEmailDailyQuota).toHaveBeenCalledWith("org_1", 3, "async");
      expect(sentMessages).toEqual([
        {
          to: ["ada@example.com"],
          cc: ["manager@example.com"],
          bcc: ["audit@example.com"],
          replyTo: "override@acme.edu",
        },
      ]);
      expect(createdDeliveries[0]).toMatchObject({
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
        kind: "INITIAL_CLAIM",
        provider: "nodemailer",
        providerMessageId: "smtp-msg-1",
        status: "SENT",
      });

      // 2. When ALL to recipients are suppressed, suppress entire send before quota/dispatch
      consumeEmailDailyQuota.mockClear();
      smtpSend.mockClear();
      const res2 = await service.sendForWorkspace(
        "org_1",
        "ws_1",
        {
          to: "suppressed-to@example.com",
          cc: ["manager@example.com"],
          subject: "Blocked",
          html: "<p>Blocked</p>",
          text: "Blocked",
        },
        {
          deliveryContext: {
            workspaceId: "ws_1",
            credentialId: "crd_2",
            kind: "RESEND",
          },
        },
      );

      expect(res2).toMatchObject({ suppressed: true, accepted: false });
      expect(consumeEmailDailyQuota).not.toHaveBeenCalled();
      expect(smtpSend).not.toHaveBeenCalled();
      expect(createdDeliveries[1]).toMatchObject({
        credentialId: "crd_2",
        kind: "RESEND",
        status: "SUPPRESSED",
      });
    });

    it("AwsSesV2DkimProvider raw MIME emits Cc: header and NEVER leaks Bcc: header while passing BccAddresses in Destination", async () => {
      const capturedInputs: Array<Record<string, unknown>> = [];
      const mockSesClient = {
        send: vi.fn(async (cmd: { input?: unknown }) => {
          capturedInputs.push((cmd.input ?? {}) as Record<string, unknown>);
          return { MessageId: "ses-raw-001" };
        }),
      };

      const provider = new AwsSesV2DkimProvider();
      provider.setClientForTesting(mockSesClient);
      const res = await provider.send(
        {
          to: ["ada@example.com"],
          cc: ["cc-person@example.com"],
          bcc: ["secret-bcc@example.com"],
          fromName: "Acme",
          fromAddress: "certs@acme.edu",
          replyTo: "support@acme.edu",
          subject: "Credential with Attachment",
          html: "<p>Hi</p>",
          text: "Hi",
          headers: { Bcc: "header-injection@example.com", "X-Custom": "ok" },
          attachments: [
            {
              filename: "cert.pdf",
              contentType: "application/pdf",
              content: Buffer.from("%PDF-1.4\n"),
            },
          ],
        },
        { regionOverride: "us-east-1" },
      );

      expect(res.provider).toBe("ses");
      expect(res.messageId).toBe("ses-raw-001");
      expect(capturedInputs).toHaveLength(1);
      const sent = capturedInputs[0]!;
      expect(sent.Destination).toEqual({
        ToAddresses: ["ada@example.com"],
        CcAddresses: ["cc-person@example.com"],
        BccAddresses: ["secret-bcc@example.com"],
      });
      const rawData = (sent.Content as { Raw: { Data: Uint8Array } }).Raw.Data;
      const mimeText = Buffer.from(rawData).toString("utf8");
      expect(mimeText).toContain("Cc: cc-person@example.com");
      expect(mimeText).toContain("Reply-To: support@acme.edu");
      expect(mimeText).toContain("X-Custom: ok");
      expect(mimeText).not.toMatch(/^Bcc:/im);
      expect(mimeText).not.toContain("secret-bcc@example.com");
      expect(mimeText).not.toContain("header-injection@example.com");
    });
  });

  describe("AC-3: EmailDelivery monotonic precedence & Resend/SES webhook correlation", () => {
    it("enforces monotonic status precedence (SOFT_BOUNCED advances on DELIVERED; late DELIVERED never downgrades OPENED/CLICKED/HARD_BOUNCED/COMPLAINED)", async () => {
      const store = new Map<string, EmailDeliveryRecord>();
      const makeRecord = (
        id: string,
        provider: string,
        providerMessageId: string,
        email: string,
      ): EmailDeliveryRecord => ({
        id,
        organizationId: "org_1",
        workspaceId: "ws_1",
        credentialId: "crd_1",
        recipientEmailHash: hashSuppressedEmail(email),
        kind: "INITIAL_CLAIM",
        provider,
        providerMessageId,
        status: "SENT",
        bounceType: null,
        bounceReason: null,
        errorSummary: null,
        sentAt: new Date("2026-12-01T00:00:00.000Z"),
        deliveredAt: null,
        openedAt: null,
        clickedAt: null,
        bouncedAt: null,
        complainedAt: null,
        createdAt: new Date("2026-12-01T00:00:00.000Z"),
        updatedAt: new Date("2026-12-01T00:00:00.000Z"),
      });

      store.set("emd_1", makeRecord("emd_1", "resend", "re_msg_1", "ada@example.com"));
      store.set("emd_2", makeRecord("emd_2", "ses", "ses_msg_2", "grace@example.com"));

      const prismaMock = {
        emailDelivery: {
          findMany: vi.fn(
            async ({
              where,
            }: {
              where: { provider: string; providerMessageId: string; recipientEmailHash?: string };
            }) =>
              Array.from(store.values()).filter(
                (r) =>
                  r.provider === where.provider &&
                  r.providerMessageId === where.providerMessageId &&
                  (!where.recipientEmailHash || r.recipientEmailHash === where.recipientEmailHash),
              ),
          ),
          update: vi.fn(
            async ({
              where,
              data,
            }: {
              where: { id: string };
              data: Partial<EmailDeliveryRecord>;
            }) => {
              const cur = store.get(where.id)!;
              store.set(where.id, { ...cur, ...data });
              return { id: where.id };
            },
          ),
        },
      };

      const deliveryRepo = new EmailDeliveryRepository(prismaMock as never);
      expect(EMAIL_DELIVERY_STATUS_RANK.SOFT_BOUNCED).toBeLessThan(
        EMAIL_DELIVERY_STATUS_RANK.DELIVERED,
      );
      expect(EMAIL_DELIVERY_STATUS_RANK.CLICKED).toBeLessThan(
        EMAIL_DELIVERY_STATUS_RANK.HARD_BOUNCED,
      );

      // Transient soft bounce recorded, then subsequent delivery retry advances status while keeping bouncedAt
      const t1 = new Date("2026-12-01T00:01:00.000Z");
      const t2 = new Date("2026-12-01T00:02:00.000Z");
      const t3 = new Date("2026-12-01T00:03:00.000Z");
      const t4 = new Date("2026-12-01T00:04:00.000Z");

      await deliveryRepo.updateFromWebhookMonotonic({
        provider: "resend",
        providerMessageId: "re_msg_1",
        recipientEmailHash: hashSuppressedEmail("ada@example.com"),
        nextStatus: "SOFT_BOUNCED",
        eventTime: t1,
        bounceType: "Transient",
        bounceReason: "Greylisted",
      });
      expect(store.get("emd_1")?.status).toBe("SOFT_BOUNCED");
      expect(store.get("emd_1")?.bouncedAt).toEqual(t1);

      await deliveryRepo.updateFromWebhookMonotonic({
        provider: "resend",
        providerMessageId: "re_msg_1",
        recipientEmailHash: hashSuppressedEmail("ada@example.com"),
        nextStatus: "DELIVERED",
        eventTime: t2,
      });
      expect(store.get("emd_1")?.status).toBe("DELIVERED");
      expect(store.get("emd_1")?.deliveredAt).toEqual(t2);
      expect(store.get("emd_1")?.bouncedAt).toEqual(t1);

      await deliveryRepo.updateFromWebhookMonotonic({
        provider: "resend",
        providerMessageId: "re_msg_1",
        recipientEmailHash: hashSuppressedEmail("ada@example.com"),
        nextStatus: "OPENED",
        eventTime: t3,
      });
      expect(store.get("emd_1")?.status).toBe("OPENED");
      expect(store.get("emd_1")?.openedAt).toEqual(t3);

      // Late DELIVERED never downgrades OPENED or overwrites deliveredAt
      await deliveryRepo.updateFromWebhookMonotonic({
        provider: "resend",
        providerMessageId: "re_msg_1",
        recipientEmailHash: hashSuppressedEmail("ada@example.com"),
        nextStatus: "DELIVERED",
        eventTime: t4,
      });
      expect(store.get("emd_1")?.status).toBe("OPENED");
      expect(store.get("emd_1")?.deliveredAt).toEqual(t2);

      // Signed Resend webhook correlates email.clicked + email.complained; DB error never blocks suppression
      const prevResendSecret = process.env.RESEND_WEBHOOK_SECRET;
      const prevSnsArn = process.env.SES_SNS_TOPIC_ARN;
      const secret = `whsec_${Buffer.from("0123456789abcdef0123456789abcdef").toString("base64")}`;
      process.env.RESEND_WEBHOOK_SECRET = secret;
      process.env.SES_SNS_TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:credify-ses";
      const upsertSuppression = vi.fn(async () => ({ id: "sup_1" }));
      const { privateKey, certPem } = createSelfSignedSnsCert();
      const ssrfMock = {
        requestText: vi.fn(async () => ({ status: 200, body: certPem })),
      };
      const webhooks = new MailWebhooksService(
        { upsertSuppression } as never,
        ssrfMock as never,
        deliveryRepo,
      );

      try {
        const clickPayload = JSON.stringify({
          type: "email.clicked",
          created_at: t4.toISOString(),
          data: { email_id: "re_msg_1", to: ["ada@example.com"] },
        });
        const clickRes = await webhooks.handleResendWebhook(
          Buffer.from(clickPayload, "utf8"),
          signSvix(secret, clickPayload, "svix_click_1"),
        );
        expect(clickRes.httpStatus).toBe(200);
        expect(store.get("emd_1")?.status).toBe("CLICKED");
        expect(store.get("emd_1")?.clickedAt).toEqual(t4);

        // Signed AWS SES SNS Permanent Bounce correlates provider="ses" + writes EmailSuppression
        const sesMessage = JSON.stringify({
          notificationType: "Bounce",
          mail: { messageId: "ses_msg_2", timestamp: t2.toISOString() },
          bounce: {
            bounceType: "Permanent",
            bounceSubType: "General",
            timestamp: t3.toISOString(),
            bouncedRecipients: [{ emailAddress: "grace@example.com", diagnosticCode: "550 5.1.1" }],
          },
        });
        const envelope: Record<string, string> = {
          Type: "Notification",
          MessageId: "sns_msg_1",
          TopicArn: "arn:aws:sns:us-east-1:123456789012:credify-ses",
          Message: sesMessage,
          Timestamp: new Date().toISOString(),
          SignatureVersion: "1",
          SigningCertURL: "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-test.pem",
        };
        const canonical = buildSnsCanonicalStringToSign(envelope)!;
        const signer = createSign("RSA-SHA1");
        signer.update(canonical, "utf8");
        envelope.Signature = signer.sign(privateKey, "base64");

        const sesRaw = Buffer.from(JSON.stringify(envelope), "utf8");
        const sesRes = await webhooks.handleSesSnsWebhook(sesRaw, envelope);
        expect(sesRes.httpStatus).toBe(200);
        expect(upsertSuppression).toHaveBeenCalledTimes(1);
        expect(store.get("emd_2")?.status).toBe("HARD_BOUNCED");
        expect(store.get("emd_2")?.bounceType).toBe("Permanent");

        // Isolated try/catch: EmailDelivery DB throw must NEVER block EmailSuppression or return 500
        const throwingDeliveryRepo = {
          updateFromWebhookMonotonic: vi.fn(async () => {
            throw new Error("simulated DB blip");
          }),
        };
        const resilientWebhooks = new MailWebhooksService(
          { upsertSuppression } as never,
          ssrfMock as never,
          throwingDeliveryRepo as never,
        );
        const complaintPayload = JSON.stringify({
          type: "email.complained",
          created_at: t4.toISOString(),
          data: { email_id: "re_msg_1", to: ["ada@example.com"] },
        });
        const compRes = await resilientWebhooks.handleResendWebhook(
          Buffer.from(complaintPayload, "utf8"),
          signSvix(secret, complaintPayload, "svix_comp_1"),
        );
        expect(compRes.httpStatus).toBe(200);
        expect(upsertSuppression).toHaveBeenCalledTimes(2);
      } finally {
        if (prevResendSecret === undefined) delete process.env.RESEND_WEBHOOK_SECRET;
        else process.env.RESEND_WEBHOOK_SECRET = prevResendSecret;
        if (prevSnsArn === undefined) delete process.env.SES_SNS_TOPIC_ARN;
        else process.env.SES_SNS_TOPIC_ARN = prevSnsArn;
      }
    });
  });

  describe("AC-1 & AC-9: DesignsService QR contrast, org_font:* fallback, binding image & snapshot background retention", () => {
    it("retains previousBackgroundKey on updateDesign without replacingKey bypass, enforces QR >= 4.5:1 contrast, accepts org_font:* + source:binding", async () => {
      const storageDelete = vi.fn();
      const deleteForOrg = vi.fn();
      const uploadForOrg = vi.fn(async () => ({
        storageKey: "public/designs/org_1/new-bg.svg",
        sizeBytes: 120,
      }));
      const designRepo = {
        findActiveByIdInWorkspace: vi.fn(async () => ({
          id: "dsn_1",
          organizationId: "org_1",
          workspaceId: "ws_1",
          name: "Cert",
          description: null,
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
          widthPx: 1600,
          heightPx: 1131,
          transparentBg: false,
          starterKey: null,
          tintMode: "NONE",
          accentColorHex: null,
          backgroundStorageKey: "public/designs/org_1/old-bg.svg",
          backgroundContentType: "image/svg+xml",
          elementsJson: [],
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
        update: vi.fn(async (_id, data) => ({
          id: "dsn_1",
          organizationId: "org_1",
          workspaceId: "ws_1",
          name: data.name ?? "Cert",
          description: null,
          kind: "CERTIFICATE",
          preset: "A4_LANDSCAPE",
          widthPx: 1600,
          heightPx: 1131,
          transparentBg: false,
          starterKey: null,
          tintMode: "NONE",
          accentColorHex: null,
          backgroundStorageKey: data.backgroundStorageKey ?? "public/designs/org_1/old-bg.svg",
          backgroundContentType: data.backgroundContentType ?? "image/svg+xml",
          elementsJson: data.elementsJson ?? [],
          deletedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      };

      const svgImporter = {
        importSvg: vi.fn((raw: Buffer) => ({
          cleanedSvg: raw.toString("utf8"),
          widthPx: 1600,
          heightPx: 1131,
          extractedElements: [],
        })),
      };

      const service = new DesignsService(
        {} as never,
        {} as never,
        designRepo as never,
        { delete: storageDelete, getUrl: vi.fn(async (k: string) => `/api/storage/${k}`) } as never,
        {} as never,
        svgImporter as never,
        {} as never,
        {} as never,
        {} as never,
        undefined,
        undefined,
        undefined,
        { uploadForOrg, deleteForOrg } as never,
      );

      // 1. Snapshot background retention: replacing backgroundSvg NEVER deletes old key and NEVER passes replacingKey
      await service.updateDesign("org_1", "ws_1", "dsn_1", {
        backgroundSvg:
          '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 1131"><rect width="1600" height="1131" fill="#ffffff"/></svg>',
        elements: [
          {
            id: "txt-1",
            type: "text",
            binding: "{{recipient_name}}",
            x: 100,
            y: 100,
            width: 500,
            height: 80,
            fontFamily: "org_font:brand_sans_01",
            minFontSize: 16,
            maxFontSize: 48,
            fontWeight: 700,
            color: "#0f172a",
            align: "center",
          },
          {
            id: "img-bind-1",
            type: "image",
            source: "binding",
            binding: "{{custom.headshot_url}}",
            x: 40,
            y: 40,
            width: 120,
            height: 120,
            borderRadius: 60,
          },
          {
            id: "qr-ok",
            type: "qr",
            x: 1400,
            y: 900,
            size: 120,
            foregroundColor: "#0f172a",
            backgroundColor: "#ffffff",
          },
        ],
      });

      expect(storageDelete).not.toHaveBeenCalled();
      expect(uploadForOrg).toHaveBeenCalledTimes(1);
      const uploadCalls = uploadForOrg.mock.calls as unknown as Array<[Record<string, unknown>]>;
      expect(uploadCalls[0]?.[0]).not.toHaveProperty("replacingKey");

      // 2. Low-contrast QR fails with 400 QR_LOW_CONTRAST
      await expect(
        service.updateDesign("org_1", "ws_1", "dsn_1", {
          elements: [
            {
              id: "qr-bad",
              type: "qr",
              x: 100,
              y: 100,
              size: 120,
              foregroundColor: "#cbd5e1",
              backgroundColor: "#ffffff",
            },
          ],
        }),
      ).rejects.toMatchObject({
        response: expect.objectContaining({ code: "QR_LOW_CONTRAST" }),
      });

      // 3. Invalid custom font family rejected
      await expect(
        service.updateDesign("org_1", "ws_1", "dsn_1", {
          elements: [
            {
              id: "txt-bad-font",
              type: "text",
              binding: "{{recipient_name}}",
              x: 100,
              y: 100,
              width: 400,
              height: 60,
              fontFamily: "ComicSansMS",
              minFontSize: 16,
              maxFontSize: 32,
              fontWeight: 400,
              color: "#000000",
              align: "left",
            },
          ],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);

      // 4. FontRegistryService falls back cleanly to NotoSans for unregistered org_font:* IDs
      const fontRegistry = new FontRegistryService();
      const detected = fontRegistry.detectTypographyForText(
        "Ada Lovelace",
        "org_font:brand_sans_01",
      );
      expect(detected.fontFamily).toBe("NotoSans");
    });
  });

  describe("AC-4, AC-7, AC-8 & AC-10: Effective branding, RBAC escalation guard, Analytics zero double-counting & JWT amr", () => {
    it("resolves workspace branding overrides with Organization fallback", () => {
      const effective = resolveEffectiveBranding(
        {
          name: "Acme Org",
          logoUrl: "https://acme.edu/org-logo.png",
          brandPrimaryColor: "#0f766e",
          faviconUrl: "https://acme.edu/favicon.ico",
          issuerWebsiteUrl: "https://acme.edu",
          portalSupportEmail: "support@acme.edu",
          portalFooterText: "Org Footer",
          linkedinOrganizationId: "1111",
          defaultLocale: "en",
          searchEngineIndexing: true,
        },
        {
          displayName: "Acme Law School",
          brandPrimaryColor: "#1d4ed8",
          logoUrl: null,
          faviconUrl: null,
          issuerWebsiteUrl: null,
          portalSupportEmail: "law@acme.edu",
          portalFooterText: null,
          linkedinOrganizationId: null,
          defaultLocale: "fr-CA",
          searchEngineIndexing: false,
        },
      );

      expect(effective.displayName).toBe("Acme Law School");
      expect(effective.brandPrimaryColor).toBe("#1d4ed8");
      expect(effective.logoUrl).toBe("https://acme.edu/org-logo.png");
      expect(effective.portalSupportEmail).toBe("law@acme.edu");
      expect(effective.portalFooterText).toBe("Org Footer");
      expect(effective.linkedinOrganizationId).toBe("1111");
      expect(effective.defaultLocale).toBe("fr-CA");
      expect(effective.searchEngineIndexing).toBe(false);
    });

    it("enforces permission-first role hierarchy and blocks privilege escalation in RolesService", () => {
      const rolesService = new RolesService({} as never);

      // Custom org manager holding org:members:manage + workspace:read can assign a subset role
      expect(() =>
        rolesService.assertCanManageTargetRole(
          ["org:members:manage", "workspace:read"],
          ["workspace:read"],
          "CUSTOM_READER",
          false,
        ),
      ).not.toThrow();

      // Actor without org:delete cannot assign or modify system OWNER
      expect(() =>
        rolesService.assertCanManageTargetRole(
          SYSTEM_ROLES.ADMIN.permissions,
          SYSTEM_ROLES.OWNER.permissions,
          "OWNER",
          true,
        ),
      ).toThrow(ForbiddenException);

      // Actor cannot escalate by assigning a permission they do not hold
      expect(() =>
        rolesService.assertCanManageTargetRole(
          ["org:members:manage", "workspace:read"],
          ["workspace:read", "workspace:credentials:write"],
          "ISSUER_CUSTOM",
          false,
        ),
      ).toThrow(ForbiddenException);

      // Actor holding org:delete (OWNER) can manage OWNER
      expect(() =>
        rolesService.assertCanManageTargetRole(
          SYSTEM_ROLES.OWNER.permissions,
          SYSTEM_ROLES.OWNER.permissions,
          "OWNER",
          true,
        ),
      ).not.toThrow();
    });

    it("records granular share channels and CTA_CLICK in AnalyticsService with zero double-counting", async () => {
      const increments: Array<Record<string, unknown>> = [];
      const analyticsRepo = {
        incrementDailyCounters: vi.fn(async (delta: Record<string, unknown>) => {
          increments.push(delta);
        }),
      };
      const credRow = {
        id: "crd_1",
        organizationId: "org_1",
        workspaceId: "ws_1",
        achievementId: "ach_1",
        isTest: false,
        deletedAt: null,
        erasedAt: null,
        status: "ACTIVE",
        validFrom: new Date("2026-01-01T00:00:00.000Z"),
        expiresAt: null,
      };
      const credRepo = {
        findInternalForAnalytics: vi.fn(async () => credRow),
        findPublicByIdOrCode: vi.fn(async () => credRow),
      };

      const analytics = new AnalyticsService(analyticsRepo as never, credRepo as never);
      await analytics.recordShare("crd_1", "linkedin_profile");
      await analytics.recordShare("crd_1", "linkedin_feed");
      await analytics.recordShare("crd_1", "linkedin");
      await analytics.recordShare("crd_1", "x");
      await analytics.recordShare("crd_1", "email");
      await analytics.recordShare("crd_1", "apple_wallet");
      await analytics.recordShare("crd_1", "embed_badge");
      await analytics.recordPublicEvent(
        { credentialId: "crd_1", eventType: "CTA_CLICK" },
        { clientIp: "198.51.100.1", userAgent: "Mozilla/5.0" },
      );

      expect(increments[0]).toMatchObject({
        sharesLinkedinCount: 1,
        sharesLinkedinProfileCount: 1,
        sharesLinkedinFeedCount: 0,
      });
      expect(increments[1]).toMatchObject({
        sharesLinkedinCount: 1,
        sharesLinkedinProfileCount: 0,
        sharesLinkedinFeedCount: 1,
      });
      expect(increments[2]).toMatchObject({
        sharesLinkedinCount: 1,
        sharesLinkedinProfileCount: 0,
        sharesLinkedinFeedCount: 0,
      });
      expect(increments[3]).toMatchObject({ sharesOtherCount: 1, sharesXCount: 1 });
      expect(increments[4]).toMatchObject({ sharesOtherCount: 1, sharesEmailCount: 1 });
      expect(increments[5]).toMatchObject({ sharesOtherCount: 1, sharesWalletCount: 1 });
      expect(increments[6]).toMatchObject({ sharesOtherCount: 1, sharesEmbedCount: 1 });
      expect(increments[7]).toMatchObject({ ctaClicksCount: 1 });
      expect(increments[7]?.sharesLinkedinCount).toBeUndefined();
      expect(increments[7]?.sharesOtherCount).toBeUndefined();
    });

    it("round-trips optional amr claim in JwtTokenService", async () => {
      const prevSecret = process.env.JWT_SECRET;
      process.env.JWT_SECRET = "test-jwt-secret-f043-at-least-32-chars!!";
      try {
        const jwt = new JwtTokenService();
        const withAmr = await jwt.signAccessToken({
          id: "usr_1",
          email: "ada@example.com",
          amr: ["pwd", "mfa"],
        });
        const decoded = await jwt.verifyAccessToken(withAmr);
        expect(decoded.amr).toEqual(["pwd", "mfa"]);

        const withoutAmr = await jwt.signAccessToken({
          id: "usr_1",
          email: "ada@example.com",
        });
        const decodedNoAmr = await jwt.verifyAccessToken(withoutAmr);
        expect(decodedNoAmr.amr).toBeUndefined();
      } finally {
        if (prevSecret === undefined) delete process.env.JWT_SECRET;
        else process.env.JWT_SECRET = prevSecret;
      }
    });

    it("enforces EmailVelocityRampService across all unsuppressed to/cc/bcc recipients and splits FAILED vs SUPPRESSED ledger writes (AC-2)", async () => {
      const deliveries: Array<Record<string, unknown>> = [];
      const activeProvider = {
        id: "console",
        send: vi.fn(async () => ({ provider: "console", messageId: "msg-ok", accepted: true })),
      };
      const suppressionRepo = {
        findActiveByEmailHashes: vi.fn(async () => [
          {
            emailHash: hashSuppressedEmail("bounced@example.com"),
            reason: "HARD_BOUNCE",
            domainPreview: "example.com",
          },
        ]),
      };
      const deliveryRepo = {
        create: vi.fn(async (data: Record<string, unknown>) => {
          deliveries.push(data);
          return data;
        }),
      };
      const assertWithinVelocityRamp = vi
        .fn()
        .mockRejectedValueOnce(new EmailVelocityRampExceededError("org_1", 25, 3600));

      const emailService = new EmailService(
        { getActiveProvider: () => activeProvider } as never,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        suppressionRepo as never,
        deliveryRepo as never,
        { assertWithinVelocityRamp } as never,
      );

      await expect(
        emailService.sendForWorkspace(
          "org_1",
          "ws_1",
          {
            to: ["allowed@example.com", "bounced@example.com"],
            cc: ["cc-unsuppressed@example.com"],
            bcc: ["bcc-unsuppressed@example.com", "bounced@example.com"],
            subject: "Velocity Ramp Check",
            text: "Hello",
            html: "<p>Hello</p>",
          },
          {
            quotaMode: "async",
            velocityRampExcludeEmail: "admin@example.com",
            deliveryContext: { credentialId: "crd_1", kind: "INITIAL_CLAIM" },
          },
        ),
      ).rejects.toThrow(EmailVelocityRampExceededError);

      expect(assertWithinVelocityRamp).toHaveBeenCalledWith(
        "org_1",
        ["allowed@example.com", "cc-unsuppressed@example.com", "bcc-unsuppressed@example.com"],
        { mode: "async", excludeEmail: "admin@example.com" },
      );
      expect(activeProvider.send).not.toHaveBeenCalled();
      expect(deliveries).toEqual([
        expect.objectContaining({
          recipientEmailHash: hashSuppressedEmail("allowed@example.com"),
          status: "FAILED",
          errorSummary: "rate_limited_skip",
        }),
        expect.objectContaining({
          recipientEmailHash: hashSuppressedEmail("bounced@example.com"),
          status: "SUPPRESSED",
          errorSummary: "recipient_suppressed",
        }),
      ]);
    });

    it("protects snapshot elementsJson overlays and paginates past active design_bg rows without head-of-line starvation (AC-1)", async () => {
      const statsRows = [
        { organizationId: "org_1", storageKey: "public/designs/org_1/assets/snap-overlay.png" },
        { organizationId: "org_1", storageKey: "public/designs/org_1/bg-active.svg" },
        { organizationId: "org_1", storageKey: "public/designs/org_1/assets/old-orphan.png" },
      ];
      const deletedKeys: string[] = [];
      const findManyStats = vi.fn(
        async (args: { take: number; cursor?: { storageKey: string }; skip?: number }) => {
          let startIdx = 0;
          if (args.cursor) {
            const idx = statsRows.findIndex((r) => r.storageKey === args.cursor?.storageKey);
            startIdx = idx >= 0 ? idx + (args.skip ?? 0) : statsRows.length;
          }
          return statsRows.slice(startIdx, startIdx + args.take);
        },
      );
      const emptyTable = () => ({
        findMany: vi.fn(async () => []),
        deleteMany: vi.fn(async () => ({ count: 0 })),
        updateMany: vi.fn(async () => ({ count: 0 })),
        count: vi.fn(async () => 0),
      });
      const mockPrisma = new Proxy(
        {
          issuedCredential: {
            findMany: vi.fn(async (args: { select?: Record<string, boolean> }) => {
              if (args.select?.designSnapshotJson) {
                return [
                  {
                    designSnapshotJson: {
                      certificate: {
                        backgroundStorageKey: "public/designs/org_1/bg-active.svg",
                        elementsJson: [
                          {
                            id: "ov-1",
                            type: "image",
                            source: "storage",
                            storageKey: "public/designs/org_1/assets/snap-overlay.png",
                          },
                        ],
                      },
                    },
                  },
                ];
              }
              return [];
            }),
            deleteMany: vi.fn(async () => ({ count: 0 })),
            count: vi.fn(async () => 0),
          },
          designTemplate: { findMany: vi.fn(async () => []) },
          storageObjectStat: { findMany: findManyStats },
        } as Record<string, unknown>,
        {
          get(target, prop: string) {
            if (!(prop in target)) {
              target[prop] = emptyTable();
            }
            return target[prop];
          },
        },
      );

      const cleanup = new MaintenanceCleanupService(
        mockPrisma as never,
        {
          countTerminalOlderThan: vi.fn(async () => 0),
          deleteTerminalOlderThanBatch: vi.fn(async () => 0),
        } as never,
        { delete: vi.fn(async () => undefined) } as never,
        undefined,
        {
          deleteForOrg: vi.fn(async (_orgId: string, key: string) => {
            deletedKeys.push(key);
          }),
          reconcileAllOrganizations: vi.fn(async () => 0),
        } as never,
      );

      // batchSize=2 forces pagination past the first 2 active rows to reach row 3 (old-orphan.png)
      const res = await cleanup.runCleanup({ batchSize: 2 });
      expect(findManyStats).toHaveBeenCalledTimes(2);
      expect(res.orphanedDesignAssetsDeleted).toBe(1);
      expect(deletedKeys).toEqual(["public/designs/org_1/assets/old-orphan.png"]);
    });
  });
});
